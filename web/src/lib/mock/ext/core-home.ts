// Home (core polish) mock: the AI briefing answer, the Wake-on-LAN relay and the AI layout suggestion.
//
//   ask['home.briefing']   generated FROM body.data (the facts snapshot Briefing.svelte builds from the
//                          same live topics the widgets read), so the numbers always match the widgets.
//                          Morning → overnight recap; daytime → 2–3 calm facts + exceptions; evening →
//                          tonight's plan; nothing noteworthy → one line.
//   ask['home.layout']     "Suggest a Layout for Me": JSON {order, hidden, sizes, reason} from usage/recents.
//   POST /relay/wake       Wake-on-LAN through a relay (BACKEND GAP: there is no relay service yet —
//                          the PC is asleep, so the agent can't send the magic packet itself).
//   POST /relay/notify-online  "Notify me when back online" (BACKEND GAP: relay push subscription).

import type { MockRoute, Body } from '../ext';
import { sleep } from '../ext';

interface Ev {
  id: string;
  title: string;
  start_ms: number;
  end_ms: number;
  location?: string;
}
interface Facts {
  now_ms?: number;
  mode?: 'overnight' | 'exceptions' | 'evening';
  pc?: {
    name: string;
    cpu_temp_c: number | null;
    gpu_temp_c: number | null;
    gpu_pct?: number | null;
    mem_pct: number | null;
    hot: boolean;
    uptime_s: number | null;
  } | null;
  miner?: {
    state: string;
    coin: string | null;
    hashrate_text: string | null;
    daily_usd: number;
    today_usd: number | null;
    hold_reason: string | null;
    drop_pct: number | null;
    uptime_s?: number | null;
  } | null;
  updates?: {
    total: number;
    by_source: { name: string; count: number }[];
    running: boolean;
    scheduled_ms?: number | null;
    installed_recent?: number | null;
  } | null;
  calendar?: { current: Ev | null; next: Ev | null; remaining_today: number } | null;
  alerts?: { count: number; titles: string[] } | null;
  noteworthy?: boolean;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sources = (s: { name: string; count: number }[]) =>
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
  if (d.toDateString() === n.toDateString()) return `at ${at(ms)}`;
  const t = new Date(now + 86_400_000);
  if (d.toDateString() === t.toDateString()) return `tomorrow at ${at(ms)}`;
  return `${d.toLocaleDateString([], { weekday: 'long' })} at ${at(ms)}`;
}

function briefing(body: Body): string {
  const f = (body.data ?? {}) as Facts;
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
      return `[miner] Mining ${m.coin ?? ''}${m.hashrate_text ? ` at ${m.hashrate_text}` : ''} — ${usd(m.daily_usd)}/day pace${m.drop_pct != null ? `, hashrate ${m.drop_pct}% below normal` : ''}`.replace('  ', ' ');
    if (m.state === 'paused') return `[miner] Miner paused${m.hold_reason ? ` — ${m.hold_reason}` : ''}`;
    if (m.state === 'failed') return `[miner] Miner failed and needs a look`;
    return `[miner] Miner ${m.state}`;
  };
  const calLine = () => {
    if (!c) return null;
    if (c.current) return `[calendar] Now: ${c.current.title} until ${at(c.current.end_ms)}`;
    if (c.next) return `[calendar] ${c.next.title} ${when(c.next.start_ms, now)}${c.next.location ? ` · ${c.next.location}` : ''}`;
    return null;
  };
  const updLine = () =>
    u && u.total
      ? u.scheduled_ms
        ? `[updates] ${plural(u.total, 'update')} will install at ${at(u.scheduled_ms)} — ${sources(u.by_source)}`
        : `[updates] ${plural(u.total, 'update')} ready — ${sources(u.by_source)}`
      : null;
  const alertLine = () => (a && a.count ? `[alerts] ${plural(a.count, 'alert')}: ${a.titles[0]}` : null);
  const hotLine = () =>
    pc?.hot ? `[system] Running hot — CPU ${Math.round(pc.cpu_temp_c ?? 0)}°, GPU ${Math.round(pc.gpu_temp_c ?? 0)}°${(pc.mem_pct ?? 0) >= 92 ? `, memory ${Math.round(pc.mem_pct ?? 0)}%` : ''}` : null;
  const temps = pc && pc.gpu_temp_c != null ? `the GPU at ${Math.round(pc.gpu_temp_c)}° and the CPU at ${Math.round(pc.cpu_temp_c ?? 0)}°` : null;
  const eventSentence = c?.current
    ? `You're in ${c.current.title} until ${at(c.current.end_ms)}.`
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
        ? `the miner keeps going at ${usd(m.daily_usd)}/day — about ${usd((m.daily_usd / 24) * hoursLeft)} by 8 AM`
        : m
          ? `the miner is ${m.state === 'paused' ? 'paused' : m.state}`
          : null;
    const updPart = u?.total ? (u.scheduled_ms ? `${plural(u.total, 'update')} install at ${at(u.scheduled_ms)}` : `${plural(u.total, 'update')} can install overnight`) : null;
    const plan = [minerPart, updPart].filter(Boolean).join(', and ');
    const lead = `Tonight: ${plan || `${name} has nothing planned`}. ${c?.next ? `Tomorrow starts with ${c.next.title} at ${at(c.next.start_ms)}.` : 'Your calendar is clear tomorrow morning.'}`;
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
  if (m && (m.drop_pct != null || ['failed', 'retrying'].includes(m.state))) lead += m.drop_pct != null ? ` Hashrate is ${m.drop_pct}% below normal.` : '';
  for (const l of [hotLine(), alertLine(), calLine(), updLine(), minerLine()]) if (l && bullets.length < 3) bullets.push(l);
  return out(lead);
}

// "Suggest a Layout for Me": rank widgets by what the user opens most (recents) + what's live right now.
function layout(body: Body): string {
  const d = (body.data ?? {}) as { recents?: string[]; available?: string[]; live?: Record<string, boolean> };
  const avail = d.available ?? [];
  const score: Record<string, number> = {};
  const map: Record<string, string> = { miner: 'miner', system: 'system', calendar: 'calendar', media: 'media', packages: 'updates', weather: 'weather', camera: 'camera', network: 'network', battery: 'battery', processes: 'processes', timeline: 'alerts' };
  (d.recents ?? []).forEach((r, i) => {
    const w = map[r.split('/')[0]];
    if (w) score[w] = (score[w] ?? 0) + (8 - Math.min(i, 7));
  });
  const base = ['briefing', 'system', 'miner', 'toggles', 'calendar', 'weather', 'media', 'updates', 'battery', 'network', 'storage', 'processes', 'alerts', 'camera'];
  base.forEach((id, i) => (score[id] = (score[id] ?? 0) + (base.length - i) * 0.6));
  score.briefing = 99;
  if (d.live?.mediaPlaying) score.media = (score.media ?? 0) + 6;
  if (d.live?.minerMining) score.miner = (score.miner ?? 0) + 4;
  const ranked = avail.filter((id) => base.includes(id)).sort((a, b) => (score[b] ?? 0) - (score[a] ?? 0));
  const keep = ranked.slice(0, 9);
  const hidden = ranked.slice(9);
  return JSON.stringify({
    order: [...keep, ...hidden],
    hidden,
    sizes: { system: 'large', calendar: 'small', weather: 'small', updates: 'small', battery: 'small', briefing: 'medium' },
    stacks: [['weather', 'battery']].filter((s) => s.every((x) => keep.includes(x))),
    reason: `System and Miner first — you open them most. Weather and Battery share a stack; ${hidden.length ? `${hidden.map((h) => h[0].toUpperCase() + h.slice(1)).join(', ')} move to the Add sheet` : 'nothing is removed'}.`,
  });
}

export const ask: Record<string, (body: Body) => string> = {
  'home.briefing': briefing,
  'home.layout': layout,
};

export const routes: MockRoute[] = [
  [
    'POST',
    /^\/relay\/wake$/,
    async (b) => {
      await sleep(900);
      return { ok: true, relay: 'home-router', mac: (b.mac as string) || '9c:6b:00:1f:22:a4', sent_ms: Date.now(), eta_s: 25 };
    },
  ],
  [
    'POST',
    /^\/relay\/notify-online$/,
    async (b) => {
      await sleep(400);
      return { ok: true, subscribed: b.enabled !== false };
    },
  ],
];
