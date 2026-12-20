import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const route = process.argv[2] ?? 'miner/earnings';
const sel = process.argv[3] ?? 'section.coin';
const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message, e.stack?.split('\n').slice(0, 4).join(' | ')));
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.log('CONSOLE', m.type(), m.text().slice(0, 400)));
await page.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'load', timeout: 120000 });
try {
  await page.waitForSelector(sel, { timeout: 60000 });
  console.log('FOUND', sel);
} catch {
  console.log('NOT FOUND', sel);
}
await page.waitForTimeout(3000);
const txt = await page.evaluate(() => document.querySelector('main, [data-page-scroller]')?.innerText?.slice(0, 1500));
console.log(txt);
await browser.close();
