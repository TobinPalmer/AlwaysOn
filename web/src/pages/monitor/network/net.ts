// Shared helpers for the Network page: bit-rate formatting, device vendor glyphs, endpoint
// support tracking (hide a feature on 404/501) and the two "watch for problems" automations.

import { api, ApiError } from '$lib/core/api';
import type { IconName } from '$lib/ui/icons';
import type { ArpEntry } from '$lib/types/system';
import type { Automation, AutomationInput } from '$lib/types/extras';

// ------------------------------------------------------------------ types

export interface SpeedResult {
  ts: number;
  down_mbps: number;
  up_mbps: number;
  ping_ms: number;
  jitter_ms: number;
  server: string | null;
  /** who started it: the nightly automation or a person (BACKEND_GAP: not in docs/API.md yet; absent = manual) */
  trigger?: 'scheduled' | 'manual';
}

/** /network/apps row — rates in bits/s like system.net */
export interface AppUsage {
  name: string;
  pid: number | null;
  rx_bps: number;
  tx_bps: number;
  today_bytes: number;
  paused?: boolean;
  limit_bps?: number | null;
}

export interface UsageTotals {
  today: { rx_bytes: number; tx_bytes: number };
  month: { rx_bytes: number; tx_bytes: number; start?: string };
  days?: { date: string; rx_bytes: number; tx_bytes: number }[];
  cap_bytes?: number | null;
}

export interface DnsResult {
  host: string;
  results: { server: string; label?: string | null; ms: number | null; addresses: string[]; error?: string | null }[];
}

export interface TraceHop {
  hop: number;
  ip: string | null;
  host: string | null;
  rtt_ms: number[] | null;
}
export interface TraceResult {
  host: string;
  ip: string | null;
  hops: TraceHop[];
}

/** ArpEntry plus the hostname/vendor the agent resolves (docs/API.md `/network/devices`). */
/** `first_seen_ms`: when the agent first saw this MAC on the LAN (drives the "New" badge) */
export type Device = ArpEntry & { hostname?: string | null; vendor?: string | null; first_seen_ms?: number | null };

// ------------------------------------------------------------------ formatting

/** bits/s → "1.8 Mb/s", "640 Kb/s", "1.2 Gb/s" */
export function bitrate(bps: number | null | undefined): string {
  if (bps == null || !isFinite(bps)) return '–';
  if (bps < 1) return '0 b/s';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(bps >= 1e10 ? 0 : 1)} Gb/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mb/s`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} Kb/s`;
  return `${Math.round(bps)} b/s`;
}

/** chart axis/scrub label for bits/s: "40 Mb/s", "1.5 Mb/s", "0" */
export function axisBits(bps: number): string {
  if (bps <= 0) return '0';
  if (bps >= 1e9) return `${+(bps / 1e9).toFixed(1)} Gb/s`;
  if (bps >= 1e6) return `${bps >= 1e7 ? Math.round(bps / 1e6) : +(bps / 1e6).toFixed(1)} Mb/s`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} Kb/s`;
  return `${Math.round(bps)} b/s`;
}

/** 912 → "912", 41.2 → "41", 8.4 → "8.4" */
export const mb = (v: number | null | undefined) => (v == null ? '–' : v >= 20 ? String(Math.round(v)) : v.toFixed(1));

export const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const latencyColor = (ms: number | null | undefined) => (ms == null ? 'var(--label-3)' : ms < 40 ? 'var(--good)' : ms < 100 ? 'var(--warn)' : 'var(--bad)');

export const normMac = (mac: string) => mac.trim().toUpperCase().replace(/-/g, ':');
export const isIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');

// ------------------------------------------------------------------ vendors

/** fallback OUI table when the agent doesn't report a vendor */
const OUI: Record<string, string> = {
  'A4:83:E7': 'Apple',
  '3C:22:FB': 'Apple',
  'F0:18:98': 'Apple',
  '00:11:32': 'Synology',
  'DC:A6:32': 'Raspberry Pi',
  'B8:27:EB': 'Raspberry Pi',
  '00:D9:D1': 'Sony',
  '48:A6:B8': 'Sonos',
  'F4:F5:D8': 'Google',
  '24:0A:C4': 'Espressif',
  '04:D9:F5': 'ASUS',
  '00:15:5D': 'Microsoft',
  'B4:2E:99': 'Gigabyte',
  '9C:6B:00': 'ASRock',
};

export function vendorOf(d: { mac: string; vendor?: string | null }): string | null {
  if (d.vendor) return d.vendor;
  const m = normMac(d.mac);
  // locally administered (randomised) MACs: second hex digit 2, 6, A or E
  if (/^.[26AE]/.test(m)) return 'Private';
  return OUI[m.slice(0, 8)] ?? null;
}

/** short display vendor: "Sony Interactive Entertainment" → "Sony", "ASUSTek Computer" → "ASUS" */
export function shortVendor(v: string | null | undefined): string | null {
  if (!v) return null;
  if (/^asus/i.test(v)) return 'ASUS';
  if (/raspberry/i.test(v)) return 'Raspberry Pi';
  return v.replace(/[,.]?\s+(inc|ltd|llc|corp(oration)?|co|gmbh|computer|interactive|entertainment|technology|technologies|international|electronics)\b.*$/i, '').trim() || v;
}

type Tint = 'accent' | 'good' | 'warn' | 'cool' | 'neutral' | 'bad';
const GLYPHS: [RegExp, IconName, Tint][] = [
  [/router|rt-|gateway|asus|netgear|tp-?link|ubiquiti|eero/i, 'router', 'accent'],
  [/synology|qnap|nas|ds\d/i, 'server', 'cool'],
  [/raspberry|pihole|pi-hole/i, 'server', 'good'],
  [/ps[45]|playstation|xbox|nintendo|sony/i, 'gamepad', 'cool'],
  [/sonos|speaker|nest|echo|homepod/i, 'speaker', 'warn'],
  [/iphone|pixel|galaxy|android/i, 'phone', 'neutral'],
  [/macbook|laptop|desktop|-pc\b|^desktop|imac|gigabyte|asrock|msi|dell|lenovo|hp\b/i, 'laptop', 'neutral'],
  [/espressif|esp32|esp8266|shelly|tuya|tasmota/i, 'bolt', 'warn'],
  [/apple/i, 'laptop', 'neutral'],
  [/google/i, 'speaker', 'warn'],
  [/microsoft|hyper-v|vmware|virtual/i, 'server', 'neutral'],
];

export function deviceGlyph(...hints: (string | null | undefined)[]): { icon: IconName; tint: Tint } {
  for (const h of hints) {
    if (!h) continue;
    for (const [re, icon, tint] of GLYPHS) if (re.test(h)) return { icon, tint };
  }
  return { icon: 'devices', tint: 'neutral' };
}

/** "Tobins-MacBook-Pro" → "Tobins MacBook Pro"; leave all-caps hostnames (TOBIN-DESKTOP) alone */
export const prettyHost = (h: string | null | undefined) => (h ? (h === h.toUpperCase() ? h : h.replace(/[-_]+/g, ' ')).replace(/\.(local|lan|home)$/i, '') : null);

// ------------------------------------------------------------------ endpoint support

/** endpoints that answered 404/501 — the UI hides those features instead of erroring */
export const unsupported = new Set<string>();
export const isUnsupported = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 501 || e.unsupported);
export const errText = (e: unknown, fallback = 'Something went wrong') => (e instanceof Error && e.message ? e.message : fallback);

// ------------------------------------------------------------------ watch automations

export const WATCH = {
  speedtest: {
    template: 'network-speedtest-daily',
    body: (): AutomationInput => ({
      name: 'Nightly speed test',
      description: 'Runs a speed test at 3 AM so ISP slowdowns show up in the history.',
      trigger: { type: 'schedule', time: '03:00' },
      actions: [{ action: 'network.speedtest', args: {} }],
      template: 'network-speedtest-daily',
      cooldown_s: 3600,
    }),
  },
  latency: {
    template: 'network-latency-alert',
    body: (): AutomationInput => ({
      name: 'Latency spike alert',
      description: 'Alerts when latency to Cloudflare stays above 100 ms for a minute.',
      trigger: { type: 'metric', path: 'network.latency_ms', op: '>', value: 100, for_s: 60 },
      actions: [{ action: 'alert.send', args: { title: 'Latency spike', body: 'Latency has been over 100 ms for a minute.', level: 'warn' } }],
      template: 'network-latency-alert',
      cooldown_s: 900,
      notify: true,
    }),
  },
} as const;
export type WatchKey = keyof typeof WATCH;

export async function listAutomations(): Promise<Automation[]> {
  const r = await api.get<{ automations: Automation[] } | Automation[]>('/automations');
  return Array.isArray(r) ? r : (r?.automations ?? []);
}

export function findWatch(list: Automation[], key: WatchKey): Automation | null {
  const w = WATCH[key];
  const name = w.body().name;
  return list.find((a) => a.template === w.template) ?? list.find((a) => a.name === name) ?? null;
}

/** turn a watch automation on/off, creating it the first time */
export async function setWatch(list: Automation[], key: WatchKey, on: boolean): Promise<Automation | null> {
  const cur = findWatch(list, key);
  if (cur) return api.put<Automation>(`/automations/${encodeURIComponent(cur.id)}`, { enabled: on });
  if (!on) return null;
  return api.post<Automation>('/automations', { ...WATCH[key].body(), enabled: true });
}
