// Briefing facts: one compact snapshot built from the SAME live topics the Home widgets read
// (system, miner, packages, calendar + recent timeline alerts), so the AI briefing can never
// contradict the numbers on screen. The snapshot is sent as `data` to POST /ai/ask
// (topic `home.briefing`); the mock answer (lib/mock/ext/core-home.ts) is generated from it.
//
//   const f = buildFacts({ system, miner, packages, calendar, alerts });
//   significantChange(prev, f)   → reason string when the briefing should be regenerated
//   parseBriefing(text)          → { lead, bullets: [{ kind, text }] }  (streams fine: partial text ok)
//   reconcile(text, f)           → { text, fixes, trusted }  numbers in the AI text checked against the facts
//                                  before display: a contradicting $/day, %, ° or update count is corrected;
//                                  too many contradictions → trusted:false (caller shows composeBriefing(f))
//   composeBriefing(f)           → the same briefing composed on-device (offline, fallback, mock answer)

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
    /** current performance mode (perf topic), when known — lets the briefing skip "Switch to Silent" when already silent */
    perf_mode?: string | null;
  } | null;
  miner: {
    state: string;
    coin: string | null;
    hashrate_text: string | null;
    /**
     * $/day the user sees everywhere (Miner widget, Miner page, More row): NET of electricity
     * (earnings.net_daily_usd). This is the only per-day figure the briefing may quote.
     */
    daily_usd: number;
    /** same as daily_usd (kept for older prompts/mocks) */
    net_daily_usd: number;
    /** gross $/day before power (earnings.daily_usd_estimate) — context only, never quoted as "per day" */
    gross_daily_usd: number;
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
  /** installed updates recently (timeline, packages source) */
  installedRecent?: number | null;
  /** current performance mode (perf topic) */
  perfMode?: string | null;
  now?: number;
}

const r1 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 10) / 10);
const cents = (n: number) => Math.round(n * 100) / 100;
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
        perf_mode: src.perfMode ?? null,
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
        daily_usd: cents(m.earnings?.net_daily_usd ?? m.earnings?.daily_usd_estimate ?? 0),
        net_daily_usd: cents(m.earnings?.net_daily_usd ?? m.earnings?.daily_usd_estimate ?? 0),
        gross_daily_usd: cents(m.earnings?.daily_usd_estimate ?? 0),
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
    'Use ONLY the numbers in the JSON data (they match my widgets exactly; $ per day = miner.daily_usd, which is net of electricity — never quote gross_daily_usd). Use clock times, never "in N minutes".',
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

// ------------------------------------------------------------------ on-device composition
// The same briefing the model is asked to write, composed locally from the facts. Used when the PC is
// offline (from the last-known facts), when the AI's numbers can't be trusted, and as the mock answer.

const usd = (n: number) => `$${n.toFixed(2)}`;
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sourcesText = (s: { name: string; count: number }[]) =>
  s
    .slice(0, 3)
    .map((x) => `${x.name.replace(/\s*\(.*\)$/, '')} ${x.count}`)
    .join(', ') + (s.length > 3 ? ` +${s.length - 3} more` : '');
const hrs = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
};
function when(ms: number, now: number) {
  const d = new Date(ms);
  const n = new Date(now);
  if (d.toDateString() === n.toDateString()) return `at ${clock(ms)}`;
  const t = new Date(now + 86_400_000);
  if (d.toDateString() === t.toDateString()) return `tomorrow at ${clock(ms)}`;
  return `${d.toLocaleDateString([], { weekday: 'long' })} at ${clock(ms)}`;
}

/** Briefing text (lead + tagged bullets) composed from the facts alone. Every number comes from `f`. */
export function composeBriefing(f: Partial<BriefFacts>): string {
  const now = f.now_ms ?? Date.now();
  const m = f.miner;
  const u = f.updates;
  const c = f.calendar;
  const a = f.alerts;
  const pc = f.pc;
  const name = pc?.name ?? 'Your PC';
  const bullets: string[] = [];
  const minerLine = () => {
    if (!m) return null;
    if (m.state === 'mining')
      return `[miner] Mining ${m.coin ?? ''}${m.hashrate_text ? ` at ${m.hashrate_text}` : ''} — ${usd(m.daily_usd)}/day after power${m.drop_pct != null ? `, hashrate ${m.drop_pct}% below normal` : ''}`.replace('  ', ' ');
    if (m.state === 'paused') return `[miner] Miner paused${m.hold_reason ? ` — ${m.hold_reason}` : ''}`;
    if (m.state === 'failed') return `[miner] Miner failed and needs a look`;
    return `[miner] Miner ${m.state}`;
  };
  const calLine = () => {
    if (!c) return null;
    if (c.current) return `[calendar] Now: ${c.current.title} until ${clock(c.current.end_ms)}`;
    if (c.next) return `[calendar] ${c.next.title} ${when(c.next.start_ms, now)}${c.next.location ? ` · ${c.next.location}` : ''}`;
    return null;
  };
  const updLine = () =>
    u && u.total
      ? u.scheduled_ms
        ? `[updates] ${plural(u.total, 'update')} will install at ${clock(u.scheduled_ms)} — ${sourcesText(u.by_source)}`
        : `[updates] ${plural(u.total, 'update')} waiting — ${sourcesText(u.by_source)}`
      : null;
  const alertLine = () => (a && a.count ? `[alerts] ${plural(a.count, 'alert')}: ${a.titles[0]}` : null);
  const hotLine = () =>
    pc?.hot ? `[system] Running hot — CPU ${Math.round(pc.cpu_temp_c ?? 0)}°, GPU ${Math.round(pc.gpu_temp_c ?? 0)}°${(pc.mem_pct ?? 0) >= 92 ? `, memory ${Math.round(pc.mem_pct ?? 0)}%` : ''}` : null;
  const temps = pc && pc.gpu_temp_c != null ? `the GPU at ${Math.round(pc.gpu_temp_c)}° and the CPU at ${Math.round(pc.cpu_temp_c ?? 0)}°` : null;
  const eventSentence = c?.current
    ? `You're in ${c.current.title} until ${clock(c.current.end_ms)}.`
    : c?.next
      ? `Next up: ${c.next.title} ${when(c.next.start_ms, now)}.`
      : 'Nothing else on your calendar today.';
  const out = (lead: string) => `${lead.charAt(0).toUpperCase()}${lead.slice(1)}${bullets.length ? `\n\n${bullets.map((b) => `- ${b}`).join('\n')}` : ''}`;

  // ---- morning: overnight recap
  if (f.mode === 'overnight') {
    const night = Math.min(m?.uptime_s ?? 0, 9 * 3600);
    const earned =
      m?.state === 'mining' && night > 3600
        ? `${name} mined ${m.coin ?? ''} for ${hrs(night)}${m.today_usd ? ` and earned ${usd(m.today_usd)}` : ''}`.replace('  ', ' ')
        : m?.today_usd
          ? `the miner earned ${usd(m.today_usd)}`
          : 'the miner sat idle';
    const upd = u?.installed_recent ? `${plural(u.installed_recent, 'update')} installed` : u?.total ? `${plural(u.total, 'update')} ${u.total === 1 ? 'is' : 'are'} waiting` : 'everything is up to date';
    const lead = `Overnight, ${earned}. ${upd.charAt(0).toUpperCase()}${upd.slice(1)}${a?.count ? ` and ${plural(a.count, 'alert')} came in` : ', no alerts'}. ${eventSentence}`;
    for (const l of [minerLine(), updLine(), alertLine() ?? hotLine(), calLine()]) if (l && bullets.length < 3) bullets.push(l);
    return out(lead);
  }

  // ---- evening: tonight's plan
  if (f.mode === 'evening') {
    const morning = new Date(now);
    if (morning.getHours() >= 8) morning.setDate(morning.getDate() + 1);
    morning.setHours(8, 0, 0, 0);
    const hoursLeft = Math.max(0, (morning.getTime() - now) / 3600e3);
    const minerPart =
      m?.state === 'mining'
        ? `the miner keeps going at ${usd(m.daily_usd)}/day — about ${usd((m.daily_usd / 24) * hoursLeft)} more by 8 AM`
        : m
          ? `the miner is ${m.state}`
          : null;
    const updPart = u?.total ? (u.scheduled_ms ? `${plural(u.total, 'update')} install at ${clock(u.scheduled_ms)}` : `${plural(u.total, 'update')} can install overnight`) : null;
    const plan = [minerPart, updPart].filter(Boolean).join(', and ');
    const lead = `Tonight: ${plan || `${name} has nothing planned`}. ${c?.next ? `Tomorrow starts with ${c.next.title} at ${clock(c.next.start_ms)}.` : 'Your calendar is clear tomorrow morning.'}`;
    for (const l of [updLine(), hotLine() ?? alertLine(), minerLine(), calLine()]) if (l && bullets.length < 3) bullets.push(l);
    return out(lead);
  }

  // ---- daytime: nothing noteworthy → one calm line
  if (!f.noteworthy) {
    return m?.state === 'mining' ? `All quiet — ${name} is healthy and mining at ${usd(m.daily_usd)}/day.` : `All quiet — ${name} is healthy and nothing needs you.`;
  }

  // ---- daytime: 2–3 calm facts, then exceptions
  const facts: string[] = [];
  if (m?.state === 'mining') facts.push(`Mining ${m.coin ?? ''} at ${usd(m.daily_usd)}/day${m.today_usd ? ` (${usd(m.today_usd)} so far today)` : ''}`.replace('  ', ' '));
  else if (m) facts.push(`The miner is ${m.state}`);
  if (temps) facts.push(pc?.hot ? `${temps} — warmer than usual` : `with ${temps}`);
  let lead = facts.length ? `${facts.join(' ')}. ${eventSentence}` : eventSentence;
  if (m && m.drop_pct != null) lead += ` Hashrate is ${m.drop_pct}% below normal.`;
  for (const l of [hotLine(), alertLine(), calLine(), updLine(), minerLine()]) if (l && bullets.length < 3) bullets.push(l);
  return out(lead);
}

// ------------------------------------------------------------------ facts-consistency check
// Every figure in the AI text that has a counterpart in the facts must match it. Contradictions are
// corrected in place (the facts win); if the text contradicts itself too much, it isn't shown at all.

export interface Reconciled {
  text: string;
  /** human-readable list of corrections, e.g. "$3.41/day → $2.93/day" */
  fixes: string[];
  /** false = too many contradictions; show composeBriefing(facts) instead */
  trusted: boolean;
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol + 1e-9;

export function reconcile(text: string, f: BriefFacts): Reconciled {
  const fixes: string[] = [];
  let out = text;
  const m = f.miner;
  const pc = f.pc;
  const u = f.updates;

  // $ per day → miner.daily_usd (net). "$3.41/day", "$3.41 a day", "$3.41 per day", "$3.41/d"
  if (m) {
    out = out.replace(/\$\s?(\d+(?:\.\d+)?)(\s*(?:\/\s?day|\/d\b|a day|per day|daily))/gi, (all, n: string, unit: string) => {
      const v = Number(n);
      if (near(v, m.daily_usd, 0.01)) return all;
      fixes.push(`$${n}${unit.trim()} → ${usd(m.daily_usd)}`);
      return `${usd(m.daily_usd)}${unit}`;
    });
    // "$x so far today" / "earned $x" → today_usd
    if (m.today_usd != null) {
      const t = m.today_usd;
      const fix = (all: string, n: string) => {
        if (near(Number(n), t, 0.01)) return all;
        fixes.push(`$${n} today → ${usd(t)}`);
        return all.replace(`$${n}`, usd(t)).replace(`$ ${n}`, usd(t));
      };
      out = out.replace(/\$\s?(\d+(?:\.\d+)?)(?=\s*(?:so far )?today)/gi, (all, n: string) => fix(all, n));
      out = out.replace(/earned \$\s?(\d+(?:\.\d+)?)/gi, (all, n: string) => fix(all, n));
    }
    // "N% below normal" → drop_pct
    out = out.replace(/(\d+(?:\.\d+)?)\s?%(\s+below normal)/gi, (all, n: string, rest: string) => {
      if (m.drop_pct == null || near(Number(n), m.drop_pct, 1)) return all;
      fixes.push(`${n}% below normal → ${m.drop_pct}%`);
      return `${m.drop_pct}%${rest}`;
    });
  }

  // temperatures and memory → pc
  if (pc) {
    out = out.replace(/\b(GPU|CPU)([^.\d°%\n]{0,14}?)(\d+(?:\.\d+)?)\s?°/g, (all, which: string, mid: string, n: string) => {
      const ref = which === 'GPU' ? pc.gpu_temp_c : pc.cpu_temp_c;
      if (ref == null || near(Number(n), ref, 2)) return all;
      fixes.push(`${which} ${n}° → ${Math.round(ref)}°`);
      return `${which}${mid}${Math.round(ref)}°`;
    });
    out = out.replace(/\b(memory|RAM)([^.\d%\n]{0,10}?)(\d+(?:\.\d+)?)\s?%/gi, (all, w: string, mid: string, n: string) => {
      if (pc.mem_pct == null || near(Number(n), pc.mem_pct, 2)) return all;
      fixes.push(`${w} ${n}% → ${Math.round(pc.mem_pct)}%`);
      return `${w}${mid}${Math.round(pc.mem_pct)}%`;
    });
  }

  // "N updates" → total (or a per-source / recently-installed count, which are also facts)
  if (u) {
    const ok = new Set([u.total, u.installed_recent ?? -1, ...u.by_source.map((s) => s.count)]);
    out = out.replace(/\b(\d+)(\s+(?:security\s+|pending\s+|new\s+)?updates?)\b/gi, (all, n: string, rest: string) => {
      if (ok.has(Number(n))) return all;
      fixes.push(`${n} updates → ${u.total}`);
      return `${u.total}${rest}`;
    });
  }

  return { text: out, fixes, trusted: fixes.length <= 2 };
}

// ------------------------------------------------------------------ one-tap actions per bullet
export interface BriefChip {
  id: string;
  action: string;
  title: string;
  args?: Record<string, unknown>;
  reason?: string;
  dangerous?: boolean;
  /** ProposalChips tone: 'confirm' = hold-to-confirm with an accent tint (not destructive) */
  tone?: 'confirm' | 'destructive';
  /** bullet kinds this chip belongs to, in preference order */
  kinds: BriefKind[];
}

const MINER_RUNNING = ['mining', 'starting', 'retrying', 'cooling'];

/**
 * True when what `action` would do is already the case according to the facts (or the facts can't
 * vouch for it at all), so the chip must not be offered: never "Pause miner" while it's paused,
 * never "Install updates" with nothing pending or an install already running/scheduled, never
 * "Switch to Silent" in Silent mode. Applied to the on-device chips AND to AI-proposed actions.
 */
export function actionSatisfied(action: string, args: Record<string, unknown> | undefined, f: BriefFacts): boolean {
  const m = f.miner;
  const u = f.updates;
  if (action.startsWith('miner.')) {
    if (!m) return true;
    const running = MINER_RUNNING.includes(m.state);
    if (action === 'miner.pause' || action === 'miner.stop') return !running || m.state === 'stopping';
    if (action === 'miner.start' || action === 'miner.resume') return running;
    if (action === 'miner.restart') return !(m.state === 'failed' || m.state === 'retrying' || m.drop_pct != null);
    return false;
  }
  if (action.startsWith('packages.') && /upgrade|update|install/.test(action)) {
    return !u || u.total <= 0 || u.running || !!u.scheduled_ms;
  }
  if (action === 'perf.set_mode') {
    const want = typeof args?.mode === 'string' ? args.mode : null;
    return !!want && !!f.pc?.perf_mode && f.pc.perf_mode === want;
  }
  return false;
}

/**
 * Actions the facts imply. Each is attached to the first bullet of a matching kind (Briefing.svelte),
 * leftovers go in a row under the briefing. `tonight` is the label of the one-shot install time.
 */
export function chipsFor(f: BriefFacts, tonight: string): BriefChip[] {
  const out: BriefChip[] = [];
  const now = f.now_ms;
  const ev = f.calendar?.current ?? (f.calendar?.next && f.calendar.next.start_ms - now < 90 * 60e3 ? f.calendar.next : null);
  const m = f.miner;
  if (f.updates && f.updates.total > 0 && !f.updates.running && !f.updates.scheduled_ms)
    out.push({
      id: 'updates-tonight',
      action: 'packages.upgrade_all',
      title: `Install ${plural(f.updates.total, 'update')} tonight`,
      reason: `Runs once at ${tonight} while you sleep. Some apps may restart; your PC stays on.`,
      dangerous: true,
      tone: 'confirm',
      kinds: ['updates'],
    });
  if (f.pc?.hot && f.pc.perf_mode !== 'silent') out.push({ id: 'silent', action: 'perf.set_mode', args: { mode: 'silent' }, title: 'Switch to Silent mode', reason: 'Lower fan noise and heat; slightly lower performance.', kinds: ['system', 'alerts'] });
  if (m) {
    if (ev && m.state === 'mining')
      out.push({ id: 'pause-miner', action: 'miner.pause', title: `Pause miner for ${ev.title}`, reason: `${ev.title} ${f.calendar?.current?.id === ev.id ? 'is on now' : `starts at ${clock(ev.start_ms)}`}`, kinds: ['calendar', 'miner'] });
    else if (m.state === 'paused' && m.hold_reason && /therm|hot|temp/i.test(m.hold_reason))
      out.push({ id: 'miner-resume', action: 'miner.resume', title: 'Resume mining anyway', reason: `It paused because ${m.hold_reason.charAt(0).toLowerCase()}${m.hold_reason.slice(1)}. Resuming overrides the thermal guard.`, dangerous: true, tone: 'confirm', kinds: ['miner', 'system'] });
    else if (m.state === 'failed' || m.state === 'retrying' || m.drop_pct != null)
      out.push({ id: 'miner-restart', action: 'miner.restart', title: 'Restart miner', reason: m.drop_pct != null ? `Hashrate is ${m.drop_pct}% below normal.` : 'The miner stopped unexpectedly.', kinds: ['miner'] });
  }
  return out.filter((c) => !actionSatisfied(c.action, c.args, f));
}

/** Which bullet kind a server-proposed action belongs to (ask() onActions). */
export function kindOfAction(action: string): BriefKind[] {
  if (action.startsWith('packages.')) return ['updates'];
  if (action.startsWith('miner.')) return ['miner'];
  if (action.startsWith('calendar.') || action.startsWith('meeting.')) return ['calendar'];
  if (action.startsWith('perf.') || action.startsWith('power.') || action.startsWith('fans.')) return ['system', 'alerts'];
  if (action.startsWith('battery.')) return ['battery'];
  return [];
}
