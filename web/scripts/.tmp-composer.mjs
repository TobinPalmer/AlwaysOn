import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';

const only = process.argv.slice(2);
const themes = ['dark', 'light'];
const out = 'shots';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: findChromium() });
const font = existsSync('scripts/.fonts/InterVariable.woff2') ? readFileSync('scripts/.fonts/InterVariable.woff2') : null;

async function ctx(theme) {
  const c = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: theme,
    serviceWorkers: 'block',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  await c.addInitScript((appearance) => {
    const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
    localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
  }, theme);
  if (font) {
    await c.route('**/__shots/inter.woff2', (r) => r.fulfill({ body: font, contentType: 'font/woff2' }));
    await c.addInitScript(() => {
      const css = `@font-face{font-family:'ShotSans';src:url('/__shots/inter.woff2') format('woff2');font-weight:100 900;font-display:block}
:root{--font-ui:'ShotSans',sans-serif !important;--font-rounded:'ShotSans',sans-serif !important}`;
      const add = () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); };
      if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
    });
  }
  return c;
}

const blur = (p) => p.evaluate(() => document.activeElement?.blur());
const scenarios = {
  rest: async (p) => {},
  thread: async (p) => {},
  focus: async (p) => { await p.locator('.composer textarea').focus(); await p.waitForTimeout(700); },
  mid: async (p) => { await p.locator('.composer textarea').focus(); await p.waitForTimeout(90); },
  autofocus: async (p) => { await p.locator('.composer textarea').focus(); await p.waitForTimeout(400); await p.locator('.composer .auto').click(); await p.waitForTimeout(900); },
  autorest: async (p) => { await p.locator('.composer textarea').focus(); await p.waitForTimeout(400); await p.locator('.composer .auto').click(); await p.waitForTimeout(500); await blur(p); await p.waitForTimeout(900); },
  short: async (p) => { await p.locator('.composer textarea').fill('Is my PC healthy?'); await blur(p); await p.waitForTimeout(900); },
  long: async (p) => { await p.locator('.composer textarea').fill('Why is my fan so loud whenever the miner starts after I log in?'); await blur(p); await p.waitForTimeout(900); },
  voice: async (p) => {},
};
const urls = { thread: '?thread=th-fans', voice: '?demo=voice' };

const reset = async (p) => {
  await p.evaluate(() => document.activeElement?.blur());
  const ta = p.locator('.composer textarea');
  if (await ta.count()) await ta.fill('');
  await p.evaluate(() => document.activeElement?.blur());
  if (await p.locator('.composer .auto.on').count()) { await p.locator('.composer textarea').focus(); await p.locator('.composer .auto').click(); await p.evaluate(() => document.activeElement?.blur()); }
  await p.waitForTimeout(900);
};
for (const theme of themes) {
  const c = await ctx(theme);
  const p = await c.newPage();
  p.on('pageerror', (e) => console.warn('  ⚠', e.message));
  let cur = null;
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only.length && !only.includes(name)) continue;
    try {
      const url = `http://localhost:5173/?mock=1#/assistant${urls[name] ?? ''}`;
      if (cur === null || name === 'voice' || (urls[name] ?? '') !== cur) {
        await p.goto(url, { waitUntil: 'commit', timeout: 180000 });
        await p.waitForSelector('.composer', { timeout: 180000 });
        await p.waitForTimeout(2500);
        cur = urls[name] ?? '';
      } else await reset(p);
      await fn(p);
      await p.screenshot({ path: `${out}/composer-${name}-${theme}.png` });
      const h = await p.evaluate(() => document.querySelector('.composer')?.getBoundingClientRect().height);
      console.log(`✓ ${name} ${theme} composer h=${h}`);
    } catch (e) { console.log(`✗ ${name} ${theme}`, e.message.split('\n')[0]); cur = null; }
  }
  await c.close();
}
await browser.close();
