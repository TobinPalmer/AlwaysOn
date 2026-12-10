// Trigger + condition model for the builder. The server speaks a small generic language
// (schedule | metric{path,op,value} | event | power | manual); the builder exposes friendly kinds
// (Time, Battery, Temperature, Miner, App opens, Idle, Network, Something happens) and maps both ways.
// Anything that doesn't fit a friendly kind is kept verbatim as "Custom" so nothing is ever lost.

import type { AutomationCondition, AutomationInput, AutomationTrigger, CompareOp, Weekday } from '$lib/types/extras';
import type { AutomationDraft } from '$lib/types/ai';
import type { IconName } from '$lib/ui/icons';
import { cap } from './catalog';

export type TriggerKind = 'time' | 'battery' | 'temp' | 'miner' | 'app' | 'idle' | 'network' | 'event' | 'manual' | 'custom';

export const TRIGGER_KINDS: { kind: Exclude<TriggerKind, 'custom'>; title: string; hint: string; icon: IconName; tint: 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral' }[] = [
  { kind: 'time', title: 'Time of Day', hint: 'At a set time, on chosen days', icon: 'clock', tint: 'warn' },
  { kind: 'battery', title: 'Battery', hint: 'Level or plugged in/out', icon: 'battery', tint: 'good' },
  { kind: 'temp', title: 'Temperature', hint: 'GPU or CPU gets hot', icon: 'thermometer', tint: 'bad' },
  { kind: 'miner', title: 'Miner', hint: 'Starts, stops or errors', icon: 'miner', tint: 'good' },
  { kind: 'app', title: 'App Opens', hint: 'When a program starts', icon: 'apps', tint: 'cool' },
  { kind: 'idle', title: 'Idle', hint: 'Nobody uses the PC for a while', icon: 'moon', tint: 'accent' },
  { kind: 'network', title: 'Network', hint: 'Wi-Fi, VPN or internet changes', icon: 'wifi', tint: 'cool' },
  { kind: 'event', title: 'Something Happens', hint: 'Updates finish, alerts…', icon: 'bell', tint: 'bad' },
  { kind: 'manual', title: 'Only When I Run It', hint: 'No automatic trigger', icon: 'hand', tint: 'neutral' },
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
};

export const EVENT_PRESETS = [
  { id: 'updates', title: 'Updates finish', topic: 'alert', source: 'packages', contains: 'finished' },
  { id: 'updates-found', title: 'New updates are found', topic: 'alert', source: 'packages', contains: 'available' },
  { id: 'miner-error', title: 'The miner reports an error', topic: 'alert', source: 'miner', level: 'error' },
  { id: 'any-warning', title: 'Any warning alert', topic: 'alert', level: 'warning' },
] as const;

export function kindOf(t: AutomationTrigger): TriggerKind {
  switch (t.type) {
    case 'schedule':
      return 'time';
    case 'power':
      return 'battery';
    case 'manual':
      return 'manual';
    case 'event':
      return 'event';
    case 'metric':
      if (t.path === PATH.battery) return 'battery';
      if (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp) return 'temp';
      if (t.path === PATH.miner) return 'miner';
      if (t.path === PATH.windows && t.op === 'contains') return 'app';
      if (t.path === PATH.idle) return 'idle';
      if (t.path === PATH.ssid || t.path === PATH.online || t.path === PATH.vpn) return 'network';
      return 'custom';
  }
}

export function defaultTrigger(kind: TriggerKind): AutomationTrigger {
  switch (kind) {
    case 'time':
      return { type: 'schedule', time: '23:00', weekdays: [] };
    case 'battery':
      return { type: 'metric', path: PATH.battery, op: '<=', value: 20, for_s: 0 };
    case 'temp':
      return { type: 'metric', path: PATH.gpuTemp, op: '>', value: 80, for_s: 60 };
    case 'miner':
      return { type: 'metric', path: PATH.miner, op: '==', value: 'stopped', for_s: 0 };
    case 'app':
      return { type: 'metric', path: PATH.windows, op: 'contains', value: 'steam', for_s: 0 };
    case 'idle':
      return { type: 'metric', path: PATH.idle, op: '>=', value: 900, for_s: 0 };
    case 'network':
      return { type: 'metric', path: PATH.vpn, op: '==', value: false, for_s: 0 };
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
  if (mi === '0' && h === '*') return 'Every hour';
  const ev = /^\*\/(\d+)$/.exec(mi);
  if (ev && h === '*') return `Every ${ev[1]} minutes`;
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

function forText(s?: number) {
  if (!s) return '';
  return s % 60 === 0 ? ` for ${s / 60} min` : ` for ${s}s`;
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
      const p = EVENT_PRESETS.find((e) => e.topic === t.topic && (e as { source?: string }).source === t.source && (e as { contains?: string }).contains === t.contains && (e as { level?: string }).level === t.level);
      if (p) return `When ${p.title.toLowerCase()}`;
      return `When ${t.source ?? t.topic} ${t.contains ? `mentions “${t.contains}”` : t.level ? `sends a ${t.level}` : 'posts an event'}`;
    }
    case 'metric': {
      const v = t.value;
      if (t.path === PATH.battery) return `When battery ${t.op.startsWith('<') ? 'drops to' : 'reaches'} ${v}%`;
      if (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp) return `When ${t.path === PATH.gpuTemp ? 'GPU' : 'CPU'} is ${opWord[t.op]} ${v}°C${forText(t.for_s)}`;
      if (t.path === PATH.miner) return `When the miner ${t.op === '!=' ? `leaves “${v}”` : (MINER_WORD[String(v)] ?? `is ${v}`)}`;
      if (t.path === PATH.windows) return `When ${appName(String(v))} opens`;
      if (t.path === PATH.idle) return `When idle for ${Math.round(Number(v) / 60)} min`;
      if (t.path === PATH.vpn) return v === false || v === 'false' ? 'When the VPN disconnects' : 'When the VPN connects';
      if (t.path === PATH.online) return v === false || v === 'false' ? 'When the internet goes down' : 'When the internet comes back';
      if (t.path === PATH.ssid) return `When Wi-Fi ${t.op === '!=' ? 'leaves' : 'joins'} “${v}”`;
      return `When ${t.path} ${opWord[t.op]} ${JSON.stringify(v)}${forText(t.for_s)}`;
    }
  }
}

export function appName(v: string) {
  const s = v.replace(/\.exe$/i, '');
  return s ? s[0].toUpperCase() + s.slice(1) : 'an app';
}

export function conditionText(c: AutomationCondition): string {
  switch (c.type) {
    case 'time':
      return `Between ${hm(c.from)} and ${hm(c.to)}${c.weekdays?.length ? ` ${daysText(c.weekdays)}` : ''}`;
    case 'power':
      return c.on === 'battery' ? 'On battery' : c.on === 'plugged' ? 'Plugged in' : 'Any power source';
    case 'metric': {
      if (c.path === PATH.miner) return `Miner ${c.op === '!=' ? 'is not' : 'is'} ${c.value}`;
      if (c.path === PATH.battery) return `Battery ${opWord[c.op]} ${c.value}%`;
      if (c.path === PATH.windows) return `${appName(String(c.value))} is open`;
      if (c.path === PATH.vpn) return c.value === true ? 'VPN is connected' : 'VPN is off';
      if (c.path === 'perf.mode') return `Performance mode is ${c.value}`;
      return `${c.path} ${opWord[c.op]} ${JSON.stringify(c.value)}`;
    }
  }
}

export const CONDITION_PRESETS: { id: string; title: string; icon: IconName; make: () => AutomationCondition }[] = [
  { id: 'time', title: 'Between Times', icon: 'clock', make: () => ({ type: 'time', from: '22:00', to: '07:00' }) },
  { id: 'battery', title: 'On Battery', icon: 'battery', make: () => ({ type: 'power', on: 'battery' }) },
  { id: 'plugged', title: 'Plugged In', icon: 'battery-charging', make: () => ({ type: 'power', on: 'plugged' }) },
  { id: 'mining', title: 'Miner Is Mining', icon: 'miner', make: () => ({ type: 'metric', path: PATH.miner, op: '==', value: 'mining' }) },
  { id: 'battery-above', title: 'Battery Above…', icon: 'gauge', make: () => ({ type: 'metric', path: PATH.battery, op: '>', value: 50 }) },
  { id: 'vpn', title: 'VPN Is Connected', icon: 'vpn', make: () => ({ type: 'metric', path: PATH.vpn, op: '==', value: true }) },
];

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

const FRIENDLY: [string, string][] = [
  [PATH.gpuTemp, 'GPU temperature'],
  [PATH.cpuTemp, 'CPU temperature'],
  [PATH.battery, 'Battery'],
  [PATH.miner, 'Miner'],
  [PATH.idle, 'Idle time'],
  [PATH.vpn, 'VPN'],
  [PATH.online, 'Internet'],
  [PATH.ssid, 'Wi-Fi'],
  [PATH.windows, 'Open windows'],
];

/** Server run reasons ("run manually", "schedule (23:00)", "system.gpu.0.temp_c = 87 > 85 for 60s") → friendly. */
export function reasonText(r: string): string {
  const s = (r ?? '').trim();
  if (/^(run manually|manual( run)?)$/i.test(s)) return 'You ran it';
  if (/^run by action$/i.test(s)) return 'Started by a shortcut or the assistant';
  const sch = /^schedule \((.+)\)$/i.exec(s);
  if (sch) return `Scheduled · ${/^\d\d?:\d\d$/.test(sch[1]) ? hm(sch[1]) : cronText(sch[1])}`;
  const ev = /^(\w+) event(?:: (.+))?$/.exec(s);
  if (ev) return ev[2] ? `${cap(ev[1])}: ${ev[2]}` : `${cap(ev[1])} event`;
  let out = s;
  if (out.startsWith(`${PATH.windows} `)) {
    const w = /contains (\S+)/.exec(out);
    if (w) return `${appName(w[1])} opened`;
  }
  for (const [p, f] of FRIENDLY) out = out.replace(p, f);
  // "GPU temperature = 87 > 85 for 60s" → "GPU temperature was 87°C (> 85 for 60s)"
  const m = /^(.+?) = (\S+) ([<>=!]=?|contains) (\S+)(.*)$/.exec(out);
  if (m) {
    const unit = /temp/i.test(m[1]) ? '°C' : /battery/i.test(m[1]) ? '%' : '';
    const OPW: Record<string, string> = { '>': 'above', '>=': 'at or above', '<': 'below', '<=': 'at or below', '==': 'is', '=': 'is', '!=': 'not', contains: 'contains' };
    const tail = m[5].replace(/for (\d+)s\b/, (_x, n: string) => {
      const sec = Number(n);
      return sec >= 60 && sec % 60 === 0 ? `for ${sec / 60} min` : `for ${sec}s`;
    });
    return `${m[1]} was ${m[2]}${unit} (${OPW[m[3]] ?? m[3]} ${m[4]}${unit}${tail})`;
  }
  return cap(out);
}

export function blankAutomation(): AutomationInput {
  return { name: '', enabled: true, trigger: defaultTrigger('time'), conditions: [], actions: [], cooldown_s: 60, allow_dangerous: false, notify: false };
}
