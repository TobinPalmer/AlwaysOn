import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
// usage: node scripts/.diag-shot.mjs <theme> <route...>  (writes shots/<route>-<theme>.png, long timeouts for a loaded box)
const [theme, ...routes] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: await findChromium() });
for (const route of routes) {
  const ctx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: theme,
    serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  await ctx.addInitScript((appearance) => {
    const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
    localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
  }, theme);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  pageerror', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('  console', m.text().slice(0, 300)));
  const [r, at] = route.split('@');
  await page.goto(`http://localhost:5173/?mock=1#/${r}`, { waitUntil: 'load', timeout: 90000 });
  await page.waitForTimeout(3500);
  if (at) {
    await page.evaluate((y) => {
      const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller], .sheet .scroll, [data-sheet-scroller]');
      hit?.scrollTo({ top: y, behavior: 'instant' });
    }, Number(at));
    await page.waitForTimeout(600);
  }
  const name = `shots/${route.replace(/\//g, '-')}-${theme}.png`;
  await page.screenshot({ path: name, timeout: 120000, animations: 'disabled' });
  console.log('✓', name);
  await ctx.close();
}
await browser.close();
