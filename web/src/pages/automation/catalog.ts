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
  | { key: string; label: string; kind: 'bool'; def: boolean }
  /** another shortcut, by id (Run Shortcut); ArgInput lists them by name */
  | { key: string; label: string; kind: 'shortcut'; def: string };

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
  { id: 'insomnia.demo', title: 'Create local demo account', icon: 'automation', group: 'automation' },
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
  { id: 'power.keep_awake', title: 'Keep awake', icon: 'coffee', group: 'perf', fields: [{ key: 'enabled', label: 'Keep awake', kind: 'bool', def: true }, { key: 'minutes', label: 'For', kind: 'number', def: 60, unit: 'min', min: 1, max: 1440, optional: true }], say: (a) => (a.enabled === false ? 'Stop keeping awake' : a.minutes ? `Keep awake ${a.minutes} min` : 'Keep awake') },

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
  // hidden from the picker by default; the shortcut editor opts in (`include`) so routines can reuse each other
  {
    id: 'shortcut.run',
    title: 'Run shortcut',
    icon: 'shortcut',
    group: 'automation',
    hidden: true,
    fields: [{ key: 'id', label: 'Shortcut', kind: 'shortcut', def: '' }],
    say: (a) => {
      const n = SHORTCUT_NAMES.get(String(a.id ?? ''));
      return n ? `Run ${q(n, 26)}` : 'Run shortcut';
    },
  },

  // ai + refreshes
  { id: 'ai.briefing.refresh', title: 'Refresh AI briefing', icon: 'sparkle', group: 'ai' },
  { id: 'ai.ask', title: 'Ask AI', icon: 'sparkle', group: 'ai', hidden: true },
  { id: 'weather.refresh', title: 'Refresh weather', icon: 'cloud-sun', group: 'other' },
  { id: 'calendar.refresh', title: 'Refresh calendar', icon: 'calendar', group: 'other' },
  { id: 'usage.refresh', title: 'Refresh AI usage', icon: 'chart', group: 'other' },
];

export const CATALOG: Record<string, ActionMeta> = Object.fromEntries(LIST.map((m) => [m.id, m]));

/** Shortcut names by id, so "Run “Leaving”" reads right in every step label (EditorRun, confirm sheets, history).
 *  Filled by whoever has the shortcut list (StepList / the shortcut editor). */
const SHORTCUT_NAMES = new Map<string, string>();
export function rememberShortcutNames(list: { id: string; name: string }[] | null | undefined) {
  for (const s of list ?? []) SHORTCUT_NAMES.set(s.id, s.name);
}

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
export function pickerGroups(specs: ActionSpec[], opts: { exclude?: string[]; include?: string[] } = {}) {
  const ex = new Set(opts.exclude ?? []);
  const inc = new Set(opts.include ?? []);
  const by = new Map<GroupId, { meta: ActionMeta; spec: ActionSpec }[]>();
  for (const spec of specs) {
    if (ex.has(spec.id)) continue;
    const meta = metaFor(spec.id, specs);
    if (meta.hidden && !inc.has(spec.id)) continue;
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

/** Human labels for the tile glyphs (VoiceOver + the icon search). Grid order lives in TILE_ICON_GROUPS. */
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
  desktop: 'Desktop PC', dollar: 'Dollar', 'trending-up': 'Trending up', activity: 'Activity', bluetooth: 'Bluetooth',
  droplet: 'Water drop', wind: 'Wind', user: 'Person', wand: 'Magic wand', eye: 'Eye', image: 'Picture',
} as const satisfies Partial<Record<IconName, string>>;

export interface IconGroup {
  id: string;
  title: string;
  icons: IconName[];
}

/** The tile icon catalogue, grouped for the picker sheet. Every glyph appears once: identical or near-identical
 *  drawings are left out (miner = pickaxe, sleep ≈ moon, bell-ring ≈ bell), and `dedupeGlyphs` drops any
 *  icon whose SVG matches an earlier one, so a future alias in icons.ts can't sneak a duplicate in. */
const RAW_ICON_GROUPS: IconGroup[] = [
  { id: 'media', title: 'Media', icons: ['film', 'gamepad', 'music', 'headphones', 'play', 'pause', 'volume', 'volume-mute', 'mic', 'mic-off', 'video', 'waveform'] },
  { id: 'places', title: 'Home & Time', icons: ['home', 'door', 'briefcase', 'coffee', 'bed', 'sunrise', 'sunset', 'sun', 'moon', 'clock', 'calendar', 'location'] },
  { id: 'system', title: 'System', icons: ['screen', 'display-off', 'laptop', 'desktop', 'keyboard', 'cpu', 'gpu', 'fan', 'thermometer', 'gauge', 'terminal', 'window'] },
  { id: 'power', title: 'Power', icons: ['bolt', 'power', 'battery-charging', 'lock', 'key', 'shield'] },
  { id: 'mining', title: 'Mining', icons: ['pickaxe', 'coin', 'dollar', 'chart', 'trending-up', 'activity'] },
  { id: 'network', title: 'Network', icons: ['wifi', 'vpn', 'globe', 'link', 'download', 'bluetooth'] },
  { id: 'weather', title: 'Weather & Nature', icons: ['cloud-sun', 'umbrella', 'snowflake', 'leaf', 'droplet', 'wind'] },
  { id: 'more', title: 'More', icons: ['star', 'sparkle', 'focus', 'bell', 'apps', 'camera', 'phone', 'automation', 'user', 'wand', 'eye', 'image'] },
];

function dedupeGlyphs(groups: IconGroup[]): IconGroup[] {
  const seen = new Set<string>();
  return groups.map((g) => ({
    ...g,
    icons: g.icons.filter((n) => {
      const svg = (icons as Record<string, string>)[n];
      if (!svg || seen.has(svg)) return false;
      seen.add(svg);
      return true;
    }),
  }));
}

export const TILE_ICON_GROUPS: IconGroup[] = dedupeGlyphs(RAW_ICON_GROUPS);

/** Flat, de-duplicated tile icon list (group order). */
export const TILE_ICONS: IconName[] = TILE_ICON_GROUPS.flatMap((g) => g.icons);

/** Extra search words per glyph ("movie" finds Film, "crypto" finds Pickaxe). */
const ICON_WORDS: Partial<Record<IconName, string>> = {
  film: 'movie cinema tv netflix watch video', gamepad: 'game gaming play steam xbox controller', music: 'song spotify playlist audio party',
  headphones: 'audio listen headset', play: 'start resume', pause: 'stop hold', volume: 'sound loud speaker audio', 'volume-mute': 'quiet silent sound off',
  mic: 'microphone voice record', 'mic-off': 'microphone mute', video: 'camera meeting call zoom webcam stream', waveform: 'audio sound voice',
  home: 'house arrive back', door: 'leave exit away out', briefcase: 'work office job', coffee: 'morning break cafe', bed: 'sleep night bedtime',
  sunrise: 'morning wake dawn', sunset: 'evening dusk night', sun: 'day bright brightness light', moon: 'night sleep dark bedtime', clock: 'time timer alarm',
  calendar: 'date schedule event', location: 'place pin map gps', screen: 'monitor display', 'display-off': 'screen off dark', laptop: 'computer pc notebook',
  desktop: 'computer pc tower', keyboard: 'type input', cpu: 'processor chip', gpu: 'graphics card video', fan: 'cool quiet airflow', thermometer: 'temperature heat hot',
  gauge: 'performance speed turbo boost', terminal: 'command shell code', window: 'app', bolt: 'lightning power quick fast energy', power: 'shutdown off turn',
  'battery-charging': 'battery charge plug', lock: 'secure lock pc private', key: 'password secure', shield: 'protect secure safe', pickaxe: 'mining miner crypto',
  coin: 'crypto money mining', dollar: 'money earnings price', chart: 'stats graph', 'trending-up': 'growth earnings', activity: 'pulse health monitor',
  wifi: 'network internet wireless', vpn: 'private secure tunnel network', globe: 'web internet world browser', link: 'url web', download: 'update install',
  bluetooth: 'wireless airpods', 'cloud-sun': 'weather forecast', umbrella: 'rain weather', snowflake: 'cold cool winter', leaf: 'eco nature green calm',
  droplet: 'water rain', wind: 'air breeze fan', star: 'favourite favorite', sparkle: 'magic ai new', focus: 'target concentrate study',
  bell: 'alert notification', apps: 'grid launcher', camera: 'photo picture snapshot', phone: 'mobile iphone call', automation: 'loop repeat cycle',
  user: 'person me profile', wand: 'magic', eye: 'watch look see', image: 'photo picture wallpaper',
};

/** Groups filtered by a search query over the human names and search words. */
export function searchIcons(query: string): IconGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return TILE_ICON_GROUPS;
  const words = q.split(/\s+/);
  const hit = (n: IconName) => {
    const hay = `${iconLabel(n)} ${n.replace(/-/g, ' ')} ${ICON_WORDS[n] ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  return TILE_ICON_GROUPS.map((g) => ({ ...g, icons: g.icons.filter(hit) })).filter((g) => g.icons.length);
}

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

/** Palette name for a stored colour ("Red"), for VoiceOver and labels. */
export function colorName(color: string | null | undefined): string {
  return swatchFor(color).name;
}

// ---------------------------------------------------------------- shortcut editor: look from the name

const hex = (k: Swatch['key']) => PALETTE.find((p) => p.key === k)!.hex;

/** Keyword → icon + colour, first match wins (so "Movie night" is a film, not a moon). */
export const NAME_LOOKS: { re: RegExp; icon: IconName; color: string }[] = [
  { re: /\b(movie|film|netflix|cinema|watch|tv|youtube)/, icon: 'film', color: hex('red') },
  { re: /\b(game|gaming|steam|xbox|playstation)/, icon: 'gamepad', color: hex('green') },
  { re: /\b(meeting|call|zoom|teams|webcam|stream)/, icon: 'video', color: hex('blue') },
  { re: /\b(work|office|job)/, icon: 'briefcase', color: hex('blue') },
  { re: /\b(focus|study|concentrat|deep work|read)/, icon: 'focus', color: hex('teal') },
  { re: /\b(music|party|dj|spotify|playlist)/, icon: 'music', color: hex('pink') },
  { re: /\b(mine|mining|miner|crypto|hash)/, icon: 'pickaxe', color: hex('graphite') },
  { re: /\b(bed|bedtime|sleep|wind down)/, icon: 'bed', color: hex('pink') },
  { re: /\b(night|evening|dark)/, icon: 'moon', color: hex('graphite') },
  { re: /\b(morning|wake|sunrise|breakfast)/, icon: 'sunrise', color: hex('orange') },
  { re: /\b(coffee|break|lunch)/, icon: 'coffee', color: hex('orange') },
  { re: /\b(leav|away|heading out|going out|out of)/, icon: 'door', color: hex('amber') },
  { re: /\b(home|arrive|back)/, icon: 'home', color: hex('green') },
  { re: /\b(cool|fan|quiet|silent|calm)/, icon: 'snowflake', color: hex('teal') },
  { re: /\b(turbo|boost|performance|fast|power mode)/, icon: 'gauge', color: hex('orange') },
  { re: /\b(lock|secure|private)/, icon: 'lock', color: hex('graphite') },
  { re: /\b(vpn|tunnel)/, icon: 'vpn', color: hex('teal') },
  { re: /\b(shut|power off|turn off|done for)/, icon: 'power', color: hex('red') },
  { re: /\b(volume|sound|loud|audio|speaker)/, icon: 'volume', color: hex('blue') },
  { re: /\b(mute|silence)/, icon: 'volume-mute', color: hex('graphite') },
  { re: /\b(dim|bright|screen|display)/, icon: 'sun', color: hex('amber') },
  { re: /\b(update|install|upgrade)/, icon: 'download', color: hex('blue') },
  { re: /\b(weather|rain|forecast)/, icon: 'umbrella', color: hex('blue') },
  { re: /\b(battery|charge|charging)/, icon: 'battery-charging', color: hex('green') },
];

/** Suggested icon + colour for a shortcut name as the user types (null when nothing matches). */
export function lookFromName(name: string): { icon: IconName; color: string } | null {
  const t = name.trim().toLowerCase();
  if (t.length < 3) return null;
  const hit = NAME_LOOKS.find((l) => l.re.test(t));
  return hit ? { icon: hit.icon, color: hit.color } : null;
}

// ---------------------------------------------------------------- shortcut editor: starter + suggested steps

export interface StepIdea {
  label: string;
  icon: IconName;
  step: ActionStep;
  /** why it fits ("so the fans stay quiet"), sent to the AI and used by the mock answer */
  why?: string;
}

const idea = (action: string, label: string, args?: Record<string, unknown>, why?: string): StepIdea => ({
  label,
  icon: CATALOG[action]?.icon ?? 'command',
  step: args ? { action, args } : { action },
  why,
});

/** The most common steps, one tap away under "Add Action". */
export const STARTER_STEPS: StepIdea[] = [
  // ordered so the chips pair up into two even rows on a phone
  idea('perf.set_mode', 'Set Performance Mode', { mode: 'silent' }),
  idea('power.lock', 'Lock PC'),
  idea('miner.pause', 'Pause Mining'),
  idea('audio.set_volume', 'Set Volume', { value: 0.4 }),
];

const available = (id: string, specs: ActionSpec[]) => !specs.length || specs.some((s) => s.id === id);

/** Starter chips the PC supports, minus steps already in the shortcut. */
export function starterSteps(specs: ActionSpec[], have: ActionStep[]): StepIdea[] {
  return STARTER_STEPS.filter((s) => available(s.step.action, specs) && !have.some((h) => h.action === s.step.action));
}

const NOTIFY = (title: string, level = 'info') => idea('alert.send', 'Notify Me', { title, level });
const PERF = (mode: string) => idea('perf.set_mode', 'Set Performance Mode', { mode });

/** Quick-add chips under "Add Action" for a new automation, by friendly trigger kind (see triggers.ts). */
const TRIGGER_STARTERS: Record<string, StepIdea[]> = {
  time: [idea('miner.start', 'Start Mining'), PERF('silent'), NOTIFY('Scheduled automation ran'), idea('power.lock', 'Lock PC')],
  tou: [idea('miner.start', 'Start Mining'), PERF('balanced'), NOTIFY('Off-peak rate started')],
  interval: [NOTIFY('Check-in'), idea('packages.check', 'Check for Updates'), idea('network.speedtest', 'Run Speed Test')],
  sun: [idea('display.set_brightness', 'Dim Screen', { value: 0.3 }), PERF('silent'), NOTIFY('Sun’s down')],
  boot: [idea('miner.start', 'Start Mining'), PERF('balanced'), NOTIFY('PC started'), idea('packages.check', 'Check for Updates')],
  idle: [idea('miner.resume', 'Resume Mining'), idea('power.display_off', 'Turn Display Off'), idea('power.lock', 'Lock PC')],
  battery: [PERF('silent'), idea('miner.pause', 'Pause Mining'), NOTIFY('Battery is low', 'warning')],
  temp: [PERF('balanced'), idea('miner.pause', 'Pause Mining'), NOTIFY('PC is running hot', 'warning')],
  app: [idea('miner.pause', 'Pause Mining'), PERF('turbo'), NOTIFY('App opened')],
  'app-close': [idea('miner.resume', 'Resume Mining'), PERF('balanced'), NOTIFY('App closed')],
  game: [idea('miner.pause', 'Pause Mining'), PERF('turbo'), idea('audio.set_volume', 'Set Volume', { value: 0.6 })],
  'game-launch': [idea('miner.pause', 'Pause Mining'), PERF('turbo'), idea('audio.set_volume', 'Set Volume', { value: 0.6 })],
  miner: [NOTIFY('Miner changed state', 'warning'), idea('miner.start', 'Start Mining'), PERF('balanced')],
  'miner-perf': [NOTIFY('Mining isn’t paying off', 'warning'), idea('miner.pause', 'Pause Mining'), PERF('silent')],
  network: [idea('vpn.connect', 'Connect VPN'), NOTIFY('Network changed', 'warning'), idea('miner.pause', 'Pause Mining')],
  'phone-location': [idea('power.lock', 'Lock PC'), idea('miner.start', 'Start Mining'), PERF('silent')],
  'phone-battery': [NOTIFY('Phone battery is low', 'warning'), PERF('silent')],
  'phone-focus': [PERF('silent'), idea('audio.mute', 'Mute', { muted: true }), idea('miner.pause', 'Pause Mining')],
  updates: [idea('packages.upgrade_all', 'Install All Updates'), NOTIFY('Updates are waiting')],
  event: [NOTIFY('Something happened', 'warning'), PERF('silent'), idea('miner.pause', 'Pause Mining')],
};

/** Up to `max` chips that fit this trigger kind, the PC supports, and aren't in the steps yet. */
export function triggerStarterSteps(kind: string, specs: ActionSpec[], have: ActionStep[], max = 4): StepIdea[] {
  const pool = TRIGGER_STARTERS[kind] ?? STARTER_STEPS;
  return pool.filter((s) => available(s.step.action, specs) && !have.some((h) => h.action === s.step.action)).slice(0, max);
}

const MINER_QUIET = idea('miner.pause', 'Pause Mining', undefined, 'pauses the miner so the fans stay quiet');
const SUGGEST_THEMES: { re: RegExp; ideas: StepIdea[] }[] = [
  {
    re: /\b(movie|film|netflix|cinema|watch|tv|youtube)/,
    ideas: [
      MINER_QUIET,
      idea('power.keep_awake', 'Keep Awake 3 h', { enabled: true, minutes: 180 }, 'keeps the PC awake so it doesn’t sleep mid-film'),
      idea('display.set_brightness', 'Dim Screen', { value: 0.3 }, 'dims the screen'),
      idea('audio.set_volume', 'Volume 40%', { value: 0.4 }, 'sets a comfortable volume'),
      idea('perf.set_mode', 'Silent Mode', { mode: 'silent' }, 'switches to Silent mode'),
      idea('media.play', 'Play', undefined, 'starts playback'),
    ],
  },
  {
    re: /\b(game|gaming|steam|xbox|play)/,
    ideas: [
      idea('miner.stop', 'Stop Mining', undefined, 'stops the miner so the GPU is all yours'),
      idea('perf.set_mode', 'Turbo Mode', { mode: 'turbo' }, 'switches to Turbo'),
      idea('perf.set_gpu_mode', 'GPU Standard', { mode: 'standard' }, 'puts the GPU in Standard mode'),
      idea('audio.set_volume', 'Volume 60%', { value: 0.6 }, 'turns the volume up'),
    ],
  },
  {
    re: /\b(bed|bedtime|sleep|night|wind down)/,
    ideas: [
      idea('display.set_brightness', 'Dim Screen', { value: 0.1 }, 'dims the screen right down'),
      idea('perf.set_mode', 'Silent Mode', { mode: 'silent' }, 'switches to Silent so the fans calm down'),
      idea('media.pause', 'Pause Media', undefined, 'pauses anything still playing'),
      idea('power.sleep', 'Sleep', undefined, 'puts the PC to sleep'),
    ],
  },
  {
    re: /\b(work|office|focus|study|meeting|call|zoom|teams)/,
    ideas: [
      idea('media.pause', 'Pause Media', undefined, 'pauses music'),
      idea('perf.set_mode', 'Balanced Mode', { mode: 'balanced' }, 'switches to Balanced'),
      MINER_QUIET,
      idea('audio.set_volume', 'Volume 30%', { value: 0.3 }, 'turns the volume down'),
    ],
  },
  {
    re: /\b(morning|wake|breakfast|coffee)/,
    ideas: [
      idea('display.set_brightness', 'Brighten Screen', { value: 0.8 }, 'brightens the screen'),
      idea('miner.stop', 'Stop Mining', undefined, 'stops the overnight mining'),
      idea('weather.refresh', 'Refresh Weather', undefined, 'refreshes the weather'),
      idea('perf.set_mode', 'Balanced Mode', { mode: 'balanced' }, 'switches to Balanced'),
    ],
  },
  {
    re: /\b(leav|away|heading out|going out|out of)/,
    ideas: [
      idea('power.lock', 'Lock PC', undefined, 'locks the PC'),
      idea('media.pause', 'Pause Media', undefined, 'pauses playback'),
      idea('miner.start', 'Start Mining', undefined, 'starts mining while you’re out'),
      idea('audio.mute', 'Mute', { muted: true }, 'mutes the sound'),
    ],
  },
  {
    re: /\b(mine|mining|miner|crypto)/,
    ideas: [
      idea('miner.start', 'Start Mining', undefined, 'starts the miner'),
      idea('power.keep_awake', 'Keep Awake', { enabled: true }, 'keeps the PC awake'),
      idea('display.set_brightness', 'Dim Screen', { value: 0.1 }, 'dims the screen'),
      idea('power.lock', 'Lock PC', undefined, 'locks the PC'),
    ],
  },
];
const SUGGEST_FALLBACK: StepIdea[] = [
  idea('audio.set_volume', 'Set Volume', { value: 0.4 }, 'sets the volume'),
  idea('display.set_brightness', 'Set Brightness', { value: 0.5 }, 'sets the brightness'),
  idea('perf.set_mode', 'Silent Mode', { mode: 'silent' }, 'switches to Silent mode'),
  idea('power.lock', 'Lock PC', undefined, 'locks the PC'),
];

/** Steps that usually go with a shortcut of this name, minus ones it already has ("Suggest actions"). */
export function suggestSteps(name: string, have: ActionStep[], specs: ActionSpec[], max = 3): StepIdea[] {
  const t = name.toLowerCase();
  const pool = SUGGEST_THEMES.find((th) => th.re.test(t))?.ideas ?? SUGGEST_FALLBACK;
  return pool.filter((i) => available(i.step.action, specs) && !have.some((h) => h.action === i.step.action)).slice(0, max);
}

// ---------------------------------------------------------------- shortcut editor: ask each time

/** A step whose listed args are asked for when the shortcut runs ("Set volume to…").
 *  `ask` is a client-side extension of ActionStep until lib/types adds it. */
export type AskStep = ActionStep & { ask?: string[] };

/** Argument fields of a step that can be asked for at run time (values, not on/off toggles or which shortcut to run). */
export function askableFields(step: ActionStep, specs?: ActionSpec[]): ArgField[] {
  return (metaFor(step.action, specs).fields ?? []).filter((f) => f.kind !== 'bool' && f.kind !== 'shortcut');
}

// ---------------------------------------------------------------- shortcut editor: Run Shortcut steps

/** What the Run Shortcut step needs to know about the other shortcuts. */
export interface ShortcutRef {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  actions: ActionStep[];
  dangerous?: boolean;
}

const runTarget = (s: ActionStep) => (s.action === 'shortcut.run' ? String(s.args?.id ?? '') : '');

/** A shortcut the Run Shortcut field can pick; `blocked` says why it can't be (it would loop). */
export interface ShortcutOption {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  blocked?: string | null;
}

/** Running `target` from shortcut `selfId`: the chain of shortcut ids that comes back round (to `selfId`, or into a loop
 *  the saved shortcuts already have), at any depth. `null` when it's safe. A new shortcut has no id yet, so nothing
 *  saved can run it. */
export function shortcutLoop(target: string, selfId: string | undefined, all: ShortcutRef[]): string[] | null {
  const by = new Map(all.map((s) => [s.id, s]));
  const walk = (id: string, path: string[]): string[] | null => {
    if (id === selfId || path.includes(id)) return [...path, id];
    const s = by.get(id);
    if (!s) return null;
    for (const a of s.actions) {
      const t = runTarget(a);
      if (!t) continue;
      const hit = walk(t, [...path, id]);
      if (hit) return hit;
    }
    return null;
  };
  return walk(target, []);
}

export const LOOP_TEXT = 'Runs this shortcut again, which would loop';

/** Inline problem with a step, if any (only Run Shortcut steps have one): nothing chosen, gone, or a loop.
 *  `shortcuts` is null until the list has loaded (then "gone" can't be told yet). */
export function stepIssue(step: ActionStep, ctx: { selfId?: string; shortcuts: ShortcutRef[] | null }): string | null {
  if (step.action !== 'shortcut.run') return null;
  const id = runTarget(step);
  if (!id) return 'Choose a shortcut to run';
  if (id === ctx.selfId) return LOOP_TEXT;
  const all = ctx.shortcuts;
  if (!all) return null;
  if (!all.some((s) => s.id === id)) return 'That shortcut doesn’t exist any more';
  const path = shortcutLoop(id, ctx.selfId, all);
  if (!path) return null;
  const name = (sid: string) => `“${all.find((s) => s.id === sid)?.name ?? sid}”`;
  if (path[path.length - 1] !== ctx.selfId) return `${name(id)} already loops back on itself`;
  const via = path.length > 2 ? ` (through ${path.slice(1, -1).map(name).join(', ')})` : '';
  return `${name(id)} runs this shortcut again${via}, which would loop`;
}

/** A shortcut the step runs is protected (its own flag from the agent, else its steps). */
export function runsProtected(step: ActionStep, all: ShortcutRef[] | null, specs?: ActionSpec[]): boolean {
  const t = runTarget(step) && all?.find((s) => s.id === runTarget(step));
  return !!t && (t.dangerous ?? t.actions.some((a) => isDangerous(a.action, specs)));
}
