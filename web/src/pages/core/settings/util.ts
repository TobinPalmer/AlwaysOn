// Settings helpers shared by the settings sub-pages and Your PC.
//   copyValue('Hostname', 'ZEPHYRUS-G16')   long-press copy with a "Copied" toast + light haptic
//   timed(base)                             GET <base>/api/v1/health and measure the round trip

import { haptic } from '$lib/core/haptics';
import { toast } from '$lib/core/toast.svelte.js';
import { transport } from '$lib/core/transport';

export async function copyValue(label: string, value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '' || value === '–' || value === '—') return;
  const text = String(value);
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    // http:// LAN origins aren't secure contexts: fall back to a hidden textarea + execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {
      ok = false;
    }
  }
  if (ok) {
    haptic('light');
    toast.show(`Copied ${label}`, { icon: 'copy', detail: text.length > 40 ? text.slice(0, 40) + '…' : text });
  } else toast.error(`Couldn't copy ${label.toLowerCase()}`);
}

export interface HealthResult {
  ok: boolean;
  ms: number;
  version?: string;
  name?: string;
  error?: string;
}

/** Normalise a user-typed address ("100.101.4.12:7777", "zephyrus.tail…ts.net") to an origin. */
export function normaliseBase(input: string): string {
  let s = input.trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = (/\.ts\.net/i.test(s) ? 'https://' : 'http://') + s;
  try {
    const u = new URL(s);
    return u.origin;
  } catch {
    return '';
  }
}

/**
 * Time GET /health against `base` (empty = this origin). Uses the app transport so the demo mock
 * answers too; a cross-origin base goes straight to the network (the agent sends CORS for /health).
 */
export async function timedHealth(base = '', timeoutMs = 5000): Promise<HealthResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const sameOrigin = !base || base === location.origin;
    const url = sameOrigin ? '/api/v1/health' : `${base}/api/v1/health`;
    const res = sameOrigin || transport().kind === 'mock' ? await transport().fetch(url, { signal: ctl.signal }) : await fetch(url, { signal: ctl.signal, mode: 'cors' });
    const ms = Math.max(1, Math.round(performance.now() - t0));
    if (!res.ok) return { ok: false, ms, error: res.status === 503 ? 'Agent is restarting' : `HTTP ${res.status}` };
    const j = (await res.json().catch(() => ({}))) as { version?: string; name?: string };
    return { ok: true, ms, version: j.version, name: j.name };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - t0), error: ctl.signal.aborted ? 'Timed out' : "Can't reach that address" };
  } finally {
    clearTimeout(timer);
  }
}

export type ConnKind = 'demo' | 'tailscale' | 'lan' | 'local' | 'remote';
/** How this page is talking to the agent, judged from the origin it was opened on. */
export function connectionKind(host = location.hostname): { kind: ConnKind; label: string; detail: string } {
  if (transport().kind === 'mock') return { kind: 'demo', label: 'Demo', detail: 'Simulated PC (no network)' };
  if (/\.ts\.net$/i.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return { kind: 'tailscale', label: 'Tailscale', detail: 'Encrypted, works anywhere' };
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return { kind: 'local', label: 'This PC', detail: 'Opened on the PC itself' };
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host) || /\.local$/i.test(host)) return { kind: 'lan', label: 'Wi-Fi', detail: 'Same local network' };
  return { kind: 'remote', label: 'Remote', detail: 'Custom address' };
}

/** Latency → tone + words, shared by Connection and the Settings row. */
export function latencyTone(ms: number | null | undefined): { tone: 'good' | 'warn' | 'bad'; label: string } {
  if (ms == null) return { tone: 'bad', label: 'Unreachable' };
  if (ms < 60) return { tone: 'good', label: 'Excellent' };
  if (ms < 180) return { tone: 'warn', label: 'OK' };
  return { tone: 'bad', label: 'Slow' };
}
