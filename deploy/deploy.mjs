#!/usr/bin/env node
// Deploys api/ as a Lambda and points the site's /api/* path at it.
//
// Run it through deploy/run.sh, which injects the settings from Infisical.
// Nothing that names an AWS resource is in this repo: every name, ARN and key
// below comes from the environment. Needs the aws CLI and zip.
//
// Required env:
//   AWS_REGION, DEPLOY_ROLE_ARN, WAITLIST_FUNCTION_NAME, WAITLIST_ROLE_ARN, AMPLIFY_APP_ID,
//   SITE_ORIGIN, STATION_ORIGIN, MAIL_FROM, SES_CONTACT_LIST, SES_WAITLIST_TOPIC, SES_UPDATES_TOPIC,
//   SES_CONFIG_SET, SES_TEMPLATE, LINK_SIGNING_KEY
// The caller's own AWS credentials only need permission to assume DEPLOY_ROLE_ARN.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REQUIRED = ['AWS_REGION', 'DEPLOY_ROLE_ARN', 'WAITLIST_FUNCTION_NAME', 'WAITLIST_ROLE_ARN', 'AMPLIFY_APP_ID',
  'SITE_ORIGIN', 'STATION_ORIGIN', 'MAIL_FROM', 'SES_CONTACT_LIST', 'SES_WAITLIST_TOPIC', 'SES_UPDATES_TOPIC',
  'SES_CONFIG_SET', 'SES_TEMPLATE', 'LINK_SIGNING_KEY'];
const FUNCTION_ENV = ['SITE_ORIGIN', 'STATION_ORIGIN', 'MAIL_FROM', 'SES_CONTACT_LIST', 'SES_WAITLIST_TOPIC', 'SES_UPDATES_TOPIC',
  'SES_CONFIG_SET', 'SES_TEMPLATE', 'LINK_SIGNING_KEY'];
const RESERVED_CONCURRENCY = 2; // caps the cost and the rate of any abuse
const LOG_RETENTION_DAYS = 14;

const missing = REQUIRED.filter(k => !process.env[k]);
if (missing.length) { console.error(`missing env: ${missing.join(', ')}`); process.exit(1); }
const E = process.env;
const fn = E.WAITLIST_FUNCTION_NAME;
const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');

let creds = {};
// Once the role is assumed, use only its session: drop any profile so the CLI cannot fall back to it.
const childEnv = () => {
  const e = { ...process.env, ...creds };
  if (creds.AWS_SESSION_TOKEN) delete e.AWS_PROFILE;
  return e;
};
const aws = (args, { quiet = false } = {}) => {
  try {
    const out = execFileSync('aws', [...args, '--region', E.AWS_REGION, '--output', 'json'], {
      env: childEnv(), stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'pipe'], encoding: 'utf8',
    });
    return out.trim() ? JSON.parse(out) : {};
  } catch (e) {
    if (quiet) return null;
    throw new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${(e.stderr || e.message).trim()}`);
  }
};
const step = s => console.log(`- ${s}`);

// 1. Become the deploy role.
const session = aws(['sts', 'assume-role', '--role-arn', E.DEPLOY_ROLE_ARN, '--role-session-name', `deploy-${os.userInfo().username}`]);
creds = {
  AWS_ACCESS_KEY_ID: session.Credentials.AccessKeyId,
  AWS_SECRET_ACCESS_KEY: session.Credentials.SecretAccessKey,
  AWS_SESSION_TOKEN: session.Credentials.SessionToken,
};
step('assumed the deploy role');

// 2. Package api/.
const zip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'waitlist-')), 'fn.zip');
execFileSync('zip', ['-q', '-j', zip, path.join(root, 'api/index.mjs')]);
const variables = Object.fromEntries(FUNCTION_ENV.map(k => [k, E[k]]));
const envFile = path.join(path.dirname(zip), 'env.json');
fs.writeFileSync(envFile, JSON.stringify({ Variables: variables }), { mode: 0o600 });

// 3. Create or update the function.
const exists = aws(['lambda', 'get-function', '--function-name', fn], { quiet: true });
if (!exists) {
  aws(['lambda', 'create-function', '--function-name', fn, '--runtime', 'nodejs22.x', '--architectures', 'arm64',
    '--handler', 'index.handler', '--role', E.WAITLIST_ROLE_ARN, '--zip-file', `fileb://${zip}`,
    '--timeout', '10', '--memory-size', '256', '--environment', `file://${envFile}`]);
  aws(['lambda', 'wait', 'function-active-v2', '--function-name', fn]);
  step('created the function');
} else {
  aws(['lambda', 'update-function-code', '--function-name', fn, '--zip-file', `fileb://${zip}`]);
  aws(['lambda', 'wait', 'function-updated-v2', '--function-name', fn]);
  aws(['lambda', 'update-function-configuration', '--function-name', fn, '--role', E.WAITLIST_ROLE_ARN,
    '--environment', `file://${envFile}`, '--timeout', '10', '--memory-size', '256']);
  aws(['lambda', 'wait', 'function-updated-v2', '--function-name', fn]);
  step('updated the function code and settings');
}
fs.rmSync(path.dirname(zip), { recursive: true, force: true });

aws(['lambda', 'put-function-concurrency', '--function-name', fn, '--reserved-concurrent-executions', String(RESERVED_CONCURRENCY)]);
aws(['logs', 'create-log-group', '--log-group-name', `/aws/lambda/${fn}`], { quiet: true });
aws(['logs', 'put-retention-policy', '--log-group-name', `/aws/lambda/${fn}`, '--retention-in-days', String(LOG_RETENTION_DAYS)], { quiet: true });
step(`reserved concurrency ${RESERVED_CONCURRENCY}, logs kept ${LOG_RETENTION_DAYS} days`);

// 4. Function URL. Public (auth NONE) because the site's rewrite cannot sign requests;
//    the URL itself is never published, only reached through the site's /api/* path.
let url = aws(['lambda', 'get-function-url-config', '--function-name', fn], { quiet: true });
if (!url) {
  url = aws(['lambda', 'create-function-url-config', '--function-name', fn, '--auth-type', 'NONE']);
  step('created the function URL');
}
for (const [sid, action, extra] of [
  ['public-url', 'lambda:InvokeFunctionUrl', ['--function-url-auth-type', 'NONE']],
  ['public-url-invoke', 'lambda:InvokeFunction', []],
]) {
  aws(['lambda', 'add-permission', '--function-name', fn, '--statement-id', sid, '--action', action, '--principal', '*', ...extra], { quiet: true });
}

// 5. Point the site's /api/* at the function (the rule lives in the Amplify app, not in this repo).
const target = url.FunctionUrl.replace(/\/$/, '');
const app = aws(['amplify', 'get-app', '--app-id', E.AMPLIFY_APP_ID]).app;
const rules = (app.customRules || []).filter(r => r.source !== '/api/<*>');
const next = [{ source: '/api/<*>', target: `${target}/<*>`, status: '200' }, ...rules];
const rulesFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rules-')), 'rules.json');
fs.writeFileSync(rulesFile, JSON.stringify(next), { mode: 0o600 });
aws(['amplify', 'update-app', '--app-id', E.AMPLIFY_APP_ID, '--custom-rules', `file://${rulesFile}`]);
fs.rmSync(path.dirname(rulesFile), { recursive: true, force: true });
step(`${E.SITE_ORIGIN}/api/* now reaches the function`);
console.log('done');
