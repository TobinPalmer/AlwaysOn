// Mock for the Assistant + AI Usage pages: streaming chat with threads, regenerate, cancel,
// proposals (shared registry), Command mode, models, rich /ai/status with live call stats,
// /ai/settings, and a richer `usage.ai` topic with agy buckets.
//
// Proposals: every proposal this file creates lives in `globalThis.__aoProposals` (Map id → Proposal)
// and `/ai/actions/confirm` + `/ai/actions/reject` + `GET /ai/proposals` are answered from it, so
// other mock files can register theirs with `registerProposal()` (or by writing to that map).

import type { AgyBucket, UsageAiTopic } from '$lib/types/extras';
import type { AiCommandResponse, AiMessage, AiModel, AiModelStats, AiRecentCall, AiSettings, AiStatus, AiThread, Proposal } from '$lib/types/ai';
import { transport } from '$lib/core/transport';
import { fail, publish, sleep, sse, type Body, type MockRaw, type MockRoute } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const now = () => Date.now();
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

// ------------------------------------------------------------------------------------------ models

const MODELS: AiModel[] = [
  { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)', family: 'gemini', effort: 'low', quota_remaining: 0.94 },
  { id: 'gemini-3.8-flash-medium', name: 'Gemini 3.8 Flash (Medium)', family: 'gemini', effort: 'medium', quota_remaining: 0.94 },
  { id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)', family: 'gemini', effort: 'high', quota_remaining: 0.94 },
  { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)', family: 'gemini', effort: 'medium', quota_remaining: 0.72 },
  { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (Extra High)', family: 'gemini', effort: 'xhigh', quota_remaining: 0.72 },
  { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', family: 'claude', effort: null, quota_remaining: 0.58 },
  { id: 'claude-opus-5.5-max', name: 'Claude Opus 5.5 (Max)', family: 'claude', effort: 'max', quota_remaining: 0.58 },
  { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)', family: 'other', effort: 'medium', quota_remaining: 0.58 },
];

const SETTINGS: AiSettings = {
  enabled: true,
  agy_path: 'C:\\Users\\tobin\\.local\\bin\\agy.exe',
  workdir: 'C:\\ProgramData\\AlwaysOn\\ai',
  chat_model: 'gemini-3.8-flash-medium',
  fast_model: 'gemini-3.8-flash-low',
  vision_model: 'gemini-4-carbon-medium',
  effort: null,
  warm_per_model: 1,
  warm_keepalive_min: 20,
  max_processes: 4,
  max_turns_per_session: 40,
  max_session_tokens: 400000,
  idle_timeout_s: 900,
  max_session_age_s: 7200,
  turn_timeout_s: 120,
  queue_timeout_s: 30,
  briefing_interval_min: 30,
  briefing_morning: '07:30',
  anomalies_enabled: true,
  anomaly_interval_s: 120,
  anomaly_max_per_hour: 4,
};

const UPTIME_FROM = now() - 26 * 3600e3;
const warm = new Set<string>([SETTINGS.chat_model, SETTINGS.fast_model]);
const sessionsBorn = new Map<string, number>([
  [SETTINGS.chat_model, now() - 41 * 60e3],
  [SETTINGS.fast_model, now() - 3.2 * 3600e3],
]);
let busy = 0;

const quotaOf = (model: string) => MODELS.find((m) => m.id === model)?.quota_remaining ?? 0.9;
const poolOf = (model: string) => (/flash/.test(model) ? 'gemini_flash' : /^gemini/.test(model) ? 'gemini_pro' : 'claude_gpt');
// ------------------------------------------------------------------------------------------ call log + history
//
// One deterministic month of usage (seeded RNG, so screenshots are stable): background briefings
// every interval, anomaly checks, and chat/commands/explain mostly while you're awake. It feeds
// three things: the runner's recent calls (last 26 h ≈ since the agent started), the persisted
// daily history (`GET /ai/usage/history?days=N`) and the per-hour history the backend doesn't have
// yet (`?hours=N`, backend gap). Quota pools are derived from the calls inside each pool's window.

type Call = AiRecentCall & { summary?: string };
interface Tally { calls: number; errors: number; input_tokens: number; output_tokens: number }
interface HourRow extends Tally { start_ms: number; features: Record<string, number>; models: Record<string, Tally> }

let seed = 0x5eed2a11;
const srnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const sr = (a: number, b: number) => a + srnd() * (b - a);
const spick = <T,>(xs: T[]) => xs[Math.floor(srnd() * xs.length)];
function poisson(l: number) {
  const L = Math.exp(-l);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= srnd();
  } while (p > L);
  return k - 1;
}

const HOUR = 3600e3;
const HOURS = new Map<number, HourRow>();
const hourOf = (ts: number) => Math.floor(ts / HOUR) * HOUR;
const dayOf = (ts: number) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const tally = (): Tally => ({ calls: 0, errors: 0, input_tokens: 0, output_tokens: 0 });

const SUMMARIES: Record<string, string[]> = {
  briefing: ['Home briefing: PC status, miner and updates', 'Home briefing refresh', 'Morning briefing with weather and calendar'],
  anomalies: ['Checked a GPU temperature spike', 'Checked a memory jump from Chrome', 'Checked a disk write burst', 'Checked a network drop', 'Checked high CPU from MsMpEng.exe'],
  chat: ['Why are the fans loud?', 'Is 74°C okay for the GPU?', 'Summarize my updates', 'What’s using my memory?', 'Help me write a fan curve for gaming', 'Why did the miner restart last night?', 'Plan a quiet mode for movie night', 'What changed since this morning?'],
  command: ['“Set volume to 30%”', '“Pause Spotify”', '“Turn on silent mode”', '“Lock the PC in 10 minutes”', '“Open Steam”', '“Mute the mic”'],
  ask: ['Explain the CPU card', 'Explain the miner card', 'Explain the network card', 'Explain the storage card', 'Explain this AI Usage page'],
  vision: ['What’s on my screen?', 'Read the error dialog on screen', 'Describe the camera snapshot'],
  'process-insight': ['What is MsMpEng.exe doing?', 'Why is Discord using 2 GB?', 'Is svchost.exe safe?'],
  'summarize-timeline': ['Overnight timeline digest'],
  'fan-curve': ['Draft a quieter fan curve'],
  'log-doctor': ['Diagnose the PRL miner log', 'Read the Windows Update log'],
};

/** Which model a feature would use (chat sometimes goes to the bigger models). */
function modelFor(f: string) {
  if (f === 'chat') {
    const r = srnd();
    return r < 0.8 ? SETTINGS.chat_model : r < 0.93 ? 'gemini-4-neon-xhigh' : 'claude-sonnet-5.5';
  }
  if (f === 'vision') return SETTINGS.vision_model ?? SETTINGS.chat_model;
  if (f === 'ask' || f === 'process-insight' || f === 'fan-curve' || f === 'log-doctor') return SETTINGS.chat_model;
  return SETTINGS.fast_model;
}

function makeCall(feature: string, ts: number): Call {
  const model = modelFor(feature);
  const cold = srnd() < (feature === 'briefing' || feature === 'anomalies' ? 0.06 : 0.14);
  const big = /neon|opus|carbon|sonnet/.test(model);
  const ok = srnd() > 0.035;
  const error = ok ? undefined : spick(['turn timed out after 120 s', 'agy exited with status 1', 'quota exhausted for this model']);
  const latency = cold ? sr(6800, 9400) : sr(big ? 3200 : 1100, big ? 7800 : 3600);
  const failLatency = error?.startsWith('turn') ? 120000 : error?.startsWith('agy') ? sr(800, 4000) : sr(300, 900);
  const input = Math.round(feature === 'briefing' ? sr(1800, 2600) : feature === 'vision' ? sr(2400, 4200) : feature === 'command' ? sr(500, 900) : sr(700, 3200));
  return {
    ts: Math.round(ts),
    feature,
    model,
    warm: !cold,
    ok,
    latency_ms: Math.round(ok ? latency : failLatency),
    first_delta_ms: ok && feature !== 'command' ? Math.round(cold ? latency * 0.82 : sr(320, 900)) : null,
    input_tokens: input,
    output_tokens: ok ? Math.round(feature === 'briefing' ? sr(120, 220) : feature === 'command' ? sr(40, 120) : sr(140, 900)) : 0,
    error,
    summary: spick(SUMMARIES[feature] ?? ['AI request']),
  };
}

function histAdd(c: Call) {
  const k = hourOf(c.ts);
  const h = HOURS.get(k) ?? { start_ms: k, ...tally(), features: {}, models: {} };
  const m = (h.models[c.model] ??= tally());
  for (const t of [h, m] as Tally[]) {
    t.calls++;
    if (!c.ok) t.errors++;
    t.input_tokens += c.input_tokens;
    t.output_tokens += c.output_tokens;
  }
  h.features[c.feature] = (h.features[c.feature] ?? 0) + 1;
  HOURS.set(k, h);
}

const SEEDED: Call[] = [];
function synthHistory() {
  const today = dayOf(now());
  const first = hourOf(now() - 30 * 86400e3);
  for (let start = first; start <= now(); start += HOUR) {
    const d = new Date(start);
    const hr = d.getHours();
    const daysAgo = Math.round((today - dayOf(start)) / 86400e3);
    if (daysAgo === 9 || daysAgo === 10) continue; // the agent was off (PC away for a weekend)
    const span = Math.min(1, (now() - start) / HOUR);
    const awake = !(hr >= 2 && hr < 7) || daysAgo % 4 === 1;
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const evening = hr >= 18 && hr <= 23;
    const rates: [string, number][] = [
      ['briefing', daysAgo > 15 ? 1 : 60 / SETTINGS.briefing_interval_min],
      ['anomalies', awake ? 0.55 : 0.2],
    ];
    if (awake) {
      const chat = (evening ? 1.9 : hr >= 9 && hr < 18 ? (weekend ? 1.4 : 0.7) : 0.35) * (daysAgo < 3 ? 1.35 : 1);
      rates.push(['chat', chat], ['command', evening ? 0.8 : 0.35], ['ask', evening ? 0.45 : 0.3], ['vision', 0.08], ['process-insight', 0.06], ['fan-curve', 0.015], ['log-doctor', 0.03]);
    }
    for (const [f, rate] of rates) {
      const n = f === 'briefing' ? Math.round(rate * span) : poisson(rate * span);
      for (let i = 0; i < n; i++) {
        const ts = f === 'briefing' ? start + ((i + 0.15) / rate) * HOUR : start + srnd() * span * HOUR;
        if (ts > now() - 20e3) continue;
        const c = makeCall(f, ts);
        histAdd(c);
        if (ts > now() - 26 * HOUR) SEEDED.push(c);
      }
    }
    if (hr === 8 && span === 1) {
      const c = makeCall('summarize-timeline', start + 4 * 60e3);
      histAdd(c);
      if (c.ts > now() - 26 * HOUR) SEEDED.push(c);
    }
  }
}
synthHistory();

// Quota pools: each resets on its own window; what's left = 100 − other agy clients − our calls × cost.
const WINDOW: Record<string, number> = { gemini_pro: 5 * HOUR, gemini_flash: 5 * HOUR, claude_gpt: 168 * HOUR };
const RESET: Record<string, number> = { gemini_pro: now() + 192 * 60e3, gemini_flash: now() + 100 * 60e3, claude_gpt: now() + 54 * HOUR };
const OTHER: Record<string, number> = { gemini_pro: 6, gemini_flash: 2, claude_gpt: 12 }; // the IDE, other agy clients
const TARGET: Record<string, number> = { gemini_pro: 86, gemini_flash: 27, claude_gpt: 61 };
const COST: Record<string, number> = {};
const POOL: Record<string, number> = {};
const poolCalls = (k: string) => {
  let n = 0;
  for (const h of HOURS.values()) if (h.start_ms + HOUR > RESET[k] - WINDOW[k]) for (const [m, t] of Object.entries(h.models)) if (poolOf(m) === k) n += t.calls;
  return n;
};
for (const k of Object.keys(WINDOW)) {
  const n = poolCalls(k);
  COST[k] = Math.min(9, Math.max(0.8, (100 - OTHER[k] - TARGET[k]) / Math.max(1, n)));
  POOL[k] = Math.min(100, Math.max(3, 100 - OTHER[k] - n * COST[k]));
}
/** Start a new window for any pool whose reset has passed. */
function rollPools() {
  for (const k of Object.keys(WINDOW)) {
    if (now() < RESET[k]) continue;
    while (RESET[k] <= now()) RESET[k] += WINDOW[k];
    POOL[k] = 100 - OTHER[k] / 3;
  }
  for (const m of MODELS) m.quota_remaining = Math.round(POOL[poolOf(m.id)] * 10) / 1000;
}
rollPools();
const rtext = (k: string) => {
  const s = Math.max(60, Math.round((RESET[k] - now()) / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return 'in ' + (d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`);
};

function spend(model: string) {
  rollPools();
  const k = poolOf(model);
  POOL[k] = Math.max(0, POOL[k] - COST[k]);
  for (const m of MODELS) if (poolOf(m.id) === k) m.quota_remaining = Math.round(POOL[k] * 10) / 1000;
}

// Safety valve the backend doesn't have yet (`[ai] pause_background_below_pct`, 0 = off), and a
// background-only model override that reverts on its own (`background_model` + `background_model_until_ms`).
Object.assign(SETTINGS, { pause_background_below_pct: 0, background_model: null, background_model_until_ms: null });
const bgModel = () => {
  const x = SETTINGS as AiSettings & { background_model?: string | null; background_model_until_ms?: number | null };
  return x.background_model && (!x.background_model_until_ms || x.background_model_until_ms > now()) ? x.background_model : SETTINGS.fast_model;
};

const CALLS: Call[] = [];
function seedCalls() {
  CALLS.push(...SEEDED.sort((a, b) => a.ts - b.ts).slice(-400));
}
seedCalls();

const DEFAULT_SUMMARY: Record<string, string> = { chat: 'Chat reply', command: 'Voice or typed command', briefing: 'Home briefing refresh', anomalies: 'Anomaly check', ask: 'Explain a card' };
function record(c: Call) {
  c.summary ??= DEFAULT_SUMMARY[c.feature];
  CALLS.push(c);
  if (CALLS.length > 400) CALLS.splice(0, CALLS.length - 400);
  histAdd(c);
  spend(c.model);
}

/** Daily rows (oldest first, zero-filled) folded from the hourly history. */
function historyDays(n: number) {
  const today = dayOf(now());
  const days = Array.from({ length: n }, (_, i) => {
    const day = new Date(today);
    day.setDate(day.getDate() - (n - 1 - i));
    return { date: day.toISOString().slice(0, 10), start_ms: day.getTime(), ...tally(), features: {} as Record<string, number>, models: {} as Record<string, Tally> };
  });
  const idx = new Map(days.map((d, i) => [d.start_ms, i]));
  for (const h of HOURS.values()) {
    const i = idx.get(dayOf(h.start_ms));
    if (i == null) continue;
    const d = days[i];
    d.calls += h.calls;
    d.errors += h.errors;
    d.input_tokens += h.input_tokens;
    d.output_tokens += h.output_tokens;
    for (const [f, v] of Object.entries(h.features)) d.features[f] = (d.features[f] ?? 0) + v;
    for (const [m, t] of Object.entries(h.models)) {
      const x = (d.models[m] ??= tally());
      x.calls += t.calls;
      x.errors += t.errors;
      x.input_tokens += t.input_tokens;
      x.output_tokens += t.output_tokens;
    }
  }
  // the local date, not UTC (toISOString would shift it)
  for (const d of days) {
    const x = new Date(d.start_ms);
    d.date = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  }
  return days;
}

function historyHours(n: number) {
  const cur = hourOf(now());
  return Array.from({ length: n }, (_, i) => {
    const k = cur - (n - 1 - i) * HOUR;
    const h = HOURS.get(k);
    return h ? { ...h, features: { ...h.features }, models: { ...h.models } } : { start_ms: k, ...tally(), features: {}, models: {} };
  });
}

function stats(): Record<string, AiModelStats> {
  const out: Record<string, AiModelStats & { _l: number; _f: number; _fn: number }> = {};
  for (const c of CALLS) {
    const s = (out[c.model] ??= { calls: 0, errors: 0, cold_starts: 0, input_tokens: 0, output_tokens: 0, avg_latency_ms: 0, avg_first_delta_ms: 0, _l: 0, _f: 0, _fn: 0 });
    s.calls++;
    if (!c.ok) s.errors++;
    if (!c.warm) s.cold_starts++;
    s.input_tokens += c.input_tokens;
    s.output_tokens += c.output_tokens;
    if (c.ok) s._l += c.latency_ms;
    if (c.first_delta_ms != null) {
      s._f += c.first_delta_ms;
      s._fn++;
    }
  }
  return Object.fromEntries(
    Object.entries(out).map(([k, { _l, _f, _fn, ...s }]) => [k, { ...s, avg_latency_ms: Math.round(_l / Math.max(1, s.calls - s.errors)), avg_first_delta_ms: Math.round(_f / Math.max(1, _fn)) }]),
  );
}

function status(): AiStatus {
  const sessions = [...warm].map((model, i) => ({
    id: i + 1,
    model,
    schema: null,
    state: busy && model === SETTINGS.chat_model ? 'busy' : 'idle',
    turns: Math.round((now() - (sessionsBorn.get(model) ?? now())) / 180e3) + 1,
    age_s: Math.round((now() - (sessionsBorn.get(model) ?? now())) / 1000),
    idle_s: Math.round(rnd(4, 300)),
  }));
  return {
    ready: SETTINGS.enabled,
    enabled: SETTINGS.enabled,
    agy_path: SETTINGS.agy_path,
    defaults: {
      chat: SETTINGS.chat_model,
      fast: SETTINGS.fast_model,
      vision: SETTINGS.vision_model ?? SETTINGS.chat_model,
      features: { briefing: bgModel(), anomalies: bgModel(), command: SETTINGS.fast_model, chat: SETTINGS.chat_model, ask: SETTINGS.chat_model, vision: SETTINGS.vision_model ?? SETTINGS.chat_model },
    },
    effort: SETTINGS.effort,
    warm_sessions: warm.size,
    runner: { sessions, busy, spawning: 0, queued: 0, max_processes: SETTINGS.max_processes, warm_keys: [...warm], stats: stats(), recent: CALLS.slice(-40).reverse() },
    quota: (rollPools(),
    [
      ['Gemini Pro', 'Gemini 4 Neon (Extra High)', 'gemini_pro'],
      ['Gemini Pro', 'Gemini 4 Carbon (Medium)', 'gemini_pro'],
      ['Gemini Flash', 'Gemini 3.8 Flash', 'gemini_flash'],
      ['Claude & GPT', 'Claude Sonnet 5.5', 'claude_gpt'],
      ['Claude & GPT', 'Claude Opus 5.5 (Max)', 'claude_gpt'],
    ].map(([group, model, k]) => ({ group, model, remaining_pct: Math.round(POOL[k]), reset: rtext(k), reset_ms: RESET[k] }))),
    briefing_generated_ms: S.briefingAt,
    anomalies_enabled: SETTINGS.anomalies_enabled,
    uptime_s: Math.round((now() - UPTIME_FROM) / 1000),
  };
}

// ------------------------------------------------------------------------------------------ usage.ai

let usageUpdated = now() - 4 * 60e3;
function usageAi(): UsageAiTopic {
  rollPools();
  // `reset_ms` (epoch ms) is what the page forecasts from; agy itself only gives the loose `reset` text
  const bucket = (id: string, name: string, k: string): AgyBucket => ({ id, name, remaining_pct: Math.round(POOL[k] * 10) / 10, used_pct: Math.round((100 - POOL[k]) * 10) / 10, reset: rtext(k), reset_ms: RESET[k] }) as AgyBucket;
  const pool = (k: string, models: number) => ({ remaining_pct: Math.round(POOL[k] * 10) / 10, used_pct: Math.round((100 - POOL[k]) * 10) / 10, models, reset: rtext(k), reset_ms: RESET[k] });
  const pools = { gemini_pro: pool('gemini_pro', 2), gemini_flash: pool('gemini_flash', 3), claude_gpt: pool('claude_gpt', 3) };
  return {
    codex: {
      available: true,
      hourly: { used_percent: 23, window_minutes: 300, resets_at_ms: now() + 2.4 * 3600e3 },
      weekly: { used_percent: 41, window_minutes: 10080, resets_at_ms: now() + 3.2 * 86400e3 },
      plan: 'pro',
      limit_reached: null,
      as_of: new Date(now() - 18 * 60e3).toISOString(),
    },
    antigravity: {
      available: true,
      groups: [
        { name: 'Gemini Pro', description: 'Gemini 4 Neon and Carbon share this quota', buckets: [bucket('gemini-4-neon-xhigh', 'Gemini 4 Neon (Extra High)', 'gemini_pro'), bucket('gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)', 'gemini_pro')] },
        {
          name: 'Gemini Flash',
          description: 'Everyday model for chat, briefings and commands',
          buckets: [bucket('gemini-3.8-flash-low', 'Gemini 3.8 Flash (Low)', 'gemini_flash'), bucket('gemini-3.8-flash-medium', 'Gemini 3.8 Flash (Medium)', 'gemini_flash'), bucket('gemini-3.8-flash-high', 'Gemini 3.8 Flash (High)', 'gemini_flash')],
        },
        { name: 'Claude & GPT', description: 'Third-party models, weekly quota', buckets: [bucket('claude-sonnet-5.5', 'Claude Sonnet 5.5', 'claude_gpt'), bucket('claude-opus-5.5-max', 'Claude Opus 5.5 (Max)', 'claude_gpt'), bucket('gpt-oss-120b-medium', 'GPT-OSS 120B (Medium)', 'claude_gpt')] },
      ],
      pools,
    },
    gemini: pools.gemini_pro,
    gemini_flash: pools.gemini_flash,
    claude: pools.claude_gpt,
    updated_ms: usageUpdated,
  };
}

// ------------------------------------------------------------------------------------------ proposals

const G = globalThis as unknown as { __aoProposals?: Map<string, Proposal> };
const PROPS: Map<string, Proposal> = (G.__aoProposals ??= new Map());
let pseq = 1;

/** Register a proposal so the shared confirm/reject endpoints can run it. */
export function registerProposal(p: Proposal) {
  PROPS.set(p.proposal_id, p);
  return p;
}

const DANGEROUS = /^power\.(restart|shutdown|logout|hibernate)|process\.kill|windows?\.close|packages\.upgrade_all|shell\./;
function propose(action: string, title: string, args: Body, reason: string, source = 'chat', effect?: string): Proposal {
  // `effect` is the expected outcome line (backend gap: not in the Proposal type yet)
  const p = { proposal_id: `pa${pseq++}${Math.random().toString(36).slice(2, 6)}`, action, title, args, reason, dangerous: DANGEROUS.test(action), status: 'proposed', source, created_ms: now(), ...(effect ? { effect } : {}) } as Proposal;
  return registerProposal(p);
}

async function runAction(action: string, args: Body) {
  const r = await transport().fetch(`/api/v1/actions/${encodeURIComponent(action)}`, { method: 'POST', body: JSON.stringify(args ?? {}), headers: { 'content-type': 'application/json' } });
  const j = (await r.json().catch(() => ({}))) as { result?: unknown; error?: string };
  if (!r.ok) throw new Error(j.error ?? `${action} failed`);
  return j.result ?? null;
}

// ------------------------------------------------------------------------------------------ answers

interface Answer {
  text: string;
  props?: [action: string, title: string, args: Body, reason: string, effect?: string][];
  /** tool steps streamed before the reply (`step` events) */
  steps?: string[];
  /** live data the answer used (`meta.sources` / `done.sources`) */
  sources?: string[];
  /** suggested next prompts (`done.followups`) */
  followups?: string[];
  /** saved to memory while answering (`memory` event, backend gap) */
  remember?: string;
  /** memory ids the answer drew on (`done.memories_used`, backend gap) */
  memories?: string[];
  /** inline live widgets (`done.widgets`, backend gap) */
  widgets?: Record<string, unknown>[];
}

const fmt = (n: number, d = 0) => n.toFixed(d);
const bytes = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);

function answer(msg: string, kinds: string[], alt: number): Answer {
  const q = msg.toLowerCase();
  const sys = sim.system();
  const gpu = sys.gpu[0];
  const top = sys.top.cpu.slice(0, 4);
  const intro = (xs: string[]) => xs[alt % xs.length];

  if (kinds.includes('screen'))
    return {
      text: `${intro(['Here’s what’s on your screen:', 'Looking at your screen right now:', 'On your main display:'])}\n\n- **VS Code** is in front with \`Assistant.svelte\` open; the terminal shows \`pnpm check\` finished with **0 errors**.\n- **Spotify** is playing in the background and **Discord** has 3 unread messages.\n- The taskbar clock says ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, and Windows is showing an update reminder in the corner.\n\nNothing looks wrong. Want me to pause the music while you work?`,
      props: [['media.pause', 'Pause music', {}, 'Spotify is playing while you code', 'Spotify pauses · resume anytime']],
      steps: ['Capturing your screen', 'Reading what’s on it'],
      sources: ['screen', 'media'],
      followups: ['Close Discord', 'Summarize the open code', 'What’s the update reminder?'],
    };
  if (kinds.includes('camera'))
    return { steps: ['Taking a camera frame'], sources: ['camera'], followups: ['Tell me when someone sits down', 'Lock the PC'], text: `The PC camera shows your **desk and an empty chair**. The room lights are on and nobody is in frame. The monitor is on and showing the lock screen.\n\nIf you want to be told when someone sits down, I can draft an automation for that.` };
  if (kinds.includes('image'))
    return {
      text: `${intro(['From the photo:', 'Here’s what I can see in your photo:'])}\n\nIt looks like the **back of a laptop** with a USB-C charger plugged into the left port. The charging LED is **amber**, which on ASUS Zephyrus models usually means it’s charging but not full yet. White would mean fully charged.\n\nYour battery is at **${Math.round(sys.battery?.percent ?? 78)}%**${sys.battery?.plugged ? ' and plugged in' : ''}, so that matches.`,
    };

  if (/restart|reboot/.test(q)) return { steps: ['Checking open apps'], sources: ['apps'], text: 'I can restart the PC. **VS Code** and **Chrome** are open, so save anything unfinished first. Hold the button to confirm.', props: [['power.restart', 'Restart PC', {}, 'You asked to restart', 'Back in about 1 min · miner resumes']] };
  if (/shut ?down|turn off the pc|power off/.test(q)) return { text: 'Ready to shut down. Hold the button to confirm.', props: [['power.shutdown', 'Shut down', {}, 'You asked to shut down', 'Miner stops · wake with Find my PC']] };
  if (/\block\b/.test(q)) return { text: 'Locking the PC.', props: [['power.lock', 'Lock PC', {}, 'You asked to lock it', 'Locks immediately · apps keep running']] };

  if (/quiet|silent|night|sleep mode|loud|noise|fan/.test(q))
    return {
      text: `${intro(['The fans are loud because the GPU is busy.', 'Most of the noise is the GPU working hard.'])} It’s at **${Math.round(gpu.temp_c ?? S.gpuTemp)}°C** and ${Math.round(gpu.usage ?? 98)}% load from the miner, and the CPU is at ${Math.round(sys.cpu.usage)}%.\n\n| | Now | Silent mode |\n|---|---|---|\n| GPU temp | ${Math.round(gpu.temp_c ?? S.gpuTemp)}°C | about ${Math.round((gpu.temp_c ?? S.gpuTemp) + 4)}°C |\n| Fan noise | Loud | Quiet |\n| Hashrate | ${fmt(S.prlHash / 1e6, 1)} MH/s | about ${fmt((S.prlHash / 1e6) * 0.88, 1)} MH/s |\n\nSilent mode trades about 12% of the hashrate for much quieter fans.${/night/.test(q) ? ' For the night I’d also turn the volume down.' : ''}`,
      props: [
        ['perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Quieter fans; slightly lower hashrate', `~${Math.round((gpu.temp_c ?? S.gpuTemp) + 4)}°C · −12% hashrate · much quieter`],
        ...(/night|quiet/.test(q) ? ([['audio.set_volume', 'Volume 20%', { value: 0.2 }, 'Quieter for the night', `${Math.round(S.volume * 100)}% → 20%`]] as Answer['props'] & object) : []),
        ...(/night/.test(q) && S.minerOn ? ([['miner.stop', 'Pause miner', {}, 'Silent overnight', 'GPU idles · −$0.14/h']] as Answer['props'] & object) : []),
      ],
      steps: ['Reading sensors', 'Checking miner', 'Comparing fan modes'],
      sources: ['sensors', 'fans', 'miner'],
      followups: ['Schedule Silent at night', 'Show the fan curve', 'What does Turbo cost?'],
      memories: /night/.test(q) ? ['m-fans', 'm-night'] : ['m-fans'],
      remember: /night/.test(q) ? 'Wants the PC quiet at night: Silent mode and low volume after 11 pm.' : undefined,
      widgets: [{ kind: 'sparkline', metric: 'gpu_temp', window_ms: 2 * 3600e3, label: 'GPU temp' }],
    };

  if (/cpu|slow|using|busy|lag/.test(q))
    return {
      text: `${intro(['Your CPU is at', 'Right now the CPU is at'])} **${Math.round(sys.cpu.usage)}%** and ${Math.round(sys.cpu.temp_c ?? 60)}°C. The busiest apps:\n\n| App | CPU | Memory |\n|---|---:|---:|\n${top.map((p) => `| ${p.name} | ${fmt(p.cpu, 1)}% | ${bytes(p.mem)} |`).join('\n')}\n\nThat’s normal. The miner runs on the GPU, so it barely touches the CPU. If something feels slow, it’s more likely memory (${Math.round(sys.mem.percent)}% used).`,
      steps: ['Reading sensors', 'Listing busy apps'],
      sources: ['sensors', 'processes'],
      followups: ['Which app uses the most memory?', 'Is anything stuck?', 'Show all processes'],
      widgets: [{ kind: 'processes', sort: 'cpu', limit: 5, label: 'Busiest apps' }],
    };

  if (/gpu|hot|temp|thermal/.test(q))
    return {
      text: `**${Math.round(gpu.temp_c ?? S.gpuTemp)}°C is fine** for an RTX 5080 Laptop GPU under load. It starts slowing itself down at about 87°C, so you have plenty of headroom.\n\n- **Load:** ${Math.round(gpu.usage ?? 97)}% (the miner)\n- **CPU:** ${Math.round(sys.cpu.temp_c ?? 60)}°C\n- **Tip:** a laptop stand helps more than you’d think. Air comes in from the bottom.\n\nIf you want it cooler, Turbo mode runs the fans harder.`,
      props: [['perf.set_mode', 'Switch to Turbo', { mode: 'turbo' }, 'More airflow, cooler GPU', `~${Math.round((gpu.temp_c ?? S.gpuTemp) - 6)}°C · louder fans`]],
      steps: ['Reading sensors', 'Checking miner'],
      sources: ['sensors', 'miner'],
      followups: ['Show the fan curve', 'Is the miner throttling?', 'Keep it under 75°C'],
      widgets: [{ kind: 'sparkline', metric: 'gpu_temp', window_ms: 2 * 3600e3, label: 'GPU temp' }],
    };

  if (/miner|mining|hash|earn|profit/.test(q)) {
    const m = sim.miner();
    const usd = m.earnings?.today_usd ?? 0;
    return {
      text: S.minerOn
        ? `The miner is **healthy**.\n\n- **Hashrate:** ${fmt(S.prlHash / 1e6, 1)} MH/s, steady over the last hour\n- **Shares:** ${S.accepted} accepted, ${S.rejected} rejected (${fmt((S.rejected / Math.max(1, S.accepted + S.rejected)) * 100, 2)}%)\n- **GPU:** ${Math.round(S.gpuTemp)}°C\n- **Today:** about **$${usd.toFixed(2)}** before electricity\n\nAt about 115 W that’s roughly $0.40 a day in power at $0.15/kWh, so it’s still clearly profitable.`
        : `The miner is **stopped**. At current prices it would earn about **$${((S.prlHash / 28.4e6) * 3.42).toFixed(2)} a day** before electricity, roughly $0.40 a day in power, so starting it is worth it while you’re not gaming.`,
      props: [[S.minerOn ? 'miner.stop' : 'miner.start', S.minerOn ? 'Stop miner' : 'Start miner', {}, S.minerOn ? 'Frees the GPU' : 'Earn while idle', S.minerOn ? `GPU free · −$${(usd / 24).toFixed(2)}/h` : '≈ $3.40/day · GPU busy']],
      steps: ['Checking miner', 'Fetching pool earnings'],
      sources: ['miner', 'pool'],
      followups: ['Mine only at night', 'Show earnings this week', 'Is the GPU throttling?'],
    };
  }

  if (/update|upgrade|package|patch/.test(q)) {
    const pk = sim.packages();
    const list = pk.managers.filter((m) => m.updates.length);
    return {
      text: `You have **${pk.total_updates} updates**. Here’s what matters:\n\n${list
        .map((m) => `- **${m.name}** (${m.updates.length}): ${m.updates.slice(0, 3).map((u) => `${u.name} ${u.latest}`).join(', ')}${m.updates.length > 3 ? '…' : ''}`)
        .join('\n')}\n\n**Install first:** the Windows cumulative update (security fixes; **needs a restart**) and the OpenSSL fixes in apt.\n**Can wait:** dev tools like npm packages and rustup.\n\nTonight is a good time. The miner pauses itself during the restart.`,
      props: [['packages.upgrade_all', 'Install all updates', {}, 'Runs every package manager in turn', 'About 20 min · restart needed']],
      steps: ['Checking updates', 'Ranking by importance'],
      sources: ['updates'],
      followups: ['Which need a restart?', 'Install them tonight at 2 AM', 'Open Updates'],
    };
  }

  if (/weather|rain|umbrella|outside|jacket/.test(q)) {
    const w = sim.weather();
    const rain = Math.max(w.today?.precip_prob ?? 0, ...w.hourly.slice(0, 12).map((h) => h.precip_prob ?? 0));
    return { steps: ['Checking the forecast'], sources: ['weather'], followups: ['What about tomorrow?', 'Will it rain this weekend?'], text: `It’s **${Math.round(w.current.temp)}°** and ${w.current.condition.toLowerCase()} in ${w.location.name}. Today’s high is ${w.today?.max}° and the low is ${w.today?.min}°.\n\n${rain >= 40 ? `**Yes, take an umbrella.** There’s a ${Math.round(rain)}% chance of rain later today.` : `Rain is unlikely (${Math.round(rain)}%), so you can leave the umbrella at home.`}` };
  }

  if (/memory|ram/.test(q)) {
    // real numbers from the same sample the Processes page shows (sizes in bytes → GB/MB, never %)
    const hogs = sys.top.mem.slice(0, 3);
    const nice = (n: string) => ({ chrome: 'Chrome', Code: 'VS Code', vmmem: 'WSL', bzminer: 'the miner' } as Record<string, string>)[n] ?? n;
    const free = sys.mem.total != null && sys.mem.used != null ? sys.mem.total - sys.mem.used : null;
    return {
      steps: ['Reading memory use', 'Listing busy apps'],
      sources: ['sensors', 'processes'],
      followups: ['Is anything leaking?', 'Can I close Chrome safely?', 'Show all processes'],
      widgets: [{ kind: 'processes', sort: 'mem', limit: 5, label: 'Most memory' }],
      text: `Memory is **${Math.round(sys.mem.percent)}% used**${free != null ? ` with ${bytes(free)} free` : ''}. The biggest users are ${hogs.map((p, i) => `${i === hogs.length - 1 ? 'and ' : ''}**${nice(p.name)}** (${bytes(p.mem)})`).join(', ')}.\n\nNothing is leaking. If it goes over 90%, closing a browser window gives back the most memory.`,
    };
  }

  if (/battery|charge/.test(q))
    return { steps: ['Reading battery'], sources: ['battery'], followups: ['Set the charge limit to 80%', 'How long will it last?'], text: `The battery is at **${Math.round(sys.battery?.percent ?? 80)}%**${sys.battery?.plugged ? ', plugged in' : ''}. Battery health is **94%** after 87 cycles, which is excellent.\n\n- Keep the **80% charge limit** on while you’re mostly plugged in\n- Use **Silent** mode on battery; Turbo drains it about twice as fast` };

  if (/script|powershell|bash|command line|terminal|clean|temp files/.test(q))
    return {
      text: `Here’s a safe PowerShell snippet that clears temp files older than 7 days:\n\n\`\`\`powershell\n$cutoff = (Get-Date).AddDays(-7)\nGet-ChildItem $env:TEMP -Recurse -Force -ErrorAction SilentlyContinue |\n  Where-Object { $_.LastWriteTime -lt $cutoff } |\n  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue\n\`\`\`\n\nIt skips files in use, so it won’t break anything that’s running. Usually frees **1–4 GB**. Run it from the Terminal page or paste it into PowerShell.`,
    };

  if (/meeting|calendar|prep|next event|schedule/.test(q)) {
    const n = sim.calendar().next;
    if (!n) return { text: 'Your calendar is clear for the rest of the day.' };
    const mins = Math.round((n.start_ms - now()) / 60e3);
    return {
      text: `Next up: **${n.title}**${n.location ? ` at ${n.location}` : ''}, ${mins <= 0 ? 'happening now' : mins < 60 ? `in ${mins} minutes` : `at ${new Date(n.start_ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}.\n\nTo get ready:\n\n- [ ] Pause the miner so the GPU is free for video calls\n- [ ] Switch to Silent mode so the fans don’t get picked up\n- [x] Updates won’t restart the PC during the meeting\n\nWant me to do the first two?`,
      props: [
        ['miner.stop', 'Pause miner', {}, 'Free the GPU for the call', 'GPU free for video · −$0.14/h'],
        ['perf.set_mode', 'Silent mode', { mode: 'silent' }, 'Quieter during the meeting', 'Fans quiet · ~4°C warmer'],
      ],
      steps: ['Checking calendar', 'Checking miner', 'Checking updates'],
      sources: ['calendar', 'miner', 'updates'],
      followups: ['Remind me 5 min before', 'Mute the PC during it'],
    };
  }

  if (/volume|louder|quieter|mute/.test(q)) {
    const down = /down|quieter|lower|mute/.test(q);
    const v = Math.max(0, Math.min(1, Math.round((S.volume + (down ? -0.2 : 0.2)) * 20) / 20));
    return { text: `Setting the volume to **${Math.round(v * 100)}%**.`, sources: ['audio'], props: [['audio.set_volume', `Volume ${Math.round(v * 100)}%`, { value: v }, 'You asked to change the volume', `${Math.round(S.volume * 100)}% → ${Math.round(v * 100)}%`]] };
  }

  if (/health|healthy|ok\??$|check|status|how.*(pc|computer)/.test(q))
    return {
      text: `${intro(['Your PC is in good shape.', 'All good. Here’s the quick health check:'])}\n\n- ✓ **CPU** ${Math.round(sys.cpu.usage)}% at ${Math.round(sys.cpu.temp_c ?? 60)}°C\n- ✓ **Memory** ${Math.round(sys.mem.percent)}% used\n- ✓ **GPU** ${Math.round(gpu.temp_c ?? S.gpuTemp)}°C under the miner\n- ✓ **Disk** has plenty of free space\n- ⚠ **${sim.packages().total_updates} updates** waiting, including one that needs a restart\n\nOnly the updates need you. Everything else is running fine.`.replace(/✓ /g, '').replace(/⚠ /g, ''),
      steps: ['Reading sensors', 'Checking miner', 'Checking updates', 'Checking disks'],
      sources: ['sensors', 'miner', 'updates', 'disks'],
      followups: ['Install the updates tonight', 'Why is memory so high?', 'Run a speed test'],
    };

  if (/hello|hi\b|hey|thanks|thank you/.test(q)) return { text: pick(['Hi! What can I help you with on your PC?', 'You’re welcome. Anything else?', 'Hey! Ask me anything about your PC, or switch on Command mode to have me do things.']) };

  return {
    steps: ['Reading sensors', 'Checking miner'],
    sources: ['sensors', 'miner'],
    followups: ['Why are the fans loud?', 'Summarize my updates', 'What’s on my screen?'],
    text: `${intro(['Here’s what I can tell you.', 'Good question.'])} Right now your PC is running normally: CPU **${Math.round(sys.cpu.usage)}%**, memory **${Math.round(sys.mem.percent)}%**, GPU **${Math.round(gpu.temp_c ?? S.gpuTemp)}°C** with the miner ${S.minerOn ? 'running' : 'stopped'}.\n\nI can look at what’s using resources, explain updates, check the miner, read your screen, or change settings like performance mode and volume. Try:\n\n1. “Why are the fans loud?”\n2. “Summarize my updates”\n3. “What’s on my screen?”`,
  };
}

function titleFor(msg: string): string {
  const q = msg.toLowerCase();
  if (/fan|loud|noise/.test(q)) return 'Loud fans';
  if (/update|package/.test(q)) return 'Pending updates';
  if (/miner|mining|hash/.test(q)) return 'Miner check';
  if (/screen/.test(q)) return 'What’s on screen';
  if (/cpu/.test(q)) return 'CPU usage';
  if (/gpu|hot|temp/.test(q)) return 'GPU temperature';
  if (/weather|rain|umbrella/.test(q)) return 'Weather today';
  if (/health|check/.test(q)) return 'Health check';
  if (/powershell|script|temp files/.test(q)) return 'Clean up temp files';
  if (/meeting|prep|calendar/.test(q)) return 'Meeting prep';
  const t = msg.replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  return t.length > 36 ? t.slice(0, 34).trimEnd() + '…' : t || 'New chat';
}

// ------------------------------------------------------------------------------------------ threads

const THREADS = new Map<string, AiThread>();
function seedThread(id: string, title: string, agoMin: number, turns: [string, string, ('image' | 'screen' | 'camera')[]?, Proposal[]?][], model = SETTINGS.chat_model) {
  const start = now() - agoMin * 60e3;
  const messages: AiMessage[] = [];
  turns.forEach(([u, a, atts, acts], i) => {
    messages.push({ role: 'user', text: u, ts: start + i * 90e3, attachments: atts });
    messages.push({ role: 'assistant', text: a, ts: start + i * 90e3 + 6e3, model, actions: acts });
  });
  THREADS.set(id, { id, title, created_ms: start, updated_ms: messages[messages.length - 1].ts, model, messages });
}

function seedThreads() {
  const done = (action: string, title: string, args: Body, reason: string): Proposal => ({ ...propose(action, title, args, reason), status: 'executed' });
  seedThread(
    'th-fans',
    'Loud fans',
    95,
    [
      [
        'Why are my fans so loud right now?',
        `The fans are loud because the GPU is busy. It’s at **74°C** and 98% load from the miner, and the CPU is at 18%.\n\n| | Now | Silent mode |\n|---|---|---|\n| GPU temp | 74°C | about 78°C |\n| Fan noise | Loud | Quiet |\n| Hashrate | 28.4 MH/s | about 25.0 MH/s |\n\nSilent mode trades about 12% of the hashrate for much quieter fans.`,
        undefined,
        [{ ...done('perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Quieter fans; slightly lower hashrate'), effect: 'GPU about +4°C · hashrate about −12% · much quieter' } as Proposal],
      ],
      ['Much better, thanks. Will 78°C hurt it long term?', 'No. **78°C is well within spec** for the RTX 5080 Laptop GPU. It only starts slowing itself down at about 87°C, and laptop GPUs are built to run in the 70s for years.\n\nWhat *does* help long term:\n\n- Keep the vents clear (don’t run it on a bed or couch)\n- Blow the dust out every 6–12 months\n- Leave the **80% charge limit** on, since heat and a full battery together wear the battery'],
    ],
  );
  seedThread(
    'th-updates',
    'Pending updates',
    26 * 60,
    [
      [
        'Summarize my pending updates',
        'You have **9 updates**. Here’s what matters:\n\n- **Windows Update** (1): 2026-12 Cumulative Update (KB5049981)\n- **winget** (3): Discord 1.0.9180, PowerToys 0.87.1, 7-Zip 24.09\n- **apt** (4): openssl 3.0.13-0ubuntu3.5, libssl3, curl, tzdata\n- **npm** (1): pnpm 10.4.0\n\n**Install first:** the Windows cumulative update (security fixes; **needs a restart**) and the OpenSSL fixes in apt.\n**Can wait:** dev tools like pnpm.',
        undefined,
        [{ ...propose('packages.upgrade_all', 'Install all updates', {}, 'Runs every package manager in turn'), status: 'rejected' }],
      ],
    ],
  );
  seedThread(
    'th-temp',
    'Clean up temp files',
    4 * 24 * 60,
    [['Give me a PowerShell one-liner to clear old temp files', 'Here’s a safe PowerShell snippet that clears temp files older than 7 days:\n\n```powershell\n$cutoff = (Get-Date).AddDays(-7)\nGet-ChildItem $env:TEMP -Recurse -Force -ErrorAction SilentlyContinue |\n  Where-Object { $_.LastWriteTime -lt $cutoff } |\n  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue\n```\n\nIt skips files in use, so it won’t break anything that’s running. Usually frees **1–4 GB**.']],
    'gemini-4-neon-xhigh',
  );
  seedThread('th-screen', 'What’s on screen', 3 * 60, [['What’s on my screen?', 'On your main display:\n\n- **VS Code** with `routes.ts` open\n- **Spotify** playing *Midnight City* by M83\n- A Windows update reminder in the corner\n\nNothing looks wrong.', ['screen']]], 'gemini-4-carbon-medium');
  seedThread('th-miner', 'Miner check', 9 * 24 * 60, [['Is mining still worth it?', 'Yes. At **28.4 MH/s** you’re earning about **$3.42 a day** before electricity. Power costs about **$0.40 a day** at $0.15/kWh, so you clear about **$3.00 a day**, or roughly $90 a month.']]);
  // Rich reply metadata on the seeded fan chat (backend gap: steps/sources/followups aren't persisted yet)
  const fans = THREADS.get('th-fans')!.messages;
  Object.assign(fans[1], { steps: [{ id: 's1', label: 'Reading sensors', state: 'done' }, { id: 's2', label: 'Checking miner', state: 'done' }, { id: 's3', label: 'Comparing fan modes', state: 'done' }], sources: ['sensors', 'miner'] });
  Object.assign(fans[3], { sources: ['sensors'], followups: ['Schedule Silent at night', 'Show the fan curve', 'Undo Silent mode'], widgets: [{ kind: 'sparkline', metric: 'gpu_temp', window_ms: 2 * 3600e3, label: 'GPU temp' }], memories_used: [{ id: 'm-pc', text: 'My PC is an ASUS ROG Zephyrus with an RTX 5080 Laptop GPU.' }, { id: 'm-fans', text: 'Prefers Silent fan mode in the evening, even if the hashrate drops a little.' }] });
}
seedThreads();

const PINNED = new Set<string>(['th-fans']);

const summary = (t: AiThread) => ({
  id: t.id,
  title: t.title,
  created_ms: t.created_ms,
  updated_ms: t.updated_ms,
  messages: t.messages.length,
  // raw Markdown like the agent sends (the app turns it into a plain one-line preview)
  preview: (t.messages[t.messages.length - 1]?.text ?? '').slice(0, 400),
  // backend gap: `pinned` isn't stored by the agent yet
  pinned: PINNED.has(t.id),
  // backend gap: AiThreadSummary has no `model` yet
  model: t.model ?? null,
});

/** Full-text thread search (backend gap: `GET /ai/threads?q=`): every term must appear in the title or a message. */
function searchThreads(q: string) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const plain = (s: string) => s.replace(/[#*`|>]/g, '').replace(/\s+/g, ' ').trim();
  const out: (ReturnType<typeof summary> & { match: { text: string; ts: number } | null })[] = [];
  for (const t of [...THREADS.values()].sort((a, b) => b.updated_ms - a.updated_ms)) {
    const hit = [...t.messages].reverse().find((m) => terms.every((w) => m.text.toLowerCase().includes(w)));
    if (hit) {
      const flat = plain(hit.text);
      const i = Math.max(0, flat.toLowerCase().indexOf(terms[0]) - 40);
      out.push({ ...summary(t), match: { text: `${i ? '…' : ''}${flat.slice(i, i + 140)}`, ts: hit.ts } });
    } else if (terms.every((w) => t.title.toLowerCase().includes(w))) out.push({ ...summary(t), match: null });
  }
  return out;
}

/** A short AI title (backend gap: `POST /ai/threads/{id}/title`). */
function aiTitle(t: AiThread): string {
  const text = t.messages.map((m) => m.text).join(' ').toLowerCase();
  if (/silent/.test(text) && /fan|loud/.test(text)) return 'Quieting the fans with Silent mode';
  if (/temp files|powershell/.test(text)) return 'PowerShell temp file cleanup';
  if (/update|kb50/.test(text)) return 'Which updates to install first';
  if (/screen|display/.test(text)) return 'What’s on the main display';
  if (/mining|miner|hashrate/.test(text)) return 'Is mining still profitable?';
  if (/weather|umbrella|rain/.test(text)) return 'Umbrella check for today';
  if (/gpu|temp|hot/.test(text)) return 'GPU temperature under load';
  if (/cpu|slow/.test(text)) return 'What’s using the CPU';
  if (/meeting|calendar/.test(text)) return 'Getting ready for the next meeting';
  return titleFor(t.messages[0]?.text ?? 'New chat');
}

// Assistant memory (backend gap: `GET/PUT /ai/memory`)
interface MemoryItem {
  id: string;
  text: string;
  created_ms: number;
  source: 'user' | 'ai';
  /** the chat an AI-learned memory came from */
  thread_id?: string;
}
let MEMORY: MemoryItem[] = [
  { id: 'm-night', text: 'I mine overnight, so don’t suggest stopping the miner after 11 pm.', created_ms: now() - 12 * 86400e3, source: 'user' },
  { id: 'm-fans', text: 'Prefers Silent fan mode in the evening, even if the hashrate drops a little.', created_ms: now() - 5 * 86400e3, source: 'ai', thread_id: 'th-fans' },
  { id: 'm-pc', text: 'My PC is an ASUS ROG Zephyrus with an RTX 5080 Laptop GPU.', created_ms: now() - 30 * 86400e3, source: 'user' },
];

// ------------------------------------------------------------------------------------------ chat stream

const running = new Map<string, AbortController>();

function chatStream(b: Body, init: RequestInit): Response {
  const message = String(b.message ?? '').trim();
  const atts = (Array.isArray(b.attachments) ? b.attachments : []) as { kind: string }[];
  const kinds = atts.map((a) => a.kind === 'image' && /screen/i.test(String((a as { name?: string }).name ?? '')) ? 'screen' : a.kind === 'image' && /camera/i.test(String((a as { name?: string }).name ?? '')) ? 'camera' : a.kind);
  const regenerate = !!b.regenerate;
  let t = b.thread_id ? THREADS.get(String(b.thread_id)) : undefined;
  const fresh = !t;
  if (!t) {
    const id = 'th-' + Math.random().toString(36).slice(2, 9);
    t = { id, title: titleFor(message), created_ms: now(), updated_ms: now(), messages: [] };
    THREADS.set(id, t);
  }
  const thread = t;
  let alt = 0;
  if (regenerate && thread.messages[thread.messages.length - 1]?.role === 'assistant') {
    thread.messages.pop();
    alt = 1 + Math.floor(Math.random() * 3);
  } else if (!regenerate) {
    thread.messages.push({ role: 'user', text: message, ts: now(), attachments: kinds.length ? (kinds as AiMessage['attachments']) : undefined });
  }
  const model = String(b.model || (kinds.length ? (SETTINGS.vision_model ?? SETTINGS.chat_model) : SETTINGS.chat_model));
  const isWarm = warm.has(model);
  const big = /neon|opus|carbon|high/.test(model);
  const requestId = 'rq' + now().toString(36);
  const ac = new AbortController();
  running.set(requestId, ac);
  init.signal?.addEventListener('abort', () => ac.abort());

  const a = answer(message, kinds, alt);
  const started = now();
  busy++;
  // Auto routing explanation (backend gap: `meta.route_reason`)
  const routeReason = b.model ? undefined : kinds.length ? 'Sent to the vision model because the message had a picture' : a.text.length > 600 ? 'Answered by Flash: a quick lookup of live data, no deep reasoning needed' : 'Answered by Flash because it was a short question';
  const used = (a.memories ?? []).map((id) => MEMORY.find((m) => m.id === id)).filter(Boolean).map((m) => ({ id: m!.id, text: m!.text }));

  return sse(async function* () {
    let streamed = '';
    let first: number | null = null;
    const finish = (ok: boolean, error?: string) => {
      busy = Math.max(0, busy - 1);
      running.delete(requestId);
      const input = 900 + message.length * 2 + thread.messages.length * 140 + kinds.length * 1300;
      record({ ts: started, feature: 'chat', model, warm: isWarm, ok, latency_ms: now() - started, first_delta_ms: first, input_tokens: input, output_tokens: Math.round(streamed.length / 3.6), error });
      warm.add(model);
      if (!sessionsBorn.has(model)) sessionsBorn.set(model, now());
    };
    try {
      yield ['meta', { request_id: requestId, model, feature: 'chat', thread_id: thread.id, title: thread.title, warm: isWarm, sources: a.sources ?? [], ...(routeReason ? { route_reason: routeReason } : {}) }];
      if (/\b(fail|error) test\b/.test(message.toLowerCase())) {
        await sleep(900, ac.signal);
        finish(false, 'agy exited with status 1');
        thread.messages.push({ role: 'assistant', text: '', ts: now(), model, error: 'agy exited with status 1' });
        yield ['error', { error: 'The model process exited unexpectedly (agy status 1). Try again.', request_id: requestId }];
        return;
      }
      // Tool steps (backend gap: `step` events). The model's warm-up time is spent on them.
      const steps = (a.steps ?? []).map((label, i) => ({ id: `s${i + 1}`, label, state: 'done' as const }));
      const wait = isWarm ? rnd(big ? 900 : 380, big ? 1600 : 760) : rnd(2400, 3400);
      if (steps.length) {
        for (const s of steps) {
          yield ['step', { ...s, state: 'running' }];
          await sleep(Math.max(420, wait / steps.length), ac.signal);
          yield ['step', s];
        }
        await sleep(160, ac.signal);
      } else await sleep(wait, ac.signal);
      first = now() - started;
      const words = a.text.match(/\S+\s*|\n+/g) ?? [a.text];
      for (let i = 0; i < words.length; i += 2) {
        const piece = words.slice(i, i + 2).join('');
        streamed += piece;
        yield ['delta', { text: piece }];
        await sleep(rnd(big ? 30 : 18, big ? 70 : 46), ac.signal);
      }
      const props = (a.props ?? []).map(([act, title, args, reason, effect]) => propose(act, title, args, reason, 'chat', effect));
      if (props.length) yield ['actions', props];
      // the assistant saves a memory mid-chat (backend gap: `memory` event)
      if (a.remember && !MEMORY.some((m) => m.text === a.remember)) {
        const remembered: MemoryItem = { id: 'm-' + Math.random().toString(36).slice(2, 8), text: a.remember, created_ms: now(), source: 'ai', thread_id: thread.id };
        MEMORY = [remembered, ...MEMORY];
        yield ['memory', remembered];
      }
      finish(true);
      const extra = { steps, sources: a.sources, followups: a.followups, widgets: a.widgets, memories_used: used.length ? used : undefined, route_reason: routeReason };
      thread.messages.push({ role: 'assistant', text: a.text, ts: now(), model, actions: props.length ? props : undefined, ...extra } as AiMessage);
      thread.updated_ms = now();
      yield [
        'done',
        {
          request_id: requestId,
          text: a.text,
          model,
          usage: { input_tokens: 900 + message.length * 2 + thread.messages.length * 140 + kinds.length * 1300, output_tokens: Math.round(a.text.length / 3.6), thinking_tokens: big ? Math.round(rnd(200, 1400)) : 0, cache_read_tokens: isWarm ? Math.round(rnd(400, 2400)) : 0 },
          latency_ms: now() - started,
          first_delta_ms: first,
          warm: isWarm,
          actions: props,
          thread_id: thread.id,
          new_thread: fresh,
          followups: a.followups ?? [],
          sources: a.sources ?? [],
          ...(a.widgets ? { widgets: a.widgets } : {}),
          ...(used.length ? { memories_used: used } : {}),
          ...(routeReason ? { route_reason: routeReason } : {}),
        },
      ];
    } catch {
      // cancelled (POST /ai/cancel or the client went away): keep what was streamed
      finish(false, 'cancelled');
      if (streamed) thread.messages.push({ role: 'assistant', text: streamed, ts: now(), model });
      thread.updated_ms = now();
      if (!init.signal?.aborted) yield ['error', { error: 'cancelled', request_id: requestId }];
    }
  }, init.signal);
}

// ------------------------------------------------------------------------------------------ command

async function aiCommand(b: Body): Promise<AiCommandResponse> {
  const text = String(b.text ?? '');
  const execute = !!b.execute;
  const started = now();
  await sleep(rnd(600, 1100));
  const a = answer(text, [], 0);
  const props = (a.props ?? []).map(([act, title, args, reason, effect]) => propose(act, title, args, reason, 'command', effect));
  // Command mode answers are short: first paragraph only
  let reply = a.text.split('\n\n')[0];
  if (!props.length && reply.length > 220) reply = reply.slice(0, 200).replace(/\s+\S*$/, '') + '…';
  const executed: Proposal[] = [];
  const pending: Proposal[] = [];
  for (const p of props) {
    if (execute && !p.dangerous) {
      p.status = 'running';
      try {
        p.result = await runAction(p.action, p.args);
        p.status = 'executed';
      } catch (e) {
        p.status = 'failed';
        p.error = (e as Error).message;
      }
      executed.push(p);
    } else pending.push(p);
  }
  if (executed.length && !pending.length) reply = executed.every((p) => p.status === 'executed') ? `Done: ${executed.map((p) => p.title.toLowerCase()).join(', ')}.` : 'That didn’t fully work.';
  else if (pending.some((p) => p.dangerous)) reply = `${pending[0].title}? Hold the button to confirm.`;
  record({ ts: started, feature: 'command', model: SETTINGS.fast_model, warm: true, ok: true, latency_ms: now() - started, first_delta_ms: null, input_tokens: 620 + text.length * 2, output_tokens: 60 + reply.length / 4 });
  return { reply, actions: pending, executed, model: SETTINGS.fast_model, latency_ms: now() - started, warm: true };
}

// ------------------------------------------------------------------------------------------ anomalies

/** The watcher's recent findings: the miner has kept the GPU hot all evening. */
function anomalies() {
  const gpu = sim.system().gpu[0];
  const t = Math.round(gpu?.temp_c ?? S.gpuTemp);
  return [
    {
      ts: now() - 38 * 60e3,
      flags: [{ key: 'gpu_temp', title: 'GPU running hot', detail: `${t}°C for 2 h` }],
      title: 'GPU running hot for 2 hours',
      explanation: `The miner has kept the GPU at ${t - 1}–${t + 2}°C since about 6 PM. It’s within spec, but Silent mode would cool it about 5°C for 6% less hashrate.`,
      model: SETTINGS.fast_model,
      error: null,
      // a one-tap fix (backend gap: `/ai/anomalies` findings carry no proposal yet)
      proposal: registerProposal({ proposal_id: 'pa-anom-silent', action: 'perf.set_mode', title: 'Switch to Silent', args: { mode: 'silent' }, reason: 'Cools the GPU the miner keeps hot', dangerous: false, status: 'proposed', source: 'anomaly', created_ms: now(), effect: 'About 5°C cooler · −6% hashrate · quieter fans' } as Proposal),
    },
  ];
}

// ------------------------------------------------------------------------------------------ exports

/** Realistic Event Log entries from the last day, newest first (System + Application logs). */
function eventLog() {
  const h = 3600e3;
  const t = now();
  return [
    { ts: t - 0.4 * h, level: 'error', log: 'Application', source: 'Application Error', event_id: 1000, message: 'Faulting application name: Discord.exe, version: 1.0.9175.0, faulting module name: ntdll.dll, exception code: 0xc0000374.' },
    { ts: t - 1.2 * h, level: 'warning', log: 'System', source: 'nvlddmkm', event_id: 153, message: 'Display driver nvlddmkm stopped responding and has successfully recovered (TDR) while the miner was running at 100% GPU load.' },
    { ts: t - 2.6 * h, level: 'error', log: 'System', source: 'Service Control Manager', event_id: 7031, message: 'The Windows Search service terminated unexpectedly. It has done this 2 time(s). Restart the service in 60000 milliseconds.' },
    { ts: t - 5.1 * h, level: 'warning', log: 'System', source: 'Kernel-Power', event_id: 172, message: 'Connectivity state in standby: Disconnected, Reason: NIC compliance.' },
    { ts: t - 7.8 * h, level: 'error', log: 'Application', source: '.NET Runtime', event_id: 1026, message: 'Application: ArmouryCrate.UserSessionHelper.exe. Description: The process was terminated due to an unhandled exception. System.IO.IOException: The pipe has been ended.' },
    { ts: t - 11.3 * h, level: 'warning', log: 'System', source: 'disk', event_id: 153, message: 'The IO operation at logical block address 0x2f1a40 for Disk 1 (PDO name: \\Device\\0000004a) was retried.' },
    { ts: t - 16.9 * h, level: 'critical', log: 'System', source: 'Kernel-Power', event_id: 41, message: 'The system has rebooted without cleanly shutting down first. This error could be caused if the system stopped responding, crashed, or lost power unexpectedly.' },
    { ts: t - 21.5 * h, level: 'warning', log: 'Application', source: 'Windows Update', event_id: 20, message: 'Installation Failure: Windows failed to install the following update with error 0x800f0922: 2026-12 Cumulative Update for Windows 11 (KB5048685).' },
  ];
}

export const topics = { 'usage.ai': usageAi };

export const raw: MockRaw[] = [['POST', /^\/ai\/chat$/, (b, init) => chatStream(b, init)]];

export const routes: MockRoute[] = [
  ['GET', /^\/ai\/models$/, () => ({ models: MODELS, defaults: { chat: SETTINGS.chat_model, fast: SETTINGS.fast_model, vision: SETTINGS.vision_model ?? SETTINGS.chat_model }, effort: SETTINGS.effort })],
  ['GET', /^\/ai\/status$/, async (_b, _m, q) => (q.get('quota') === '1' && (await sleep(900)), status())],
  ['GET', /^\/ai\/settings$/, () => SETTINGS],
  [
    'PUT',
    /^\/ai\/settings$/,
    (b) => {
      for (const [k, v] of Object.entries(b)) {
        if (!(k in SETTINGS)) continue;
        (SETTINGS as unknown as Record<string, unknown>)[k] = v === '' && (k === 'effort' || k === 'vision_model' || k === 'agy_path') ? null : v;
      }
      return SETTINGS;
    },
  ],
  [
    'POST',
    /^\/ai\/warm$/,
    async (b) => {
      const model = String(b.model || SETTINGS.chat_model);
      await sleep(300);
      setTimeout(() => {
        warm.add(model);
        sessionsBorn.set(model, now());
      }, 2500);
      return { ok: true, model, warm_sessions: warm.size };
    },
  ],
  ['POST', /^\/ai\/cancel$/, (b) => (running.get(String(b.request_id))?.abort(), { ok: true })],
  [
    'GET',
    /^\/ai\/threads$/,
    async (_b, _m, q) => {
      const query = (q.get('q') ?? '').trim();
      if (!query) return { threads: [...THREADS.values()].sort((a, b) => b.updated_ms - a.updated_ms).map(summary) };
      await sleep(220 + Math.random() * 200);
      return { threads: searchThreads(query) };
    },
  ],
  [
    // Rename / pin (backend gap: `pinned`)
    'PATCH',
    /^\/ai\/threads\/([^/]+)$/,
    async (b, m) => {
      const t = THREADS.get(decodeURIComponent(m[1]));
      if (!t) return fail(404, 'No such chat');
      if (b.title !== undefined) {
        const title = String(b.title).trim();
        if (!title) return fail(400, 'title must not be empty');
        t.title = title.slice(0, 80);
      }
      if (typeof b.model === 'string') t.model = b.model || undefined;
      else if (b.model === null) t.model = undefined; // back to the default chat model
      if (typeof b.pinned === 'boolean') (b.pinned ? PINNED.add(t.id) : PINNED.delete(t.id));
      await sleep(120);
      return summary(t);
    },
  ],
  [
    'POST',
    /^\/ai\/threads\/([^/]+)\/title$/,
    async (_b, m) => {
      const t = THREADS.get(decodeURIComponent(m[1]));
      if (!t) return fail(404, 'No such chat');
      await sleep(700 + Math.random() * 500);
      record({ ts: now(), feature: 'title', model: SETTINGS.fast_model, warm: true, ok: true, latency_ms: 820, first_delta_ms: 410, input_tokens: 300 + t.messages.length * 120, output_tokens: 12 });
      return { title: aiTitle(t), model: SETTINGS.fast_model };
    },
  ],
  ['GET', /^\/ai\/memory$/, async () => (await sleep(180), { items: MEMORY })],
  [
    'PUT',
    /^\/ai\/memory$/,
    async (b) => {
      if (!Array.isArray(b.items)) return fail(400, 'items must be an array');
      if (b.items.length > 50) return fail(400, 'Memory holds up to 50 items');
      MEMORY = (b.items as MemoryItem[]).map((i) => ({ id: String(i.id), text: String(i.text).slice(0, 240), created_ms: Number(i.created_ms) || now(), source: i.source === 'ai' ? 'ai' : 'user' }));
      await sleep(150);
      return { items: MEMORY };
    },
  ],
  ['GET', /^\/ai\/threads\/([^/]+)$/, (_b, m) => THREADS.get(decodeURIComponent(m[1])) ?? fail(404, 'No such chat')],
  ['DELETE', /^\/ai\/threads\/([^/]+)$/, (_b, m) => (THREADS.delete(decodeURIComponent(m[1])), { ok: true })],
  [
    // Fork a chat at a message (backend gap): copies the first `keep` messages into a new thread.
    'POST',
    /^\/ai\/threads\/([^/]+)\/fork$/,
    (b, m) => {
      const src = THREADS.get(decodeURIComponent(m[1]));
      if (!src) return fail(404, 'No such chat');
      const keep = Math.max(0, Math.min(src.messages.length, Number(b.keep ?? src.messages.length)));
      const id = 'th-' + Math.random().toString(36).slice(2, 9);
      const t: AiThread = { ...src, id, title: src.title, created_ms: now(), updated_ms: now(), messages: src.messages.slice(0, keep).map((x) => ({ ...x })) };
      THREADS.set(id, t);
      return summary(t);
    },
  ],
  ['POST', /^\/ai\/command$/, (b) => aiCommand(b)],
  [
    'GET',
    /^\/ai\/anomalies$/,
    () => ({ enabled: SETTINGS.anomalies_enabled, interval_s: 300, max_per_hour: 2, recent: SETTINGS.anomalies_enabled ? anomalies() : [], last_check: now() - 70e3 }),
  ],
  [
    'POST',
    /^\/ai\/anomalies$/,
    async () => {
      await sleep(900);
      const [a] = anomalies();
      return { ts: now(), flags: a.flags, new: false, rate_limited: false, explanation: a.explanation, model: SETTINGS.fast_model };
    },
  ],
  ['GET', /^\/ai\/proposals$/, () => ({ proposals: [...PROPS.values()].filter((p) => now() - p.created_ms < 3600e3).sort((a, b) => b.created_ms - a.created_ms) })],
  [
    'POST',
    /^\/ai\/actions\/confirm$/,
    async (b) => {
      const p = PROPS.get(String(b.proposal_id));
      if (!p) return fail(404, 'That suggestion expired. Ask again.');
      if (p.status !== 'proposed' && p.status !== 'failed') return fail(409, 'Already handled');
      p.status = 'running';
      try {
        const before = sim.system().fans.find((f) => f.name === 'GPU')?.rpm ?? 0;
        p.result = await runAction(p.action, p.args);
        p.status = 'executed';
        p.error = undefined;
        // backend gaps: a before/after `delta` and long-running `job` in the action result
        const res = (p.result && typeof p.result === 'object' ? p.result : {}) as Record<string, unknown>;
        if (p.action === 'perf.set_mode' && before) {
          const k = ({ silent: 0.66, balanced: 0.85, performance: 1.1, turbo: 1.3 } as Record<string, number>)[String(p.args.mode)] ?? 0.9;
          p.result = { ...res, delta: { label: 'Fans', from: Math.round(before / 100) * 100, to: Math.round((before * k) / 100) * 100, unit: 'rpm' } };
        } else if (/^packages\.(install|upgrade_all)$/.test(p.action)) {
          p.result = { ...res, job: { id: 'job-' + p.proposal_id, label: p.action === 'packages.install' ? `Installing ${String(p.args.name ?? 'the package')}` : 'Installing updates', eta_ms: 45e3 } };
        } else if (p.action === 'power.restart') {
          p.result = { ...res, job: { id: 'job-' + p.proposal_id, label: 'Restarting', eta_ms: 60e3 } };
        }
      } catch (e) {
        p.status = 'failed';
        p.error = (e as Error).message;
      }
      return p;
    },
  ],
  [
    'POST',
    /^\/ai\/actions\/reject$/,
    (b) => {
      const p = PROPS.get(String(b.proposal_id));
      if (!p) return fail(404, 'That suggestion expired');
      p.status = 'rejected';
      return p;
    },
  ],
  ['GET', /^\/usage\/ai$/, () => usageAi()],
  // Windows Event Log errors/warnings for the assistant's "Recent errors" attachment (backend gap: `GET /system/eventlog`)
  ['GET', /^\/system\/eventlog$/, async (_b, _m, q) => (await sleep(450), { entries: eventLog().slice(0, Number(q.get('limit') ?? 40)) })],
  [
    'POST',
    /^\/usage\/ai\/refresh$/,
    async () => {
      await sleep(1400);
      usageUpdated = now();
      publish('usage.ai');
      return usageAi();
    },
  ],
  // Persisted usage history. `?days=N` (default 14) is the real endpoint; `?hours=N` is a backend gap
  // (the agent only keeps daily rows today) and returns `{hours:[{start_ms, calls, errors, …}]}`.
  [
    'GET',
    /^\/ai\/usage\/history$/,
    async (_b, _m, q) => {
      await sleep(rnd(250, 450));
      if (q.has('hours')) return { hours: historyHours(Math.max(1, Math.min(168, Number(q.get('hours')) || 24))) };
      const days = historyDays(Math.max(1, Math.min(120, Number(q.get('days')) || 14)));
      const totals = days.reduce((t, d) => ({ calls: t.calls + d.calls, errors: t.errors + d.errors, input_tokens: t.input_tokens + d.input_tokens, output_tokens: t.output_tokens + d.output_tokens }), tally());
      return { days, totals };
    },
  ],
  [
    // Backend gap: clear the runner's counters, recent calls and the daily history.
    'POST',
    /^\/ai\/usage\/reset$/,
    async () => {
      await sleep(500);
      CALLS.length = 0;
      HOURS.clear();
      return { ok: true, reset_ms: now() };
    },
  ],
];

export const ask = {
  usage: () => {
    rollPools();
    // Real numbers from the same data the page shows: last 7 days per feature, Flash cost per request.
    const week = historyHours(168);
    const perDay: Record<string, number> = {};
    for (const h of week) for (const [f, n] of Object.entries(h.features)) perDay[f] = (perDay[f] ?? 0) + n / 7;
    const daily = (24 * HOUR / WINDOW.gemini_flash) * (100 / COST.gemini_flash); // Flash requests per day the quota allows
    const pct = (n: number) => Math.max(1, Math.round((n / daily) * 100));
    const recent = CALLS.filter((c) => c.ts > now() - 3 * HOUR && poolOf(c.model) === 'gemini_flash').length / 3;
    const hoursLeft = recent ? POOL.gemini_flash / (recent * COST.gemini_flash) : Infinity;
    const toReset = (RESET.gemini_flash - now()) / HOUR;
    const dur = (h: number) => (h < 1 ? `${Math.max(5, Math.round((h * 60) / 5) * 5)} minutes` : `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`);
    const rows = Object.entries(perDay)
      .filter(([f]) => f !== 'vision' && !/claude|neon/.test(f))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const label: Record<string, string> = { briefing: 'Home briefing', anomalies: 'Anomaly watch', chat: 'Chat', command: 'Commands', ask: 'Explain cards', 'process-insight': 'Process insights', 'log-doctor': 'Log doctor', 'fan-curve': 'Fan curve designer', 'summarize-timeline': 'Timeline digest' };
    const iv = SETTINGS.briefing_interval_min || 30;
    const briefNow = 1440 / iv;
    const save = Math.max(0, briefNow - 24);
    const anom = perDay.anomalies ?? 0;
    const pause = (SETTINGS as AiSettings & { pause_background_below_pct?: number }).pause_background_below_pct ?? 0;
    const runsOut = hoursLeft < toReset;
    return [
      runsOut
        ? `**Gemini Flash is your bottleneck.** It has **${Math.round(POOL.gemini_flash)}%** left and at today’s pace runs out in about **${dur(hoursLeft)}**, roughly ${dur(toReset - hoursLeft)} before it resets.`
        : `**You’re fine for now.** Gemini Flash has **${Math.round(POOL.gemini_flash)}%** left and at today’s pace lasts until it resets in ${dur(toReset)}.`,
      `Your requests per day over the last week, and their share of the daily Flash quota:\n\n| Feature | Per day | Daily quota |\n|---|---:|---:|\n${rows.map(([f, n]) => `| ${label[f] ?? f} | ${Math.round(n)} | ${pct(n)}% |`).join('\n')}`,
      `**Ways to save:**\n\n${[
        save > 0 ? `**Switching Home briefing to hourly saves ~${Math.round(save)} requests/day** (~${pct(save)}% of your daily Flash quota). It refreshes every ${iv} minutes now.` : `Home briefing is already hourly or slower, so it costs ~${Math.round(briefNow)} requests/day.`,
        `Anomaly watch is cheap at ~${Math.round(anom)}/day (${pct(anom)}%). Leave it on.`,
        pause ? `Background AI already pauses under ${pause}%, which protects chat when Flash runs low.` : `Turn on **Pause background AI under 20%** so briefings stop before chat runs dry.`,
      ]
        .map((x, i) => `${i + 1}. ${x}`)
        .join('\n')}`,
    ].join('\n\n');
  },
};
