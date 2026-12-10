// Mock transport (`?mock=1`): a simulated AlwaysOn agent behind the same fetch/WebSocket seam as
// the real one. Add an endpoint: a line in `routes` below. Add a topic: a builder in sim.ts + an
// entry in TOPICS (and CADENCE if it should tick). `?unpaired=1` starts on the pairing screen.

import type { SocketLike, Transport } from '$lib/core/transport';
import type { Proposal, AiCommandResponse } from '$lib/types/ai';
import type { ActionSpec } from '$lib/types/core';
import * as sim from './sim';
import { S } from './sim';
import { EXT, HttpError, _setPublish, proposals, rememberProposals } from './ext';

// Extension files (lib/mock/ext/*.ts) add topics/cadence/actions/routes without touching this file.
Object.assign(sim.TOPICS, EXT.topics);
Object.assign(sim.CADENCE, EXT.cadence);

// ------------------------------------------------------------------------------------------ helpers

type Body = Record<string, unknown>;
type Handler = (body: Body, m: RegExpMatchArray, q: URLSearchParams) => unknown | Promise<unknown>;

// One HttpError class shared with extension files (`ext.ts`), so `fail()` from either maps to its status.
const fail = (status: number, error: string, code = status === 501 ? 'unsupported' : status === 404 ? 'not_found' : status === 401 ? 'unauthorized' : 'bad_request') => {
  throw new HttpError(status, error, code);
};

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data ?? { ok: true }), { status, headers: { 'content-type': 'application/json' } });
const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new DOMException('Aborted', 'AbortError'));
    });
  });

const UNPAIRED_KEY = 'ao.mock.unpaired';
function unpairedRequested() {
  const q = new URLSearchParams(location.search);
  const hq = new URLSearchParams(location.hash.split('?')[1] ?? '');
  if (q.get('unpaired') === '1' || hq.get('unpaired') === '1') sessionStorage.setItem(UNPAIRED_KEY, '1');
}
const isUnpaired = () => sessionStorage.getItem(UNPAIRED_KEY) === '1';

// ------------------------------------------------------------------------------------------ pub/sub

const sockets = new Set<MockSocket>();
let loop: ReturnType<typeof setInterval> | undefined;
let tick = 0;

function publish(topic: string, d?: unknown) {
  const data = d ?? sim.TOPICS[topic]?.();
  if (data === undefined) return;
  for (const s of sockets) s.deliver(topic, data);
}

function startLoop() {
  if (loop) return;
  loop = setInterval(() => {
    tick++;
    sim.step();
    for (const [t, ms] of Object.entries(sim.CADENCE)) if (ms && (tick * 2000) % ms === 0) publish(t);
  }, 2000);
}

function changed(...topics: string[]) {
  setTimeout(() => topics.forEach((t) => publish(t)), 60);
}

_setPublish(publish);

class MockSocket implements SocketLike {
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  #subs = new Set<string>();

  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      sockets.add(this);
      startLoop();
      this.onopen?.(new Event('open'));
    }, 140);
  }

  #emit(frame: unknown) {
    if (this.readyState !== 1) return;
    const data = JSON.stringify(frame);
    queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
  }

  deliver(topic: string, d: unknown) {
    for (const s of this.#subs) {
      if (s === topic || s === '*' || (s.endsWith('.*') && topic.startsWith(s.slice(0, -1))) || topic.startsWith(s + '.')) {
        this.#emit({ t: topic, d, ts: Date.now() });
        return;
      }
    }
  }

  send(raw: string) {
    let msg: { op?: string; topics?: string[] };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.op === 'ping') return this.#emit({ t: 'pong' });
    for (const t of msg.topics ?? []) {
      if (msg.op === 'sub') {
        this.#subs.add(t);
        // like the real hub: the cached latest value right away
        const b = sim.TOPICS[t];
        if (b) setTimeout(() => this.#emit({ t, d: b(), ts: Date.now() }), 30 + Math.random() * 90);
      } else if (msg.op === 'unsub') this.#subs.delete(t);
    }
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    sockets.delete(this);
    if (!sockets.size && loop) {
      clearInterval(loop);
      loop = undefined;
    }
    setTimeout(() => this.onclose?.(new CloseEvent('close', { code: 1000 })), 0);
  }
}

// ------------------------------------------------------------------------------------------ actions

const ACTIONS: (ActionSpec & { run?: (a: Body) => unknown })[] = [
  { id: 'power.lock', title: 'Lock PC', args: null, dangerous: false, run: () => ({ ok: true }) },
  { id: 'power.sleep', title: 'Sleep', args: null, dangerous: false, run: () => ({ ok: true }) },
  { id: 'power.display_off', title: 'Turn display off', args: null, dangerous: false },
  { id: 'power.hibernate', title: 'Hibernate', args: null, dangerous: false },
  { id: 'power.restart', title: 'Restart', args: null, dangerous: true },
  { id: 'power.shutdown', title: 'Shut down', args: null, dangerous: true },
  { id: 'power.logout', title: 'Sign out', args: null, dangerous: true },
  { id: 'power.cancel', title: 'Cancel scheduled power action', args: null, dangerous: false, run: () => ((S.scheduled = null), changed('power')) },
  {
    id: 'power.keep_awake',
    title: 'Keep awake',
    args: { enabled: 'bool', minutes: 'int?' },
    dangerous: false,
    run: (a) => {
      S.keepAwake = !!a.enabled;
      S.keepAwakeSince = S.keepAwake ? Date.now() : null;
      S.keepAwakeUntil = S.keepAwake && a.minutes ? Date.now() + Number(a.minutes) * 60e3 : null;
      changed('power');
      return sim.power();
    },
  },
  { id: 'perf.set_mode', title: 'Set performance mode', args: { mode: 'silent|balanced|turbo' }, dangerous: false, run: (a) => ((S.perfMode = a.mode as typeof S.perfMode), changed('perf'), sim.perf()) },
  { id: 'perf.set_charge_limit', title: 'Set charge limit', args: { limit: 'int' }, dangerous: false, run: (a) => ((S.chargeLimit = Number(a.limit)), changed('perf', 'system'), sim.perf()) },
  { id: 'perf.set_gpu_mode', title: 'Set GPU mode', args: { mode: 'eco|standard' }, dangerous: true, run: (a) => ((S.gpuMode = a.mode as typeof S.gpuMode), changed('perf'), sim.perf()) },
  { id: 'audio.set_volume', title: 'Set volume', args: { value: 'float' }, dangerous: false, run: (a) => setVolume(a) },
  { id: 'audio.mute', title: 'Mute', args: null, dangerous: false, run: () => ((S.muted = !S.muted), changed('audio'), { muted: S.muted }) },
  { id: 'display.set_brightness', title: 'Set brightness', args: { value: 'float' }, dangerous: false, run: (a) => ((S.brightness = Number(a.value)), changed('display'), sim.display()) },
  { id: 'media.toggle', title: 'Play / pause', args: null, dangerous: false, run: () => (sim.mediaCmd('toggle'), changed('media')) },
  { id: 'media.next', title: 'Next track', args: null, dangerous: false, run: () => (sim.mediaCmd('next'), changed('media')) },
  { id: 'media.previous', title: 'Previous track', args: null, dangerous: false, run: () => (sim.mediaCmd('previous'), changed('media')) },
  { id: 'media.pause', title: 'Pause media', args: null, dangerous: false, run: () => (sim.mediaCmd('pause'), changed('media')) },
  { id: 'miner.start', title: 'Start miner', args: null, dangerous: false, run: () => (sim.setMiner(true), changed('miner', 'system'), sim.miner()) },
  { id: 'miner.stop', title: 'Stop miner', args: null, dangerous: false, run: () => (sim.setMiner(false), changed('miner', 'system'), sim.miner()) },
  { id: 'packages.check', title: 'Check for updates', args: { manager: 'string?' }, dangerous: false, run: () => checkUpdates() },
  { id: 'packages.upgrade_all', title: 'Install all updates', args: null, dangerous: true },
  { id: 'network.speedtest', title: 'Run speed test', args: null, dangerous: false },
  { id: 'vpn.connect', title: 'Connect VPN', args: { name: 'string?' }, dangerous: false, run: () => ((S.vpn = true), changed('vpn')) },
  { id: 'vpn.disconnect', title: 'Disconnect VPN', args: { name: 'string?' }, dangerous: false, run: () => ((S.vpn = false), changed('vpn')) },
  { id: 'weather.refresh', title: 'Refresh weather', args: null, dangerous: false },
  { id: 'ai.briefing.refresh', title: 'Refresh briefing', args: null, dangerous: false, run: () => refreshBriefing() },
];

function setVolume(a: Body) {
  if (typeof a.value === 'number') S.volume = Math.max(0, Math.min(1, a.value));
  else if (typeof a.delta === 'number') S.volume = Math.max(0, Math.min(1, S.volume + a.delta));
  if (S.volume > 0) S.muted = false;
  changed('audio');
  return { ok: true, volume: S.volume };
}

function checkUpdates() {
  S.checking = true;
  changed('packages');
  setTimeout(() => {
    S.checking = false;
    S.lastCheck = Date.now();
    publish('packages');
  }, 2600);
  return { ok: true, started: true };
}

async function refreshBriefing() {
  await sleep(1800);
  S.briefingAt = Date.now();
  publish('ai.briefing');
  return { briefing: sim.briefing() };
}

ACTIONS.push(...EXT.actions.filter((e) => !ACTIONS.some((a) => a.id === e.id)));

async function runActionById(id: string, args: Body) {
  const a = ACTIONS.find((x) => x.id === id);
  if (!a) fail(404, `Unknown action ${id}`);
  const result = await a!.run?.(args);
  return { ok: true, result: result ?? null };
}

// ------------------------------------------------------------------------------------------ AI

// `proposals` is the shared registry from ./ext (globalThis.__aoProposals), so ext files' proposals confirm too.
let pid = 1;
function propose(action: string, title: string, args: Body, reason: string): Proposal {
  const spec = ACTIONS.find((a) => a.id === action);
  const p: Proposal = { proposal_id: `pc${pid++}`, action, title, args, reason, dangerous: !!spec?.dangerous, status: 'proposed', source: 'command', created_ms: Date.now() };
  proposals.set(p.proposal_id, p);
  return p;
}

async function aiCommand(body: Body): Promise<AiCommandResponse> {
  const text = String(body.text ?? '').toLowerCase();
  const execute = !!body.execute;
  await sleep(700 + Math.random() * 500);
  let reply = "I can check on your PC, control media and volume, run power actions, and manage the miner and updates. Try “what's using my CPU?”";
  const ps: Proposal[] = [];
  const sys = sim.system();
  if (/cpu|slow|using|hot|fan/.test(text)) {
    const top = sys.top.cpu.slice(0, 3);
    reply = `CPU is at **${Math.round(sys.cpu.usage)}%** (${sys.cpu.temp_c}°C). The busiest apps right now:\n\n${top.map((p) => `- **${p.name}** — ${p.cpu.toFixed(1)}%`).join('\n')}\n\nNothing unusual — the GPU is doing the heavy lifting for the miner.`;
    if (S.perfMode !== 'silent') ps.push(propose('perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Quieter fans; the miner keeps running at a slightly lower hashrate.'));
  } else if (/lock/.test(text)) {
    reply = 'Locking your PC.';
    ps.push(propose('power.lock', 'Lock PC', {}, 'You asked to lock the PC.'));
  } else if (/volume|louder|quieter|down|up/.test(text)) {
    const down = /down|quieter|lower/.test(text);
    const v = Math.max(0, Math.min(1, Math.round((S.volume + (down ? -0.15 : 0.15)) * 20) / 20));
    reply = `Volume ${down ? 'down' : 'up'} to ${Math.round(v * 100)}%.`;
    ps.push(propose('audio.set_volume', `Volume ${Math.round(v * 100)}%`, { value: v }, 'Requested volume change.'));
  } else if (/miner|mining|pause/.test(text)) {
    reply = S.minerOn ? `The miner is running at ${(S.prlHash / 1e6).toFixed(1)} MH/s. Want me to stop it?` : 'The miner is stopped. Start it?';
    ps.push(propose(S.minerOn ? 'miner.stop' : 'miner.start', S.minerOn ? 'Stop miner' : 'Start miner', {}, 'Miner control.'));
  } else if (/update|upgrade|package/.test(text)) {
    const pk = sim.packages();
    reply = `**${pk.total_updates} updates** are pending:\n\n${pk.managers
      .filter((m) => m.updates.length)
      .map((m) => `- ${m.name}: ${m.updates.length}`)
      .join('\n')}\n\nThe Windows update will need a restart.`;
    ps.push(propose('packages.upgrade_all', 'Install all updates', {}, 'Runs every package manager one after another.'));
  } else if (/restart|reboot|shut ?down/.test(text)) {
    const sd = /shut/.test(text);
    reply = sd ? 'Shut down your PC? Hold the button to confirm.' : 'Restart your PC? Hold the button to confirm.';
    ps.push(propose(sd ? 'power.shutdown' : 'power.restart', sd ? 'Shut down' : 'Restart', {}, 'Requested by you.'));
  } else if (/weather|rain|outside/.test(text)) {
    const w = sim.weather();
    reply = `It's **${Math.round(w.current.temp)}°** and ${w.current.condition.toLowerCase()} in ${w.location.name}. High ${w.today?.max}°, low ${w.today?.min}°; rain likely later this evening.`;
  }
  const executed: Proposal[] = [];
  const pending: Proposal[] = [];
  for (const p of ps) {
    if (execute && !p.dangerous) {
      await runActionById(p.action, p.args).catch(() => {});
      p.status = 'executed';
      executed.push(p);
    } else pending.push(p);
  }
  return { reply, actions: pending, executed, model: 'gemini-3-flash', latency_ms: 840, warm: true };
}

function askAnswer(body: Body): string {
  const topic = String(body.topic ?? 'general');
  const q = String(body.question ?? '').trim();
  const k = Object.keys(EXT.ask).filter((p) => topic.startsWith(p)).sort((a, b) => b.length - a.length)[0];
  if (k) return EXT.ask[k](body);
  const sys = sim.system();
  if (/miner/.test(topic))
    return `Your miner is **${S.minerOn ? 'healthy' : 'stopped'}**. ${S.minerOn ? `It's holding ${(S.prlHash / 1e6).toFixed(1)} MH/s with ${S.rejected} rejected shares out of ${S.accepted} — well under 1%, so the pool connection is clean.\n\nThe GPU sits at ${Math.round(S.gpuTemp)}°C, comfortably below the 80°C throttle point. At today's price that's roughly **$${((S.prlHash / 28.4e6) * 3.42).toFixed(2)}/day** before electricity.` : 'Start it from the Miner tab when the PC is idle.'}`;
  if (/weather/.test(topic)) return 'Mild and partly cloudy now, with a band of light rain moving in this evening. Grab a jacket if you head out after dark.';
  if (/packages|update/.test(topic)) return 'Most of these are routine. The **Windows cumulative update** is the important one — it patches security issues and needs a restart, so schedule it for tonight. The apt updates are security fixes for OpenSSL.';
  if (/battery/.test(topic)) return `Battery health is **94%** after 87 cycles — excellent. The 80% charge limit is what keeps it that way; leave it on while you're mostly plugged in.`;
  const g = sys.gpu[0];
  if (S.minerOn && (g?.usage ?? 0) > 60)
    return `The only heavy load is the **miner**: it keeps the GPU at **${Math.round(g.usage ?? 0)}%** and ${Math.round(g.temp_c ?? 0)}°C, which is expected while it mines. CPU is at ${Math.round(sys.cpu.usage)}% (${Math.round(sys.cpu.temp_c ?? 0)}°C) and memory ${Math.round(sys.mem.percent)}% used, so ${q ? 'nothing else stands out' : 'everything else is quiet'}.`;
  return `Your PC is mostly idle: CPU at **${Math.round(sys.cpu.usage)}%** (${Math.round(sys.cpu.temp_c ?? 0)}°C), memory ${Math.round(sys.mem.percent)}% used, GPU ${Math.round(g?.usage ?? 0)}%. Nothing is working hard right now.`;
}

// ---- command bar (topic `command`): question-aware, causal answers from the live sim state.
// The client sends `data.facts` (live system/miner/perf) + `data.instructions` asking for
// cause → effect; the mock answers from the same sim state so the numbers match the widgets.
const FAN_Q = /fan|loud|noise|noisy|hot|heat|temp|warm|quiet|whin|hum\b|roar|cool/;
const LOAD_Q = /slow|lag|sluggish|cpu|using|busy|stutter|freez|battery|drain|power|watt|bill|electric/;

function commandAsk(body: Body): { text: string; actions: Proposal[] } {
  const q = String(body.question ?? '').toLowerCase();
  const sys = sim.system();
  const g = sys.gpu[0];
  const gpuUse = Math.round(g?.usage ?? 0);
  const gpuTemp = Math.round(g?.temp_c ?? 0);
  const gpuW = Math.round(g?.power_w ?? 0);
  const rpm = (n: number) => `${Math.round(n).toLocaleString('en-US')} rpm`;
  const gpuFan = sys.fans.find((f) => /gpu/i.test(f.name));
  const cpuFan = sys.fans.find((f) => /cpu/i.test(f.name));
  const cpu = Math.round(sys.cpu.usage);
  const cpuTemp = Math.round(sys.cpu.temp_c ?? 0);
  const top = [...sys.top.cpu].sort((a, b) => b.cpu - a.cpu);
  const minerProc = sys.top.cpu.find((p) => /miner/i.test(p.name))?.name ?? 'bzminer';
  const mining = S.minerOn && gpuUse > 50;
  const hash = `${(S.prlHash / 1e6).toFixed(1)} MH/s`;
  const actions: Proposal[] = [];
  const add = (action: string, title: string, args: Body, reason: string) => {
    if (!ACTIONS.some((a) => a.id === action)) return;
    const p = propose(action, title, args, reason);
    p.source = 'ask';
    actions.push(p);
  };
  const pauseHour = () => add('miner.pause', 'Pause miner for 1 hr', { minutes: 60 }, `Frees the GPU (about ${gpuW} W); the fan spins down within a couple of minutes.`);
  const silent = () => {
    if (S.perfMode !== 'silent') add('perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Caps fan speed; the miner keeps running at roughly 8% less hashrate.');
  };

  if (FAN_Q.test(q)) {
    if (mining) {
      pauseHour();
      silent();
      const fan = gpuFan ? `**${rpm(gpuFan.rpm)}**${g?.fan_pct != null ? ` (${Math.round(g.fan_pct)}%)` : ''}` : 'high speed';
      const cause = `It's the **miner**. **${minerProc}** is holding your GPU at **${gpuUse}%** load (${gpuW} W) to mine at ${hash}, which keeps it at **${gpuTemp}°C** — so the GPU fan is running at ${fan} to keep up.`;
      const notCpu = `The CPU isn't the cause: it's at ${cpu}% and ${cpuTemp}°C${cpuFan ? `, with its fan at ${rpm(cpuFan.rpm)}` : ''}.`;
      const fix = S.perfMode !== 'silent' ? 'Pausing the miner for an hour lets the fan spin down; **Silent** keeps mining with quieter fans.' : "You're already in Silent, so pausing the miner is the way to quiet it.";
      return { text: `${cause}\n\n${notCpu} ${fix}`, actions };
    }
    if (cpu > 40 && top[0]) {
      silent();
      const p = top[0];
      return { text: `**${p.name}** is the cause: it's using **${Math.round(p.cpu)}%** of the CPU, which pushes it to ${cpuTemp}°C${cpuFan ? ` and the CPU fan to ${rpm(cpuFan.rpm)}` : ''}. It should settle once ${p.name} is done.`, actions };
    }
    silent();
    return {
      text: `Nothing is working hard right now — CPU ${cpu}% (${cpuTemp}°C), GPU ${gpuUse}% (${gpuTemp}°C)${cpuFan ? `, CPU fan at ${rpm(cpuFan.rpm)}` : ''}. If it still sounds loud at this load, the fans may need dusting; **Silent** caps their speed.`,
      actions,
    };
  }

  if (LOAD_Q.test(q)) {
    const p = top[0];
    if (/battery|drain|power|watt|bill|electric/.test(q) && mining) {
      pauseHour();
      return { text: `Most of the power goes to the **miner**: ${minerProc} keeps the GPU at ${gpuUse}% and about **${gpuW} W**, far more than everything else combined. The CPU is only at ${cpu}%. Pausing the miner is the quickest way to cut the draw.`, actions };
    }
    if (p && p.cpu > 15) {
      if (/miner/i.test(p.name)) pauseHour();
      return {
        text: `**${p.name}** is the busiest app at **${Math.round(p.cpu)}%** CPU${top[1] ? `, then ${top[1].name} at ${Math.round(top[1].cpu)}%` : ''}. Overall CPU is ${cpu}% at ${cpuTemp}°C${mining ? `; the GPU is separately busy with the miner (${gpuUse}%)` : ''}.`,
        actions,
      };
    }
    if (mining) pauseHour();
    return {
      text: `Your CPU has plenty of headroom — **${cpu}%** in use, busiest app ${p?.name ?? 'none'} at ${Math.round(p?.cpu ?? 0)}%. ${mining ? `The GPU is the busy part: **${minerProc}** keeps it at ${gpuUse}%, so games and other GPU-heavy apps will feel slower until you pause it.` : 'If something feels slow, the app or the network is the more likely cause.'}`,
      actions,
    };
  }

  // anything else: a short, honest read of what the machine is doing (no status dump)
  return { text: askAnswer({ ...body, topic: 'general' }), actions };
}

/** Suggested follow-up actions for an /ai/ask topic (the real agent returns these as `actions`). */
function askActions(body: Body): Proposal[] {
  const topic = String(body.topic ?? '');
  // page mock files can contribute per-topic proposals (`export const askActions`, e.g. monitor)
  const ek = Object.keys(EXT.askActions).filter((p) => topic.startsWith(p)).sort((a, b) => b.length - a.length)[0];
  if (ek) {
    const list = EXT.askActions[ek](body) ?? [];
    for (const p of list) {
      p.source ??= 'ask';
      if (p.proposal_id && !proposals.has(p.proposal_id)) proposals.set(p.proposal_id, p);
    }
    if (list.length) return list;
  }
  const has = (id: string) => ACTIONS.some((a) => a.id === id);
  const out: Proposal[] = [];
  const add = (action: string, title: string, args: Body, reason: string) => {
    if (!has(action)) return;
    const p = propose(action, title, args, reason);
    p.source = 'ask';
    out.push(p);
  };
  if (/^miner(\.thermal|\.anomaly)?$/.test(topic)) add(S.minerOn ? 'miner.stop' : 'miner.start', S.minerOn ? 'Stop Miner' : 'Start Miner', {}, S.minerOn ? 'Frees the GPU and cuts about 60 W.' : 'Resumes mining with your saved coins.');
  else if (topic === 'packages') add('packages.upgrade_all', 'Install All Updates', {}, 'Runs every package manager one after another.');
  else if (/^(system|cpu|perf|fans|performance|thermal)/.test(topic) && S.perfMode !== 'silent') add('perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Quieter fans; slightly lower performance.');
  return out;
}

function aiAskStream(body: Body, signal?: AbortSignal | null): Response {
  const topic = String(body.topic ?? '');
  const extAnswer = Object.keys(EXT.ask).some((p) => topic.startsWith(p));
  const cmd = topic === 'command' && !extAnswer ? commandAsk(body) : null;
  const text = cmd?.text ?? askAnswer(body);
  const actions = cmd ? cmd.actions : askActions(body);
  const enc = new TextEncoder();
  const words = text.match(/\S+\s*/g) ?? [text];
  const stream = new ReadableStream<Uint8Array>({
    async start(ctl) {
      const send = (event: string, data: unknown) => ctl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      try {
        send('meta', { request_id: 'r' + Date.now(), model: 'gemini-3-flash', feature: 'ask' });
        await sleep(450, signal);
        for (let i = 0; i < words.length; i += 2) {
          send('delta', { text: words.slice(i, i + 2).join('') });
          await sleep(28 + Math.random() * 40, signal);
        }
        if (actions.length) send('actions', actions);
        send('done', { request_id: 'r', text, model: 'gemini-3-flash', usage: { input_tokens: 812, output_tokens: 140, thinking_tokens: 0, cache_read_tokens: 0 }, latency_ms: 1900, first_delta_ms: 450, warm: true, actions });
        ctl.close();
      } catch {
        try {
          ctl.close();
        } catch {
          /* already closed */
        }
      }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

// ------------------------------------------------------------------------------------------ routes

const allCaps = Object.fromEntries(
  'system gpu battery fans perf fan_curves charge_limit gpu_mode processes power files network speedtest wol media audio brightness clipboard notify tts screen screen_stream camera mic talkback input windows apps miner packages ai weather calendar usage vpn airpods automations shortcuts shell'
    .split(' ')
    .map((c) => [c, true]),
);
Object.assign(allCaps, EXT.caps);

const info = () => ({
  name: 'Zephyrus',
  hostname: 'ZEPHYRUS-G16',
  os: 'windows',
  version: '0.9.0',
  started: Date.now() - 26 * 3600e3,
  started_ms: Date.now() - 26 * 3600e3,
  caps: allCaps,
  wsl: { enabled: true, distro: 'Ubuntu-24.04' },
});

const routes: [string, RegExp, Handler][] = [
  ['GET', /^\/health$/, () => ({ ok: true, name: 'Zephyrus', version: '0.9.0' })],
  ['GET', /^\/info$/, () => (isUnpaired() ? fail(401, 'Not paired') : info())],
  ['GET', /^\/auth\/me$/, () => ({ device: S.devices[0] })],
  ['POST', /^\/auth\/logout$/, () => (sessionStorage.setItem(UNPAIRED_KEY, '1'), { ok: true })],
  ['POST', /^\/pair\/request$/, () => ({ request_id: 'req_' + Math.random().toString(36).slice(2, 8), expires_in: 120 })],
  [
    'POST',
    /^\/pair\/confirm$/,
    async (b) => {
      await sleep(500);
      const code = String(b.code ?? '');
      if (!/^\d{6}$/.test(code) || code === '000000') fail(400, "That code didn't match. Check the code on your PC and try again.");
      sessionStorage.removeItem(UNPAIRED_KEY);
      return { token: 'mock-token', device_id: 'd_iphone', device: { id: 'd_iphone', name: String(b.device ?? 'iPhone') } };
    },
  ],
  ['GET', /^\/devices$/, () => ({ devices: S.devices })],
  [
    'DELETE',
    /^\/devices\/([^/]+)$/,
    (_b, m) => {
      S.devices = S.devices.filter((d) => d.id !== m[1]);
      return { ok: true };
    },
  ],
  ['GET', /^\/snapshot$/, () => Object.fromEntries(Object.entries(sim.TOPICS).map(([k, f]) => [k, f()]))],
  ['GET', /^\/timeline$/, (_b, _m, q) => ({ entries: sim.timeline().slice(0, Number(q.get('limit') ?? 100)) })],
  ['GET', /^\/actions$/, () => ({ actions: ACTIONS.map(({ run: _r, ...a }) => a) })],
  ['POST', /^\/actions\/([^/]+)$/, (b, m) => runActionById(decodeURIComponent(m[1]), b)],

  // system
  ['GET', /^\/system$/, () => sim.system()],
  [
    'GET',
    /^\/system\/static$/,
    () => ({
      hostname: 'ZEPHYRUS-G16',
      os: { family: 'windows', name: 'Windows 11 Pro', version: '24H2', build: '26100.2605', kernel: null, arch: 'x86_64', wsl: true },
      machine: { vendor: 'ASUS', model: 'ROG Zephyrus G16', family: 'GU605MI', bios: 'GU605MI.312' },
      cpu: { name: 'AMD Ryzen AI 9 HX 370', vendor: 'AuthenticAMD', cores: 12, threads: 24 },
      memory: { total: 32 * 2 ** 30, swap_total: 8 * 2 ** 30 },
      gpus: [{ name: 'NVIDIA GeForce RTX 5080 Laptop GPU', vram: 16 * 2 ** 30, vendor: 'nvidia', source: 'nvml' }],
      boot_time_ms: Date.now() - 3 * 86400e3 - 4 * 3600e3,
      agent_pid: 18244,
    }),
  ],
  ['GET', /^\/system\/history$/, (_b, _m, q) => ({ interval_ms: 2000, points: S.history.slice(-Number(q.get('points') ?? 150)) })],
  ['GET', /^\/perf$/, () => sim.perf()],
  ['POST', /^\/perf\/mode$/, (b) => runActionById('perf.set_mode', b).then(() => sim.perf())],
  ['GET', /^\/power$/, () => sim.power()],
  ['POST', /^\/power\/keep-awake$/, (b) => runActionById('power.keep_awake', b).then(() => sim.power())],
  ['POST', /^\/power\/(lock|sleep|hibernate|display_off|restart|shutdown|logout)$/, (_b, m) => ({ ok: true, action: m[1], scheduled: false })],
  ['POST', /^\/power\/cancel$/, () => ((S.scheduled = null), changed('power'), sim.power())],
  ['GET', /^\/network$/, () => sim.network()],

  // desktop
  ['GET', /^\/media$/, () => sim.media()],
  ['POST', /^\/media\/(play|pause|toggle|next|previous|seek)$/, (b, m) => (sim.mediaCmd(m[1], b as { position_s?: number }), changed('media'), { ok: true })],
  ['GET', /^\/audio$/, () => sim.audio()],
  ['POST', /^\/audio\/volume$/, (b) => setVolume(b)],
  ['POST', /^\/audio\/mute$/, (b) => ((S.muted = typeof b.muted === 'boolean' ? b.muted : !S.muted), changed('audio'), { ok: true, muted: S.muted })],
  ['POST', /^\/audio\/mic-mute$/, (b) => ((S.micMuted = typeof b.muted === 'boolean' ? b.muted : !S.micMuted), changed('audio'), { ok: true, mic_muted: S.micMuted })],
  ['GET', /^\/display$/, () => sim.display()],
  ['POST', /^\/display\/brightness$/, (b) => ((S.brightness = Number(b.value)), changed('display'), { ok: true, brightness: S.brightness })],
  ['GET', /^\/windows$/, () => sim.windows()],

  // miner
  ['GET', /^\/miner$/, () => sim.miner()],
  ['POST', /^\/miner\/(start|resume)$/, async () => (await sleep(600), sim.setMiner(true), changed('miner', 'system'), sim.miner())],
  ['POST', /^\/miner\/(stop|pause)$/, async () => (await sleep(400), sim.setMiner(false), changed('miner', 'system'), sim.miner())],
  ['GET', /^\/miner\/history$/, (_b, _m, q) => sim.minerHistory(q.get('range') ?? '1h')],

  // packages
  ['GET', /^\/packages$/, () => sim.packages()],
  ['POST', /^\/packages\/check$/, () => checkUpdates()],

  // extras
  ['GET', /^\/weather$/, () => sim.weather()],
  ['GET', /^\/calendar$/, () => sim.calendar()],
  ['GET', /^\/vpn$/, () => sim.vpn()],
  ['POST', /^\/vpn\/(connect|disconnect)$/, (_b, m) => ((S.vpn = m[1] === 'connect'), changed('vpn'), { ok: true })],
  ['GET', /^\/airpods$/, () => sim.airpods()],
  ['GET', /^\/usage\/ai$/, () => sim.usageAi()],
  ['GET', /^\/shortcuts$/, () => sim.shortcuts()],

  // ai
  ['GET', /^\/ai\/briefing$/, () => ({ briefing: sim.briefing() })],
  ['POST', /^\/ai\/briefing\/refresh$/, () => refreshBriefing()],
  ['POST', /^\/ai\/command$/, (b) => aiCommand(b)],
  [
    'POST',
    /^\/ai\/actions\/confirm$/,
    async (b) => {
      const p = proposals.get(String(b.proposal_id));
      if (!p) fail(404, 'That suggestion expired');
      if (p!.status !== 'proposed') fail(409, 'Already handled');
      p!.status = 'running';
      await runActionById(p!.action, p!.args);
      p!.status = 'executed';
      return p;
    },
  ],
  ['POST', /^\/ai\/actions\/reject$/, (b) => ({ ...proposals.get(String(b.proposal_id)), status: 'rejected' })],
  ['GET', /^\/ai\/status$/, () => ({ ready: true, enabled: true, agy_path: 'C:\\Users\\tobin\\.local\\bin\\agy.exe', defaults: { chat: 'gemini-3-pro', fast: 'gemini-3-flash', vision: 'gemini-3-pro', features: {} }, effort: null, warm_sessions: 2, runner: { sessions: [], busy: 0, spawning: 0, queued: 0, max_processes: 4, warm_keys: [], stats: {}, recent: [] }, quota: null, briefing_generated_ms: S.briefingAt, anomalies_enabled: true, uptime_s: 93600 })],
];

async function handle(input: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(input, location.origin);
  const path = u.pathname.replace(/^\/api\/v1/, '');
  const method = (init.method ?? 'GET').toUpperCase();
  let body: Body = {};
  if (typeof init.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      /* not json */
    }
  }
  // extension raw handlers (SSE, binary) answer immediately
  for (const [m, re, h] of EXT.raw) {
    if (m !== method) continue;
    const match = path.match(re);
    if (match) return h(body, init, match, u.searchParams);
  }
  // streaming endpoints answer immediately (the stream itself paces the output)
  if (method === 'POST' && path === '/ai/ask') {
    if (isUnpaired()) return json({ error: 'Not paired', code: 'unauthorized' }, 401);
    return aiAskStream(body, init.signal);
  }
  await sleep(70 + Math.random() * 110, init.signal);
  const open = path === '/health' || path.startsWith('/pair/');
  if (!open && isUnpaired() && path !== '/info') return json({ error: 'Not paired', code: 'unauthorized' }, 401);
  for (const [m, re, h] of [...EXT.routes, ...routes]) {
    if (m !== method) continue;
    const match = path.match(re);
    if (!match) continue;
    try {
      return json(rememberProposals(await h(body, match, u.searchParams)));
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.error, code: e.code }, e.status);
      return json({ error: (e as Error).message ?? 'Mock error', code: 'internal' }, 500);
    }
  }
  return json({ error: `Not available in the demo (${method} ${path})`, code: 'unsupported' }, 501);
}

export function createMockTransport(): Transport {
  unpairedRequested();
  sim.seedHistory();
  return {
    kind: 'mock',
    fetch: (input, init) => handle(input, init),
    socket: (url: string) => {
      const f = EXT.sockets.find(([re]) => re.test(url));
      return f ? f[1](url) : new MockSocket();
    },
  };
}
