// Paired-device helpers shared by the Devices page and its sheets.
//
// The agent's `Device` today is {id, name, created, last_seen, user_agent, current}. The UI also reads
// two optional fields the agent should add (backend gap, see docs/API.md → Devices):
//   last_ip       address the device last connected from
//   last_network  'lan' | 'tailscale' | 'remote' — how it reached the PC (classified from last_ip)
import type { Device } from '$lib/types/core';
import type { IconName } from '$lib/ui/icons';

export type Network = 'lan' | 'tailscale' | 'remote';

export interface PairedDevice extends Device {
  last_ip?: string | null;
  last_network?: Network | null;
  /** coarse place for internet connections ("Seattle, WA"), from a GeoIP lookup on the PC (backend gap) */
  last_location?: string | null;
}

/** GET /devices. `security` is a proposed addition (backend gap): how the PC protects device keys. */
export interface DevicesResponse {
  devices: PairedDevice[];
  security?: { rotation_days?: number | null; stale_days?: number | null } | null;
}

const DAY_MS = 86400e3;
/** Seen in the last 24 h (the row's icon tile is filled accent). */
export const isRecent = (d: Device, now = Date.now()) => d.current || now - d.last_seen < DAY_MS;

/**
 * Row subtitle without repeating the name: "iPhone" on an iPhone → "Safari", "Work Laptop" on
 * Windows → "Windows · Edge". The model is dropped whenever the device's name already says it.
 */
export function shortKind(d: Pick<Device, 'name' | 'user_agent'>): string {
  const k = kind(d);
  const parts = k.label.split(' · ');
  const n = d.name.toLowerCase();
  const model = parts[0]?.toLowerCase() ?? '';
  const sameAsName = parts.length > 1 && (n.includes(model) || model.includes(n) || (model === 'mac' && /mac/.test(n)));
  return sameAsName ? parts.slice(1).join(' · ') : k.label;
}

/** "Local network · 192.168.1.42" / "Internet · Seattle, WA · 203.0.113.18" */
export function whereLine(d: PairedDevice): string | null {
  const n = network(d);
  const bits = [n ? NETWORK_LABEL[n] : null, d.last_location ?? null, d.last_ip ?? null].filter(Boolean);
  return bits.length ? bits.join(' · ') : null;
}

export interface Invite {
  code: string;
  expires_in: number;
  url: string;
}

export const STALE_DAYS = 30;
const DAY = 86400e3;

export const isStale = (d: Device, now = Date.now()) => !d.current && now - d.last_seen > STALE_DAYS * DAY;
export const idleDays = (d: Device, now = Date.now()) => Math.floor((now - d.last_seen) / DAY);

export interface Kind {
  icon: IconName;
  /** "iPad · Safari", "Windows · Edge" */
  label: string;
  /** "iPad", "Laptop"… — used in copy ("This iPad") */
  noun: string;
}

function browser(ua: string): string {
  if (/EdgA?\//.test(ua)) return 'Edge';
  if (/Firefox|FxiOS/.test(ua)) return 'Firefox';
  if (/CriOS|Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua) || /AppleWebKit/.test(ua)) return 'Safari';
  return 'Browser';
}

/** Glyph + friendly label from the user agent, with the device name as a tie-breaker. */
export function kind(d: Pick<Device, 'name' | 'user_agent'>): Kind {
  const ua = d.user_agent ?? '';
  const n = d.name.toLowerCase();
  const b = browser(ua);
  if (/iPad/.test(ua) || /\bipad\b/.test(n) || (/Android/.test(ua) && !/Mobile/.test(ua)) || /tablet|galaxy tab/.test(n))
    return { icon: 'tablet', label: `${/Android/.test(ua) ? 'Android tablet' : 'iPad'} · ${b}`, noun: /Android/.test(ua) ? 'tablet' : 'iPad' };
  if (/iPhone/.test(ua)) return { icon: 'phone', label: `iPhone · ${b}`, noun: 'iPhone' };
  if (/Android/.test(ua) || /phone|pixel/.test(n)) {
    const m = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(ua);
    return { icon: 'phone', label: `${m?.[1]?.trim() && m[1] !== 'K' ? m[1].trim() : 'Android'} · ${b}`, noun: 'phone' };
  }
  const desktopName = /desktop|tower|imac|mac mini|mac studio|mac pro|workstation|\bpc\b/.test(n);
  const laptopName = /laptop|book|notebook|surface|thinkpad|xps|zenbook/.test(n);
  if (/Macintosh/.test(ua)) return desktopName ? { icon: 'desktop', label: `Mac · ${b}`, noun: 'Mac' } : { icon: 'laptop', label: `Mac · ${b}`, noun: 'Mac' };
  if (/Windows|Linux|X11|CrOS/.test(ua)) {
    const os = /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : 'Linux';
    if (laptopName || /CrOS/.test(ua)) return { icon: 'laptop', label: `${os} · ${b}`, noun: 'laptop' };
    return { icon: 'desktop', label: `${os} · ${b}`, noun: 'computer' };
  }
  return { icon: 'devices', label: b, noun: 'device' };
}

export const NETWORK_LABEL: Record<Network, string> = { lan: 'Local network', tailscale: 'Tailscale', remote: 'Internet' };
export const NETWORK_ICON: Record<Network, IconName> = { lan: 'wifi', tailscale: 'tailscale', remote: 'globe' };

/** "Last active 2m ago" / "Active now" — compact, iOS-style. */
export function lastActive(d: Device, now = Date.now()): string {
  if (d.current) return 'Active now';
  const s = Math.max(0, (now - d.last_seen) / 1000);
  if (s < 90) return 'Active just now';
  if (s < 3600) return `Last active ${Math.round(s / 60)}m ago`;
  if (s < 86400) return `Last active ${Math.round(s / 3600)}h ago`;
  const days = Math.round(s / 86400);
  if (days < 60) return `Last active ${days}d ago`;
  return `Last active ${Math.round(days / 30)} mo ago`;
}

/** Classify an address the same way the agent should (for display when only last_ip is known). */
export function classify(ip: string | null | undefined): Network | null {
  if (!ip) return null;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || /^fd7a:115c:a1e0:/i.test(ip) || /\.ts\.net$/i.test(ip)) return 'tailscale';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fe80:|fc|fd|::1$)/i.test(ip) || /\.local$/i.test(ip) || ip === 'localhost') return 'lan';
  return 'remote';
}

export const network = (d: PairedDevice): Network | null => d.last_network ?? classify(d.last_ip);

/** Public GET /health. `name`/`hostname`/`addr` are proposed additions (backend gap). */
export interface Health {
  ok: boolean;
  app?: string;
  version?: string;
  name?: string;
  hostname?: string;
  /** primary LAN address the agent listens on */
  addr?: string;
}

/** "zephyrus.tail4c21.ts.net:7766" → "https://zephyrus.tail4c21.ts.net:7766"; null when unusable. */
export function normalizeAddress(v: string): string | null {
  const raw = v.trim();
  let s = raw.replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  if (!s || /\s/.test(raw)) return null;
  if (!/^https?:\/\//i.test(s)) s = (/\.ts\.net(:|$)/i.test(s) ? 'https://' : 'http://') + s;
  try {
    const u = new URL(s);
    return u.hostname ? u.origin : null;
  } catch {
    return null;
  }
}
