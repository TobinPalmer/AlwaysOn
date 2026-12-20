import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const route = process.argv[2] || 'settings';
const browser = await chromium.launch({ executablePath: await findChromium() });
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log('console', m.type(), m.text().slice(0, 300)));
const t0 = Date.now();
await page.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'commit', timeout: 60000 });
for (let i = 0; i < 12; i++) {
  const a = Date.now();
  const r = await Promise.race([
    page.evaluate(() => ({ els: document.querySelectorAll('*').length, sheet: !!document.querySelector('[role=dialog]'), txt: document.body.innerText.slice(0, 80).replace(/\s+/g, ' ') })),
    new Promise((res) => setTimeout(() => res('TIMEOUT'), 8000)),
  ]);
  console.log(`t=${a - t0} lat=${Date.now() - a}`, JSON.stringify(r));
  await new Promise((res) => setTimeout(res, 1500));
}
await browser.close();
process.exit(0);
