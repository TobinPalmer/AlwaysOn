// Shared helpers for the monitor pages (System, Processes, Battery, Network, Timeline).

import type { Level } from '$lib/types/core';

/** `chrome.exe` → `chrome` (Windows names carry the extension, the UI doesn't need it). */
export const procLabel = (n: string) => n.replace(/\.exe$/i, '');

/** Heat colour for a temperature (same thresholds as the Home widget). */
export const heat = (c: number | null | undefined, warn = 80, bad = 90) =>
  c == null ? 'var(--label-3)' : c >= bad ? 'var(--bad)' : c >= warn ? 'var(--warn)' : 'var(--accent)';

/** Load colour for a 0–100 percentage. */
export const load = (p: number | null | undefined, warn = 75, bad = 90) =>
  p == null ? 'var(--label-3)' : p >= bad ? 'var(--bad)' : p >= warn ? 'var(--warn)' : 'var(--accent)';

/** Agent sends `warning`; the TS type says `warn`. Accept both (and anything unknown → info). */
export function normLevel(l: string | null | undefined): Level {
  if (l === 'warning' || l === 'warn') return 'warn';
  if (l === 'error' || l === 'critical') return 'error';
  if (l === 'success') return 'success';
  return 'info';
}

/**
 * The one bit-rate formatter for the monitor pages: bits/s → "640 kb/s", "18.4 Mb/s", "1.2 Gb/s".
 * Every rate on screen (traffic, speed test, per-app, link speed) goes through this so units match.
 */
export function rate(bps: number | null | undefined): string {
  if (bps == null || !isFinite(bps)) return '–';
  if (bps < 1) return '0 kb/s';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(bps >= 1e10 ? 0 : 1)} Gb/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mb/s`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} kb/s`;
  return `${Math.round(bps)} b/s`;
}

/** Megabits per second → same style as `rate` ("18.4 Mb/s", "1.2 Gb/s"). */
export function mbps(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return '–';
  return rate(n * 1e6);
}

/** Megahertz → "4.2 GHz" / "820 MHz". */
export function ghz(mhz: number | null | undefined): string {
  if (mhz == null || mhz <= 0) return '–';
  return mhz >= 1000 ? `${(mhz / 1000).toFixed(mhz >= 10000 ? 1 : 2)} GHz` : `${Math.round(mhz)} MHz`;
}

/** Copy text with a fallback for insecure origins (LAN http). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Small typed localStorage pref (a couple per page at most). */
export function pref<T>(key: string, fallback: T): { get: () => T; set: (v: T) => void } {
  const k = `ao.monitor.${key}`;
  return {
    get: () => {
      try {
        const v = localStorage.getItem(k);
        return v == null ? fallback : (JSON.parse(v) as T);
      } catch {
        return fallback;
      }
    },
    set: (v: T) => {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch {
        /* private mode */
      }
    },
  };
}

/** Run `fn` every `ms` while the page is visible; returns a stop function. */
export function poll(fn: () => unknown, ms: number): () => void {
  let t: ReturnType<typeof setInterval> | null = null;
  const start = () => {
    if (t == null) t = setInterval(fn, ms);
  };
  const stop = () => {
    if (t != null) clearInterval(t);
    t = null;
  };
  const vis = () => {
    if (document.hidden) stop();
    else {
      fn();
      start();
    }
  };
  document.addEventListener('visibilitychange', vis);
  if (!document.hidden) start();
  return () => {
    stop();
    document.removeEventListener('visibilitychange', vis);
  };
}

/** Chart axis/scrub label, bits/s in: "40 Mb/s", "1.5 Mb/s", "500 kb/s", "0". */
export function axisBps(bps: number): string {
  if (!(bps > 0)) return '0';
  if (bps >= 1e9) return `${+(bps / 1e9).toFixed(1)} Gb/s`;
  if (bps >= 1e6) return `${bps >= 1e7 ? Math.round(bps / 1e6) : +(bps / 1e6).toFixed(1)} Mb/s`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} kb/s`;
  return `${Math.round(bps)} b/s`;
}

/** Chart axis label, bytes/s in (system.net rates) → same units as `rate`. */
export function axisRate(bytesPerSec: number): string {
  return axisBps(bytesPerSec * 8);
}
