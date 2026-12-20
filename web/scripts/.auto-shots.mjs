#!/usr/bin/env node
// Screenshot every key route on an iPhone 15 Pro viewport (393×852 @3x), dark + light, mock data.
//
//   pnpm shots                     build, then shoot all routes in both themes
//   pnpm shots home control        only these routes (route paths, `/` allowed: settings/devices)
//   pnpm shots home@760            scroll the page down 760 CSS px first (→ home@760-dark.png)
//   pnpm shots --theme dark        one theme
//   pnpm shots --no-build          reuse the existing dist/
//   pnpm shots --dev               shoot the running dev server on :5173 instead of a preview
//
// Output: web/shots/<route with / → ->-<theme>.png  (git-ignored)
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findChromium } from './chromium.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'shots');

const DEFAULT_ROUTES = [
  'pair',
  'home',
  'home@760',
  'control',
  'more',
  'settings',
  'settings/devices',
  'settings/agent',
  'miner',
  'system',
];

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const themeOpt = opt('--theme');
const positional = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--theme');
const routes = positional.length ? positional : DEFAULT_ROUTES;
const themes = themeOpt ? [themeOpt] : ['dark', 'light'];
const useDev = flag('--dev');
const port = useDev ? 5173 : Number(opt('--port') ?? 4174);
const base = `http://localhost:${port}`;

async function waitFor(url, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${url} did not start`);
}

let server;
if (!useDev) {
  if (!flag('--no-build')) {
    console.log('› vite build');
    execSync('pnpm exec vite build --logLevel warn', { cwd: root, stdio: 'inherit' });
  }
  server = spawn('pnpm', ['exec', 'vite', 'preview', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
  });
}
const stop = () => {
  if (!server) return;
  try {
    process.kill(-server.pid);
  } catch {
    server.kill();
  }
  server = undefined;
};
process.on('exit', stop);
process.on('SIGINT', () => process.exit(130));

try {
  await waitFor(base + '/');
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: findChromium() });
  for (const theme of themes) {
    for (const spec of routes) {
      const [route, scrollBy] = spec.split('@');
      const pair = route === 'pair';
      const context = await browser.newContext({
        viewport: { width: 393, height: 852 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        colorScheme: theme,
        reducedMotion: 'no-preference',
        serviceWorkers: 'block',
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      });
      await context.addInitScript((appearance) => {
        try {
          const cur = JSON.parse(localStorage.getItem('ao.settings') || '{}');
          localStorage.setItem('ao.settings', JSON.stringify({ ...cur, appearance }));
        } catch {
          /* ignore */
        }
      }, theme);
      await context.addInitScript(() => { try { sessionStorage.setItem('ao.active', 'mock-zephyrus'); } catch {} });
      // Headless Linux has no SF Pro; substitute Inter (closest metrics) so shots resemble iOS.
      // Drop InterVariable.woff2 into scripts/.fonts/ (git-ignored); falls back silently if absent.
      const fontFile = join(root, 'scripts/.fonts/InterVariable.woff2');
      if (existsSync(fontFile)) {
        const font = readFileSync(fontFile);
        await context.route('**/__shots/inter.woff2', (r) =>
          r.fulfill({ body: font, contentType: 'font/woff2' }),
        );
        await context.addInitScript(() => {
          const css = `@font-face{font-family:'ShotSans';src:url('/__shots/inter.woff2') format('woff2');font-weight:100 900;font-display:block}
:root{--font-ui:'ShotSans',sans-serif !important;--font-rounded:'ShotSans',sans-serif !important}`;
          const add = () => {
            const st = document.createElement('style');
            st.textContent = css;
            document.head.appendChild(st);
          };
          if (document.head) add();
          else document.addEventListener('DOMContentLoaded', add);
        });
      }
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      const url = `${base}/?mock=1${pair ? '&unpaired=1' : ''}#/${route}`;
      await page.goto(url, { waitUntil: 'load', timeout: 90000 });
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
      // let entrance springs, number rolls and sparklines settle
      await page.waitForTimeout(3500);
      if (scrollBy) {
        await page.evaluate((y) => {
          // the scroller actually on screen: hit-test the viewport centre (hidden tabs stay in the DOM)
          const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-page-scroller]');
          const els = [...document.querySelectorAll('[data-page-scroller]')];
          const el = hit ?? els.reverse().find((e) => e.offsetParent !== null && e.scrollHeight > e.clientHeight);
          el?.scrollTo({ top: y, behavior: 'instant' });
        }, Number(scrollBy));
        await page.waitForTimeout(500);
      }
      const name = `${spec.replace(/\//g, '-')}-${theme}.png`;
      await page.screenshot({ path: join(outDir, name) });
      console.log(`✓ ${spec.padEnd(18)} ${theme.padEnd(5)} → shots/${name}`);
      for (const e of errors) console.warn(`  ⚠ ${e}`);
      await context.close();
    }
  }
  await browser.close();
} finally {
  stop();
}
