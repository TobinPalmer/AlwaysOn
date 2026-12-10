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

/** Megabits per second, human. */
export function mbps(n: number | null | undefined): string {
  if (n == null) return '–';
  if (n >= 1000) return `${(n / 1000).toFixed(2)} Gbps`;
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} Mbps`;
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

/** Compact bits-per-second for chart axes (bytes/s in): `80M`, `1.2G`, `500K`, `0`. */
export function axisRate(bytesPerSec: number): string {
  const b = bytesPerSec * 8;
  if (b <= 0) return '0';
  if (b >= 1e9) return `${+(b / 1e9).toFixed(1)}G`;
  if (b >= 1e6) return `${b >= 1e7 ? Math.round(b / 1e6) : +(b / 1e6).toFixed(1)}M`;
  if (b >= 1e3) return `${Math.round(b / 1e3)}K`;
  return `${Math.round(b)}`;
}
