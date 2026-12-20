// temporary: patient multi-shot probe for an overloaded machine (deleted after use)
// usage: node .miner-probe.tmp.mjs OUTDIR theme route[@scroll] ...
import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const [outDir, theme, ...specs] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: findChromium() });
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, colorScheme: theme, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'no-preference' });
await ctx.addInitScript((appearance) => {
  try {
    const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
    localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
  } catch {}
}, theme);
const page = await ctx.newPage();
page.setDefaultTimeout(1200000);
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
let first = true;
for (const spec of specs) {
  const [route, scroll = '0'] = spec.split('@');
  const url = `http://localhost:5173/?mock=1#/${route}`;
  if (first) await page.goto(url, { waitUntil: 'load', timeout: 1200000 });
  else {
    await page.goto('about:blank');
    await page.goto(url, { waitUntil: 'load', timeout: 1200000 });
  }
  first = false;
  try {
    await page.waitForSelector(process.env.WAIT_SEL ?? '.hero-card, [data-page-scroller] .card', { timeout: 1200000 });
  } catch (e) {
    errors.push('wait ' + e.message.split('\n')[0]);
  }
  await page.waitForTimeout(6000);
  if (+scroll) {
    await page.evaluate((y) => {
      const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller]');
      const els = [...document.querySelectorAll('[data-page-scroller]')];
      const el = hit ?? els.reverse().find((e) => e.offsetParent !== null && e.scrollHeight > e.clientHeight);
      el?.scrollTo({ top: y, behavior: 'instant' });
    }, +scroll);
    await page.waitForTimeout(2000);
  }
  const name = spec.replace(/[?=&/]/g, '_') + `-${theme}.png`;
  await page.screenshot({ path: `${outDir}/${name}`, timeout: 1200000 });
  console.log('saved', name, errors.splice(0).join(' | '));
}
await browser.close();
