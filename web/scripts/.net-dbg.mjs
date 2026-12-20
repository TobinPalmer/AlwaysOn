import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const browser = await chromium.launch({ executablePath: findChromium() });
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message, e.stack?.split('\n').slice(0,4).join(' | ')));
page.on('console', (m) => console.log('CONSOLE', m.type(), m.text().slice(0, 300)));
page.on('framenavigated', (f) => console.log('NAV', f.url()));
await page.goto(`http://localhost:5173/?mock=1#/${process.argv[2] ?? 'network'}`, { waitUntil: 'networkidle', timeout: 60000 });
for (const t of [3000, 6000, 10000]) { await page.waitForTimeout(t); console.log('T', t, await page.evaluate(() => location.hash), (await page.evaluate(() => document.body.innerText)).slice(0, 300).replace(/\n/g, ' / ')); }
await browser.close();
