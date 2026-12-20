// temp: patient screenshot helper (not committed)
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = '/home/tobin/.t3/userdata/providers/antigravity/7be9b928ae8cba283f02640839db79b9ad29c4740201527659e873129d9e1991/antigravity-acp/brain/1f4b56f3-d45a-4a98-8991-c6a075fbaa73/scratch/shots';
const themes = (process.env.THEMES || 'dark,light').split(',');
const browser = await chromium.launch({ executablePath: findChromium() });
for (const spec of process.argv.slice(2)) {
  const [route, scrollBy] = spec.split('@');
  for (const theme of themes) {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme, serviceWorkers: 'block' });
    await ctx.addInitScript((a) => { const c = JSON.parse(localStorage.getItem('ao.settings') || '{}'); localStorage.setItem('ao.settings', JSON.stringify({ ...c, appearance: a })); }, theme);
    const font = join(root, 'scripts/.fonts/InterVariable.woff2');
    if (existsSync(font)) {
      const buf = readFileSync(font);
      await ctx.route('**/__shots/inter.woff2', (r) => r.fulfill({ body: buf, contentType: 'font/woff2' }));
      await ctx.addInitScript(() => { const add = () => { const s = document.createElement('style'); s.textContent = `@font-face{font-family:'ShotSans';src:url('/__shots/inter.woff2') format('woff2');font-weight:100 900}:root{--font-ui:'ShotSans',sans-serif !important;--font-rounded:'ShotSans',sans-serif !important}`; document.head.appendChild(s); }; document.head ? add() : document.addEventListener('DOMContentLoaded', add); });
    }
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.warn('  ⚠', e.message));
    await page.goto(`http://localhost:5173/?mock=1#/${route}`, { waitUntil: 'load', timeout: 180000 });
    await page.waitForTimeout(Number(process.env.WAIT || 6000));
    if (scrollBy) {
      await page.evaluate((y) => { const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller]'); hit?.scrollTo({ top: y, behavior: 'instant' }); }, Number(scrollBy));
      await page.waitForTimeout(700);
    }
    const name = `${spec.replace(/[/?&=]/g, '-')}-${theme}.png`;
    await page.screenshot({ path: join(out, name), timeout: 150000 });
    console.log('✓', name);
    await ctx.close();
  }
}
await browser.close();
