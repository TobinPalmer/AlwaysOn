import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const b = await chromium.launch({ executablePath: findChromium() });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
const reqs = new Map();
p.on('request', (r) => { const u = r.url().replace(/\?.*/, ''); reqs.set(u, (reqs.get(u) ?? 0) + 1); });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
p.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
const route = process.argv[2] ?? 'screen';
const t0 = Date.now();
await p.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'load', timeout: 120000 });
console.log('load', Date.now() - t0);
reqs.clear();
await p.waitForTimeout(8000);
const top = [...reqs].sort((a, b) => b[1] - a[1]).slice(0, 10);
console.log('requests in 8s:', top);
const y = Number(process.argv[3] ?? 0);
if (y) {
  await p.evaluate((y) => { const el = [...document.querySelectorAll('[data-page-scroller]')].find((e) => e.scrollHeight > e.clientHeight); el?.scrollTo({ top: y }); }, y);
  await p.waitForTimeout(600);
}
for (const t of ['light']) await p.screenshot({ path: `/tmp/scr-${route.replace(/[^a-z0-9=]/gi, '_')}${y ? '@' + y : ''}.png` });
await b.close();
