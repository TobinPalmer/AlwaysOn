// temporary: shoot several power routes in one page load per theme (dev server is overloaded)
import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const routes = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: findChromium() });
for (const theme of ['dark', 'light']) {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme, serviceWorkers: 'block' });
  await ctx.addInitScript((appearance) => {
    const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
    localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
  }, theme);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
  let first = true;
  for (const spec of routes) {
    const [route, scroll] = spec.split('@');
    if (first) {
      await page.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'load', timeout: 0 });
      await page.waitForSelector('[data-page-scroller]', { timeout: 0 });
      await page.waitForTimeout(6000);
      first = false;
    } else {
      await page.evaluate(() => (location.hash = '#/home'));
      await page.waitForTimeout(1500);
      await page.evaluate((r) => (location.hash = '#/' + r), route);
      await page.waitForTimeout(4000);
    }
    if (scroll) {
      await page.evaluate((y) => {
        const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller]');
        hit?.scrollTo({ top: y, behavior: 'instant' });
      }, Number(scroll));
      await page.waitForTimeout(600);
    }
    const name = `shots/${spec.replace(/\//g, '-')}-${theme}.png`;
    const t0 = Date.now(); await page.evaluate(() => 1); console.log('eval ms', Date.now() - t0); await page.screenshot({ path: name, timeout: 180000 });
    console.log('✓', name);
  }
  await ctx.close();
}
await browser.close();
