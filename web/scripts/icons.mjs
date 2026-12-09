// Generates the app icons (PNG) from an SVG mark using the locally installed Playwright Chromium.
// Usage: node scripts/icons.mjs   (writes web/public/icons/*)
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findChromium } from './chromium.mjs';

const out = fileURLToPath(new URL('../public/icons/', import.meta.url));
mkdirSync(out, { recursive: true });

/**
 * The mark: a power symbol whose ring is closed — "always on". The ring is a soft off-white,
 * the stem is the "on" light. `scale` shrinks the mark for maskable safe zones.
 */
function svg({ size = 1024, scale = 1, rounded = false } = {}) {
  const s = 1024;
  const c = s / 2;
  const R = 268 * scale; // ring radius
  const w = 92 * scale; // stroke width
  const rx = rounded ? 230 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${s} ${s}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#22252b"/>
      <stop offset="1" stop-color="#101114"/>
    </linearGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f5f6f8"/>
      <stop offset="1" stop-color="#c9ccd3"/>
    </linearGradient>
  </defs>
  <rect width="${s}" height="${s}" rx="${rx}" fill="url(#bg)"/>
  <circle cx="${c}" cy="${c}" r="${R}" fill="none" stroke="url(#ring)" stroke-width="${w}"/>
  <line x1="${c}" y1="${c - R + w / 2 + 64 * scale}" x2="${c}" y2="${c + 8 * scale}" stroke="#3ee38a" stroke-width="${w}" stroke-linecap="round"/>
</svg>`;
}

const targets = [
  { file: 'icon-192.png', size: 192, scale: 0.92 },
  { file: 'icon-512.png', size: 512, scale: 0.92 },
  { file: 'maskable-192.png', size: 192, scale: 0.72 },
  { file: 'maskable-512.png', size: 512, scale: 0.72 },
  { file: 'apple-touch-icon.png', size: 180, scale: 0.92 },
  { file: 'icon-1024.png', size: 1024, scale: 0.92 },
];

writeFileSync(out + 'favicon.svg', svg({ size: 64, scale: 0.92, rounded: true }));
writeFileSync(out + 'mark.svg', svg({ size: 1024, scale: 0.92 }));

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage();
for (const t of targets) {
  await page.setViewportSize({ width: t.size, height: t.size });
  await page.setContent(
    `<html><body style="margin:0;background:#000">${svg({ size: t.size, scale: t.scale })}</body></html>`,
  );
  await page.locator('svg').screenshot({ path: out + t.file, omitBackground: false });
  console.log('wrote', t.file);
}
await browser.close();
