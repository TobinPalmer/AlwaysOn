// scratch helper (not committed): node scripts/.net-shot.mjs <name> <route> [waitMs] [scrollY] [clickText...]
import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
import { existsSync, readFileSync } from 'node:fs';
const [name, route, waitMs = '5000', scrollY = '0', ...clicks] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: findChromium() });
for (const theme of (process.env.THEMES ?? 'dark,light').split(',')) {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme, serviceWorkers: 'block' });
  await ctx.addInitScript((appearance) => {
    const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
    localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
  }, theme);
  const font = 'scripts/.fonts/InterVariable.woff2';
  if (existsSync(font)) {
    const buf = readFileSync(font);
    await ctx.route('**/__shots/inter.woff2', (r) => r.fulfill({ body: buf, contentType: 'font/woff2' }));
    await ctx.addInitScript(() => {
      const add = () => { const s = document.createElement('style'); s.textContent = `@font-face{font-family:'ShotSans';src:url('/__shots/inter.woff2') format('woff2');font-weight:100 900}:root{--font-ui:'ShotSans',sans-serif !important;--font-rounded:'ShotSans',sans-serif !important}`; document.head.appendChild(s); };
      if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
    });
  }
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.log('CONSOLE', m.type(), m.text().slice(0, 300)));
  await page.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'load', timeout: 240000 });
  await page.waitForTimeout(Number(waitMs));
  if (Number(scrollY)) {
    await page.evaluate((y) => {
      const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller]');
      const el = hit ?? [...document.querySelectorAll('[data-page-scroller]')].reverse().find((e) => e.offsetParent !== null);
      el?.scrollTo({ top: y, behavior: 'instant' });
    }, Number(scrollY));
    await page.waitForTimeout(600);
  }
  for (const c of clicks) {
    if (/^wait:/.test(c)) { await page.waitForTimeout(Number(c.slice(5))); continue; }
    if (/^scroll:/.test(c)) { await page.evaluate((y) => { const els = [...document.querySelectorAll('.sheet-scroll, [data-sheet-scroller], .scroller')]; els.forEach((e) => e.scrollTo({ top: y })); }, Number(c.slice(7))); continue; }
    try {
      await page.getByText(c, { exact: false }).first().click({ timeout: 5000 });
    } catch (e) { console.log('CLICK FAIL', c, e.message.split('\n')[0]); }
    await page.waitForTimeout(900);
  }
  await page.screenshot({ path: `shots/${name}-${theme}.png` });
  console.log('shot', `shots/${name}-${theme}.png`);
  await ctx.close();
}
await browser.close();
