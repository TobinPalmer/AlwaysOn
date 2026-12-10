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
const POOL = { gemini_pro: 72, gemini_flash: 94, claude_gpt: 58 } as Record<string, number>;

function spend(model: string, tokens: number) {
  const k = poolOf(model);
  POOL[k] = Math.max(0, POOL[k] - tokens / (k === 'gemini_flash' ? 900000 : k === 'gemini_pro' ? 240000 : 120000) * 100);
  for (const m of MODELS) if (poolOf(m.id) === k) m.quota_remaining = Math.round(POOL[k] * 10) / 1000;
}

// ------------------------------------------------------------------------------------------ call log

const CALLS: AiRecentCall[] = [];
function seedCalls() {
  const feats: [string, string, number][] = [
    ['briefing', SETTINGS.fast_model, 30],
    ['anomalies', SETTINGS.fast_model, 9],
    ['chat', SETTINGS.chat_model, 22],
    ['command', SETTINGS.fast_model, 14],
    ['ask', SETTINGS.chat_model, 18],
    ['vision', 'gemini-4-carbon-medium', 5],
    ['process-insight', SETTINGS.chat_model, 4],
    ['summarize-timeline', SETTINGS.fast_model, 2],
    ['chat', 'gemini-4-neon-xhigh', 6],
    ['chat', 'claude-sonnet-5.5', 3],
    ['fan-curve', SETTINGS.chat_model, 1],
  ];
  const all: AiRecentCall[] = [];
  for (const [feature, model, n] of feats) {
    for (let i = 0; i < n; i++) {
      const cold = Math.random() < (feature === 'briefing' ? 0.08 : 0.16);
      const big = /neon|opus|carbon/.test(model);
      const latency = cold ? rnd(6800, 9400) : rnd(big ? 3200 : 1100, big ? 7800 : 3600);
      const ok = Math.random() > 0.035;
      const input = Math.round(feature === 'briefing' ? rnd(1800, 2600) : feature === 'vision' ? rnd(2400, 4200) : rnd(500, 3200));
      all.push({
        ts: now() - rnd(2, 25.5 * 60) * 60e3,
        feature,
        model,
        warm: !cold,
        ok,
        latency_ms: Math.round(ok ? latency : rnd(30000, 120000)),
        first_delta_ms: ok ? Math.round(cold ? latency * 0.82 : rnd(320, 900)) : null,
        input_tokens: input,
        output_tokens: ok ? Math.round(feature === 'briefing' ? rnd(120, 220) : feature === 'command' ? rnd(40, 120) : rnd(140, 900)) : 0,
        error: ok ? undefined : pick(['turn timed out after 120 s', 'agy exited with status 1', 'quota exhausted for this model']),
      });
    }
  }
  CALLS.push(...all.sort((a, b) => a.ts - b.ts));
}
seedCalls();

function record(c: AiRecentCall) {
  CALLS.push(c);
  if (CALLS.length > 400) CALLS.splice(0, CALLS.length - 400);
  spend(c.model, c.input_tokens + c.output_tokens * 4);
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
      features: { briefing: SETTINGS.fast_model, anomalies: SETTINGS.fast_model, command: SETTINGS.fast_model, chat: SETTINGS.chat_model, ask: SETTINGS.chat_model, vision: SETTINGS.vision_model ?? SETTINGS.chat_model },
    },
    effort: SETTINGS.effort,
    warm_sessions: warm.size,
    runner: { sessions, busy, spawning: 0, queued: 0, max_processes: SETTINGS.max_processes, warm_keys: [...warm], stats: stats(), recent: CALLS.slice(-40).reverse() },
    quota: [
      { group: 'Gemini Pro', model: 'Gemini 4 Neon (Extra High)', remaining_pct: Math.round(POOL.gemini_pro), reset: 'in 3h 12m' },
      { group: 'Gemini Pro', model: 'Gemini 4 Carbon (Medium)', remaining_pct: Math.round(POOL.gemini_pro), reset: 'in 3h 12m' },
      { group: 'Gemini Flash', model: 'Gemini 3.8 Flash', remaining_pct: Math.round(POOL.gemini_flash), reset: 'in 1h 40m' },
      { group: 'Claude & GPT', model: 'Claude Sonnet 5.5', remaining_pct: Math.round(POOL.claude_gpt), reset: 'in 4d' },
      { group: 'Claude & GPT', model: 'Claude Opus 5.5 (Max)', remaining_pct: Math.round(POOL.claude_gpt), reset: 'in 4d' },
    ],
    briefing_generated_ms: S.briefingAt,
    anomalies_enabled: SETTINGS.anomalies_enabled,
    uptime_s: Math.round((now() - UPTIME_FROM) / 1000),
  };
}

// ------------------------------------------------------------------------------------------ usage.ai

let usageUpdated = now() - 4 * 60e3;
function usageAi(): UsageAiTopic {
  const bucket = (id: string, name: string, rem: number, reset: string): AgyBucket => ({ id, name, remaining_pct: Math.round(rem * 10) / 10, used_pct: Math.round((100 - rem) * 10) / 10, reset });
  const pool = (k: string, models: number, reset: string) => ({ remaining_pct: Math.round(POOL[k] * 10) / 10, used_pct: Math.round((100 - POOL[k]) * 10) / 10, models, reset });
  const pools = { gemini_pro: pool('gemini_pro', 2, 'in 3h 12m'), gemini_flash: pool('gemini_flash', 3, 'in 1h 40m'), claude_gpt: pool('claude_gpt', 3, 'in 4d') };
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
        { name: 'Gemini Pro', description: 'Gemini 4 Neon and Carbon share this quota', buckets: [bucket('gemini-4-neon-xhigh', 'Gemini 4 Neon (Extra High)', POOL.gemini_pro, 'in 3h 12m'), bucket('gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)', POOL.gemini_pro, 'in 3h 12m')] },
        {
          name: 'Gemini Flash',
          description: 'Everyday model for chat, briefings and commands',
          buckets: [bucket('gemini-3.8-flash-low', 'Gemini 3.8 Flash (Low)', POOL.gemini_flash, 'in 1h 40m'), bucket('gemini-3.8-flash-medium', 'Gemini 3.8 Flash (Medium)', POOL.gemini_flash, 'in 1h 40m'), bucket('gemini-3.8-flash-high', 'Gemini 3.8 Flash (High)', POOL.gemini_flash, 'in 1h 40m')],
        },
        { name: 'Claude & GPT', description: 'Third-party models, weekly quota', buckets: [bucket('claude-sonnet-5.5', 'Claude Sonnet 5.5', POOL.claude_gpt, 'in 4d'), bucket('claude-opus-5.5-max', 'Claude Opus 5.5 (Max)', POOL.claude_gpt, 'in 4d'), bucket('gpt-oss-120b-medium', 'GPT-OSS 120B (Medium)', POOL.claude_gpt, 'in 4d')] },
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
function propose(action: string, title: string, args: Body, reason: string, source = 'chat'): Proposal {
  return registerProposal({ proposal_id: `pa${pseq++}${Math.random().toString(36).slice(2, 6)}`, action, title, args, reason, dangerous: DANGEROUS.test(action), status: 'proposed', source, created_ms: now() });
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
  props?: [action: string, title: string, args: Body, reason: string][];
}

const fmt = (n: number, d = 0) => n.toFixed(d);

function answer(msg: string, kinds: string[], alt: number): Answer {
  const q = msg.toLowerCase();
  const sys = sim.system();
  const gpu = sys.gpu[0];
  const top = sys.top.cpu.slice(0, 4);
  const intro = (xs: string[]) => xs[alt % xs.length];

  if (kinds.includes('screen'))
    return {
      text: `${intro(['Here’s what’s on your screen:', 'Looking at your screen right now:', 'On your main display:'])}\n\n- **VS Code** is in front with \`Assistant.svelte\` open; the terminal shows \`pnpm check\` finished with **0 errors**.\n- **Spotify** is playing in the background and **Discord** has 3 unread messages.\n- The taskbar clock says ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, and Windows is showing an update reminder in the corner.\n\nNothing looks wrong. Want me to pause the music while you work?`,
      props: [['media.pause', 'Pause music', {}, 'Spotify is playing while you code']],
    };
  if (kinds.includes('camera'))
    return { text: `The PC camera shows your **desk and an empty chair**. The room lights are on and nobody is in frame. The monitor is on and showing the lock screen.\n\nIf you want to be told when someone sits down, I can draft an automation for that.` };
  if (kinds.includes('image'))
    return {
      text: `${intro(['From the photo:', 'Here’s what I can see in your photo:'])}\n\nIt looks like the **back of a laptop** with a USB-C charger plugged into the left port. The charging LED is **amber**, which on ASUS Zephyrus models usually means it’s charging but not full yet. White would mean fully charged.\n\nYour battery is at **${Math.round(sys.battery?.percent ?? 78)}%**${sys.battery?.plugged ? ' and plugged in' : ''}, so that matches.`,
    };

  if (/restart|reboot/.test(q)) return { text: 'I can restart the PC. Anything unsaved will be lost, so check your open apps first. Hold the button to confirm.', props: [['power.restart', 'Restart PC', {}, 'You asked to restart']] };
  if (/shut ?down|turn off the pc|power off/.test(q)) return { text: 'Ready to shut down. Hold the button to confirm.', props: [['power.shutdown', 'Shut down', {}, 'You asked to shut down']] };
  if (/\block\b/.test(q)) return { text: 'Locking the PC.', props: [['power.lock', 'Lock PC', {}, 'You asked to lock it']] };

  if (/quiet|silent|night|sleep mode|loud|noise|fan/.test(q))
    return {
      text: `${intro(['The fans are loud because the GPU is busy.', 'Most of the noise is the GPU working hard.'])} It’s at **${Math.round(gpu.temp_c ?? S.gpuTemp)}°C** and ${Math.round(gpu.usage ?? 98)}% load from the miner, and the CPU is at ${Math.round(sys.cpu.usage)}%.\n\n| | Now | Silent mode |\n|---|---|---|\n| GPU temp | ${Math.round(gpu.temp_c ?? S.gpuTemp)}°C | about ${Math.round((gpu.temp_c ?? S.gpuTemp) + 4)}°C |\n| Fan noise | Loud | Quiet |\n| Hashrate | ${fmt(S.prlHash / 1e6, 1)} MH/s | about ${fmt((S.prlHash / 1e6) * 0.88, 1)} MH/s |\n\nSilent mode trades about 12% of the hashrate for much quieter fans.${/night/.test(q) ? ' For the night I’d also turn the volume down.' : ''}`,
      props: [
        ['perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Quieter fans; slightly lower hashrate'],
        ...(/night|quiet/.test(q) ? ([['audio.set_volume', 'Volume 20%', { value: 0.2 }, 'Quieter for the night']] as Answer['props'] & object) : []),
      ],
    };

  if (/cpu|slow|using|busy|lag/.test(q))
    return {
      text: `${intro(['Your CPU is at', 'Right now the CPU is at'])} **${Math.round(sys.cpu.usage)}%** and ${Math.round(sys.cpu.temp_c ?? 60)}°C. The busiest apps:\n\n| App | CPU | Memory |\n|---|---:|---:|\n${top.map((p) => `| ${p.name} | ${fmt(p.cpu, 1)}% | ${fmt(p.mem, 1)}% |`).join('\n')}\n\nThat’s normal. The miner runs on the GPU, so it barely touches the CPU. If something feels slow, it’s more likely memory (${Math.round(sys.mem.percent)}% used).`,
    };

  if (/gpu|hot|temp|thermal/.test(q))
    return {
      text: `**${Math.round(gpu.temp_c ?? S.gpuTemp)}°C is fine** for an RTX 4070 Laptop GPU under load. It starts slowing itself down at about 87°C, so you have plenty of headroom.\n\n- **Load:** ${Math.round(gpu.usage ?? 97)}% (the miner)\n- **CPU:** ${Math.round(sys.cpu.temp_c ?? 60)}°C\n- **Tip:** a laptop stand helps more than you’d think. Air comes in from the bottom.\n\nIf you want it cooler, Turbo mode runs the fans harder.`,
      props: [['perf.set_mode', 'Switch to Turbo', { mode: 'turbo' }, 'More airflow, cooler GPU']],
    };

  if (/miner|mining|hash|earn|profit/.test(q)) {
    const m = sim.miner();
    const usd = m.earnings?.today_usd ?? 0;
    return {
      text: S.minerOn
        ? `The miner is **healthy**.\n\n- **Hashrate:** ${fmt(S.prlHash / 1e6, 1)} MH/s, steady over the last hour\n- **Shares:** ${S.accepted} accepted, ${S.rejected} rejected (${fmt((S.rejected / Math.max(1, S.accepted + S.rejected)) * 100, 2)}%)\n- **GPU:** ${Math.round(S.gpuTemp)}°C\n- **Today:** about **$${usd.toFixed(2)}** before electricity\n\nAt about 115 W that’s roughly $0.40 a day in power at $0.15/kWh, so it’s still clearly profitable.`
        : `The miner is **stopped**. At current prices it would earn about **$${((S.prlHash / 28.4e6) * 3.42).toFixed(2)} a day** before electricity, roughly $0.40 a day in power, so starting it is worth it while you’re not gaming.`,
      props: [[S.minerOn ? 'miner.stop' : 'miner.start', S.minerOn ? 'Stop miner' : 'Start miner', {}, S.minerOn ? 'Frees the GPU' : 'Earn while idle']],
    };
  }

  if (/update|upgrade|package|patch/.test(q)) {
    const pk = sim.packages();
    const list = pk.managers.filter((m) => m.updates.length);
    return {
      text: `You have **${pk.total_updates} updates**. Here’s what matters:\n\n${list
        .map((m) => `- **${m.name}** (${m.updates.length}): ${m.updates.slice(0, 3).map((u) => `${u.name} ${u.latest}`).join(', ')}${m.updates.length > 3 ? '…' : ''}`)
        .join('\n')}\n\n**Install first:** the Windows cumulative update (security fixes; **needs a restart**) and the OpenSSL fixes in apt.\n**Can wait:** dev tools like npm packages and rustup.\n\nTonight is a good time. The miner pauses itself during the restart.`,
      props: [['packages.upgrade_all', 'Install all updates', {}, 'Runs every package manager in turn']],
    };
  }

  if (/weather|rain|umbrella|outside|jacket/.test(q)) {
    const w = sim.weather();
    const rain = Math.max(w.today?.precip_prob ?? 0, ...w.hourly.slice(0, 12).map((h) => h.precip_prob ?? 0));
    return { text: `It’s **${Math.round(w.current.temp)}°** and ${w.current.condition.toLowerCase()} in ${w.location.name}. Today’s high is ${w.today?.max}° and the low is ${w.today?.min}°.\n\n${rain >= 40 ? `**Yes, take an umbrella.** There’s a ${Math.round(rain)}% chance of rain later today.` : `Rain is unlikely (${Math.round(rain)}%), so you can leave the umbrella at home.`}` };
  }

  if (/memory|ram/.test(q))
    return { text: `Memory is **${Math.round(sys.mem.percent)}% used**. The biggest users are usually browsers. Chrome tabs add up fast, and **Discord** and **VS Code** hold a few hundred MB each.\n\nNothing is leaking. If it goes over 90%, closing a browser window gives back the most memory.` };

  if (/battery|charge/.test(q))
    return { text: `The battery is at **${Math.round(sys.battery?.percent ?? 80)}%**${sys.battery?.plugged ? ', plugged in' : ''}. Battery health is **94%** after 87 cycles, which is excellent.\n\n- Keep the **80% charge limit** on while you’re mostly plugged in\n- Use **Silent** mode on battery; Turbo drains it about twice as fast` };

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
        ['miner.stop', 'Pause miner', {}, 'Free the GPU for the call'],
        ['perf.set_mode', 'Silent mode', { mode: 'silent' }, 'Quieter during the meeting'],
      ],
    };
  }

  if (/volume|louder|quieter|mute/.test(q)) {
    const down = /down|quieter|lower|mute/.test(q);
    const v = Math.max(0, Math.min(1, Math.round((S.volume + (down ? -0.2 : 0.2)) * 20) / 20));
    return { text: `Setting the volume to **${Math.round(v * 100)}%**.`, props: [['audio.set_volume', `Volume ${Math.round(v * 100)}%`, { value: v }, 'You asked to change the volume']] };
  }

  if (/health|healthy|ok\??$|check|status|how.*(pc|computer)/.test(q))
    return {
      text: `${intro(['Your PC is in good shape.', 'All good. Here’s the quick health check:'])}\n\n- ✓ **CPU** ${Math.round(sys.cpu.usage)}% at ${Math.round(sys.cpu.temp_c ?? 60)}°C\n- ✓ **Memory** ${Math.round(sys.mem.percent)}% used\n- ✓ **GPU** ${Math.round(gpu.temp_c ?? S.gpuTemp)}°C under the miner\n- ✓ **Disk** has plenty of free space\n- ⚠ **${sim.packages().total_updates} updates** waiting, including one that needs a restart\n\nOnly the updates need you. Everything else is running fine.`.replace(/✓ /g, '').replace(/⚠ /g, ''),
    };

  if (/hello|hi\b|hey|thanks|thank you/.test(q)) return { text: pick(['Hi! What can I help you with on your PC?', 'You’re welcome. Anything else?', 'Hey! Ask me anything about your PC, or switch on Command mode to have me do things.']) };

  return {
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
        [done('perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Quieter fans; slightly lower hashrate')],
      ],
      ['Much better, thanks. Will 78°C hurt it long term?', 'No. **78°C is well within spec** for the RTX 4070 Laptop GPU. It only starts slowing itself down at about 87°C, and laptop GPUs are built to run in the 70s for years.\n\nWhat *does* help long term:\n\n- Keep the vents clear (don’t run it on a bed or couch)\n- Blow the dust out every 6–12 months\n- Leave the **80% charge limit** on, since heat and a full battery together wear the battery'],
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
}
seedThreads();

const summary = (t: AiThread) => ({
  id: t.id,
  title: t.title,
  created_ms: t.created_ms,
  updated_ms: t.updated_ms,
  messages: t.messages.length,
  preview: (t.messages[t.messages.length - 1]?.text ?? '').replace(/[#*`|>-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120),
});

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
      yield ['meta', { request_id: requestId, model, feature: 'chat', thread_id: thread.id, title: thread.title, warm: isWarm }];
      if (/\b(fail|error) test\b/.test(message.toLowerCase())) {
        await sleep(900, ac.signal);
        finish(false, 'agy exited with status 1');
        thread.messages.push({ role: 'assistant', text: '', ts: now(), model, error: 'agy exited with status 1' });
        yield ['error', { error: 'The model process exited unexpectedly (agy status 1). Try again.', request_id: requestId }];
        return;
      }
      await sleep(isWarm ? rnd(big ? 900 : 380, big ? 1600 : 760) : rnd(2400, 3400), ac.signal);
      first = now() - started;
      const words = a.text.match(/\S+\s*|\n+/g) ?? [a.text];
      for (let i = 0; i < words.length; i += 2) {
        const piece = words.slice(i, i + 2).join('');
        streamed += piece;
        yield ['delta', { text: piece }];
        await sleep(rnd(big ? 30 : 18, big ? 70 : 46), ac.signal);
      }
      const props = (a.props ?? []).map(([act, title, args, reason]) => propose(act, title, args, reason));
      if (props.length) yield ['actions', props];
      finish(true);
      thread.messages.push({ role: 'assistant', text: a.text, ts: now(), model, actions: props.length ? props : undefined });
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
  const props = (a.props ?? []).map(([act, title, args, reason]) => propose(act, title, args, reason, 'command'));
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

// ------------------------------------------------------------------------------------------ exports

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
  ['GET', /^\/ai\/threads$/, () => ({ threads: [...THREADS.values()].sort((a, b) => b.updated_ms - a.updated_ms).map(summary) })],
  ['GET', /^\/ai\/threads\/([^/]+)$/, (_b, m) => THREADS.get(decodeURIComponent(m[1])) ?? fail(404, 'No such chat')],
  ['DELETE', /^\/ai\/threads\/([^/]+)$/, (_b, m) => (THREADS.delete(decodeURIComponent(m[1])), { ok: true })],
  ['POST', /^\/ai\/command$/, (b) => aiCommand(b)],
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
        p.result = await runAction(p.action, p.args);
        p.status = 'executed';
        p.error = undefined;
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
];

export const ask = {
  usage: () => {
    const st = stats();
    const calls = Object.values(st).reduce((a, s) => a + s.calls, 0);
    const brief = CALLS.filter((c) => c.feature === 'briefing').length;
    return `You’ve made **${calls} AI calls** since the agent started ${Math.round((now() - UPTIME_FROM) / 3600e3)} hours ago, and most of them are cheap. **${Math.round((brief / Math.max(1, calls)) * 100)}%** are background briefings on Gemini Flash, which barely touch your quota.\n\nYour **Gemini Flash** pool has ${Math.round(POOL.gemini_flash)}% left, plenty for the rest of the window. **Claude & GPT** is the tightest at ${Math.round(POOL.claude_gpt)}% and resets weekly, so save Claude for the hard questions.\n\n**Tip:** setting the briefing to every 60 minutes would cut background calls in half.`;
  },
};
