// Briefing facts: one compact snapshot built from the SAME live topics the Home widgets read
// (system, miner, packages, calendar + recent timeline alerts), so the AI briefing can never
// contradict the numbers on screen. The snapshot is sent as `data` to POST /ai/ask
// (topic `home.briefing`); the mock answer (lib/mock/ext/core-home.ts) is generated from it.
//
//   const f = buildFacts({ system, miner, packages, calendar, alerts });
//   significantChange(prev, f)   → reason string when the briefing should be regenerated
//   parseBriefing(text)          → { lead, bullets: [{ kind, text }] }  (streams fine: partial text ok)

import type { SystemSample } from '$lib/types/system';
import type { MinerStatus } from '$lib/types/miner';
import type { PackagesTopic } from '$lib/types/packages';
import type { CalendarEvent, CalendarTopic } from '$lib/types/extras';
import type { TimelineEntry } from '$lib/types/core';
import type { IconName } from '$lib/ui/icons';

export type BriefKind = 'miner' | 'updates' | 'calendar' | 'system' | 'alerts' | 'battery';
/** overnight = morning recap (5 am–noon) · exceptions = daytime · evening = tonight's plan (6 pm–5 am) */
export type BriefMode = 'overnight' | 'exceptions' | 'evening';

export interface BriefEvent {
  id: string;
  title: string;
  start_ms: number;
  end_ms: number;
  location?: string;
}

export interface BriefFacts {
  now_ms: number;
  /** local hour 0-23 the snapshot was taken */
  hour: number;
  /** morning (5–12) = overnight recap; evening (18–5) = tonight's plan; otherwise only exceptions */
  mode: BriefMode;
  pc: {
    name: string;
    uptime_s: number | null;
    idle_s: number | null;
    cpu_pct: number | null;
    cpu_temp_c: number | null;
    gpu_pct: number | null;
    gpu_temp_c: number | null;
    mem_pct: number | null;
    hot: boolean;
    /** GPU load ≥ 95 % (normal while mining, but worth a "why?") */
    gpu_maxed: boolean;
  } | null;
  miner: {
    state: string;
    coin: string | null;
    hashrate_text: string | null;
    /** gross $/day — exactly what the Miner widget shows (earnings.daily_usd_estimate) */
    daily_usd: number;
    net_daily_usd: number;
    today_usd: number | null;
    hold_reason: string | null;
    drop_pct: number | null;
    uptime_s: number | null;
  } | null;
  updates: {
    total: number;
    by_source: { name: string; count: number }[];
    running: boolean;
    /** one-shot install already scheduled (epoch ms) */
    scheduled_ms: number | null;
    /** updates installed in the last 12 h (morning recap) */
    installed_recent: number | null;
  } | null;
  calendar: { current: BriefEvent | null; next: BriefEvent | null; remaining_today: number } | null;
  alerts: { count: number; titles: string[] } | null;
  /** anything worth interrupting for (drives the one-line "all quiet" collapse) */
  noteworthy: boolean;
}

export interface FactSources {
  name?: string | null;
  system?: SystemSample;
  miner?: MinerStatus;
  packages?: PackagesTopic;
  calendar?: CalendarTopic;
  alerts?: TimelineEntry[] | null;
  /** one-shot update install already scheduled (from the automations topic) */
  updatesScheduledMs?: number | null;
  /** updates installed recently (timeline, packages source) */
  installedRecent?: number | null;
  now?: number;
}

const r1 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 10) / 10);
const ev = (e: CalendarEvent): BriefEvent => ({ id: e.id, title: e.title, start_ms: e.start_ms, end_ms: e.end_ms, location: e.location || undefined });

export function modeFor(hour: number): BriefMode {
  return hour >= 5 && hour < 12 ? 'overnight' : hour >= 18 || hour < 5 ? 'evening' : 'exceptions';
}

export function buildFacts(src: FactSources): BriefFacts {
  const now = src.now ?? Date.now();
  const hour = new Date(now).getHours();
  const s = src.system;
  const g = s?.gpu?.[0];
  const pc = s
    ? {
        name: src.name ?? 'PC',
        uptime_s: s.uptime_s ?? null,
        idle_s: s.idle_s ?? null,
        cpu_pct: r1(s.cpu.usage),
        cpu_temp_c: r1(s.cpu.temp_c),
        gpu_pct: r1(g?.usage),
        gpu_temp_c: r1(g?.temp_c),
        mem_pct: r1(s.mem.percent),
        hot: (s.cpu.temp_c ?? 0) >= 90 || (g?.temp_c ?? 0) >= 85 || s.mem.percent >= 92,
        gpu_maxed: (g?.usage ?? 0) >= 95,
      }
    : null;

  const m = src.miner;
  const coin = m?.coins.find((c) => c.running) ?? m?.coins.find((c) => c.enabled) ?? m?.coins[0];
  const drop = m?.coins.find((c) => c.hashrate_drop_info)?.hashrate_drop_info;
  const miner = m
    ? {
        state: m.state,
        coin: coin?.name ?? null,
        hashrate_text: m.state === 'mining' ? (coin?.hashrate_text ?? null) : null,
        daily_usd: Math.round((m.earnings?.daily_usd_estimate ?? 0) * 100) / 100,
        net_daily_usd: Math.round((m.earnings?.net_daily_usd ?? 0) * 100) / 100,
        today_usd: m.earnings?.today_usd != null ? Math.round(m.earnings.today_usd * 100) / 100 : null,
        hold_reason: m.rules?.hold_reason ?? (m.state === 'paused' ? m.message : null) ?? null,
        drop_pct: drop ? Math.round(drop.pct) : null,
        uptime_s: m.uptime_s ?? null,
      }
    : null;

  const p = src.packages;
  const updates = p
    ? {
        total: p.total_updates,
        by_source: p.managers
          .filter((x) => x.updates.length)
          .sort((a, b) => b.updates.length - a.updates.length)
          .map((x) => ({ name: x.name, count: x.updates.length })),
        running: p.upgrade_all_running,
        scheduled_ms: src.updatesScheduledMs ?? null,
        installed_recent: src.installedRecent ?? null,
      }
    : null;

  const c = src.calendar;
  let calendar: BriefFacts['calendar'] = null;
  if (c) {
    const timed = c.events.filter((e) => !e.all_day).sort((a, b) => a.start_ms - b.start_ms);
    const cur = timed.find((e) => e.start_ms <= now && e.end_ms > now) ?? null;
    const nxt = timed.find((e) => e.start_ms > now) ?? null;
    const eod = new Date(now);
    eod.setHours(23, 59, 59, 999);
    calendar = {
      current: cur ? ev(cur) : null,
      next: nxt ? ev(nxt) : null,
      remaining_today: timed.filter((e) => e.start_ms > now && e.start_ms <= eod.getTime()).length,
    };
  }

  const al = src.alerts;
  const alerts = al ? { count: al.length, titles: al.slice(0, 3).map((a) => a.title) } : null;

  const soon = calendar?.next && calendar.next.start_ms - now < 60 * 60e3;
  const minerBad = !!miner && (['failed', 'retrying'].includes(miner.state) || miner.drop_pct != null);
  const noteworthy = !!(pc?.hot || minerBad || (alerts && alerts.count) || calendar?.current || soon || (updates && updates.total >= 10 && !updates.scheduled_ms));

  return { now_ms: now, hour, mode: modeFor(hour), pc, miner, updates, calendar, alerts, noteworthy };
}

/** Why the briefing is out of date vs. the facts it was written from (null = still accurate). */
export function significantChange(a: BriefFacts | null, b: BriefFacts | null): string | null {
  if (!a || !b) return a === b ? null : 'data arrived';
  if (a.mode !== b.mode) return 'time of day';
  if ((a.updates?.total ?? -1) !== (b.updates?.total ?? -1)) return 'updates changed';
  if ((a.updates?.scheduled_ms ?? 0) !== (b.updates?.scheduled_ms ?? 0)) return 'updates scheduled';
  if (a.miner?.state !== b.miner?.state) return 'miner state';
  if (Math.abs((a.miner?.daily_usd ?? 0) - (b.miner?.daily_usd ?? 0)) >= 0.25) return 'earnings moved';
  if ((a.miner?.drop_pct == null) !== (b.miner?.drop_pct == null)) return 'hashrate';
  if (a.calendar?.current?.id !== b.calendar?.current?.id) return 'calendar';
  if (a.calendar?.next?.id !== b.calendar?.next?.id) return 'calendar';
  if (!!a.pc?.hot !== !!b.pc?.hot) return 'temperature';
  if ((a.alerts?.count ?? 0) !== (b.alerts?.count ?? 0)) return 'alerts';
  return null;
}

/** The instruction sent with the facts. The model must only use numbers from `data`. */
export function briefingPrompt(f: BriefFacts): string {
  const mode =
    f.mode === 'overnight'
      ? 'It is morning: open with a recap of the night (miner uptime and earnings, updates installed, alerts), then what is coming up.'
      : f.mode === 'evening'
        ? "It is evening: open with tonight's plan (miner overnight pace, scheduled updates, anything that will run), then the first event tomorrow."
        : 'It is during the day: lead with 2–3 calm facts (miner earnings, temperatures, the next event), then ONLY exceptions (hot hardware, miner problems, alerts, an event within the hour). Never alarmist. If nothing is noteworthy reply with one short reassuring sentence and no bullets.';
  return [
    `Write my PC briefing. ${mode}`,
    'Use ONLY the numbers in the JSON data (they match my widgets exactly; $ per day = miner.daily_usd). Use clock times, never "in N minutes".',
    'Format: one or two plain sentences, then up to 3 bullets. Each bullet starts with "- " and a tag: [miner] [updates] [calendar] [system] [alerts] [battery].',
  ].join(' ');
}

export interface ParsedBriefing {
  lead: string;
  bullets: { kind: BriefKind | null; text: string }[];
}

const TAG = /^\s*\[(miner|updates|calendar|system|alerts|battery)\]\s*/i;

function inferKind(t: string): BriefKind | null {
  const s = t.toLowerCase();
  if (/update|winget|apt|package|upgrade/.test(s)) return 'updates';
  if (/miner|mining|hashrate|earn|\$\d/.test(s)) return 'miner';
  if (/meeting|event|calendar|review|standup|appointment|\b\d{1,2}:\d{2}\b/.test(s)) return 'calendar';
  if (/alert|warning|error|crash/.test(s)) return 'alerts';
  if (/cpu|gpu|temp|°|memory|ram|fan/.test(s)) return 'system';
  if (/battery|charge/.test(s)) return 'battery';
  return null;
}

/** Split streamed text into lead + tagged bullets. Partial input is fine (used while streaming). */
export function parseBriefing(text: string): ParsedBriefing {
  const lines = text.replace(/\r/g, '').split('\n');
  const lead: string[] = [];
  const bullets: ParsedBriefing['bullets'] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const b = line.match(/^[-*•]\s+(.*)$/);
    if (b) {
      const body = b[1];
      const tag = body.match(TAG);
      const t = tag ? body.slice(tag[0].length) : body.replace(/^\[[a-z]*$/i, '');
      if (!t.trim()) continue; // tag still streaming in
      bullets.push({ kind: tag ? (tag[1].toLowerCase() as BriefKind) : inferKind(t), text: t.replace(/\*\*/g, '') });
    } else if (!bullets.length) lead.push(line.replace(/\*\*/g, ''));
  }
  return { lead: lead.join(' '), bullets };
}

/** Where each bullet kind deep-links, and its glyph. */
export const KIND_LINK: Record<BriefKind, { to: string; params?: Record<string, string>; icon: IconName; label: string }> = {
  miner: { to: 'miner', icon: 'miner', label: 'Open Miner' },
  updates: { to: 'packages', icon: 'package', label: 'Open Updates' },
  calendar: { to: 'calendar', icon: 'calendar', label: 'Open Calendar' },
  system: { to: 'system', icon: 'cpu', label: 'Open System' },
  alerts: { to: 'timeline', icon: 'bell', label: 'Open Timeline' },
  battery: { to: 'battery', icon: 'battery', label: 'Open Battery' },
};
