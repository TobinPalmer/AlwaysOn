// Timeline model: sources → label/icon/page, filter buckets, device attribution, normalisation and
// the single stats function every number on the page comes from.

import type { IconName } from '$lib/ui/icons';
import type { TimelineEntry } from '$lib/types/core';
import { normLevel, needsAttention, type Severity } from '$lib/core/timeline';

export type Tint = 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
export interface Src {
  label: string;
  icon: IconName;
  tint: Tint;
  /** page the event came from */
  to?: string;
  open?: string;
}

export const SRC: Record<string, Src> = {
  camera: { label: 'Camera', icon: 'camera', tint: 'neutral', to: 'camera', open: 'Open Camera' },
  mic: { label: 'Microphone', icon: 'mic', tint: 'warn', to: 'talkback', open: 'Open Talk & Listen' },
  screen: { label: 'Screen', icon: 'screen', tint: 'accent', to: 'screen', open: 'Open Screen' },
  auth: { label: 'Devices', icon: 'devices', tint: 'neutral', to: 'settings/devices', open: 'Manage devices' },
  vpn: { label: 'VPN', icon: 'vpn', tint: 'good', to: 'vpn', open: 'Open VPN' },
  miner: { label: 'Miner', icon: 'coin', tint: 'warn', to: 'miner', open: 'Open Miner' },
  packages: { label: 'Updates', icon: 'package', tint: 'good', to: 'packages', open: 'Open Updates' },
  agent: { label: 'Agent', icon: 'server', tint: 'neutral', to: 'settings/agent', open: 'About your PC' },
  network: { label: 'Network', icon: 'network', tint: 'cool', to: 'network', open: 'Open Network' },
  processes: { label: 'Apps', icon: 'apps', tint: 'accent', to: 'processes', open: 'Open Processes' },
  perf: { label: 'Performance', icon: 'gauge', tint: 'warn', to: 'performance', open: 'Open Performance' },
  power: { label: 'Power', icon: 'power', tint: 'neutral', to: 'power', open: 'Open Power' },
  battery: { label: 'Battery', icon: 'battery', tint: 'good', to: 'battery', open: 'Open Battery' },
  files: { label: 'Files', icon: 'folder', tint: 'cool', to: 'files', open: 'Open Files' },
  ai: { label: 'Assistant', icon: 'sparkle', tint: 'accent', to: 'assistant', open: 'Open Assistant' },
  usage: { label: 'AI usage', icon: 'chart', tint: 'neutral', to: 'usage', open: 'Open AI Usage' },
  automations: { label: 'Automations', icon: 'automation', tint: 'accent', to: 'automations', open: 'Open Automations' },
  shortcuts: { label: 'Shortcuts', icon: 'shortcut', tint: 'warn', to: 'shortcuts', open: 'Open Shortcuts' },
  bluetooth: { label: 'Bluetooth', icon: 'bluetooth', tint: 'cool', to: 'airpods', open: 'Open AirPods' },
  reliability: { label: 'Reliability', icon: 'activity', tint: 'bad', to: 'system', open: 'Open System' },
  storage: { label: 'Storage', icon: 'disk', tint: 'cool', to: 'files', open: 'Open Files' },
};

export const src = (s: string): Src => SRC[s] ?? { label: s ? s[0].toUpperCase() + s.slice(1) : 'Event', icon: 'info', tint: 'neutral' };

/** Filter buckets: a handful of plain-language groups instead of one per module. */
export const CATS: { id: string; label: string; sources: string[]; icon: IconName }[] = [
  { id: 'privacy', label: 'Privacy', sources: ['camera', 'mic', 'screen'], icon: 'eye' },
  { id: 'access', label: 'Sign-ins', sources: ['auth', 'vpn'], icon: 'devices' },
  { id: 'reliability', label: 'Crashes', sources: ['reliability'], icon: 'activity' },
  { id: 'miner', label: 'Miner', sources: ['miner'], icon: 'coin' },
  { id: 'updates', label: 'Updates', sources: ['packages', 'agent'], icon: 'package' },
  { id: 'power', label: 'Power & battery', sources: ['power', 'perf', 'battery'], icon: 'battery' },
  { id: 'network', label: 'Network', sources: ['network', 'bluetooth'], icon: 'network' },
  { id: 'apps', label: 'Apps & files', sources: ['processes', 'files', 'storage', 'automations', 'shortcuts'], icon: 'apps' },
  { id: 'ai', label: 'Assistant', sources: ['ai', 'usage'], icon: 'sparkle' },
];
export const catOf = (s: string) => CATS.find((c) => c.sources.includes(s))?.id ?? null;
export const PRIVACY = CATS[0].sources;

// ------------------------------------------------------------------ devices

export type DeviceKind = 'phone' | 'tablet' | 'laptop' | 'desktop' | 'unknown';
export interface Device {
  name: string;
  kind: DeviceKind;
  /** how the event relates to it: "from iPhone", "to iPad" */
  dir: 'from' | 'to' | 'on';
}
const DEV_RE = /(iPhone|iPad|MacBook(?: Air| Pro)?|iMac|Mac mini|Pixel(?: \w+)?|Galaxy(?: \w+)?|Android(?: phone| tablet)?|Apple Watch|Surface(?: \w+)?|Windows PC|\d{1,3}(?:\.\d{1,3}){3})/;
export function deviceKind(name: string): DeviceKind {
  if (/^\d/.test(name)) return 'unknown';
  if (/iPad|tablet/i.test(name)) return 'tablet';
  if (/iPhone|Pixel|Galaxy|Android|phone|Watch/i.test(name)) return 'phone';
  if (/MacBook|Surface|laptop/i.test(name)) return 'laptop';
  return 'desktop';
}
export const deviceIcon = (k: DeviceKind): IconName => (k === 'unknown' ? 'shield' : k);

function findDevice(e: TimelineEntry & { device?: string | null }): Device | null {
  const text = `${e.title} · ${e.detail ?? ''}`;
  const dv = (e.data as Record<string, unknown> | undefined)?.device;
  const named = e.device ?? (typeof dv === 'string' ? dv : null);
  const m = text.match(new RegExp(`\\b(from|to|on)\\s+${named ? named.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : DEV_RE.source}`, 'i'));
  if (named) return { name: named, kind: deviceKind(named), dir: (m?.[1]?.toLowerCase() as Device['dir']) ?? (e.source === 'screen' || e.source === 'mic' ? 'to' : 'from') };
  if (m) return { name: m[2], kind: deviceKind(m[2]), dir: m[1].toLowerCase() as Device['dir'] };
  // "iPhone connected", "MacBook Air paired"
  const lead = e.source === 'auth' ? e.title.match(new RegExp(`^${DEV_RE.source}\\b`)) : null;
  return lead ? { name: lead[1], kind: deviceKind(lead[1]), dir: 'from' } : null;
}

/** Drop "from iPhone" / "· from iPhone" once the device is shown as a chip. */
function stripDevice(s: string | undefined, d: Device | null): string | undefined {
  if (!s || !d) return s;
  const esc = d.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = s
    .replace(new RegExp(`\\s*(?:·\\s*)?\\b(?:from|to|on)\\s+${esc}\\b`, 'i'), '')
    .replace(/^\s*·\s*|\s*·\s*$/g, '')
    .trim();
  return out || undefined;
}

// ------------------------------------------------------------------ entries

export interface Ev {
  id: string;
  ts: number;
  source: string;
  level: Severity;
  title: string;
  detail?: string;
  /** full text before device stripping (copy / AI) */
  rawTitle: string;
  rawDetail?: string;
  device: Device | null;
  icon: IconName;
  tint: Tint;
  /** server-side acknowledgement (gap: `acked`) */
  acked: boolean;
  data?: Record<string, unknown>;
  fresh?: boolean;
}

type In = TimelineEntry & { device?: string | null; acked?: boolean; body?: string };

/** Some agents file battery care under perf/power; the page shows it as Battery. */
function refineSource(e: In): string {
  if ((e.source === 'perf' || e.source === 'power') && /charge limit|battery|charging/i.test(`${e.title} ${e.detail ?? ''}`) && !/charger connected/i.test(e.title)) return 'battery';
  if (e.source === 'system' && /blue screen|crash|stopped responding|unexpected shutdown/i.test(e.title)) return 'reliability';
  if ((e.source === 'system' || e.source === 'files') && /\b(disk|drive|storage)\b.*\b(full|low|space)\b|\blow (disk|storage)\b/i.test(e.title)) return 'storage';
  return e.source ?? '';
}

/** "New device on your network: Galaxy S23" — the network agent's arrival notice (any level). */
export const isNewDevice = (e: { source: string; rawTitle?: string; title?: string }) =>
  e.source === 'network' && /^new (device|client)\b/i.test(e.rawTitle ?? e.title ?? '');

/** IP / MAC / vendor / name of the device an event is about (data first, then the text). */
export function netIdentity(e: Pick<Ev, 'rawTitle' | 'rawDetail' | 'data' | 'device'>) {
  const d = e.data ?? {};
  const text = `${e.rawTitle} · ${e.rawDetail ?? ''}`;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const ip = str(d.ip) ?? text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)?.[0] ?? (e.device && /^\d/.test(e.device.name) ? e.device.name : null);
  const mac = str(d.mac) ?? text.match(/\b[0-9A-F]{2}(?:[:-][0-9A-F]{2}){5}\b/i)?.[0]?.toUpperCase().replace(/-/g, ':') ?? null;
  const name = str(d.name) ?? str(d.hostname) ?? e.rawTitle.match(/:\s*(.+?)\s*(?:\(|$)/)?.[1] ?? ip ?? 'this device';
  const vendor = str(d.vendor) ?? null;
  return { ip, mac, name, vendor };
}

export function norm(r: In, fresh = false): Ev {
  const source = refineSource(r);
  // an unknown device joining the LAN is a security notice even when the agent logs it as info
  const newDev = isNewDevice({ source, title: r.title });
  const level = newDev && normLevel(r.level) !== 'error' ? 'warning' : normLevel(r.level);
  const device = findDevice({ ...r, source });
  const s = src(source);
  let icon = s.icon;
  let tint: Tint = s.tint;
  if (source === 'auth') icon = device ? deviceIcon(device.kind) : 'devices';
  if (source === 'auth' && level === 'error') icon = 'shield';
  if (source === 'battery' && /charger|plugged/i.test(r.title)) icon = 'battery-charging';
  if (newDev) icon = 'shield';
  if (source === 'miner' && level === 'error') icon = 'warning';
  if (level === 'warning') tint = 'warn';
  if (level === 'error') tint = 'bad';
  const detail = r.detail ?? r.body ?? undefined;
  return {
    id: String(r.id ?? `${r.ts}-${r.title}`),
    // a PC clock ahead of the phone's must not put events in the future ("in 2 min", a "tomorrow" group)
    ts: Math.min(Number(r.ts) || Date.now(), Date.now()),
    source,
    level,
    title: stripDevice(r.title, device) ?? r.title ?? '',
    detail: stripDevice(detail, device),
    rawTitle: r.title ?? '',
    rawDetail: detail,
    device,
    icon,
    tint,
    acked: !!r.acked,
    data: (r.data as Record<string, unknown> | undefined) ?? undefined,
    fresh,
  };
}

export const isAttention = (e: Ev) => needsAttention(e.level);

/** "Miner paused by thermal guard" / "11 updates available" → a stable kind key (digits folded). */
export const kindKey = (e: Pick<Ev, 'rawTitle'>) => e.rawTitle.replace(/\d+([.,:]\d+)*/g, '#').trim();

export interface Stats {
  /** window label for UI chrome ("Last 24 h") */
  window: string;
  /** the same window as a mid-sentence phrase for prose and AI prompts ("the last 24 hours") */
  windowProse: string;
  events: number;
  attention: number;
  privacy: number;
  /** sign-ins: pairing, connections, VPN */
  access: number;
  attentionIds: string[];
}

/** The one place counts come from: visible (unmuted) events in the window; attention = not yet reviewed. */
export function stats(day: Ev[], reviewed: (e: Ev) => boolean): Stats {
  const att = day.filter((e) => isAttention(e) && !reviewed(e));
  return {
    window: 'Last 24 h',
    windowProse: 'the last 24 hours',
    events: day.length,
    attention: att.length,
    privacy: day.filter((e) => PRIVACY.includes(e.source)).length,
    access: day.filter((e) => catOf(e.source) === 'access').length,
    attentionIds: att.map((e) => e.id),
  };
}

/** Seconds of a privacy session: `data.duration_s` (gap) else parsed from "1 min 40 s" / "12 min". */
export function durationOf(e: Ev): number | null {
  const d = Number(e.data?.duration_s);
  if (Number.isFinite(d) && d > 0) return d;
  const t = `${e.rawDetail ?? ''} ${e.rawTitle}`;
  const h = t.match(/(\d+)\s*h\b/);
  const m = t.match(/(\d+)\s*min/);
  const s = t.match(/(\d+)\s*s\b/);
  if (!h && !m && !s) return null;
  return (h ? +h[1] * 3600 : 0) + (m ? +m[1] * 60 : 0) + (s ? +s[1] : 0);
}

export const pl = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
export const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Small JSON for AI prompts. */
export const compact = (e: Ev) => ({
  id: e.id,
  when: new Date(e.ts).toISOString(),
  ts: e.ts,
  source: e.source,
  level: e.level,
  title: e.rawTitle,
  ...(e.rawDetail ? { detail: e.rawDetail } : {}),
  ...(e.device ? { device: e.device.name } : {}),
  ...(e.data ? { data: e.data } : {}),
});
