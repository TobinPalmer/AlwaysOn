// Template gallery for automations (curated, categorised, with inline parameters) + the look (icon/colour)
// helpers used across the area. Server templates (GET /automations/templates) are merged in when they
// aren't already covered by a curated one.

import type { ActionStep, Automation, AutomationInput, AutomationTrigger } from '$lib/types/extras';
import { icons, type IconName } from '$lib/ui/icons';
import { PATH, triggerText } from './triggers';
import { CATALOG, PALETTE } from './catalog';

const isIcon = (s: string): s is IconName => s in icons;

export type PaletteKey = (typeof PALETTE)[number]['key'];
export interface Look {
  icon: IconName;
  color: PaletteKey;
}
/**
 * Automations can carry their own look. The agent doesn't persist these two fields yet (backend gap:
 * `icon`, `color` on Automation), so they're optional everywhere and fall back to `guess()`.
 */
export type WithLook<T> = T & { icon?: string; color?: string };

// ---------------------------------------------------------------- template model

export type CategoryId = 'mining' | 'gaming' | 'thermals' | 'night' | 'battery' | 'security' | 'updates' | 'more';
export const CATEGORIES: { id: CategoryId; title: string; icon: IconName }[] = [
  { id: 'gaming', title: 'Gaming', icon: 'gamepad' },
  { id: 'mining', title: 'Mining', icon: 'pickaxe' },
  { id: 'thermals', title: 'Thermals', icon: 'thermometer' },
  { id: 'night', title: 'Night', icon: 'moon' },
  { id: 'battery', title: 'Battery', icon: 'battery' },
  { id: 'security', title: 'Security', icon: 'lock' },
  { id: 'updates', title: 'Updates', icon: 'download' },
  { id: 'more', title: 'More', icon: 'automation' },
];

export type ParamValue = string | number;
export type TemplateParam =
  | { key: string; label: string; kind: 'number'; min: number; max: number; step: number; unit?: string }
  | { key: string; label: string; kind: 'time' }
  | { key: string; label: string; kind: 'choice'; options: { value: string; label: string }[] }
  | { key: string; label: string; kind: 'text'; placeholder?: string };

export interface TemplateCard {
  id: string;
  title: string;
  blurb: string;
  icon: IconName;
  color: PaletteKey;
  category: CategoryId;
  params: TemplateParam[];
  defaults: Record<string, ParamValue>;
  /** the "when" half of the card's mini sentence, for the given parameters */
  when: (p: Record<string, ParamValue>) => string;
  /** the "do" half (short) */
  then: string;
  build: (p: Record<string, ParamValue>) => WithLook<AutomationInput>;
  /** build(defaults) */
  input: WithLook<AutomationInput>;
}

const clock = (hhmm: ParamValue) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${ap}`;
};
const mins = (v: number) => (v >= 60 ? `${v / 60} hr` : `${v} min`);
export const LAUNCHERS = [
  { value: 'steam', label: 'Steam' },
  { value: 'epicgameslauncher', label: 'Epic Games' },
  { value: 'battle.net', label: 'Battle.net' },
  { value: 'xboxapp', label: 'Xbox' },
];
const launcher = (v: ParamValue) => LAUNCHERS.find((a) => a.value === v)?.label ?? String(v).replace(/\.exe$/i, '').replace(/^./, (c) => c.toUpperCase());

type Def = Omit<TemplateCard, 'input' | 'build'> & { make: (p: Record<string, ParamValue>) => Omit<AutomationInput, 'name' | 'template'> & { name?: string } };

function T(d: Def): TemplateCard {
  const build = (p: Record<string, ParamValue>): WithLook<AutomationInput> => {
    const { name, ...rest } = d.make({ ...d.defaults, ...p });
    return { name: name ?? d.title, template: d.id, enabled: true, conditions: [], cooldown_s: 60, allow_dangerous: false, notify: false, icon: d.icon, color: d.color, ...rest };
  };
  const { make: _m, ...card } = d;
  return { ...card, build, input: build(d.defaults) };
}

export const LOCAL_TEMPLATES: TemplateCard[] = [
  // ---- gaming
  T({
    id: 'pause-mining-gaming',
    title: 'Pause mining when I game',
    blurb: 'Frees the GPU when your launcher opens and switches to Turbo.',
    icon: 'gamepad',
    color: 'green',
    category: 'gaming',
    params: [{ key: 'app', label: 'Launcher', kind: 'choice', options: LAUNCHERS }],
    defaults: { app: 'steam' },
    when: (p) => `${launcher(p.app)} opens`,
    then: 'Pause miner',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.windows, op: 'contains', value: String(p.app), for_s: 0 },
      conditions: [{ type: 'metric', path: PATH.miner, op: '==', value: 'mining' }],
      actions: [{ action: 'miner.pause' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }],
      cooldown_s: 300,
    }),
  }),
  T({
    id: 'stream-turbo',
    title: 'Turbo while streaming',
    blurb: 'OBS gets the whole GPU: the miner stops and Turbo turns on.',
    icon: 'camera',
    color: 'red',
    category: 'gaming',
    params: [],
    defaults: {},
    when: () => 'OBS opens',
    then: 'Stop miner',
    make: () => ({
      trigger: { type: 'metric', path: PATH.windows, op: 'contains', value: 'obs', for_s: 0 },
      actions: [{ action: 'miner.stop' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }],
      cooldown_s: 300,
    }),
  }),
  T({
    id: 'game-volume',
    title: 'Louder for games',
    blurb: 'Raises the volume when a game launcher opens.',
    icon: 'volume',
    color: 'pink',
    category: 'gaming',
    params: [
      { key: 'app', label: 'Launcher', kind: 'choice', options: LAUNCHERS },
      { key: 'volume', label: 'Volume', kind: 'number', min: 10, max: 100, step: 10, unit: '%' },
    ],
    defaults: { app: 'steam', volume: 70 },
    when: (p) => `${launcher(p.app)} opens`,
    then: 'Set volume',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.windows, op: 'contains', value: String(p.app), for_s: 0 },
      actions: [{ action: 'audio.set_volume', args: { value: Number(p.volume) / 100 } }],
      cooldown_s: 600,
    }),
  }),
  // ---- mining
  T({
    id: 'mine-when-idle',
    title: 'Mine while I’m away',
    blurb: 'Resumes mining once the PC has been idle for a while, on the charger only.',
    icon: 'pickaxe',
    color: 'green',
    category: 'mining',
    params: [{ key: 'minutes', label: 'Idle for', kind: 'number', min: 5, max: 60, step: 5, unit: ' min' }],
    defaults: { minutes: 10 },
    when: (p) => `Idle ${mins(Number(p.minutes))}`,
    then: 'Resume miner',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.idle, op: '>=', value: Number(p.minutes) * 60, for_s: 0 },
      conditions: [{ type: 'power', on: 'plugged' }],
      actions: [{ action: 'miner.resume' }],
      cooldown_s: 600,
    }),
  }),
  T({
    id: 'pause-mining-on-battery',
    title: 'Stop mining when unplugged',
    blurb: 'Stops the miner and switches to Silent the moment you unplug.',
    icon: 'battery',
    color: 'orange',
    category: 'mining',
    params: [],
    defaults: {},
    when: () => 'Unplugged',
    then: 'Stop miner',
    make: () => ({
      trigger: { type: 'power', on: 'battery' },
      actions: [{ action: 'miner.stop' }, { action: 'perf.set_mode', args: { mode: 'silent' } }],
      cooldown_s: 30,
    }),
  }),
  T({
    id: 'mine-overnight',
    title: 'Mine overnight',
    blurb: 'Starts the miner at night, when power is cheapest.',
    icon: 'pickaxe',
    color: 'teal',
    category: 'mining',
    params: [{ key: 'time', label: 'Start at', kind: 'time' }],
    defaults: { time: '01:00' },
    when: (p) => `Nightly ${clock(p.time)}`,
    then: 'Start miner',
    make: (p) => ({
      trigger: { type: 'schedule', time: String(p.time), weekdays: [] },
      conditions: [{ type: 'power', on: 'plugged' }],
      actions: [{ action: 'miner.start' }],
    }),
  }),
  T({
    id: 'miner-restart-drop',
    title: 'Restart a stalled miner',
    blurb: 'Restarts the miner if the hashrate stays well below normal.',
    icon: 'restart',
    color: 'amber',
    category: 'mining',
    params: [],
    defaults: {},
    when: () => 'Hashrate drops',
    then: 'Restart miner',
    make: () => ({
      trigger: { type: 'metric', path: 'miner.coins.0.hashrate_drop', op: '==', value: true, for_s: 300 },
      actions: [{ action: 'miner.restart' }, { action: 'alert.send', args: { title: 'Miner restarted', body: 'The hashrate dropped, so the miner was restarted.', level: 'info' } }],
      cooldown_s: 1800,
    }),
  }),
  // ---- thermals
  T({
    id: 'gpu-hot',
    title: 'Cool down a hot GPU',
    blurb: 'Drops to Balanced and lets you know if the GPU stays hot.',
    icon: 'thermometer',
    color: 'red',
    category: 'thermals',
    params: [{ key: 'temp', label: 'Above', kind: 'number', min: 65, max: 95, step: 1, unit: '°C' }],
    defaults: { temp: 85 },
    when: (p) => `GPU above ${p.temp}°C`,
    then: 'Balanced mode',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.gpuTemp, op: '>', value: Number(p.temp), for_s: 60 },
      actions: [
        { action: 'perf.set_mode', args: { mode: 'balanced' } },
        { action: 'alert.send', args: { title: 'GPU is running hot', body: `Above ${p.temp} °C for a minute. Switched to Balanced.`, level: 'warning' } },
      ],
      cooldown_s: 900,
    }),
  }),
  T({
    id: 'cpu-hot',
    title: 'Warn me when the CPU runs hot',
    blurb: 'A heads-up on your phone if the CPU stays hot for two minutes.',
    icon: 'cpu',
    color: 'orange',
    category: 'thermals',
    params: [{ key: 'temp', label: 'Above', kind: 'number', min: 70, max: 100, step: 1, unit: '°C' }],
    defaults: { temp: 90 },
    when: (p) => `CPU above ${p.temp}°C`,
    then: 'Alert me',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.cpuTemp, op: '>', value: Number(p.temp), for_s: 120 },
      actions: [{ action: 'alert.send', args: { title: 'CPU is running hot', body: `Above ${p.temp} °C for two minutes.`, level: 'warning' } }],
      cooldown_s: 1800,
    }),
  }),
  // ---- night
  T({
    id: 'quiet-night',
    title: 'Quiet fans at night',
    blurb: 'Silent mode and a dimmer screen at bedtime.',
    icon: 'fan',
    color: 'blue',
    category: 'night',
    params: [{ key: 'time', label: 'At', kind: 'time' }],
    defaults: { time: '23:00' },
    when: (p) => `Nightly ${clock(p.time)}`,
    then: 'Silent mode',
    make: (p) => ({
      trigger: { type: 'schedule', time: String(p.time), weekdays: [] },
      actions: [
        { action: 'perf.set_mode', args: { mode: 'silent' } },
        { action: 'display.set_brightness', args: { value: 0.3 } },
      ],
    }),
  }),
  T({
    id: 'bedtime-sleep',
    title: 'Sleep the PC at bedtime',
    blurb: 'Pauses media and puts the PC to sleep on weeknights.',
    icon: 'bed',
    color: 'blue',
    category: 'night',
    params: [{ key: 'time', label: 'At', kind: 'time' }],
    defaults: { time: '00:30' },
    when: (p) => `Weeknights ${clock(p.time)}`,
    then: 'Sleep PC',
    make: (p) => ({
      trigger: { type: 'schedule', time: String(p.time), weekdays: ['sun', 'mon', 'tue', 'wed', 'thu'] },
      actions: [{ action: 'media.pause' }, { action: 'power.sleep', delay_s: 5 }],
    }),
  }),
  // ---- battery
  T({
    id: 'low-battery',
    title: 'Alert on low battery',
    blurb: 'Warns you and switches to Silent when the battery runs low.',
    icon: 'battery',
    color: 'amber',
    category: 'battery',
    params: [{ key: 'pct', label: 'At or below', kind: 'number', min: 5, max: 50, step: 5, unit: '%' }],
    defaults: { pct: 15 },
    when: (p) => `Battery at ${p.pct}%`,
    then: 'Alert me',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.battery, op: '<=', value: Number(p.pct), for_s: 0 },
      conditions: [{ type: 'power', on: 'battery' }],
      actions: [
        { action: 'alert.send', args: { title: 'Battery low', body: `The PC battery is at ${p.pct}% or less.`, level: 'warning' } },
        { action: 'perf.set_mode', args: { mode: 'silent' } },
      ],
      cooldown_s: 1800,
    }),
  }),
  T({
    id: 'dim-on-battery',
    title: 'Dim the screen on battery',
    blurb: 'Lowers brightness as soon as you unplug, to stretch the battery.',
    icon: 'sun',
    color: 'amber',
    category: 'battery',
    params: [{ key: 'level', label: 'Brightness', kind: 'number', min: 10, max: 80, step: 10, unit: '%' }],
    defaults: { level: 40 },
    when: () => 'Unplugged',
    then: 'Dim screen',
    make: (p) => ({
      trigger: { type: 'power', on: 'battery' },
      actions: [{ action: 'display.set_brightness', args: { value: Number(p.level) / 100 } }],
      cooldown_s: 30,
    }),
  }),
  // ---- security
  T({
    id: 'lock-when-away',
    title: 'Lock when I walk away',
    blurb: 'Locks the PC after a few idle minutes.',
    icon: 'lock',
    color: 'graphite',
    category: 'security',
    params: [{ key: 'minutes', label: 'Idle for', kind: 'number', min: 1, max: 30, step: 1, unit: ' min' }],
    defaults: { minutes: 5 },
    when: (p) => `Idle ${mins(Number(p.minutes))}`,
    then: 'Lock PC',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.idle, op: '>=', value: Number(p.minutes) * 60, for_s: 0 },
      actions: [{ action: 'power.lock' }],
      cooldown_s: 300,
    }),
  }),
  T({
    id: 'lock-1am',
    title: 'Lock PC late at night',
    blurb: 'Locks the computer every night, in case you forgot.',
    icon: 'lock',
    color: 'blue',
    category: 'security',
    params: [{ key: 'time', label: 'At', kind: 'time' }],
    defaults: { time: '01:00' },
    when: (p) => `Nightly ${clock(p.time)}`,
    then: 'Lock PC',
    make: (p) => ({ trigger: { type: 'schedule', time: String(p.time), weekdays: [] }, actions: [{ action: 'power.lock' }] }),
  }),
  T({
    id: 'vpn-away',
    title: 'VPN on other Wi-Fi',
    blurb: 'Connects the VPN whenever the PC isn’t on your home network.',
    icon: 'vpn',
    color: 'teal',
    category: 'security',
    params: [{ key: 'ssid', label: 'Home Wi-Fi', kind: 'text', placeholder: 'Network name' }],
    defaults: { ssid: 'Home' },
    when: (p) => `Off ${p.ssid || 'home'} Wi-Fi`,
    then: 'Connect VPN',
    make: (p) => ({
      trigger: { type: 'metric', path: PATH.ssid, op: '!=', value: String(p.ssid), for_s: 30 },
      conditions: [{ type: 'metric', path: PATH.vpn, op: '==', value: false }],
      actions: [{ action: 'vpn.connect' }],
      cooldown_s: 600,
    }),
  }),
  // ---- updates
  T({
    id: 'updates-finished',
    title: 'Tell me when updates finish',
    blurb: 'A ping on your phone when winget is done upgrading.',
    icon: 'download',
    color: 'teal',
    category: 'updates',
    params: [],
    defaults: {},
    when: () => 'Updates finish',
    then: 'Notify me',
    make: () => ({
      trigger: { type: 'event', topic: 'alert', source: 'packages', contains: 'finished' },
      actions: [{ action: 'alert.send', args: { title: 'Updates finished', body: 'Your PC is up to date.', level: 'success' } }],
      cooldown_s: 600,
    }),
  }),
  T({
    id: 'check-updates-morning',
    title: 'Check for updates each morning',
    blurb: 'Looks for new versions so the list is ready when you sit down.',
    icon: 'refresh',
    color: 'teal',
    category: 'updates',
    params: [{ key: 'time', label: 'At', kind: 'time' }],
    defaults: { time: '08:30' },
    when: (p) => `Daily ${clock(p.time)}`,
    then: 'Check updates',
    make: (p) => ({ trigger: { type: 'schedule', time: String(p.time), weekdays: [] }, actions: [{ action: 'packages.check' }] }),
  }),
  T({
    id: 'upgrade-sunday',
    title: 'Install updates on Sunday',
    blurb: 'Runs every package manager upgrade early Sunday morning.',
    icon: 'download',
    color: 'blue',
    category: 'updates',
    params: [{ key: 'time', label: 'At', kind: 'time' }],
    defaults: { time: '03:00' },
    when: (p) => `Sundays ${clock(p.time)}`,
    then: 'Install all',
    make: (p) => ({
      trigger: { type: 'schedule', time: String(p.time), weekdays: ['sun'] },
      actions: [{ action: 'packages.upgrade_all' }],
      cooldown_s: 3600,
      allow_dangerous: true,
    }),
  }),
];

/** Server template ids already covered by a curated template (two battery templates were merged into one). */
const COVERS: Record<string, string> = {
  'silent-on-battery': 'pause-mining-on-battery',
};

export const templateById = (id: string | undefined | null, list: TemplateCard[] = LOCAL_TEMPLATES) => (id ? list.find((t) => t.id === (COVERS[id] ?? id)) : undefined);

/** Template ids an automation list has already applied (aliases resolved). */
export function usedTemplates(list: { template?: string }[] | null | undefined): Set<string> {
  return new Set((list ?? []).map((a) => (a.template ? (COVERS[a.template] ?? a.template) : '')).filter(Boolean));
}

/** Templates the user already has: by template id (aliases resolved) or by an automation with the same name. */
export function adoptedTemplates(list: { template?: string; name: string }[] | null | undefined, cards: TemplateCard[]): Set<string> {
  const used = usedTemplates(list);
  const names = new Set((list ?? []).map((a) => a.name.trim().toLowerCase()));
  return new Set(cards.filter((t) => used.has(t.id) || names.has(t.title.toLowerCase())).map((t) => t.id));
}

// ---------------------------------------------------------------- recommendations (hardware-aware)

/** What we know about the PC, from GET /system/static + caps. */
export interface Hardware {
  /** short GPU name, e.g. "RTX 5080" */
  gpu?: string;
  /** "ROG Zephyrus G16" */
  model?: string;
  laptop: boolean;
  miner: boolean;
  vpn: boolean;
  packages: boolean;
}

/** "NVIDIA GeForce RTX 5080 Laptop GPU" → "RTX 5080"; "AMD Radeon RX 7900 XTX" → "RX 7900 XTX". */
export function shortGpu(name: string | null | undefined): string | undefined {
  if (!name) return undefined;
  const m = /\b(RTX|GTX|RX|Arc)\s*([A-Z]?\d{3,4}[A-Z]?)(\s*(?:Ti|XTX|XT|Super))?/i.exec(name);
  if (m) return `${m[1].toUpperCase() === 'ARC' ? 'Arc' : m[1].toUpperCase()} ${m[2].toUpperCase()}${m[3] ? ` ${m[3].trim()}` : ''}`;
  return name.replace(/\b(NVIDIA|GeForce|AMD|Radeon|Intel\(R\)|Laptop GPU|Graphics)\b/gi, '').replace(/\s+/g, ' ').trim() || undefined;
}

/** Why this template fits this PC (shown on the card), or null. Stronger reasons first via `rank`. */
export function recommendation(t: TemplateCard, hw: Hardware | null | undefined): { why: string; rank: number } | null {
  if (!hw) return null;
  const gpu = hw.gpu;
  switch (t.id) {
    case 'gpu-hot':
      return gpu ? { why: `Recommended for your ${gpu}`, rank: 0 } : null;
    case 'pause-mining-gaming':
      return hw.miner && gpu ? { why: `Frees your ${gpu} for games`, rank: 1 } : null;
    case 'stream-turbo':
      return hw.miner && gpu ? { why: `Gives OBS your whole ${gpu}`, rank: 3 } : null;
    case 'mine-when-idle':
    case 'miner-restart-drop':
      return hw.miner ? { why: 'Because you mine on this PC', rank: 2 } : null;
    case 'mine-overnight':
      return hw.miner ? { why: 'Because you mine on this PC', rank: 4 } : null;
    case 'pause-mining-on-battery':
    case 'low-battery':
    case 'dim-on-battery':
      return hw.laptop ? { why: `Recommended for your ${hw.model ?? 'laptop'}`, rank: t.id === 'pause-mining-on-battery' && hw.miner ? 1 : 3 } : null;
    case 'vpn-away':
      return hw.vpn && hw.laptop ? { why: 'For when you take it on the go', rank: 5 } : null;
    default:
      return null;
  }
}

/** Not-yet-adopted templates, recommended ones first (by rank), then the curated order. */
export function rankTemplates(cards: TemplateCard[], adopted: Set<string>, hw: Hardware | null | undefined) {
  return cards
    .filter((t) => !adopted.has(t.id))
    .map((t, i) => ({ t, i, rec: recommendation(t, hw) }))
    .sort((a, b) => (a.rec ? a.rec.rank : 99) - (b.rec ? b.rec.rank : 99) || a.i - b.i)
    .map(({ t, rec }) => ({ ...t, why: rec?.why }));
}
export type RankedTemplate = ReturnType<typeof rankTemplates>[number];

/** Gallery search across title, blurb, the mini sentence and the category name. */
export function matchesTemplate(t: TemplateCard, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const cat = CATEGORIES.find((c) => c.id === t.category)?.title ?? '';
  const hay = `${t.title} ${t.blurb} ${t.when(t.defaults)} ${t.then} ${cat}`.toLowerCase();
  return s.split(/\s+/).every((w) => hay.includes(w));
}

// ---------------------------------------------------------------- looks

/** Look by the first action's id — the most reliable signal of what an automation does. */
const BY_ACTION: { re: RegExp; icon: IconName; color: PaletteKey }[] = [
  { re: /^miner\.(pause|stop)/, icon: 'pickaxe', color: 'orange' },
  { re: /^miner\./, icon: 'pickaxe', color: 'green' },
  { re: /^power\.lock$/, icon: 'lock', color: 'graphite' },
  { re: /^power\.(shutdown|restart|sleep|hibernate|logout)/, icon: 'power', color: 'graphite' },
  { re: /^power\.keep_awake/, icon: 'coffee', color: 'amber' },
  { re: /^packages\./, icon: 'download', color: 'teal' },
  { re: /^perf\.set_mode$/, icon: 'gauge', color: 'blue' },
  { re: /^(perf|fans?)\./, icon: 'fan', color: 'blue' },
  { re: /^(audio|media)\./, icon: 'music', color: 'pink' },
  { re: /^display\./, icon: 'sun', color: 'amber' },
  { re: /^(vpn|tailscale|network)\./, icon: 'vpn', color: 'teal' },
  { re: /^(apps|desktop\.open_url)/, icon: 'apps', color: 'blue' },
  { re: /^ai\./, icon: 'sparkle', color: 'blue' },
  { re: /^(alert|desktop\.notify|desktop\.speak)/, icon: 'bell', color: 'red' },
];
/** Refinements by name/trigger keyword (whole words only, so 'about' never matches 'out'). */
const BY_WORD: { re: RegExp; icon: IconName; color: PaletteKey }[] = [
  { re: /\b(movie|film|cinema|netflix)\b/i, icon: 'film', color: 'red' },
  { re: /\b(game|games|gaming|steam)\b/i, icon: 'gamepad', color: 'green' },
  { re: /\b(hot|heat|temp|temperature|overheat|cool)\b/i, icon: 'thermometer', color: 'red' },
  { re: /\b(battery|unplugged|charging)\b/i, icon: 'battery', color: 'amber' },
  { re: /\b(night|sleep|bed|bedtime)\b/i, icon: 'moon', color: 'blue' },
  { re: /\b(updates?|upgrade|winget|packages?)\b/i, icon: 'download', color: 'teal' },
  { re: /\b(morning|sunrise|wake)\b/i, icon: 'sunrise', color: 'amber' },
  { re: /\b(work|focus|meeting)\b/i, icon: 'briefcase', color: 'teal' },
  { re: /\b(leaving|leave|bye)\b/i, icon: 'door', color: 'amber' },
];

const inPalette = (c: string | undefined): c is PaletteKey => !!c && PALETTE.some((p) => p.key === c);

/** Guess a look: action first (a miner.* step means the miner look), then name/trigger words. */
function guess(name: string, actions: ActionStep[], trigger?: AutomationTrigger): Look {
  const first = actions[0]?.action ?? '';
  const word = BY_WORD.find((l) => l.re.test(name));
  const act = BY_ACTION.find((l) => l.re.test(first));
  // a notification-only automation reads better with its topic's look ("GPU is hot" → thermometer)
  if (act && !(word && /^(alert|desktop\.notify)/.test(first))) return { icon: act.icon, color: act.color };
  if (word) return { icon: word.icon, color: word.color };
  if (trigger?.type === 'schedule') return { icon: 'clock', color: 'blue' };
  if (trigger?.type === 'power') return { icon: 'battery', color: 'amber' };
  if (act) return { icon: act.icon, color: act.color };
  return { icon: 'automation', color: 'blue' };
}

function categoryOf(a: Automation): CategoryId {
  const first = a.actions[0]?.action ?? '';
  const t = JSON.stringify(a.trigger);
  if (first === 'insomnia.demo') return 'more';
  if (/^miner\./.test(first)) return 'mining';
  if (/^packages\./.test(first)) return 'updates';
  if (/^power\.lock|^vpn\./.test(first)) return 'security';
  if (a.trigger.type === 'power' || /battery/.test(t)) return 'battery';
  if (/temp_c/.test(t)) return 'thermals';
  if (a.trigger.type === 'schedule') return 'night';
  return 'more';
}

export function mergeTemplates(server: Automation[] | undefined): TemplateCard[] {
  const out = [...LOCAL_TEMPLATES];
  const names = new Set(out.map((t) => t.title.toLowerCase()));
  const ids = new Set(out.map((t) => t.id));
  for (const a of server ?? []) {
    const id = a.template ?? a.id;
    if (ids.has(COVERS[id] ?? id) || names.has(a.name.toLowerCase())) continue;
    const look = guess(a.name, a.actions, a.trigger);
    const input: WithLook<AutomationInput> = { name: a.name, description: a.description, template: id, trigger: a.trigger, conditions: a.conditions, actions: a.actions, cooldown_s: a.cooldown_s, allow_dangerous: a.allow_dangerous, notify: a.notify, icon: look.icon, color: look.color };
    const first = a.actions[0]?.action ?? '';
    ids.add(id);
    out.push({
      id,
      title: a.name,
      blurb: a.description ?? '',
      icon: look.icon,
      color: look.color,
      category: categoryOf(a),
      params: [],
      defaults: {},
      when: () => triggerText(a.trigger),
      then: CATALOG[first]?.title ?? first,
      build: () => structuredClone(input),
      input,
    });
  }
  return out;
}

/** Icon + colour for an automation: its saved look when it has one, else its template's, else a guess (action first). */
export function automationLook(a: { name: string; actions?: ActionStep[]; trigger?: AutomationTrigger; icon?: string; color?: string; template?: string }): Look {
  const tpl = templateById(a.template);
  const g = tpl ? { icon: tpl.icon, color: tpl.color } : guess(a.name, a.actions ?? [], a.trigger);
  return { icon: a.icon && isIcon(a.icon) ? a.icon : g.icon, color: inPalette(a.color) ? a.color : g.color };
}

/** Shortcut tiles store Lucide icon names + a hex colour; pick a fitting one for an AI-made shortcut. */
const SHORTCUT_LUCIDE: Partial<Record<IconName, string>> = {
  bolt: 'zap', gamepad: 'gamepad-2', film: 'clapperboard', moon: 'moon', download: 'download', battery: 'battery', thermometer: 'thermometer', lock: 'lock', vpn: 'shield',
  pickaxe: 'pickaxe', miner: 'pickaxe', screen: 'monitor', music: 'music', focus: 'target', sun: 'sun', power: 'power', briefcase: 'briefcase', door: 'door-open',
};
export function guessLook(name: string, actions: ActionStep[] = []): { icon: string; color: string } {
  const l = automationLook({ name, actions });
  const sw = PALETTE.find((p) => p.key === l.color) ?? PALETTE[0];
  return { icon: SHORTCUT_LUCIDE[l.icon] ?? (l.icon === 'automation' ? 'zap' : l.icon), color: sw.hex };
}
