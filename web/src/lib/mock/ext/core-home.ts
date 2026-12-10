// Home (core polish) mock: the AI briefing answer and the Wake-on-LAN relay.
//
//   ask['home.briefing']   generated FROM body.data (the facts snapshot Briefing.svelte builds from the
//                          same live topics the widgets read), so the numbers always match the widgets.
//                          Morning → overnight summary; daytime → exceptions only; nothing noteworthy →
//                          one line.
//   POST /relay/wake       Wake-on-LAN through a relay (BACKEND GAP: there is no relay service yet —
//                          the PC is asleep, so the agent can't send the magic packet itself).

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
  mode?: 'overnight' | 'exceptions';
  pc?: { name: string; cpu_temp_c: number | null; gpu_temp_c: number | null; mem_pct: number | null; hot: boolean; uptime_s: number | null } | null;
  miner?: {
    state: string;
    coin: string | null;
    hashrate_text: string | null;
    daily_usd: number;
    today_usd: number | null;
    hold_reason: string | null;
    drop_pct: number | null;
  } | null;
  updates?: { total: number; by_source: { name: string; count: number }[]; running: boolean } | null;
  calendar?: { current: Ev | null; next: Ev | null; remaining_today: number } | null;
  alerts?: { count: number; titles: string[] } | null;
  noteworthy?: boolean;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sources = (s: { name: string; count: number }[]) => s.slice(0, 3).map((x) => `${x.name} ${x.count}`).join(', ') + (s.length > 3 ? ` +${s.length - 3} more` : '');

function briefing(body: Body): string {
  const f = (body.data ?? {}) as Facts;
  const now = f.now_ms ?? Date.now();
  const m = f.miner;
  const u = f.updates;
  const c = f.calendar;
  const a = f.alerts;
  const pc = f.pc;
  const bullets: string[] = [];
  const minerLine = () => {
    if (!m) return null;
    if (m.state === 'mining') return `[miner] Mining ${m.coin ?? ''}${m.hashrate_text ? ` at ${m.hashrate_text}` : ''} — ${usd(m.daily_usd)}/day pace${m.drop_pct != null ? `, hashrate ${m.drop_pct}% below normal` : ''}`.replace('  ', ' ');
    if (m.state === 'paused') return `[miner] Miner paused${m.hold_reason ? ` — ${m.hold_reason}` : ''}`;
    if (m.state === 'failed') return `[miner] Miner failed and needs a look`;
    return `[miner] Miner ${m.state}`;
  };
  const calLine = () => {
    if (!c) return null;
    if (c.current) return `[calendar] Now: ${c.current.title} until ${at(c.current.end_ms)}`;
    if (c.next) return `[calendar] ${c.next.title} at ${at(c.next.start_ms)}${c.next.location ? ` · ${c.next.location}` : ''}`;
    return null;
  };
  const updLine = () => (u && u.total ? `[updates] ${plural(u.total, 'update')} ready — ${sources(u.by_source)}` : null);
  const alertLine = () => (a && a.count ? `[alerts] ${plural(a.count, 'alert')}: ${a.titles[0]}` : null);
  const hotLine = () =>
    pc?.hot ? `[system] Running hot — CPU ${Math.round(pc.cpu_temp_c ?? 0)}°, GPU ${Math.round(pc.gpu_temp_c ?? 0)}°${(pc.mem_pct ?? 0) >= 92 ? `, memory ${Math.round(pc.mem_pct ?? 0)}%` : ''}` : null;

  if (f.mode === 'overnight') {
    const earned = m?.today_usd != null && m.today_usd > 0 ? `the miner earned ${usd(m.today_usd)}` : m?.state === 'mining' ? `the miner kept running at ${usd(m.daily_usd)}/day` : 'the miner sat idle';
    const upd = u?.total ? `${plural(u.total, 'update')} ${u.total === 1 ? 'is' : 'are'} waiting` : 'everything is up to date';
    const lead = `Overnight ${earned}, ${upd}${a?.count ? `, and ${plural(a.count, 'alert')} came in` : ', and there were no alerts'}.`;
    const second = c?.current ? ` You're in ${c.current.title} until ${at(c.current.end_ms)}.` : c?.next ? ` First up: ${c.next.title} at ${at(c.next.start_ms)}.` : '';
    for (const l of [minerLine(), updLine(), alertLine() ?? hotLine(), calLine()]) if (l && bullets.length < 3) bullets.push(l);
    return `${lead}${second}\n\n${bullets.map((b) => `- ${b}`).join('\n')}`;
  }

  // daytime: exceptions only
  if (!f.noteworthy) {
    const name = pc?.name ?? 'Your PC';
    return m?.state === 'mining' ? `All quiet — ${name} is healthy and mining at ${usd(m.daily_usd)}/day.` : `All quiet — ${name} is healthy and nothing needs you.`;
  }
  const parts: string[] = [];
  if (pc?.hot) parts.push('your PC is running hot');
  if (c?.current) parts.push(`you're in ${c.current.title} until ${at(c.current.end_ms)}`);
  else if (c?.next && c.next.start_ms - now < 60 * 60e3) parts.push(`${c.next.title} starts at ${at(c.next.start_ms)}`);
  if (m && (m.drop_pct != null || ['failed', 'retrying'].includes(m.state))) parts.push(m.drop_pct != null ? `the hashrate is ${m.drop_pct}% below normal` : `the miner is ${m.state}`);
  if (a?.count) parts.push(plural(a.count, 'alert') + ' came in');
  if (u && u.total >= 10) parts.push(`${u.total} updates are piling up`);
  const lead = parts.length === 1 ? `Heads up: ${parts[0]}.` : `${parts.length === 2 ? 'Two' : parts.length === 3 ? 'Three' : 'A few'} things: ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}.`;
  for (const l of [hotLine(), calLine(), alertLine(), updLine(), minerLine()]) if (l && bullets.length < 3) bullets.push(l);
  return `${lead.charAt(0).toUpperCase()}${lead.slice(1)}\n\n${bullets.map((b) => `- ${b}`).join('\n')}`;
}

export const ask: Record<string, (body: Body) => string> = {
  'home.briefing': briefing,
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
];
