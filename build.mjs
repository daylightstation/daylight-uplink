// Build site/ from src/: inlines Tabler icons into <!--icon:name--> markers.
import fs from 'node:fs'; import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const src = path.join(here, 'src'), out = path.join(here, 'site');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
fs.rmSync(path.join(out, 'assets/icons'), { recursive: true, force: true });
fs.rmSync(path.join(out, 'index.template.html'));
const icon = n => {
  const s = fs.readFileSync(path.join(src, 'assets/icons', n + '.svg'), 'utf8');
  const body = s.replace(/<path stroke="none"[^>]*\/>/, '').replace(/^[\s\S]*?class="[^"]*"\s*>/, '').replace(/<\/svg>\s*$/, '').trim();
  return `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
};
const html = fs.readFileSync(path.join(src, 'index.template.html'), 'utf8').replace(/<!--icon:([\w-]+)-->/g, (_, n) => icon(n));
fs.writeFileSync(path.join(out, 'index.html'), html);
// Sitemap: the public pages, dated by their last commit.
import { execFileSync } from 'node:child_process';
const SITE = 'https://uplink.daylightstation.dev';
const lastmod = f => { try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', f], { cwd: here, encoding: 'utf8' }).trim() || null; } catch { return null; } };
const pages = [['/', 'src/index.template.html'], ['/privacy', 'src/privacy.html'], ['/terms', 'src/terms.html']];
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map(([u, f]) => { const d = lastmod(f); return `  <url><loc>${SITE}${u}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}</url>`; }).join('\n')}
</urlset>
`);
console.log('built', html.length, 'bytes');
