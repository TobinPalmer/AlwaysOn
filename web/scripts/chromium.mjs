// Locate a Chromium binary from the local Playwright cache (no download needed).
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function findChromium() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(root) ? readdirSync(root) : [];
  const candidates = [];
  for (const d of dirs) {
    const m = /^chromium(_headless_shell)?-(\d+)$/.exec(d);
    if (!m) continue;
    const rev = Number(m[2]);
    const paths = m[1]
      ? [join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'), join(root, d, 'chrome-linux', 'headless_shell')]
      : [join(root, d, 'chrome-linux64', 'chrome'), join(root, d, 'chrome-linux', 'chrome'), join(root, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')];
    for (const p of paths) if (existsSync(p)) candidates.push({ p, rev, full: !m[1] });
  }
  // Prefer full Chromium (better font rendering parity), newest revision first.
  candidates.sort((a, b) => Number(b.full) - Number(a.full) || b.rev - a.rev);
  if (!candidates.length) throw new Error(`No Chromium found under ${root}. Set CHROMIUM_PATH.`);
  return candidates[0].p;
}
