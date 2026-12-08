// Waitlist + unsubscribe endpoint for Daylight Station's public sites.
//
// One Lambda behind a function URL, reached through the site's own /api/* path
// (an Amplify rewrite set at deploy time), so the site never names the function.
// No database: the subscriber list is the SES contact list, and every link this
// sends is signed (HMAC) so it carries its own state.
//
// Routes (paths as the function sees them):
//   POST /waitlist      form: email, name?, use?, interest?, website (honeypot)
//                       -> emails a signed confirm link. Nobody is added yet.
//   GET  /confirm?t=    -> adds/updates the contact, opted in to the waitlist topic
//   GET  /unsubscribe?t= -> confirmation page (a button, so link scanners can't unsubscribe)
//   POST /unsubscribe   t= -> contact.UnsubscribeAll = true
//
// Everything that names a resource comes from the environment, set by deploy/deploy.mjs
// from Infisical: SITE_ORIGIN, MAIL_FROM, SES_CONTACT_LIST, SES_WAITLIST_TOPIC,
// SES_CONFIG_SET, SES_TEMPLATE, LINK_SIGNING_KEY.
import crypto from 'node:crypto';
import {
  SESv2Client, SendEmailCommand, GetContactCommand, CreateContactCommand, UpdateContactCommand,
} from '@aws-sdk/client-sesv2';

const env = process.env;
const ses = new SESv2Client({});
const CONFIRM_TTL_MS = 7 * 24 * 3600 * 1000;
const INTERESTS = new Set(['general', 'home', 'api-credits']);
const LIMITS = { email: 254, name: 80, use: 600 };

// ---------- signed tokens ----------
const b64u = buf => Buffer.from(buf).toString('base64url');
const mac = s => crypto.createHmac('sha256', env.LINK_SIGNING_KEY).update(s).digest('base64url');

export function sign(payload) {
  const body = b64u(JSON.stringify(payload));
  return `${body}.${mac(body)}`;
}

export function verify(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const want = mac(body);
  if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
}

/** Unsubscribe link for any email sent to `email`. Other senders build the same link with the same key. */
export const unsubscribeUrl = email => `${env.SITE_ORIGIN}/api/unsubscribe?t=${sign({ a: 'unsub', e: email })}`;

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Keep the last two words of a paragraph together so no word sits alone on a line.
const tie = s => s.replace(/ +(\S+)$/, '&nbsp;$1');
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

function parseBody(event) {
  let raw = event.body || '';
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
  const type = (event.headers?.['content-type'] || '').toLowerCase();
  if (type.includes('application/json')) { try { return JSON.parse(raw) || {}; } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(raw));
}

const wantsJson = event => (event.headers?.accept || '').includes('application/json');

async function getContact(email) {
  try {
    return await ses.send(new GetContactCommand({ ContactListName: env.SES_CONTACT_LIST, EmailAddress: email }));
  } catch (e) {
    if (e.name === 'NotFoundException') return null;
    throw e;
  }
}

const parseAttrs = c => { try { return JSON.parse(c?.AttributesData || '{}'); } catch { return {}; } };

// ---------- pages ----------
function page(status, title, html) {
  const body = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Daylight Uplink</title>
<style>
body{margin:0;background:#fff;color:#1d1f1c;font:17px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:520px;margin:12vh auto 0;padding:0 24px}
.card{background:#faf8f3;border:1px solid #e6e2d8;border-radius:16px;overflow:hidden}
.strip{display:flex;height:5px}.strip i{flex:1}
.in{padding:32px 34px 34px}
h1{font:400 32px/1.15 "Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;letter-spacing:-.01em;margin:0 0 12px}
p{margin:0 0 14px;color:#5d625a;text-wrap:pretty}a{color:#1e6b3a}
button{font:600 16px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:13px 24px;border-radius:999px;border:0;background:#1e6b3a;color:#fff;cursor:pointer}
</style></head><body><main><div class="card"><div class="strip"><i style="background:#E4481C"></i><i style="background:#FFAE1A"></i><i style="background:#8fb6dd"></i><i style="background:#3d5a2a"></i></div>
<div class="in"><h1>${esc(title)}</h1>${html}</div></div>
<p style="margin-top:20px;font-size:14px"><a href="${esc(env.SITE_ORIGIN)}/">Back to Daylight Uplink</a></p></main></body></html>`;
  return { statusCode: status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body };
}

const json = (status, obj) => ({ statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(obj) });

// ---------- routes ----------
const CHECK_EMAIL = { title: 'Check your email', text: 'We sent you a link to confirm. You are on the list once you click it.' };

async function joinWaitlist(event) {
  const f = parseBody(event);
  const reply = (status, o) => wantsJson(event) ? json(status, o) : page(status, o.title, `<p>${esc(o.text)}</p>`);

  // Honeypot: real people never see or fill this field. Answer as if it worked.
  if (f.website) return reply(200, { ok: true, ...CHECK_EMAIL });

  const email = clean(f.email, LIMITS.email).toLowerCase();
  if (!EMAIL_RE.test(email)) return reply(400, { ok: false, title: 'That email does not look right', text: 'Go back and check the address.' });
  const name = clean(f.name, LIMITS.name);
  const use = clean(f.use, LIMITS.use);
  const interest = INTERESTS.has(f.interest) ? f.interest : 'general';

  // Respect earlier choices, and never say whether an address is on the list.
  const existing = await getContact(email);
  if (existing?.UnsubscribeAll) return reply(200, { ok: true, ...CHECK_EMAIL });
  const optedIn = existing?.TopicPreferences?.some(t => t.TopicName === env.SES_WAITLIST_TOPIC && t.SubscriptionStatus === 'OPT_IN');
  if (optedIn && parseAttrs(existing).interests?.includes(interest)) return reply(200, { ok: true, ...CHECK_EMAIL });

  const confirmUrl = `${env.SITE_ORIGIN}/api/confirm?t=${sign({ a: 'confirm', e: email, n: name, u: use, i: interest, t: Date.now() })}`;
  const greeting = name ? `Hi ${esc(name)},` : 'Hi,';
  const data = {
    subject: 'Confirm your spot on the Daylight Uplink waitlist',
    preheader: 'One click and you are on the list.',
    heading: 'Confirm your email',
    body_html: `<p style="margin:0 0 14px;">${greeting}</p><p style="margin:0;">${tie('Someone, hopefully you, asked to join the Daylight Uplink waitlist with this address. Click below to confirm. If it was not you, ignore this email and nothing happens.')}</p>`,
    body_text: `${name ? `Hi ${name},` : 'Hi,'}\n\nSomeone, hopefully you, asked to join the Daylight Uplink waitlist with this address. Confirm here:\n${confirmUrl}\n\nIf it was not you, ignore this email and nothing happens.`,
    cta_url: confirmUrl,
    cta_label: 'Confirm my email',
    unsubscribe_url: unsubscribeUrl(email),
  };
  await ses.send(new SendEmailCommand({
    FromEmailAddress: env.MAIL_FROM,
    Destination: { ToAddresses: [email] },
    ConfigurationSetName: env.SES_CONFIG_SET,
    Content: { Template: { TemplateName: env.SES_TEMPLATE, TemplateData: JSON.stringify(data) } },
  }));
  console.log(JSON.stringify({ event: 'waitlist.requested', interest }));
  return reply(200, { ok: true, ...CHECK_EMAIL });
}

async function confirm(event) {
  const p = verify(event.queryStringParameters?.t);
  if (!p || p.a !== 'confirm' || Date.now() - p.t > CONFIRM_TTL_MS) {
    return page(400, 'That link has expired', '<p>Confirmation links last a week. Join the waitlist again and we will send a new one.</p>');
  }
  const email = p.e;
  const existing = await getContact(email);
  const attrs = parseAttrs(existing);
  const interests = [...new Set([...(attrs.interests || []), p.i])];
  const now = new Date().toISOString();
  const next = {
    ...attrs,
    source: attrs.source || 'uplink-waitlist',
    interests,
    ...(p.n ? { name: p.n } : {}),
    ...(p.u ? { use: p.u } : {}),
    waitlist_joined: attrs.waitlist_joined || now,
    confirmed_at: now,
  };
  const input = {
    ContactListName: env.SES_CONTACT_LIST,
    EmailAddress: email,
    TopicPreferences: [
      ...(existing?.TopicPreferences || []).filter(t => t.TopicName !== env.SES_WAITLIST_TOPIC),
      { TopicName: env.SES_WAITLIST_TOPIC, SubscriptionStatus: 'OPT_IN' },
    ],
    UnsubscribeAll: false, // confirming is an explicit opt-in, so it clears an earlier unsubscribe
    AttributesData: JSON.stringify(next),
  };
  await ses.send(existing ? new UpdateContactCommand(input) : new CreateContactCommand(input));
  console.log(JSON.stringify({ event: 'waitlist.confirmed', interest: p.i, existing: !!existing }));
  return page(200, 'You are on the list', '<p>Thanks for confirming. We will email you when Daylight Uplink opens, and only about Uplink.</p>');
}

async function unsubscribe(event) {
  const method = event.requestContext?.http?.method;
  const token = method === 'POST' ? parseBody(event).t : event.queryStringParameters?.t;
  const p = verify(token);
  if (!p || p.a !== 'unsub') return page(400, 'That link does not work', '<p>Use the unsubscribe link from one of our emails.</p>');

  if (method !== 'POST') {
    // A button rather than an instant unsubscribe: mail scanners open links, people press buttons.
    return page(200, 'Unsubscribe?', `<p>Stop all Daylight Station updates to <b>${esc(p.e)}</b>. You will still get emails you ask for, like sign-in codes.</p>
<form method="post" action="${esc(env.SITE_ORIGIN)}/api/unsubscribe"><input type="hidden" name="t" value="${esc(token)}"><button type="submit">Unsubscribe</button></form>`);
  }
  const existing = await getContact(p.e);
  const input = { ContactListName: env.SES_CONTACT_LIST, EmailAddress: p.e, UnsubscribeAll: true };
  if (existing) await ses.send(new UpdateContactCommand({ ...input, TopicPreferences: existing.TopicPreferences, AttributesData: existing.AttributesData }));
  else await ses.send(new CreateContactCommand(input)); // remember the choice even before they ever joined
  console.log(JSON.stringify({ event: 'unsubscribed', existing: !!existing }));
  return page(200, 'You are unsubscribed', '<p>You will not get any more updates from Daylight Station. If that was a mistake, join the waitlist again.</p>');
}

export async function handler(event) {
  const method = event.requestContext?.http?.method || 'GET';
  const route = (event.rawPath || '/').replace(/^\/api/, '').replace(/\/+$/, '') || '/';
  try {
    if (route === '/waitlist' && method === 'POST') return await joinWaitlist(event);
    if (route === '/confirm' && method === 'GET') return await confirm(event);
    if (route === '/unsubscribe' && (method === 'GET' || method === 'POST')) return await unsubscribe(event);
    return json(404, { ok: false });
  } catch (e) {
    console.error(JSON.stringify({ event: 'error', route, name: e.name, message: e.message }));
    return wantsJson(event) ? json(500, { ok: false, title: 'Something went wrong', text: 'Please try again in a minute.' })
      : page(500, 'Something went wrong', '<p>Please try again in a minute.</p>');
  }
}
