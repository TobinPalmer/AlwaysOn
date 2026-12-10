// Trigger + condition model for the builder. The server speaks a small generic language
// (schedule | metric{path,op,value,for_s} | event{topic,source,level,contains} | power | manual); the
// builder exposes friendly kinds (Time, Every N minutes, Sunset, PC starts, App closes, Updates…) and
// maps both ways. Anything that doesn't fit a friendly kind is kept verbatim as "Custom" so nothing
// is ever lost.
//
// How each friendly kind is expressed with what the agent supports today (crates/ao-extras/src/automations.rs):
//   time        schedule {time, weekdays}                      interval  schedule {cron: "*/N * * * *" | "0 */H * * *"}
//   sun         metric weather.current.is_day == false|true    boot      metric system.uptime_s < 600 (fires at agent start)
//   battery     metric system.battery.percent / power {on}     temp      metric system.gpu.0.temp_c / system.cpu.temp_c
//   idle        metric system.idle_s >= N                      app       metric windows contains "<name>"
//   app-close   event process contains "<exe> exited"          game      metric miner.rules.hold_reason contains "is running"
//   miner       metric miner.state == …                        miner-perf metric miner.coins.0.hashrate_drop == true | miner.earnings.net_daily_usd < X
//   network     metric vpn.connected / network.online / ssid   updates   metric packages.total_updates >= N
//   event       event {topic, source, level, contains}         manual    manual
// Kinds the agent can't express yet are listed with `unavailable` (shown greyed out, "Needs agent update").

import type { ActionStep, AutomationCondition, AutomationInput, AutomationTrigger, CompareOp, Weekday } from '$lib/types/extras';
import type { AutomationDraft } from '$lib/types/ai';
import type { IconName } from '$lib/ui/icons';
import { cap } from './catalog';
import { humanReason } from './reasons';

export type TriggerKind =
  | 'time'
  | 'interval'
  | 'sun'
  | 'tou'
  | 'boot'
  | 'wake'
  | 'battery'
  | 'temp'
  | 'idle'
  | 'app'
  | 'app-close'
  | 'game'
  | 'game-launch'
  | 'fullscreen'
  | 'miner'
  | 'miner-perf'
  | 'network'
  | 'geofence'
  | 'phone-location'
  | 'phone-battery'
  | 'phone-focus'
  | 'webhook'
  | 'updates'
  | 'event'
  | 'motion'
  | 'manual'
  | 'custom';

type Tint = 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
export interface TriggerKindMeta {
  kind: Exclude<TriggerKind, 'custom'>;
  title: string;
  hint: string;
  icon: IconName;
  tint: Tint;
  section: string;
  /** Can't be expressed by the agent yet: shown greyed out with this note. */
  unavailable?: string;
  /** Selectable, but relies on something outside the PC (the phone) or a newer agent: shown under the row. */
  note?: string;
}

export const TRIGGER_SECTIONS = ['Time', 'This PC', 'Apps & Games', 'My Phone', 'Miner', 'Network & Location', 'Events', 'Manual'] as const;

export const TRIGGER_KINDS: TriggerKindMeta[] = [
  { kind: 'time', title: 'Time of Day', hint: 'At a set time, on chosen days', icon: 'clock', tint: 'warn', section: 'Time' },
  { kind: 'interval', title: 'Every Few Minutes', hint: 'Repeats on an interval', icon: 'refresh', tint: 'warn', section: 'Time' },
  { kind: 'sun', title: 'Sunrise or Sunset', hint: 'From your local weather', icon: 'sunset', tint: 'warn', section: 'Time' },
  { kind: 'tou', title: 'Off-Peak Electricity', hint: 'When your cheap-rate window starts', icon: 'bolt', tint: 'warn', section: 'Time' },
  { kind: 'boot', title: 'PC Starts Up', hint: 'Shortly after boot', icon: 'power', tint: 'neutral', section: 'This PC' },
  { kind: 'wake', title: 'PC Wakes, Sleeps or Signs In', hint: 'Power and sign-in events', icon: 'sleep', tint: 'neutral', section: 'This PC', unavailable: 'Needs agent update' },
  { kind: 'idle', title: 'Idle', hint: 'Nobody uses the PC for a while', icon: 'moon', tint: 'accent', section: 'This PC' },
  { kind: 'battery', title: 'Battery', hint: 'Level or plugged in/out', icon: 'battery', tint: 'good', section: 'This PC' },
  { kind: 'temp', title: 'Temperature', hint: 'GPU or CPU gets hot', icon: 'thermometer', tint: 'bad', section: 'This PC' },
  { kind: 'app', title: 'App Opens', hint: 'When a program starts', icon: 'apps', tint: 'cool', section: 'Apps & Games' },
  { kind: 'app-close', title: 'App Closes', hint: 'When a program exits', icon: 'window', tint: 'cool', section: 'Apps & Games' },
  { kind: 'game-launch', title: 'Any Game Launches', hint: 'Any Steam, Epic or Xbox game', icon: 'gamepad', tint: 'cool', section: 'Apps & Games', note: 'Needs agent update to fire' },
  { kind: 'game', title: 'A Paused-List Game Starts', hint: 'Games on the miner’s pause list', icon: 'gamepad', tint: 'cool', section: 'Apps & Games' },
  { kind: 'fullscreen', title: 'Any Fullscreen Game', hint: 'Detects fullscreen apps', icon: 'screen', tint: 'cool', section: 'Apps & Games', unavailable: 'Needs agent update' },
  { kind: 'miner', title: 'Miner', hint: 'Starts, stops or errors', icon: 'miner', tint: 'good', section: 'Miner' },
  { kind: 'miner-perf', title: 'Hashrate or Profit Drops', hint: 'Mining stops paying off', icon: 'trending-down', tint: 'good', section: 'Miner' },
  { kind: 'network', title: 'Network', hint: 'Wi-Fi, VPN or internet changes', icon: 'wifi', tint: 'cool', section: 'Network & Location' },
  { kind: 'phone-location', title: 'I Leave or Arrive Home', hint: 'Your phone’s location', icon: 'location', tint: 'cool', section: 'My Phone', note: 'Set up once in the Shortcuts app' },
  { kind: 'phone-battery', title: 'Phone Battery Is Low', hint: 'When your phone drops below a level', icon: 'battery', tint: 'good', section: 'My Phone', note: 'Set up once in the Shortcuts app' },
  { kind: 'phone-focus', title: 'Phone Focus Changes', hint: 'Work, Sleep, Do Not Disturb…', icon: 'focus', tint: 'accent', section: 'My Phone', note: 'Set up once in the Shortcuts app' },
  { kind: 'webhook', title: 'Web Request', hint: 'A URL you can call from anywhere', icon: 'link', tint: 'cool', section: 'Network & Location', unavailable: 'Needs agent update' },
  { kind: 'updates', title: 'Updates Available', hint: 'When packages need updating', icon: 'package', tint: 'accent', section: 'Events' },
  { kind: 'event', title: 'Something Happens', hint: 'Alerts, devices, VPN, apps…', icon: 'bell', tint: 'bad', section: 'Events' },
  { kind: 'motion', title: 'Camera Sees Motion', hint: 'Motion or sound on the webcam', icon: 'video', tint: 'bad', section: 'Events', unavailable: 'Needs agent update' },
  { kind: 'manual', title: 'Only When I Run It', hint: 'No automatic trigger', icon: 'hand', tint: 'neutral', section: 'Manual' },
];

export const WEEKDAYS: { v: Weekday; s: string; l: string }[] = [
  { v: 'mon', s: 'M', l: 'Monday' },
  { v: 'tue', s: 'T', l: 'Tuesday' },
  { v: 'wed', s: 'W', l: 'Wednesday' },
  { v: 'thu', s: 'T', l: 'Thursday' },
  { v: 'fri', s: 'F', l: 'Friday' },
  { v: 'sat', s: 'S', l: 'Saturday' },
  { v: 'sun', s: 'S', l: 'Sunday' },
];

export const PATH = {
  battery: 'system.battery.percent',
  gpuTemp: 'system.gpu.0.temp_c',
  cpuTemp: 'system.cpu.temp_c',
  miner: 'miner.state',
  windows: 'windows',
  idle: 'system.idle_s',
  ssid: 'network.ssid',
  online: 'network.online',
  vpn: 'vpn.connected',
  uptime: 'system.uptime_s',
  isDay: 'weather.current.is_day',
  updates: 'packages.total_updates',
  hashDrop: 'miner.coins.0.hashrate_drop',
  profit: 'miner.earnings.net_daily_usd',
  hold: 'miner.rules.hold_reason',
  perf: 'perf.mode',
  /** any Steam / Epic / Xbox game in the foreground (needs agent support: games.running) */
  game: 'games.running',
};

/** Phone-side triggers arrive as hub events on this topic, posted by an iOS Shortcuts automation through the phone webhook. */
export const PHONE_TOPIC = 'phone';
export const FOCUS_MODES = ['Do Not Disturb', 'Work', 'Sleep', 'Personal', 'Gaming'] as const;

/** "PC starts up" = uptime under this many seconds (the agent also fires when it starts with the condition true). */
export const BOOT_WINDOW_S = 600;

// ---------------------------------------------------------------- event catalog

export interface EventPreset {
  id: string;
  title: string;
  group: string;
  icon: IconName;
  topic: string;
  source?: string;
  level?: string;
  contains?: string;
}

/** Known events the agent publishes (hub topics `alert`, `timeline`, `process`), grouped for the picker. */
export const EVENT_CATALOG: EventPreset[] = [
  { id: 'updates', title: 'Updates finish', group: 'Updates', icon: 'package', topic: 'alert', source: 'packages', contains: 'finished' },
  { id: 'updates-found', title: 'New updates are found', group: 'Updates', icon: 'package', topic: 'alert', source: 'packages', contains: 'available' },
  { id: 'miner-error', title: 'The miner reports an error', group: 'Miner', icon: 'miner', topic: 'alert', source: 'miner', level: 'error' },
  { id: 'miner-alert', title: 'Any miner alert', group: 'Miner', icon: 'miner', topic: 'alert', source: 'miner' },
  { id: 'app-start', title: 'Any app starts', group: 'Apps', icon: 'apps', topic: 'process', contains: 'started' },
  { id: 'app-exit', title: 'Any app quits', group: 'Apps', icon: 'window', topic: 'process', contains: 'exited' },
  { id: 'vpn-on', title: 'VPN connects', group: 'Network & Devices', icon: 'vpn', topic: 'timeline', source: 'vpn', contains: 'VPN connected' },
  { id: 'vpn-off', title: 'VPN disconnects', group: 'Network & Devices', icon: 'vpn', topic: 'timeline', source: 'vpn', contains: 'VPN disconnected' },
  { id: 'bt-on', title: 'A Bluetooth device connects', group: 'Network & Devices', icon: 'bluetooth', topic: 'timeline', source: 'bluetooth', contains: ' connected' },
  { id: 'bt-off', title: 'A Bluetooth device disconnects', group: 'Network & Devices', icon: 'bluetooth', topic: 'timeline', source: 'bluetooth', contains: 'disconnected' },
  { id: 'speedtest', title: 'A speed test finishes', group: 'Network & Devices', icon: 'speedtest', topic: 'timeline', source: 'network', contains: 'Speed test' },
  { id: 'camera-on', title: 'The camera turns on', group: 'Network & Devices', icon: 'camera', topic: 'timeline', source: 'camera', contains: 'Camera turned on' },
  { id: 'agent-start', title: 'AlwaysOn starts on the PC', group: 'This PC', icon: 'power', topic: 'timeline', source: 'agent', contains: 'agent started' },
  { id: 'awake-end', title: 'Keep awake ends', group: 'This PC', icon: 'sun', topic: 'timeline', source: 'power', contains: 'Keep awake expired' },
  { id: 'auto-failed', title: 'An automation fails', group: 'Alerts', icon: 'automation', topic: 'alert', source: 'automations', level: 'error' },
  { id: 'usage-alert', title: 'AI usage runs low', group: 'Alerts', icon: 'chart', topic: 'alert', source: 'usage' },
  { id: 'any-warning', title: 'Any warning alert', group: 'Alerts', icon: 'warning', topic: 'alert', level: 'warning' },
  { id: 'any-error', title: 'Any error alert', group: 'Alerts', icon: 'warning', topic: 'alert', level: 'error' },
];
/** @deprecated kept for older imports: use EVENT_CATALOG. */
export const EVENT_PRESETS = EVENT_CATALOG;

/** Friendly names + icons for timeline sources (used for "recent activity" event suggestions). */
export const SOURCE_META: Record<string, { title: string; icon: IconName }> = {
  miner: { title: 'Miner', icon: 'miner' },
  power: { title: 'Power', icon: 'power' },
  screen: { title: 'Screen', icon: 'screen' },
  mic: { title: 'Microphone', icon: 'mic' },
  ai: { title: 'AI', icon: 'sparkle' },
  network: { title: 'Network', icon: 'network' },
  camera: { title: 'Camera', icon: 'camera' },
  vpn: { title: 'VPN', icon: 'vpn' },
  perf: { title: 'Performance', icon: 'gauge' },
  packages: { title: 'Updates', icon: 'package' },
  automations: { title: 'Automations', icon: 'automation' },
  processes: { title: 'Processes', icon: 'activity' },
  desktop: { title: 'Desktop', icon: 'laptop' },
  clipboard: { title: 'Clipboard', icon: 'clipboard' },
  bluetooth: { title: 'Bluetooth', icon: 'bluetooth' },
  auth: { title: 'Sign-in', icon: 'shield' },
  shortcuts: { title: 'Shortcuts', icon: 'shortcut' },
  shell: { title: 'Terminal', icon: 'terminal' },
  files: { title: 'Files', icon: 'folder' },
  windows: { title: 'Windows', icon: 'window' },
  usage: { title: 'AI usage', icon: 'chart' },
  audio: { title: 'Audio', icon: 'volume' },
  apps: { title: 'Apps', icon: 'apps' },
  alerts: { title: 'Alerts', icon: 'bell' },
  agent: { title: 'AlwaysOn', icon: 'power' },
};

type EventLike = { topic: string; source?: string; level?: string; contains?: string };
export function matchEvent(t: EventLike): EventPreset | undefined {
  const eq = (a?: string, b?: string) => (a || undefined) === (b || undefined);
  return EVENT_CATALOG.find((e) => e.topic === t.topic && eq(e.source, t.source) && eq(e.contains, t.contains) && eq(e.level, t.level));
}

/** Process event pattern for "<exe> exited". */
export const exitPattern = (exe: string) => `${exe.trim()} exited`;
export const exitExe = (contains?: string) => (contains ?? '').replace(/\s*exited$/i, '').trim();

// ---------------------------------------------------------------- kinds

/** "*\/15 * * * *" → 15, "0 *\/2 * * *" → 120, "0 * * * *" → 60. */
export function cronInterval(cron: string | undefined): number | null {
  const f = (cron ?? '').trim().split(/\s+/);
  if (f.length !== 5 || f[2] !== '*' || f[3] !== '*' || f[4] !== '*') return null;
  const m = /^\*\/(\d+)$/.exec(f[0]);
  if (m && f[1] === '*') return Number(m[1]);
  if (f[0] === '0' && f[1] === '*') return 60;
  const h = /^\*\/(\d+)$/.exec(f[1]);
  if (h && /^\d+$/.test(f[0])) return Number(h[1]) * 60;
  return null;
}
export function intervalCron(min: number): string {
  const m = Math.max(1, Math.round(min));
  if (m < 60) return `*/${m} * * * *`;
  const h = Math.max(1, Math.round(m / 60));
  return h === 1 ? '0 * * * *' : `0 */${h} * * *`;
}

const isFalse = (v: unknown) => v === false || v === 'false' || v === 0;

export function kindOf(t: AutomationTrigger): TriggerKind {
  switch (t.type) {
    case 'schedule':
      return t.cron && cronInterval(t.cron) !== null ? 'interval' : 'time';
    case 'power':
      return 'battery';
    case 'manual':
      return 'manual';
    case 'event':
      if (t.topic === PHONE_TOPIC) return t.source === 'battery' ? 'phone-battery' : t.source === 'focus' ? 'phone-focus' : 'phone-location';
      if (t.topic === 'process' && !t.source && /\S\s*exited$/i.test(t.contains ?? '') && exitExe(t.contains)) return 'app-close';
      return 'event';
    case 'metric':
      if (t.path === PATH.battery) return 'battery';
      if (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp) return 'temp';
      if (t.path === PATH.miner) return 'miner';
      if (t.path === PATH.windows && t.op === 'contains') return 'app';
      if (t.path === PATH.idle) return 'idle';
      if (t.path === PATH.ssid || t.path === PATH.online || t.path === PATH.vpn) return 'network';
      if (t.path === PATH.isDay && (t.op === '==' || t.op === '!=')) return 'sun';
      if (t.path === PATH.uptime && t.op.startsWith('<')) return 'boot';
      if (t.path === PATH.updates && t.op.startsWith('>')) return 'updates';
      if (t.path === PATH.hold && t.op === 'contains') return 'game';
      if (t.path === PATH.game) return 'game-launch';
      if (t.path === PATH.hashDrop || t.path === PATH.profit) return 'miner-perf';
      return 'custom';
  }
}

export function defaultTrigger(kind: TriggerKind): AutomationTrigger {
  switch (kind) {
    case 'time':
      return { type: 'schedule', time: '23:00', weekdays: [] };
    case 'tou':
      return { type: 'schedule', time: '23:00', weekdays: [] };
    case 'interval':
      return { type: 'schedule', cron: intervalCron(15) };
    case 'sun':
      return { type: 'metric', path: PATH.isDay, op: '==', value: false, for_s: 0 };
    case 'boot':
      return { type: 'metric', path: PATH.uptime, op: '<', value: BOOT_WINDOW_S, for_s: 0 };
    case 'battery':
      return { type: 'metric', path: PATH.battery, op: '<=', value: 20, for_s: 0 };
    case 'temp':
      return { type: 'metric', path: PATH.gpuTemp, op: '>', value: 80, for_s: 60 };
    case 'miner':
      return { type: 'metric', path: PATH.miner, op: '==', value: 'stopped', for_s: 0 };
    case 'miner-perf':
      return { type: 'metric', path: PATH.hashDrop, op: '==', value: true, for_s: 300 };
    case 'app':
      return { type: 'metric', path: PATH.windows, op: 'contains', value: 'steam', for_s: 0 };
    case 'app-close':
      return { type: 'event', topic: 'process', contains: exitPattern('steam.exe') };
    case 'game':
      return { type: 'metric', path: PATH.hold, op: 'contains', value: 'is running', for_s: 0 };
    case 'game-launch':
      return { type: 'metric', path: PATH.game, op: '==', value: true, for_s: 0 };
    case 'phone-location':
      return { type: 'event', topic: PHONE_TOPIC, source: 'location', contains: 'left home' };
    case 'phone-battery':
      return { type: 'event', topic: PHONE_TOPIC, source: 'battery', contains: 'below 20%' };
    case 'phone-focus':
      return { type: 'event', topic: PHONE_TOPIC, source: 'focus', contains: 'Work on' };
    case 'idle':
      return { type: 'metric', path: PATH.idle, op: '>=', value: 900, for_s: 0 };
    case 'network':
      return { type: 'metric', path: PATH.vpn, op: '==', value: false, for_s: 0 };
    case 'updates':
      return { type: 'metric', path: PATH.updates, op: '>=', value: 5, for_s: 0 };
    case 'event':
      return { type: 'event', topic: 'alert', source: 'packages', contains: 'finished' };
    case 'manual':
      return { type: 'manual' };
    default:
      return { type: 'metric', path: 'system.cpu.usage', op: '>', value: 90, for_s: 60 };
  }
}

// ---------------------------------------------------------------- sentences

/** "23:00" → locale time ("11:00 PM"). */
export function hm(s: string | undefined) {
  if (!s) return '';
  const [h, m] = s.split(':').map(Number);
  if (!Number.isFinite(h)) return s;
  const d = new Date();
  d.setHours(h, m || 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function daysText(days: Weekday[] | undefined) {
  if (!days?.length || days.length === 7) return 'every day';
  const set = new Set(days);
  if (set.size === 5 && !set.has('sat') && !set.has('sun')) return 'on weekdays';
  if (set.size === 2 && set.has('sat') && set.has('sun')) return 'on weekends';
  // one circular run of 3+ days → "Sun–Thu"
  const on = (i: number) => set.has(DOW[((i % 7) + 7) % 7] as Weekday);
  if (set.size >= 3) {
    const start = [0, 1, 2, 3, 4, 5, 6].find((i) => on(i) && !on(i - 1));
    if (start !== undefined) {
      let len = 0;
      while (len < 7 && on(start + len)) len++;
      if (len === set.size) return `${SHORT[start]}–${SHORT[(start + len - 1) % 7]}`;
    }
  }
  return 'on ' + WEEKDAYS.filter((d) => set.has(d.v)).map((d) => d.l.slice(0, 3)).join(', ');
}

const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** 15 → "15 minutes", 60 → "hour", 120 → "2 hours". */
export function everyText(min: number) {
  if (min < 60) return `${min} minutes`;
  const h = Math.round(min / 60);
  return h === 1 ? 'hour' : `${h} hours`;
}

/** Plain-English for the common 5-field crons ("0 3 * * sun" → "Sundays at 3:00 AM"). */
export function cronText(cron: string) {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return `Cron ${cron}`;
  const [mi, h, dom, mon, dow] = f;
  if (/^\d+$/.test(mi) && /^\d+$/.test(h) && dom === '*' && mon === '*') {
    const at = hm(`${h}:${mi.padStart(2, '0')}`);
    if (dow === '*') return `Every day at ${at}`;
    const days = dow.split(',').flatMap((d) => {
      const r = /^(\d)-(\d)$/.exec(d);
      if (r) return Array.from({ length: Number(r[2]) - Number(r[1]) + 1 }, (_, k) => DOW[(Number(r[1]) + k) % 7]);
      return [/^\d$/.test(d) ? DOW[Number(d) % 7] : d.toLowerCase().slice(0, 3)];
    });
    return `${cap(daysText(days as Weekday[]).replace(/^on /, ''))} at ${at}`;
  }
  const every = cronInterval(cron);
  if (every !== null) return `Every ${everyText(every)}`;
  return `Cron ${cron}`;
}

/** "30 7 * * 1-5" → { time: '07:30', weekdays: [...] } when the cron is a plain daily/weekly time; else null. */
export function cronToSimple(cron: string): { time: string; weekdays: Weekday[] } | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, h, dom, mon, dow] = f;
  if (!/^\d+$/.test(mi) || !/^\d+$/.test(h) || dom !== '*' || mon !== '*') return null;
  const time = `${h.padStart(2, '0')}:${mi.padStart(2, '0')}`;
  if (dow === '*') return { time, weekdays: [] };
  const out: Weekday[] = [];
  for (const part of dow.toLowerCase().split(',')) {
    const r = /^(\w+)-(\w+)$/.exec(part);
    const idx = (s: string) => (/^\d$/.test(s) ? Number(s) % 7 : DOW.indexOf(s.slice(0, 3)));
    if (r) {
      const a = idx(r[1]);
      const b = idx(r[2]);
      if (a < 0 || b < 0) return null;
      for (let i = a; i !== (b + 1) % 7; i = (i + 1) % 7) out.push(DOW[i] as Weekday);
      if (a === (b + 1) % 7) return null;
    } else {
      const i = idx(part);
      if (i < 0) return null;
      out.push(DOW[i] as Weekday);
    }
  }
  return { time, weekdays: [...new Set(out)] };
}

const opWord: Record<CompareOp, string> = { '>': 'above', '>=': 'at or above', '<': 'below', '<=': 'at or below', '==': 'is', '!=': 'is not', contains: 'contains' };
const MINER_WORD: Record<string, string> = { mining: 'starts mining', stopped: 'stops', paused: 'pauses', error: 'hits an error', retrying: 'starts retrying' };

/** 0 → '', 45 → ' for 45 s', 300 → ' for 5 min', 5400 → ' for 1.5 hr'. */
export function durText(s: number) {
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
  const h = s / 3600;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hr`;
}
function forText(s?: number) {
  return s ? ` for ${durText(s)}` : '';
}

export function triggerText(t: AutomationTrigger): string {
  switch (t.type) {
    case 'schedule':
      if (t.cron) return cronText(t.cron);
      return `${cap(daysText(t.weekdays).replace(/^on /, ''))} at ${hm(t.time)}`;
    case 'power':
      return t.on === 'battery' ? 'When unplugged' : t.on === 'plugged' ? 'When plugged in' : 'When power source changes';
    case 'manual':
      return 'Only when run manually';
    case 'event': {
      if (t.topic === PHONE_TOPIC) return phoneText(t.source, t.contains);
      if (kindOf(t) === 'app-close') return `When ${appName(exitExe(t.contains))} closes`;
      const p = matchEvent(t);
      if (p) return `When ${p.title[0].toLowerCase()}${p.title.slice(1)}`;
      const who = t.source ? (SOURCE_META[t.source]?.title ?? t.source) : t.topic;
      return `When ${who} ${t.contains ? `mentions “${t.contains.trim()}”` : t.level ? `sends a ${t.level}` : 'posts an event'}`;
    }
    case 'metric': {
      const v = t.value;
      if (t.path === PATH.battery) return `When battery ${t.op.startsWith('<') ? 'drops to' : 'reaches'} ${v}%`;
      if (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp) return `When ${t.path === PATH.gpuTemp ? 'GPU' : 'CPU'} is ${opWord[t.op]} ${v}°C${forText(t.for_s)}`;
      if (t.path === PATH.miner) return `When the miner ${t.op === '!=' ? `leaves “${v}”` : (MINER_WORD[String(v)] ?? `is ${v}`)}`;
      if (t.path === PATH.windows) return `When ${appName(String(v))} opens`;
      if (t.path === PATH.idle) return `When idle for ${Math.round(Number(v) / 60)} min`;
      if (t.path === PATH.vpn) return isFalse(v) ? 'When the VPN disconnects' : 'When the VPN connects';
      if (t.path === PATH.online) return isFalse(v) ? 'When the internet goes down' : 'When the internet comes back';
      if (t.path === PATH.ssid) return `When Wi-Fi ${t.op === '!=' ? 'leaves' : 'joins'} “${v}”`;
      if (t.path === PATH.isDay) return (t.op === '!=') !== isFalse(v) ? 'At sunset' : 'At sunrise';
      if (t.path === PATH.uptime) return 'When the PC starts up';
      if (t.path === PATH.updates) return `When ${v} or more updates are waiting`;
      if (t.path === PATH.hold) return 'When a game starts';
      if (t.path === PATH.game) return 'When any Steam, Epic or Xbox game launches';
      if (t.path === PATH.hashDrop) return `When the hashrate drops${forText(t.for_s)}`;
      if (t.path === PATH.profit) return `When mining profit falls below $${Number(v).toFixed(2)}/day${forText(t.for_s)}`;
      return `When ${t.path} ${opWord[t.op]} ${JSON.stringify(v)}${forText(t.for_s)}`;
    }
  }
}

/**
 * One-line header for the When card while its inline controls are showing: the controls already
 * spell out the details (hold time, exact op), so the header only names the gist ("GPU above 85°C").
 * Falls back to the full sentence for kinds whose controls don't repeat it.
 */
export function triggerHeadline(t: AutomationTrigger): string {
  if (t.type === 'metric') {
    const v = t.value;
    const below = t.op.startsWith('<');
    if (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp) return `${t.path === PATH.gpuTemp ? 'GPU' : 'CPU'} ${below ? 'below' : 'above'} ${v}°C`;
    if (t.path === PATH.battery) return `Battery ${below ? 'drops to' : 'reaches'} ${v}%`;
    if (t.path === PATH.idle) return `Idle for ${Math.round(Number(v) / 60)} min`;
    if (t.path === PATH.profit) return `Profit below $${Number(v).toFixed(2)}/day`;
    if (t.path === PATH.hashDrop) return 'Hashrate drops';
  }
  return triggerText(t);
}

/** Process / window names → how the app spells itself (instead of title-casing "obs64" into "Obs64"). */
const APP_NAMES: [RegExp, string][] = [
  [/^obs(64|32)?$|^obs[ -]?studio$/, 'OBS'],
  [/^code$|^vs ?code$|^visual studio code$/, 'VS Code'],
  [/^devenv$|^visual studio$/, 'Visual Studio'],
  [/^steam(webhelper)?$/, 'Steam'],
  [/^nicehash( ?(miner|quickminer))?$|^excavator$/, 'NiceHash'],
  [/^discord(ptb|canary)?$/, 'Discord'],
  [/^chrome$|^google chrome$/, 'Chrome'],
  [/^msedge$|^edge$/, 'Edge'],
  [/^firefox$/, 'Firefox'],
  [/^brave$/, 'Brave'],
  [/^spotify$/, 'Spotify'],
  [/^epicgameslauncher$|^epic( games)?$/, 'Epic Games'],
  [/^battle\.?net$/, 'Battle.net'],
  [/^xbox(app|pcapp)?$|^gamingservices$/, 'Xbox'],
  [/^eadesktop$|^origin$|^ea( app)?$/, 'EA app'],
  [/^ubisoftconnect$|^upc$/, 'Ubisoft Connect'],
  [/^riotclientservices$|^riot( client)?$/, 'Riot Client'],
  [/^valorant(-win64-shipping)?$/, 'Valorant'],
  [/^cs2$|^csgo$/, 'Counter-Strike 2'],
  [/^dota2$|^dota ?2$/, 'Dota 2'],
  [/^minecraft(launcher)?$|^javaw$/, 'Minecraft'],
  [/^fortnite(client-win64-shipping)?$/, 'Fortnite'],
  [/^leagueclient$|^league of legends$/, 'League of Legends'],
  [/^vlc$/, 'VLC'],
  [/^zoom$/, 'Zoom'],
  [/^ms-?teams$|^teams$/, 'Teams'],
  [/^slack$/, 'Slack'],
  [/^photoshop$/, 'Photoshop'],
  [/^adobe premiere pro$|^premiere ?pro$/, 'Premiere Pro'],
  [/^afterfx$|^after effects$/, 'After Effects'],
  [/^davinci ?resolve$|^resolve$/, 'DaVinci Resolve'],
  [/^blender$/, 'Blender'],
  [/^unity( hub)?$/, 'Unity'],
  [/^unrealeditor$|^ue[45]editor$/, 'Unreal Editor'],
  [/^handbrake$/, 'HandBrake'],
  [/^armourycrate(\.service)?$|^armoury crate$/, 'Armoury Crate'],
  [/^msiafterburner$|^afterburner$/, 'MSI Afterburner'],
  [/^hwinfo(64)?$/, 'HWiNFO'],
  [/^cpuz$|^cpu-z$/, 'CPU-Z'],
  [/^gpuz$|^gpu-z$/, 'GPU-Z'],
  [/^plex( media server)?$/, 'Plex'],
  [/^qbittorrent$/, 'qBittorrent'],
  [/^iTunes$/i, 'iTunes'],
  [/^powershell$|^pwsh$/, 'PowerShell'],
  [/^windowsterminal$|^wt$/, 'Windows Terminal'],
  [/^explorer$/, 'File Explorer'],
  [/^notepad\+\+$/, 'Notepad++'],
  [/^winword$/, 'Word'],
  [/^excel$/, 'Excel'],
  [/^powerpnt$/, 'PowerPoint'],
  [/^outlook$|^olk$/, 'Outlook'],
];

export function appName(v: string) {
  const s = v.replace(/\.exe$/i, '').trim();
  if (!s) return 'an app';
  const low = s.toLowerCase();
  for (const [re, name] of APP_NAMES) if (re.test(low)) return name;
  // already has its own casing ("NiceHash", "qBittorrent") → keep it
  if (s !== low) return s;
  return s[0].toUpperCase() + s.slice(1);
}

/** "When you leave home" / "When your phone battery drops below 20%" / "When Work Focus turns on" */
export function phoneText(source?: string, contains?: string): string {
  const c = (contains ?? '').trim();
  if (source === 'battery') {
    const pct = /(\d+)\s*%/.exec(c)?.[1];
    return `When your phone battery drops below ${pct ?? 20}%`;
  }
  if (source === 'focus') {
    const m = /^(.*?)\s+(on|off)$/i.exec(c);
    const focus = m?.[1] || 'a Focus';
    return `When ${focus} Focus turns ${m?.[2]?.toLowerCase() === 'off' ? 'off' : 'on'}`;
  }
  return /arriv/i.test(c) ? 'When you arrive home' : 'When you leave home';
}

const PERF_WORD: Record<string, string> = { silent: 'Silent', balanced: 'Balanced', turbo: 'Turbo' };

export function conditionText(c: AutomationCondition): string {
  switch (c.type) {
    case 'time':
      return `Between ${hm(c.from)} and ${hm(c.to)}${c.weekdays?.length ? ` ${daysText(c.weekdays)}` : ''}`;
    case 'power':
      return c.on === 'battery' ? 'On battery' : c.on === 'plugged' ? 'On AC power' : 'Any power source';
    case 'metric': {
      if (c.path === PATH.miner) return `Miner ${c.op === '!=' ? 'is not' : 'is'} ${c.value}`;
      if (c.path === PATH.battery) return `Battery ${opWord[c.op]} ${c.value}%`;
      if (c.path === PATH.windows) return c.op === 'contains' ? `${appName(String(c.value))} is open` : `Windows ${opWord[c.op]} ${JSON.stringify(c.value)}`;
      if (c.path === PATH.vpn) return isFalse(c.value) !== (c.op === '!=') ? 'VPN is off' : 'VPN is connected';
      if (c.path === PATH.online) return isFalse(c.value) ? 'Internet is down' : 'Internet is up';
      if (c.path === PATH.perf) return `Performance mode ${c.op === '!=' ? 'is not' : 'is'} ${PERF_WORD[String(c.value)] ?? c.value}`;
      if (c.path === PATH.idle) return c.op.startsWith('<') ? `Someone used the PC in the last ${Math.round(Number(c.value) / 60)} min` : `Away for ${Math.round(Number(c.value) / 60)} min or more`;
      if (c.path === PATH.hold) return 'A game is running';
      if (c.path === PATH.ssid) return `On Wi-Fi “${c.value}”`;
      return `${c.path} ${opWord[c.op]} ${JSON.stringify(c.value)}`;
    }
  }
}

export interface ConditionPreset {
  id: string;
  title: string;
  icon: IconName;
  tint: Tint;
  section: string;
  make: () => AutomationCondition;
}

export const CONDITION_PRESETS: ConditionPreset[] = [
  { id: 'time', title: 'Time Is Between', icon: 'clock', tint: 'warn', section: 'Time', make: () => ({ type: 'time', from: '22:00', to: '07:00' }) },
  { id: 'work-hours', title: 'Only Between 9 AM–5 PM, Weekdays', icon: 'briefcase', tint: 'warn', section: 'Time', make: () => ({ type: 'time', from: '09:00', to: '17:00', weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] }) },
  { id: 'offpeak', title: 'During Off-Peak Hours', icon: 'bolt', tint: 'warn', section: 'Time', make: () => ({ type: 'time', from: '23:00', to: '07:00' }) },
  { id: 'away', title: 'I’m Away (PC Idle)', icon: 'moon', tint: 'accent', section: 'Me', make: () => ({ type: 'metric', path: PATH.idle, op: '>=', value: 600 }) },
  { id: 'here', title: 'I’m Using the PC', icon: 'user', tint: 'accent', section: 'Me', make: () => ({ type: 'metric', path: PATH.idle, op: '<', value: 300 }) },
  { id: 'plugged', title: 'On AC Power', icon: 'battery-charging', tint: 'good', section: 'Power', make: () => ({ type: 'power', on: 'plugged' }) },
  { id: 'battery', title: 'On Battery', icon: 'battery', tint: 'good', section: 'Power', make: () => ({ type: 'power', on: 'battery' }) },
  { id: 'battery-above', title: 'Battery Is Above…', icon: 'gauge', tint: 'good', section: 'Power', make: () => ({ type: 'metric', path: PATH.battery, op: '>', value: 50 }) },
  { id: 'perf', title: 'Performance Mode Is…', icon: 'gauge', tint: 'warn', section: 'Power', make: () => ({ type: 'metric', path: PATH.perf, op: '==', value: 'turbo' }) },
  { id: 'game', title: 'A Game Is Running', icon: 'gamepad', tint: 'cool', section: 'Apps', make: () => ({ type: 'metric', path: PATH.hold, op: 'contains', value: 'is running' }) },
  { id: 'app', title: 'An App Is Open', icon: 'apps', tint: 'cool', section: 'Apps', make: () => ({ type: 'metric', path: PATH.windows, op: 'contains', value: 'steam' }) },
  { id: 'mining', title: 'Miner Is Running', icon: 'miner', tint: 'good', section: 'Miner & Network', make: () => ({ type: 'metric', path: PATH.miner, op: '==', value: 'mining' }) },
  { id: 'vpn', title: 'VPN Is Connected', icon: 'vpn', tint: 'cool', section: 'Miner & Network', make: () => ({ type: 'metric', path: PATH.vpn, op: '==', value: true }) },
  { id: 'online', title: 'Internet Is Up', icon: 'wifi', tint: 'cool', section: 'Miner & Network', make: () => ({ type: 'metric', path: PATH.online, op: '==', value: true }) },
];

// ---------------------------------------------------------------- trigger ↔ condition fit

const toMin = (s: string | undefined) => {
  const [h, m] = (s ?? '').split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (m || 0) : null;
};

/** A schedule trigger reduced to one time of day + days (empty = every day), when it is one. */
export function scheduleTime(t: AutomationTrigger): { min: number; days: Weekday[] } | null {
  if (t.type !== 'schedule') return null;
  const s = t.cron ? cronToSimple(t.cron) : { time: t.time ?? '', weekdays: t.weekdays ?? [] };
  if (!s) return null;
  const min = toMin(s.time);
  return min === null ? null : { min, days: s.weekdays };
}

/** `min` (minutes after midnight) falls inside [from, to), windows may wrap past midnight; from == to is all day. */
function inWindow(min: number, from: string, to: string) {
  const a = toMin(from);
  const b = toMin(to);
  if (a === null || b === null || a === b) return true;
  return a < b ? min >= a && min < b : min >= a || min < b;
}

const ALL_DAYS: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const dayList = (d?: Weekday[]) => (d?.length ? d : ALL_DAYS);
const windowText = (from: string, to: string) => `${hm(from)}–${hm(to)}`;
const eqTrue = (op: CompareOp, v: unknown) => (op === '!=') === isFalse(v);

/**
 * Why this condition can never be true at the moment the trigger fires (so the automation would never run),
 * or null when they fit. Shared by the editor checks, the composer and the condition suggestions.
 */
export function conditionClash(t: AutomationTrigger, c: AutomationCondition): string | null {
  const st = scheduleTime(t);
  if (st && c.type === 'time') {
    const days = dayList(c.weekdays);
    if (!dayList(st.days).some((d) => days.includes(d))) return `It runs ${daysText(st.days)}, but this condition only allows ${daysText(c.weekdays).replace(/^on /, '')}, so it would never run.`;
    const at = `${String(Math.floor(st.min / 60)).padStart(2, '0')}:${String(st.min % 60).padStart(2, '0')}`;
    if (!inWindow(st.min, c.from, c.to)) return `It runs at ${hm(at)}, outside ${windowText(c.from, c.to)}, so it would never run.`;
    return null;
  }
  if (t.type === 'power' && c.type === 'power' && t.on !== 'change' && c.on !== 'change' && t.on !== c.on)
    return t.on === 'battery' ? 'It runs when the PC is unplugged, but this condition needs AC power.' : 'It runs when the PC is plugged in, but this condition needs battery power.';
  if (t.type !== 'metric' || c.type !== 'metric' || t.path !== c.path) return null;
  // same reading on both sides
  if (t.path === PATH.miner && t.op === '==') {
    const ok = c.op === '!=' ? String(c.value) !== String(t.value) : c.op !== '==' || String(c.value) === String(t.value);
    return ok ? null : `It runs when the miner ${MINER_WORD[String(t.value)] ?? `is ${t.value}`}, but this condition needs it to be ${c.op === '!=' ? `anything but ${c.value}` : c.value}.`;
  }
  if (t.path === PATH.idle && t.op.startsWith('>') && c.op.startsWith('<') && Number(c.value) <= Number(t.value))
    return `It runs after ${Math.round(Number(t.value) / 60)} min idle, but this condition needs someone to have used the PC in the last ${Math.round(Number(c.value) / 60)} min.`;
  if ((t.path === PATH.vpn || t.path === PATH.online) && (t.op === '==' || t.op === '!=') && (c.op === '==' || c.op === '!=') && eqTrue(t.op, t.value) !== eqTrue(c.op, c.value)) {
    const what = t.path === PATH.vpn ? 'the VPN' : 'the internet';
    return eqTrue(t.op, t.value) ? `It runs when ${what} comes up, but this condition needs it down.` : `It runs when ${what} goes down, but this condition needs it up.`;
  }
  if (t.path === PATH.battery && typeof t.value === 'number' && typeof c.value === 'number') {
    if (t.op.startsWith('<') && c.op.startsWith('>') && c.value >= t.value) return `It runs when the battery drops to ${t.value}%, but this condition needs it above ${c.value}%.`;
    if (t.op.startsWith('>') && c.op.startsWith('<') && c.value <= t.value) return `It runs when the battery reaches ${t.value}%, but this condition needs it below ${c.value}%.`;
  }
  return null;
}

/** Chip copy for the suggested conditions ("Only …"). */
const SUGGEST_LABEL: Record<string, () => string> = {
  // short chip labels (the section header already says "Only If"): three fit on one line
  'work-hours': () => 'Work Hours',
  offpeak: () => 'Off-Peak',
  plugged: () => 'On AC',
  battery: () => 'On Battery',
  here: () => 'At the PC',
  away: () => 'Away',
  mining: () => 'While Mining',
  game: () => 'While Gaming',
  vpn: () => 'On VPN',
  online: () => 'Online',
};

const sameCondition = (a: AutomationCondition, b: AutomationCondition) => {
  if (a.type !== b.type) return false;
  if (a.type === 'time' && b.type === 'time') return true; // one time window is enough
  if (a.type === 'power' && b.type === 'power') return true; // "On AC" and "On battery" exclude each other
  return a.type === 'metric' && b.type === 'metric' && a.path === b.path;
};

export interface ConditionSuggestion {
  preset: ConditionPreset;
  label: string;
}

/**
 * One-tap "Only If" ideas that fit this trigger and these steps: never one the trigger contradicts or makes
 * pointless, never one that's already there, ranked by what the steps touch. Real condition kinds only.
 */
export function suggestConditions(t: AutomationTrigger | undefined, actions: ActionStep[] = [], have: AutomationCondition[] = [], max = 3): ConditionSuggestion[] {
  const kind: TriggerKind = t ? kindOf(t) : 'custom';
  const ids = (() => {
    switch (kind) {
      case 'time':
      case 'tou':
      case 'interval':
        // a schedule already says when: no time windows
        return ['plugged', 'here', 'away', 'mining'];
      case 'sun':
        return ['plugged', 'here', 'away', 'mining'];
      case 'temp':
      case 'miner-perf':
        return ['mining', 'plugged', 'away', 'here'];
      case 'battery':
        return ['away', 'mining', 'here', 'work-hours'];
      case 'idle':
        return ['mining', 'plugged', 'offpeak', 'work-hours'];
      case 'miner':
        return ['plugged', 'away', 'here', 'work-hours'];
      case 'app':
      case 'app-close':
      case 'game':
      case 'game-launch':
        return ['plugged', 'mining', 'work-hours', 'battery'];
      case 'boot':
        return ['work-hours', 'plugged', 'here'];
      case 'network':
        return ['away', 'plugged', 'work-hours', 'vpn', 'online'];
      case 'manual':
        return ['plugged', 'here'];
      default:
        return ['work-hours', 'plugged', 'here', 'away'];
    }
  })();

  // pointless next to this trigger (the trigger itself already implies or rules it out)
  const skip = new Set<string>();
  if (kind === 'battery') skip.add('plugged').add('battery');
  if (kind === 'idle') skip.add('here').add('away');
  if (kind === 'miner' || kind === 'miner-perf') skip.add('mining');
  if (kind === 'game' || kind === 'game-launch') skip.add('game');
  if (t?.type === 'metric' && t.path === PATH.vpn) skip.add('vpn');
  if (t?.type === 'metric' && t.path === PATH.online) skip.add('online');

  // rank by what the steps do
  const acts = actions.map((s) => s.action);
  const touchesMiner = acts.some((a) => a.startsWith('miner.'));
  const turbo = actions.some((s) => s.action === 'perf.set_mode' && s.args?.mode === 'turbo');
  const touchesPerf = acts.some((a) => a.startsWith('perf.'));
  const alertsOnly = acts.length > 0 && acts.every((a) => a === 'alert.send' || a === 'desktop.notify');
  const boost: Record<string, number> = {};
  if (touchesMiner || touchesPerf) boost.mining = 3;
  if (turbo || acts.includes('miner.start') || acts.includes('miner.resume')) boost.plugged = 2;
  if (alertsOnly) boost.away = 2;
  if (acts.some((a) => a.startsWith('power.') || a.startsWith('audio.') || a.startsWith('display.'))) boost.away = (boost.away ?? 0) + 1;

  return ids
    .map((id, i) => ({ id, score: (boost[id] ?? 0) - i * 0.1 }))
    .sort((a, b) => b.score - a.score)
    .map(({ id }) => CONDITION_PRESETS.find((p) => p.id === id))
    .filter((p): p is ConditionPreset => {
      if (!p || skip.has(p.id)) return false;
      const c = p.make();
      return !have.some((h) => sameCondition(h, c)) && !(t && conditionClash(t, c));
    })
    .slice(0, max)
    .map((preset) => ({ preset, label: SUGGEST_LABEL[preset.id]?.() ?? preset.title }));
}

// ---------------------------------------------------------------- AI drafts → native (mirrors normalize_draft in ao-extras)

const join = (topic?: string, path?: string) => {
  const t = (topic ?? '').replace(/^\.+|\.+$/g, '');
  const p = (path ?? '').replace(/^\.+|\.+$/g, '');
  if (!t) return p;
  if (!p) return t;
  return p.startsWith(`${t}.`) ? p : `${t}.${p}`;
};

export function fromDraft(d: AutomationDraft & Record<string, unknown>): AutomationInput {
  const t = d.trigger as AutomationDraft['trigger'] & Record<string, unknown>;
  let trigger: AutomationTrigger;
  if (t && 'type' in t) trigger = t as unknown as AutomationTrigger;
  else {
    const kind = String(t?.kind ?? '').toLowerCase();
    if (kind === 'schedule' || kind === 'cron' || kind === 'time') trigger = { type: 'schedule', cron: t.cron, time: t.time as string | undefined, weekdays: (t.weekdays as Weekday[]) ?? [] };
    else if (kind === 'topic' || kind === 'metric' || kind === 'threshold') {
      const c = t.condition ?? (t as unknown as { path: string; op: CompareOp; value: unknown; for_s?: number });
      trigger = { type: 'metric', path: join(t.topic, c.path), op: c.op as CompareOp, value: c.value as number, for_s: c.for_s ?? 0 };
    } else if (kind === 'event') trigger = { type: 'event', topic: String(t.topic ?? 'alert'), source: t.source as string | undefined, level: t.level as string | undefined, contains: t.contains as string | undefined };
    else if (kind === 'power' || kind === 'battery') trigger = { type: 'power', on: (t.on as 'battery') ?? 'change' };
    else trigger = { type: 'manual' };
  }
  const conditions: AutomationCondition[] = (d.conditions ?? []).map((c) =>
    'type' in (c as object) ? (c as unknown as AutomationCondition) : { type: 'metric', path: join(c.topic, c.path), op: c.op as CompareOp, value: c.value as number },
  );
  return {
    name: d.name,
    description: typeof d.description === 'string' ? d.description : undefined,
    enabled: true,
    trigger,
    conditions,
    actions: d.actions ?? [],
    cooldown_s: d.cooldown_s ?? 60,
    allow_dangerous: false,
    notify: !!d.notify,
  };
}

/** Server run reasons → friendly (delegates to reasons.ts; export name kept for older callers). */
export function reasonText(r: string): string {
  return humanReason(r);
}

export function blankAutomation(): AutomationInput {
  return { name: '', enabled: true, trigger: defaultTrigger('time'), conditions: [], actions: [], cooldown_s: 60, allow_dangerous: false, notify: false };
}
