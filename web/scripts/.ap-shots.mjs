// temp: shots for the airpods page that wait for the (slow, shared) dev server to settle
import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { findChromium } from './chromium.mjs';

const specs = JSON.parse(process.argv[2]); // [{name, route, wait, scroll?, click?, after?}]
const themes = (process.argv[3] ?? 'dark,light').split(',');
const font = existsSync('scripts/.fonts/InterVariable.woff2') ? readFileSync('scripts/.fonts/InterVariable.woff2') : null;
const b = await chromium.launch({ executablePath: findChromium() });
const has = (p, w) => p.evaluate((w) => document.body.innerText.includes(w), w);
for (const theme of themes)
  for (const s of specs) {
    const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme, serviceWorkers: 'block' });
    await ctx.addInitScript((appearance) => {
      const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
      localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
    }, theme);
    if (font) {
      await ctx.route('**/__shots/inter.woff2', (r) => r.fulfill({ body: font, contentType: 'font/woff2' }));
      await ctx.addInitScript(() => {
        const css = `@font-face{font-family:'ShotSans';src:url('/__shots/inter.woff2') format('woff2');font-weight:100 900;font-display:block}:root{--font-ui:'ShotSans',sans-serif !important;--font-rounded:'ShotSans',sans-serif !important}`;
        const add = () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); };
        if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
      });
    }
    const p = await ctx.newPage();
    p.on('pageerror', (e) => console.log('  [pageerror]', e.message));
    let done = false;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      try {
        if (attempt === 0) await p.goto(`http://localhost:5173/?mock=1#/${s.route}`, { waitUntil: 'load', timeout: 120000 });
        else await p.reload({ waitUntil: 'load', timeout: 120000 });
        await p.waitForFunction((w) => document.body.innerText.includes(w), s.wait, { timeout: 90000 });
        await p.waitForTimeout(2500);
        if (s.click) {
          await p.locator('button', { hasText: s.click }).last().click({ timeout: 15000 });
          await p.waitForTimeout(900);
        }
        if (s.scroll) {
          await p.evaluate((y) => {
            const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller]');
            (hit ?? document.querySelector('[data-page-scroller]'))?.scrollTo({ top: y, behavior: 'instant' });
          }, s.scroll);
          await p.waitForTimeout(600);
        }
        if (!(await has(p, s.after ?? s.wait))) throw new Error('content vanished (reload?)');
        await p.screenshot({ path: `shots/ap-${s.name}-${theme}.png` });
        done = true;
        console.log('ok', s.name, theme);
      } catch (e) {
        console.log('  retry', s.name, theme, String(e).slice(0, 100));
      }
    }
    await ctx.close();
  }
await b.close();
