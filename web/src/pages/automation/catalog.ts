// Action catalog for the automation + shortcut builders: friendly titles, icons, groups and
// argument editors for the actions in the registry (GET /actions). Anything the registry has that
// isn't listed here still works — it gets a generic title/group and editors derived from its spec.

import type { ActionSpec } from '$lib/types/core';
import type { ActionStep } from '$lib/types/extras';
import { icons, type IconName } from '$lib/ui/icons';

export type ArgField =
  | { key: string; label: string; kind: 'percent'; def: number; icon?: IconName }
  | { key: string; label: string; kind: 'choice'; def: string; options: { value: string; label: string }[] }
  | { key: string; label: string; kind: 'text'; def: string; placeholder?: string; optional?: boolean; type?: 'url' | 'text' }
  | { key: string; label: string; kind: 'number'; def: number; unit?: string; min?: number; max?: number; optional?: boolean }
  | { key: string; label: string; kind: 'bool'; def: boolean };

export interface ActionMeta {
  id: string;
  title: string;
  icon: IconName;
  group: GroupId;
  fields?: ArgField[];
  /** Sentence for a configured step: "Set volume to 40%". */
  say?: (a: Record<string, unknown>) => string;
  /** Hide from the picker (engine-internal / needs data we can't pick on a phone). */
  hidden?: boolean;
}

export type GroupId = 'notify' | 'perf' | 'sound' | 'media' | 'miner' | 'power' | 'apps' | 'network' | 'updates' | 'automation' | 'ai' | 'other';

export const GROUPS: { id: GroupId; title: string; icon: IconName; tint: 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral' }[] = [
  { id: 'notify', title: 'Notify', icon: 'bell', tint: 'bad' },
  { id: 'perf', title: 'Performance', icon: 'gauge', tint: 'warn' },
  { id: 'sound', title: 'Sound & Display', icon: 'volume', tint: 'accent' },
  { id: 'media', title: 'Media', icon: 'music', tint: 'bad' },
  { id: 'miner', title: 'Miner', icon: 'miner', tint: 'good' },
  { id: 'power', title: 'Power', icon: 'power', tint: 'neutral' },
  { id: 'apps', title: 'Apps & Web', icon: 'apps', tint: 'cool' },
  { id: 'network', title: 'Network', icon: 'network', tint: 'cool' },
  { id: 'updates', title: 'Updates', icon: 'package', tint: 'accent' },
  { id: 'automation', title: 'Automations', icon: 'automation', tint: 'accent' },
  { id: 'ai', title: 'AI', icon: 'sparkle', tint: 'accent' },
  { id: 'other', title: 'More', icon: 'command', tint: 'neutral' },
];

const pc = (v: unknown) => `${Math.round(Number(v ?? 0) * 100)}%`;
const q = (v: unknown, max = 28) => {
  const s = String(v ?? '').trim();
  return s.length > max ? `“${s.slice(0, max - 1)}…”` : `“${s}”`;
};
const MODES = [
  { value: 'silent', label: 'Silent' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'turbo', label: 'Turbo' },
];
const LEVELS = [
  { value: 'info', label: 'Info' },
  { value: 'success', label: 'Success' },
  { value: 'warning', label: 'Warning' },
];

const LIST: ActionMeta[] = [
  // notify
  {
    id: 'alert.send',
    title: 'Send alert to phone',
    icon: 'bell',
    group: 'notify',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', def: 'Heads up', placeholder: 'Title' },
      { key: 'body', label: 'Message', kind: 'text', def: '', placeholder: 'Optional message', optional: true },
      { key: 'level', label: 'Level', kind: 'choice', def: 'info', options: LEVELS },
    ],
    say: (a) => `Alert ${q(a.title)}`,
  },
  { id: 'desktop.notify', title: 'Show notification on PC', icon: 'laptop', group: 'notify', fields: [{ key: 'title', label: 'Title', kind: 'text', def: 'AlwaysOn' }, { key: 'body', label: 'Message', kind: 'text', def: '', placeholder: 'Message' }], say: (a) => `Notify on PC ${q(a.title)}` },
  { id: 'desktop.speak', title: 'Speak on PC', icon: 'volume', group: 'notify', fields: [{ key: 'text', label: 'Text', kind: 'text', def: '', placeholder: 'What should it say?' }], say: (a) => `Say ${q(a.text)}` },

  // performance
  { id: 'perf.set_mode', title: 'Set performance mode', icon: 'gauge', group: 'perf', fields: [{ key: 'mode', label: 'Mode', kind: 'choice', def: 'silent', options: MODES }], say: (a) => `${cap(String(a.mode ?? 'silent'))} mode` },
  { id: 'perf.set_charge_limit', title: 'Set charge limit', icon: 'battery', group: 'perf', fields: [{ key: 'limit', label: 'Limit', kind: 'number', def: 80, unit: '%', min: 20, max: 100 }], say: (a) => `Charge limit ${a.limit}%` },
  { id: 'perf.set_gpu_mode', title: 'Set GPU mode', icon: 'gpu', group: 'perf', fields: [{ key: 'mode', label: 'Mode', kind: 'choice', def: 'eco', options: [{ value: 'eco', label: 'Eco' }, { value: 'standard', label: 'Standard' }] }], say: (a) => `GPU ${a.mode === 'standard' ? 'Standard' : 'Eco'}` },
  { id: 'perf.reset_fan_curve', title: 'Reset fan curves', icon: 'fan', group: 'perf' },
  { id: 'perf.set_fan_curve', title: 'Set fan curve', icon: 'fan', group: 'perf', hidden: true },
  { id: 'power.keep_awake', title: 'Keep awake', icon: 'sun', group: 'perf', fields: [{ key: 'enabled', label: 'Keep awake', kind: 'bool', def: true }, { key: 'minutes', label: 'For', kind: 'number', def: 60, unit: 'min', min: 1, max: 1440, optional: true }], say: (a) => (a.enabled === false ? 'Stop keeping awake' : a.minutes ? `Keep awake ${a.minutes} min` : 'Keep awake') },

  // sound & display
  { id: 'audio.set_volume', title: 'Set volume', icon: 'volume', group: 'sound', fields: [{ key: 'value', label: 'Volume', kind: 'percent', def: 0.4, icon: 'volume' }], say: (a) => (typeof a.delta === 'number' ? `Volume ${a.delta > 0 ? '+' : ''}${pc(a.delta)}` : `Volume ${pc(a.value)}`) },
  { id: 'audio.mute', title: 'Mute', icon: 'volume-mute', group: 'sound', fields: [{ key: 'muted', label: 'Muted', kind: 'bool', def: true }], say: (a) => (a.muted === false ? 'Unmute' : 'Mute') },
  { id: 'audio.mic_mute', title: 'Mute microphone', icon: 'mic-off', group: 'sound', say: () => 'Mute mic' },
  { id: 'audio.set_device', title: 'Switch audio output', icon: 'headphones', group: 'sound', fields: [{ key: 'name', label: 'Device', kind: 'text', def: '', placeholder: 'e.g. Headphones' }], say: (a) => `Output to ${q(a.name, 18)}` },
  { id: 'display.set_brightness', title: 'Set brightness', icon: 'sun', group: 'sound', fields: [{ key: 'value', label: 'Brightness', kind: 'percent', def: 0.5, icon: 'sun' }], say: (a) => `Brightness ${pc(a.value)}` },

  // media
  { id: 'media.toggle', title: 'Play / pause', icon: 'play', group: 'media' },
  { id: 'media.play', title: 'Play', icon: 'play', group: 'media' },
  { id: 'media.pause', title: 'Pause media', icon: 'pause', group: 'media' },
  { id: 'media.next', title: 'Next track', icon: 'next', group: 'media' },
  { id: 'media.previous', title: 'Previous track', icon: 'previous', group: 'media' },
  { id: 'media.seek', title: 'Seek', icon: 'music', group: 'media', hidden: true },

  // miner
  { id: 'miner.start', title: 'Start mining', icon: 'play', group: 'miner' },
  { id: 'miner.stop', title: 'Stop mining', icon: 'pause', group: 'miner' },
  { id: 'miner.pause', title: 'Pause mining', icon: 'pause', group: 'miner' },
  { id: 'miner.resume', title: 'Resume mining', icon: 'play', group: 'miner' },
  { id: 'miner.set_coins', title: 'Set coins', icon: 'coin', group: 'miner', hidden: true },

  // power
  { id: 'power.lock', title: 'Lock PC', icon: 'lock', group: 'power' },
  { id: 'power.sleep', title: 'Sleep', icon: 'sleep', group: 'power' },
  { id: 'power.display_off', title: 'Turn display off', icon: 'moon', group: 'power' },
  { id: 'power.hibernate', title: 'Hibernate', icon: 'moon', group: 'power' },
  { id: 'power.restart', title: 'Restart', icon: 'restart', group: 'power' },
  { id: 'power.shutdown', title: 'Shut down', icon: 'power', group: 'power' },
  { id: 'power.logout', title: 'Sign out', icon: 'user', group: 'power' },
  { id: 'power.cancel', title: 'Cancel scheduled power action', icon: 'close', group: 'power' },

  // apps & web
  { id: 'apps.launch', title: 'Open app', icon: 'apps', group: 'apps', fields: [{ key: 'name', label: 'App', kind: 'text', def: '', placeholder: 'e.g. Spotify' }], say: (a) => `Open ${a.name || 'app'}` },
  { id: 'desktop.open_url', title: 'Open website', icon: 'link', group: 'apps', fields: [{ key: 'url', label: 'URL', kind: 'text', def: 'https://', placeholder: 'https://', type: 'url' }], say: (a) => `Open ${host(String(a.url ?? ''))}` },
  { id: 'files.open', title: 'Open file or folder', icon: 'folder', group: 'apps', fields: [{ key: 'path', label: 'Path', kind: 'text', def: '', placeholder: 'C:\\Users\\…' }], say: (a) => `Open ${q(String(a.path ?? '').split(/[\\/]/).pop(), 20)}` },
  { id: 'glazewm.focus_workspace', title: 'Focus workspace', icon: 'window', group: 'apps', fields: [{ key: 'name', label: 'Workspace', kind: 'text', def: '1' }], say: (a) => `Workspace ${a.name}` },
  { id: 'clipboard.set', title: 'Copy to PC clipboard', icon: 'clipboard', group: 'apps', fields: [{ key: 'text', label: 'Text', kind: 'text', def: '' }], say: (a) => `Copy ${q(a.text, 18)}` },
  { id: 'input.text', title: 'Type text', icon: 'keyboard', group: 'apps', fields: [{ key: 'text', label: 'Text', kind: 'text', def: '' }], say: (a) => `Type ${q(a.text, 18)}` },
  { id: 'input.key', title: 'Press key', icon: 'keyboard', group: 'apps', fields: [{ key: 'key', label: 'Key', kind: 'text', def: 'space' }], say: (a) => `Press ${a.key}` },
  { id: 'screen.screenshot', title: 'Take screenshot', icon: 'image', group: 'apps' },
  { id: 'camera.snapshot', title: 'Camera snapshot', icon: 'camera', group: 'apps' },
  { id: 'process.kill_by_name', title: 'Quit process', icon: 'close', group: 'apps', fields: [{ key: 'name', label: 'Process', kind: 'text', def: '', placeholder: 'e.g. chrome.exe' }], say: (a) => `Quit ${a.name || 'process'}` },
  { id: 'process.kill', title: 'Kill process by PID', icon: 'close', group: 'apps', hidden: true },
  { id: 'windows.close', title: 'Close window', icon: 'window', group: 'apps', hidden: true },
  { id: 'windows.focus', title: 'Focus window', icon: 'window', group: 'apps', hidden: true },

  // network
  { id: 'vpn.connect', title: 'Connect VPN', icon: 'vpn', group: 'network' },
  { id: 'vpn.disconnect', title: 'Disconnect VPN', icon: 'vpn', group: 'network' },
  { id: 'network.speedtest', title: 'Run speed test', icon: 'speedtest', group: 'network' },
  { id: 'network.ping', title: 'Ping host', icon: 'activity', group: 'network', fields: [{ key: 'host', label: 'Host', kind: 'text', def: '1.1.1.1' }], say: (a) => `Ping ${a.host}` },
  { id: 'network.wol', title: 'Wake device (WoL)', icon: 'power', group: 'network', fields: [{ key: 'mac', label: 'MAC address', kind: 'text', def: '', placeholder: 'AA:BB:CC:DD:EE:FF' }], say: (a) => `Wake ${a.mac || 'device'}` },
  { id: 'bluetooth.refresh', title: 'Refresh Bluetooth', icon: 'bluetooth', group: 'network' },

  // updates
  { id: 'packages.check', title: 'Check for updates', icon: 'refresh', group: 'updates' },
  { id: 'packages.upgrade_all', title: 'Install all updates', icon: 'download', group: 'updates' },
  { id: 'packages.upgrade', title: 'Upgrade packages', icon: 'download', group: 'updates', hidden: true },

  // automation
  { id: 'automation.run', title: 'Run automation', icon: 'automation', group: 'automation', hidden: true },
  { id: 'automation.set_enabled', title: 'Turn automation on/off', icon: 'automation', group: 'automation', hidden: true },
  { id: 'automations.create', title: 'Create automation', icon: 'automation', group: 'automation', hidden: true },
  { id: 'shortcut.run', title: 'Run shortcut', icon: 'shortcut', group: 'automation', hidden: true },

  // ai + refreshes
  { id: 'ai.briefing.refresh', title: 'Refresh AI briefing', icon: 'sparkle', group: 'ai' },
  { id: 'ai.ask', title: 'Ask AI', icon: 'sparkle', group: 'ai', hidden: true },
  { id: 'weather.refresh', title: 'Refresh weather', icon: 'cloud-sun', group: 'other' },
  { id: 'calendar.refresh', title: 'Refresh calendar', icon: 'calendar', group: 'other' },
  { id: 'usage.refresh', title: 'Refresh AI usage', icon: 'chart', group: 'other' },
];

export const CATALOG: Record<string, ActionMeta> = Object.fromEntries(LIST.map((m) => [m.id, m]));

const DOMAIN_GROUP: Record<string, GroupId> = {
  alert: 'notify', desktop: 'notify', perf: 'perf', audio: 'sound', display: 'sound', media: 'media', miner: 'miner',
  power: 'power', apps: 'apps', files: 'apps', input: 'apps', clipboard: 'apps', screen: 'apps', camera: 'apps', windows: 'apps',
  process: 'apps', glazewm: 'apps', network: 'network', vpn: 'network', bluetooth: 'network', packages: 'updates',
  automation: 'automation', automations: 'automation', shortcut: 'automation', ai: 'ai',
};
const DOMAIN_ICON: Partial<Record<GroupId, IconName>> = { notify: 'bell', perf: 'gauge', sound: 'volume', media: 'music', miner: 'miner', power: 'power', apps: 'apps', network: 'network', updates: 'package', automation: 'automation', ai: 'sparkle' };

export function cap(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
function host(u: string) {
  try {
    return new URL(u).host.replace(/^www\./, '') || 'website';
  } catch {
    return u || 'website';
  }
}

/** Editors for an uncatalogued action, inferred from its spec args (`{"mode":"a|b"}`, `"bool"`, `"0..1"`…). */
function fieldsFromSpec(spec: ActionSpec | undefined): ArgField[] {
  if (!spec?.args) return [];
  const out: ArgField[] = [];
  for (const [key, raw] of Object.entries(spec.args)) {
    const d = String(raw ?? '').toLowerCase();
    const label = cap(key.replace(/_/g, ' '));
    const optional = /\?|optional/.test(d);
    if (/^[a-z0-9_-]+(\|[a-z0-9_-]+)+$/.test(d)) out.push({ key, label, kind: 'choice', def: d.split('|')[0], options: d.split('|').map((v) => ({ value: v, label: cap(v) })) });
    else if (/bool/.test(d)) out.push({ key, label, kind: 'bool', def: false });
    else if (/0\s*(\.\.|-)\s*1\b|float/.test(d)) out.push({ key, label, kind: 'percent', def: 0.5 });
    else if (/int|number|\d+\s*-\s*\d+/.test(d)) out.push({ key, label, kind: 'number', def: 0, optional });
    else if (!/any|array|object|\[/.test(d)) out.push({ key, label, kind: 'text', def: '', optional, placeholder: String(raw ?? '') });
  }
  return out;
}

export function metaFor(id: string, specs?: ActionSpec[]): ActionMeta {
  const m = CATALOG[id];
  if (m) return m;
  const spec = specs?.find((s) => s.id === id);
  const group = DOMAIN_GROUP[id.split('.')[0]] ?? 'other';
  return { id, title: spec?.title ?? cap(id.replace(/[._]/g, ' ')), icon: DOMAIN_ICON[group] ?? 'command', group, fields: fieldsFromSpec(spec) };
}

export function defaultArgs(meta: ActionMeta): Record<string, unknown> | undefined {
  if (!meta.fields?.length) return undefined;
  const a: Record<string, unknown> = {};
  for (const f of meta.fields) if (!('optional' in f && f.optional)) a[f.key] = f.def;
  return a;
}

export function stepTitle(step: ActionStep, specs?: ActionSpec[]): string {
  const m = metaFor(step.action, specs);
  try {
    return m.say ? m.say(step.args ?? {}) : m.title;
  } catch {
    return m.title;
  }
}

export function isDangerous(id: string, specs?: ActionSpec[]) {
  const s = specs?.find((x) => x.id === id);
  if (s) return s.dangerous;
  return /^(power\.(shutdown|restart|logout)|process\.kill|packages\.upgrade_all|windows\.close|files\.delete|shell\.run|perf\.set_gpu_mode)/.test(id);
}

/** Pickable actions grouped for the picker, registry-driven (only actions the PC actually has). */
export function pickerGroups(specs: ActionSpec[], opts: { exclude?: string[] } = {}) {
  const ex = new Set(opts.exclude ?? []);
  const by = new Map<GroupId, { meta: ActionMeta; spec: ActionSpec }[]>();
  for (const spec of specs) {
    if (ex.has(spec.id)) continue;
    const meta = metaFor(spec.id, specs);
    if (meta.hidden) continue;
    if (!CATALOG[spec.id] && /\.(list|get)$/.test(spec.id)) continue; // read-only queries aren't useful steps
    const arr = by.get(meta.group) ?? [];
    arr.push({ meta, spec });
    by.set(meta.group, arr);
  }
  const order = (id: string) => {
    const i = LIST.findIndex((m) => m.id === id);
    return i < 0 ? 999 : i;
  };
  return GROUPS.filter((g) => by.has(g.id)).map((g) => ({ ...g, items: by.get(g.id)!.sort((a, b) => order(a.meta.id) - order(b.meta.id) || a.meta.title.localeCompare(b.meta.title)) }));
}

// ---------------------------------------------------------------- shortcut tiles: icons + palette

/** Restrained, equal-weight palette (hex is what's stored on the server). Every swatch keeps white text
 *  (and the 13px meta line) at ≥ 4.9:1; amber is too light for white, so it carries dark ink instead. */
export const PALETTE = [
  { key: 'blue', name: 'Blue', hex: '#1c66d9', h: 255, c: 0.17, l: 0.52, ink: false },
  { key: 'teal', name: 'Teal', hex: '#0a7a85', h: 200, c: 0.1, l: 0.52, ink: false },
  { key: 'green', name: 'Green', hex: '#1a7f45', h: 152, c: 0.13, l: 0.52, ink: false },
  { key: 'amber', name: 'Amber', hex: '#d99413', h: 72, c: 0.15, l: 0.7, ink: true },
  { key: 'orange', name: 'Orange', hex: '#bf4c10', h: 45, c: 0.16, l: 0.55, ink: false },
  { key: 'red', name: 'Red', hex: '#c9343f', h: 22, c: 0.17, l: 0.54, ink: false },
  { key: 'pink', name: 'Pink', hex: '#c2366f', h: 357, c: 0.16, l: 0.54, ink: false },
  { key: 'graphite', name: 'Graphite', hex: '#5e6573', h: 260, c: 0.02, l: 0.5, ink: false },
] as const;
export type Swatch = (typeof PALETTE)[number];

/** Snap any stored CSS colour to the nearest palette swatch (keeps the grid harmonious). */
export function swatchFor(color: string | null | undefined): Swatch {
  const hit = PALETTE.find((p) => p.hex === color?.toLowerCase() || p.key === color);
  if (hit) return hit;
  const m = /^#?([0-9a-f]{6})$/i.exec(color ?? '');
  if (!m) return PALETTE[0];
  const n = parseInt(m[1], 16);
  const r = (n >> 16) / 255,
    g = ((n >> 8) & 255) / 255,
    b = (n & 255) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    d = max - min;
  if (d < 0.12) return PALETTE[7];
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  // HSL hue → nearest swatch by an sRGB-ish hue table (indigo/violet fold into blue, magenta into pink)
  const table: [number, string][] = [[0, 'red'], [20, 'orange'], [42, 'amber'], [62, 'amber'], [90, 'green'], [150, 'green'], [175, 'teal'], [195, 'teal'], [215, 'blue'], [265, 'blue'], [290, 'pink'], [335, 'pink'], [352, 'red'], [360, 'red']];
  let best = table[0];
  for (const t of table) if (Math.abs(t[0] - h) < Math.abs(best[0] - h)) best = t;
  return PALETTE.find((p) => p.key === best[1])!;
}

/** Human labels for the tile glyphs (VoiceOver + the icon search). Order = the editor's grid order. */
export const ICON_LABELS = {
  film: 'Film', gamepad: 'Game controller', briefcase: 'Briefcase', coffee: 'Coffee', bed: 'Bed', sunset: 'Sunset',
  sunrise: 'Sunrise', door: 'Door', focus: 'Focus', headphones: 'Headphones', music: 'Music', moon: 'Moon',
  sun: 'Sun', bolt: 'Lightning bolt', lock: 'Lock', pickaxe: 'Pickaxe', gauge: 'Gauge', snowflake: 'Snowflake',
  play: 'Play', pause: 'Pause', volume: 'Speaker', 'volume-mute': 'Speaker muted', mic: 'Microphone', 'mic-off': 'Microphone off',
  video: 'Video camera', camera: 'Camera', screen: 'Monitor', 'display-off': 'Display off', laptop: 'Laptop', keyboard: 'Keyboard',
  fan: 'Fan', thermometer: 'Thermometer', cpu: 'Processor', gpu: 'Graphics card', 'battery-charging': 'Battery charging', power: 'Power',
  sleep: 'Sleep', home: 'House', bell: 'Bell', 'bell-ring': 'Ringing bell', clock: 'Clock', calendar: 'Calendar',
  link: 'Link', globe: 'Globe', apps: 'Apps', window: 'Window', terminal: 'Terminal', wifi: 'Wi-Fi',
  vpn: 'VPN', shield: 'Shield', key: 'Key', download: 'Download', coin: 'Coin', miner: 'Mining',
  star: 'Star', sparkle: 'Sparkle', leaf: 'Leaf', 'cloud-sun': 'Weather', umbrella: 'Umbrella', location: 'Location',
  phone: 'Phone', waveform: 'Waveform', chart: 'Chart', automation: 'Loop',
} as const satisfies Partial<Record<IconName, string>>;

export const TILE_ICONS = Object.keys(ICON_LABELS) as IconName[];

/** Human label for a tile icon ("Microphone off"), never the raw glyph id. */
export function iconLabel(name: IconName): string {
  return (ICON_LABELS as Partial<Record<IconName, string>>)[name] ?? cap(name.replace(/-/g, ' '));
}

const LUCIDE: Record<string, IconName> = {
  clapperboard: 'film', popcorn: 'film', tv: 'film', 'tv-2': 'film', projector: 'film', monitor: 'screen',
  'door-open': 'door', 'door-closed': 'door', 'log-out': 'door', 'gamepad-2': 'gamepad', joystick: 'gamepad', 'coffee-mug': 'coffee', cup: 'coffee',
  'bed-double': 'bed', 'bed-single': 'bed', 'sun-dim': 'sun', 'sun-medium': 'sun', 'moon-star': 'moon', zap: 'bolt', rocket: 'bolt', plug: 'bolt',
  target: 'focus', crosshair: 'focus', speaker: 'volume', 'volume-2': 'volume', 'volume-1': 'volume', 'volume-x': 'volume-mute', headset: 'headphones',
  house: 'home', timer: 'clock', 'alarm-clock': 'clock', 'external-link': 'link', 'layout-grid': 'apps', 'shield-check': 'shield', heart: 'star',
  sparkles: 'sparkle', 'battery-low': 'battery-charging', 'power-off': 'power', 'square-terminal': 'terminal', 'app-window': 'window',
  'map-pin': 'location', 'cloud-sun': 'cloud-sun', thermometer: 'thermometer', 'graduation-cap': 'briefcase', 'mic-2': 'mic', webcam: 'video',
  'monitor-off': 'display-off', coins: 'coin', bitcoin: 'coin', 'trees': 'leaf', 'flame': 'thermometer', 'bell-ring': 'bell-ring', 'audio-lines': 'waveform',
};

/** Shortcut icons are Lucide names on the server; map to our hand-drawn set with a safe fallback. */
export function tileIcon(name: string | null | undefined): IconName {
  if (!name) return 'shortcut';
  if (name in icons) return name as IconName;
  return LUCIDE[name] ?? 'shortcut';
}
