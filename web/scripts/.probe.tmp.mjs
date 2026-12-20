import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const b = await chromium.launch({ executablePath: findChromium() });
const c = await b.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
const p = await c.newPage();
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
p.on('console', (m) => m.type() !== 'debug' && console.log('CONSOLE', m.type(), m.text().slice(0, 300)));
await p.goto('http://localhost:5173/?mock=1#/' + (process.argv[2] ?? 'shortcuts'), { waitUntil: 'load', timeout: 180000 });
for (let i = 0; i < 6; i++) {
  await p.waitForTimeout(5000);
  const t = await p.evaluate(() => document.querySelector('main, [data-page-scroller]')?.innerText?.slice(0, 400) ?? document.body.innerText.slice(0, 400));
  console.log('T', i, JSON.stringify(t));
}
await b.close();
