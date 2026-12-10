// Capability catalogue for Your PC (settings/agent): turns the agent's flat `caps` map into a grouped,
// de-duplicated list of features, each linking to its page. Sub-capabilities (fan curves, GPU MUX,
// HDR…) fold into the feature they belong to and show as its subtitle, with proper display names.
import { ROUTES } from '$lib/router/routes';
import type { IconName } from '$lib/ui/icons';

export type CapGroup = 'Monitoring' | 'Control' | 'Media' | 'AI & Automation' | 'Everyday';
export const CAP_GROUPS: CapGroup[] = ['Monitoring', 'Control', 'Media', 'AI & Automation', 'Everyday'];

type Tint = 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';

export interface Feature {
  /** the capability that turns this feature on */
  cap: string;
  label: string;
  icon: IconName;
  tint: Tint;
  group: CapGroup;
  to?: string;
  /** display names of the enabled sub-capabilities */
  extras: string[];
  /** what the enabled sub-capabilities let you do, as one phrase ("GPU temperature, clocks and power") */
  benefit?: string;
}

/** Sub-capability → what it lets you do, phrased for the feature's subtitle. */
const BENEFIT: Record<string, string> = {
  gpu: 'GPU temperature, clocks and power',
  fans: 'fan speeds',
  fan_curves: 'custom fan curves',
  gpu_mode: 'GPU switching',
  gpu_mux: 'MUX switch',
  charge_limit: 'a charge limit to protect the battery',
  speedtest: 'speed tests',
  traceroute: 'traceroute',
  dns: 'DNS lookups',
  ip: 'your public IP',
  wol: 'wake from sleep',
  power_plans: 'power plans',
  power_wake: 'wake timers',
  apps: 'launching apps',
  glazewm: 'GlazeWM workspaces',
  screen_stream: 'live view',
  webrtc: 'low-latency streaming',
  audio: 'volume, outputs and app mixing',
  talkback: 'talking back',
  mic_captions: 'live captions',
  mic_alerts: 'sound alerts',
  bluetooth: 'Bluetooth devices',
  bluetooth_connect: 'connecting them',
  clipboard_history: 'history',
  tts: 'reading text aloud',
  tts_stop: 'stopping speech',
  notify_history: 'history',
  notify_schedule: 'scheduling',
  notify_actions: 'action buttons',
  notify_receipts: 'read receipts',
  notify_repeat: 'repeats',
  notify_reply_input: 'replies',
  killswitch: 'a kill switch',
  brightness: 'brightness',
  hdr: 'HDR',
  display_modes: 'resolution',
  night_light: 'Night Light',
  lid_lighting: 'lid lighting',
};

/** ["a", "b", "c"] → "A, b and c" */
function sentence(parts: string[]): string | undefined {
  if (!parts.length) return undefined;
  const s = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Display names: acronyms stay upper-case, the rest is sentence case. */
export const CAP_NAME: Record<string, string> = {
  ai: 'Assistant',
  gpu: 'GPU',
  fans: 'Fans',
  fan_curves: 'Fan curves',
  gpu_mode: 'GPU mode',
  gpu_mux: 'GPU MUX',
  hdr: 'HDR',
  dnd: 'DND',
  tts: 'Speech',
  tts_stop: 'Stop speech',
  screen_stream: 'Live video',
  webrtc: 'WebRTC',
  charge_limit: 'Charge limit',
  speedtest: 'Speed test',
  traceroute: 'Traceroute',
  dns: 'DNS',
  ip: 'Public IP',
  wol: 'Wake-on-LAN',
  power_plans: 'Power plans',
  power_wake: 'Wake timers',
  glazewm: 'GlazeWM',
  apps: 'Launch apps',
  clipboard_history: 'History',
  notify_history: 'History',
  notify_schedule: 'Scheduled',
  notify_actions: 'Actions',
  notify_receipts: 'Read receipts',
  notify_repeat: 'Repeat',
  notify_reply_input: 'Replies',
  mic_captions: 'Live captions',
  mic_alerts: 'Sound alerts',
  talkback: 'Talk back',
  bluetooth: 'Bluetooth',
  bluetooth_connect: 'Connect',
  audio: 'Volume',
  brightness: 'Brightness',
  display_modes: 'Resolution',
  night_light: 'Night Light',
  lighting: 'Keyboard',
  lid_lighting: 'Lid',
  killswitch: 'Kill switch',
  usage: 'AI Usage',
  vpn: 'VPN',
  airpods: 'AirPods',
  shell: 'Terminal',
};

/** sub-capability → the capability of the feature it belongs to */
const PARENT: Record<string, string> = {
  gpu: 'system',
  fans: 'perf',
  fan_curves: 'perf',
  gpu_mode: 'perf',
  gpu_mux: 'perf',
  charge_limit: 'battery',
  speedtest: 'network',
  traceroute: 'network',
  dns: 'network',
  ip: 'network',
  wol: 'power',
  power_plans: 'power',
  power_wake: 'power',
  apps: 'windows',
  glazewm: 'windows',
  screen_stream: 'screen',
  webrtc: 'screen',
  audio: 'media',
  talkback: 'mic',
  mic_captions: 'mic',
  mic_alerts: 'mic',
  bluetooth: 'airpods',
  bluetooth_connect: 'airpods',
  clipboard_history: 'clipboard',
  tts: 'notify',
  tts_stop: 'notify',
  notify_history: 'notify',
  notify_schedule: 'notify',
  notify_actions: 'notify',
  notify_receipts: 'notify',
  notify_repeat: 'notify',
  notify_reply_input: 'notify',
  killswitch: 'vpn',
  brightness: 'display',
  hdr: 'display',
  display_modes: 'display',
  night_light: 'display',
  lid_lighting: 'lighting',
};

/** features that live on the Control tab rather than their own page */
const VIRTUAL: Omit<Feature, 'extras'>[] = [
  { cap: 'display', label: 'Display', icon: 'sun', tint: 'warn', group: 'Control', to: 'control' },
  { cap: 'dnd', label: 'Focus', icon: 'focus', tint: 'accent', group: 'Control', to: 'control' },
  { cap: 'lighting', label: 'Lighting', icon: 'keyboard', tint: 'neutral', group: 'Control', to: 'performance' },
];

const ROUTE_GROUP: Record<string, CapGroup> = { monitor: 'Monitoring', control: 'Control', media: 'Media', automation: 'AI & Automation', life: 'Everyday' };

function catalogue(): Omit<Feature, 'extras'>[] {
  const out: Omit<Feature, 'extras'>[] = [];
  const seen = new Set<string>();
  for (const r of ROUTES) {
    if (!r.cap || seen.has(r.cap) || r.path.includes('/')) continue;
    const group: CapGroup | undefined = r.cap === 'ai' ? 'AI & Automation' : r.cap === 'miner' ? 'Control' : r.group ? ROUTE_GROUP[r.group] : undefined;
    if (!group) continue;
    seen.add(r.cap);
    out.push({ cap: r.cap, label: r.title, icon: r.icon, tint: r.tint ?? (r.cap === 'ai' ? 'accent' : 'neutral'), group, to: r.path });
  }
  for (const v of VIRTUAL) if (!seen.has(v.cap)) out.push(v);
  return out;
}

export const capName = (k: string) => CAP_NAME[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ');

/**
 * Grouped features for the enabled caps. A virtual parent (Display, Lighting) shows up when any of its
 * sub-capabilities is on. Caps nobody claims land in `other` with their display names.
 */
export function features(caps: Record<string, boolean>): { groups: { group: CapGroup; items: Feature[] }[]; missing: Feature[]; other: string[]; count: number } {
  const on = new Set(Object.entries(caps).filter(([, v]) => v).map(([k]) => k));
  const cat = catalogue();
  const byCap = new Map(cat.map((f) => [f.cap, { ...f, extras: [] as string[], benefits: [] as string[] }]));
  const enabled = new Set<string>();
  const claimed = new Set<string>();
  for (const k of on) {
    if (byCap.has(k)) {
      enabled.add(k);
      claimed.add(k);
    }
  }
  for (const k of on) {
    const p = PARENT[k];
    if (!p) continue;
    const f = byCap.get(p);
    if (!f) continue;
    claimed.add(k);
    // virtual parents exist because of their children; real parents need their own cap
    if (VIRTUAL.some((v) => v.cap === p)) enabled.add(p);
    if (!enabled.has(p)) continue;
    const name = capName(k);
    if (name.toLowerCase() !== f.label.toLowerCase() && !f.extras.includes(name)) f.extras.push(name);
    const b = BENEFIT[k];
    if (b && b.toLowerCase() !== f.label.toLowerCase() && !f.benefits.includes(b)) f.benefits.push(b);
  }
  // a virtual parent's own cap (dnd, lighting) counts as claimed too
  const groups = CAP_GROUPS.map((group) => ({ group, items: cat
      .filter((f) => f.group === group && enabled.has(f.cap))
      .map((f) => {
        const { benefits, ...rest } = byCap.get(f.cap)!;
        return { ...rest, benefit: sentence(benefits) } as Feature;
      }) })).filter((g) => g.items.length);
  const missing = cat.filter((f) => !enabled.has(f.cap) && !VIRTUAL.some((v) => v.cap === f.cap)).map((f) => ({ ...f, extras: [] }));
  const other = [...on].filter((k) => !claimed.has(k)).map(capName).sort();
  return { groups, missing, other, count: groups.reduce((n, g) => n + g.items.length, 0) };
}

/** "AMD Ryzen AI 9 HX 370 w/ Radeon 890M" → "Ryzen AI 9 HX 370"; "NVIDIA GeForce RTX 5080 Laptop GPU" → "RTX 5080". */
export function shortCpu(name: string | null | undefined): string | null {
  if (!name) return null;
  return name
    .replace(/\(R\)|\(TM\)|®|™/gi, '')
    .replace(/^(AMD|Intel)\s+/i, '')
    .replace(/\s+w\/.*$/i, '')
    .replace(/\s+with\s+.*$/i, '')
    .replace(/\s+\d+-Core Processor$/i, '')
    .replace(/\s+Processor$/i, '')
    .replace(/\s+CPU\s+@.*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
export function shortGpu(name: string | null | undefined): string | null {
  if (!name) return null;
  return name
    .replace(/\(R\)|\(TM\)|®|™/gi, '')
    .replace(/^(NVIDIA\s+)?(GeForce\s+)?/i, '')
    .replace(/^AMD\s+/i, '')
    .replace(/\s+Laptop GPU$/i, '')
    .replace(/\s+Graphics$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
