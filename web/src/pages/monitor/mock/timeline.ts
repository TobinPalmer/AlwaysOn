// Mock: timeline. `addTimeline` is used by the other monitor mock modules to log what they do.
//
// Real contract (docs/API.md): GET /timeline?limit&since&before&source&level&q → {entries}, topic `timeline`.
// The filters are implemented here exactly like the agent (since/before exclusive, comma lists, q over
// title/detail/source — plus device, which the agent doesn't do yet).
//
// GAPS mocked here (the real agent 404/501s them; the page falls back to localStorage / ask()):
//   POST   /timeline/ack {ids?:string[], all_before_ms?:number, acked?:boolean}  → {ok, count}; entries carry `acked`
//   GET    /timeline/{id}                                → entry (deep links from notifications)
//   GET    /timeline/days?since=&until=                  → {days:[{date:'YYYY-MM-DD', count, attention}]} (calendar dots)
//   GET    /timeline/mutes · POST {source, match, label} · DELETE /timeline/mutes/{id}  → mute rules
//   POST   /ai/explain-event {event, around[], system, window_ms}  SSE meta → delta* → actions → done
//   entry fields `device`, `data.duration_s`, `data.locked`; source `reliability` (crashes / blue screens)
//   actions `miner.set_thermal {limit_c}`, `devices.set_permission {device, camera?|mic?|screen?}`,
//           `timeline.digest.send {hours}` (the morning digest push)
//
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockAction, MockRaw, MockRoute } from '$lib/mock/ext';
import * as X from '$lib/mock/ext';
import type { Proposal } from '$lib/types/ai';
import { now } from './shared';

// ------------------------------------------------------------------------------------------ store

type Raw = {
  id: string;
  ts: number;
  source: string;
  level: string;
  title: string;
  detail?: string;
  device?: string;
  acked?: boolean;
  data?: Record<string, unknown>;
};
let tl: Raw[] | null = null;
let tlId = 1000;

const MIN = 60e3;
const DAY = 86_400e3;

function seedTimeline(): Raw[] {
  const e = (min: number, source: string, level: string, title: string, detail?: string, extra: Partial<Raw> = {}): Raw => ({
    id: `m${min}`,
    ts: now() - min * MIN,
    source,
    level,
    title,
    detail,
    ...extra,
  });
  const recent: Raw[] = [
    e(2, 'ai', 'info', 'Briefing refreshed', 'gemini-3-flash · 1.4 s'),
    e(24, 'network', 'warning', 'New device on your network: Galaxy S23', '192.168.1.84 · 5C:E9:1E:7A:22:B0 · Samsung', { data: { ip: '192.168.1.84', mac: '5C:E9:1E:7A:22:B0', vendor: 'Samsung', name: 'Galaxy S23' } }),
    e(9, 'camera', 'info', 'Camera viewed from iPhone', 'Live view · 1 min 40 s', { device: 'iPhone', data: { duration_s: 100, locked: false } }),
    e(14, 'packages', 'info', '11 updates available', 'winget 5 · apt 3 · npm 1 · Windows Update 1'),
    e(31, 'network', 'success', 'Speed test finished', '912 Mbps down · 41 Mbps up · 12 ms'),
    e(47, 'processes', 'info', 'Ended chrome.exe from iPhone', '3 processes', { device: 'iPhone' }),
    e(52, 'auth', 'success', 'iPhone connected', 'Tailscale · 100.88.12.4', { device: 'iPhone' }),
    e(66, 'ai', 'warning', 'Unusual CPU use', 'rust-analyzer.exe held 38% CPU for 6 min while you were away', { data: { process: 'rust-analyzer.exe', cpu: 38 } }),
    e(312, 'miner', 'success', 'Miner started', 'Pearl · RTX 5080 Laptop GPU · 28.4 MH/s'),
    e(124, 'battery', 'info', 'Charge limit set to 80%', 'ASUS battery care · from Control Center', { data: { limit: 80 } }),
    e(170, 'miner', 'warning', 'Miner slowed by thermal guard', 'GPU touched 86°C · hashrate trimmed for 13 min', { data: { gpu_temp_c: 86, limit_c: 85, reduced_s: 780 } }),
    e(173, 'perf', 'warning', 'CPU is thermal throttling', '97°C package · clocks held at 2.1 GHz for 4 min', { data: { cpu_temp_c: 97, clock_ghz: 2.1, duration_s: 240 } }),
    e(176, 'processes', 'info', 'Cyberpunk 2077 started', 'Steam · GPU load 98%'),
    e(240, 'perf', 'info', 'Performance mode → Balanced'),
    e(262, 'screen', 'info', 'Screen shared to iPad', '12 min · view only', { device: 'iPad', data: { duration_s: 720, locked: false } }),
    e(318, 'files', 'success', 'Received 3 files from iPhone', 'IMG_2214.HEIC, IMG_2215.HEIC, Receipt.pdf → Downloads', { device: 'iPhone' }),
    e(352, 'system', 'warning', 'Disk almost full', 'C: · 18.4 GB free of 953 GB', { data: { drive: 'C:', free_gb: 18.4, total_gb: 953 } }),
    e(380, 'power', 'info', 'Woke from sleep', 'Lid opened · slept 7 h 12 min'),
    e(381, 'network', 'success', 'Wi-Fi reconnected', 'Lighthouse 5G · 5 GHz'),
    e(822, 'power', 'info', 'Went to sleep', 'Lid closed'),
    e(850, 'miner', 'info', 'Miner stopped', 'Session 4 h 06 min · 0.18 PRL'),
    e(910, 'camera', 'warning', 'Camera accessed while locked', 'Snapshot from MacBook Air', { device: 'MacBook Air', data: { duration_s: 2, locked: true } }),
    e(1010, 'agent', 'success', 'Agent updated to 0.9.2', 'Restarted in 1.8 s'),
    e(1096, 'reliability', 'error', 'Restarted after a blue screen', 'DRIVER_IRQL_NOT_LESS_OR_EQUAL · nvlddmkm.sys', {
      data: { stop_code: '0x000000D1', module: 'nvlddmkm.sys', module_vendor: 'NVIDIA', driver: '576.88', dump: 'C:\\Windows\\Minidump\\120925-11250-01.dmp' },
    }),
    e(1180, 'auth', 'error', 'Pairing code rejected', '3 wrong attempts from 192.168.1.77 · locked for 10 min', { device: '192.168.1.77', data: { attempts: 3 } }),
    e(1290, 'mic', 'info', 'Microphone streamed to iPhone', '2 min', { device: 'iPhone', data: { duration_s: 120, locked: false } }),
    e(1310, 'packages', 'success', 'Upgraded 4 packages', 'winget · Node.js LTS, PowerToys, 7-Zip, Git'),
    e(1530, 'network', 'warning', 'Internet connection lost', 'Back after 48 s · gateway 192.168.1.1 unreachable'),
    e(1620, 'processes', 'success', 'Ended Steam from iPhone', '6 processes', { device: 'iPhone' }),
    e(1700, 'reliability', 'warning', 'File Explorer stopped responding', 'explorer.exe · restarted automatically', { data: { module: 'shell32.dll' } }),
    e(1760, 'ai', 'info', 'Fan curve suggested', 'Quieter CPU curve for Balanced · applied'),
    e(1905, 'perf', 'info', 'Performance mode → Turbo', 'From Control Center'),
    e(1990, 'miner', 'error', 'Miner crashed', 'bzminer.exe exited with 0xC0000005 · auto-restart is off', { data: { exit_code: '0xC0000005', process: 'bzminer.exe' } }),
    e(2040, 'miner', 'success', 'Miner started', 'Scheduled · idle for 20 min'),
    e(2220, 'battery', 'warning', 'Battery below 20%', 'Unplugged · about 35 min left'),
    e(2232, 'power', 'success', 'Charger connected', '240 W · ASUS'),
    e(2400, 'auth', 'success', 'MacBook Air paired', 'Safari · macOS 15', { device: 'MacBook Air' }),
    e(2580, 'packages', 'error', 'Windows Update failed', 'KB5046633 · 0x800f0922 — retry tonight'),
    e(2700, 'agent', 'info', 'Agent started', 'v0.9.1 · 41 capabilities'),
  ];
  return [...recent, ...history(recent[recent.length - 1].ts)].sort((a, b) => b.ts - a.ts);
}

/** Two weeks of plausible older events (seeded, so the same every reload) for paging + the calendar. */
function history(before: number): Raw[] {
  let seed = 42;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const T: [string, string, string, string?, Partial<Raw>?][] = [
    ['miner', 'success', 'Miner started', 'Scheduled · idle for 20 min'],
    ['miner', 'info', 'Miner stopped', 'Session 3 h 41 min · 0.16 PRL'],
    ['power', 'info', 'Went to sleep', 'Lid closed'],
    ['power', 'info', 'Woke from sleep', 'Lid opened'],
    ['packages', 'info', 'Updates available', 'winget 3 · npm 2'],
    ['packages', 'success', 'Upgraded 2 packages', 'winget · Firefox, VS Code'],
    ['network', 'success', 'Wi-Fi reconnected', 'Lighthouse 5G · 5 GHz'],
    ['camera', 'info', 'Camera viewed from iPhone', 'Live view · 40 s', { device: 'iPhone', data: { duration_s: 40, locked: false } }],
    ['auth', 'success', 'iPhone connected', 'Tailscale · 100.88.12.4', { device: 'iPhone' }],
    ['processes', 'info', 'Ended Teams from iPhone', '4 processes', { device: 'iPhone' }],
    ['ai', 'info', 'Briefing refreshed', 'gemini-3-flash · 1.2 s'],
    ['perf', 'info', 'Performance mode → Silent', 'On battery'],
    ['files', 'success', 'Received 2 files from iPhone', 'IMG_1980.HEIC, IMG_1981.HEIC → Downloads', { device: 'iPhone' }],
    ['miner', 'warning', 'Miner slowed by thermal guard', 'GPU touched 85°C · hashrate trimmed for 6 min'],
    ['network', 'warning', 'Internet connection lost', 'Back after 31 s'],
    ['battery', 'warning', 'Battery below 20%', 'Unplugged · about 40 min left'],
  ];
  const out: Raw[] = [];
  let n = 0;
  for (let d = 0; d < 14; d++) {
    const count = 5 + Math.floor(rnd() * 6);
    for (let i = 0; i < count; i++) {
      const [source, level, title, detail, extra] = pick(T);
      out.push({ id: `h${++n}`, ts: before - d * DAY - Math.floor(rnd() * DAY) - 5 * MIN, source, level, title, detail, ...(extra ?? {}), acked: rnd() < 0.7 && level !== 'info' });
    }
  }
  return out;
}

function timeline(): Raw[] {
  tl ??= seedTimeline();
  return tl;
}

export function addTimeline(source: string, level: string, title: string, detail?: string, data?: Record<string, unknown>) {
  const entry: Raw = { id: `m${tlId++}`, ts: now(), source, level, title, detail, ...(data ? { data } : {}) };
  timeline().unshift(entry);
  X.publish('timeline', entry);
}

// ------------------------------------------------------------------------------------------ query

const lvl = (l: string) => (l === 'warn' ? 'warning' : l === 'critical' || l === 'fatal' ? 'error' : l);
const list = (v: string | null) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

function query(q: URLSearchParams): Raw[] {
  const limit = Math.min(500, Math.max(1, Number(q.get('limit')) || 100));
  const since = Number(q.get('since')) || -Infinity;
  const before = Number(q.get('before')) || Infinity;
  const sources = list(q.get('source'));
  const levels = list(q.get('level')).map(lvl);
  const needle = (q.get('q') ?? '').trim().toLowerCase();
  const acked = q.get('acked');
  const out: Raw[] = [];
  for (const e of timeline()) {
    if (e.ts <= since || e.ts >= before) continue;
    if (sources.length && !sources.includes(e.source)) continue;
    if (levels.length && !levels.includes(lvl(e.level))) continue;
    if (acked === 'false' && e.acked) continue;
    if (needle && ![e.title, e.detail, e.source, e.device].some((s) => s?.toLowerCase().includes(needle))) continue;
    out.push(e.ts > now() ? { ...e, ts: now() } : e);
    if (out.length >= limit) break;
  }
  return out;
}

function days(q: URLSearchParams) {
  const since = Number(q.get('since')) || now() - 62 * DAY;
  const until = Number(q.get('until')) || Infinity;
  const map = new Map<string, { date: string; count: number; attention: number }>();
  for (const e of timeline()) {
    if (e.ts <= since || e.ts >= until) continue;
    const d = new Date(e.ts);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const v = map.get(key) ?? { date: key, count: 0, attention: 0 };
    v.count++;
    if (/^(warn|warning|error)$/.test(e.level) && !e.acked) v.attention++;
    map.set(key, v);
  }
  return { days: [...map.values()] };
}

type Mute = { id: string; source: string; match: string; label: string; created_ms: number };
const mutes: Mute[] = [];

// ------------------------------------------------------------------------------------------ AI text

type Ctx = {
  window?: string;
  counts?: { events?: number; attention?: number; privacy?: number };
  events?: { id: string; source: string; level: string; title: string; detail?: string; device?: string }[];
};

const isBad = (l?: string) => l === 'warning' || l === 'warn' || l === 'error';

/** The window as a mid-sentence phrase: the page sends "the last 24 hours"; tolerate a UI label too. */
const prose = (w?: string) => {
  const s = (w ?? 'the last 24 hours').trim();
  return /^the\b/i.test(s) ? s[0].toLowerCase() + s.slice(1) : `the ${s.toLowerCase().replace(/\b24 h\b/, '24 hours')}`;
};

/** Digest built from the counts and events the page passes in (never recomputed here). */
function digestFrom(c: Ctx): string {
  const n = c.counts ?? {};
  const events = n.events ?? 0;
  const att = n.attention ?? 0;
  const priv = n.privacy ?? 0;
  const es = c.events ?? [];
  const find = (re: RegExp, src?: string) => es.find((e) => (!src || e.source === src) && re.test(e.title));
  const picks: string[] = [];
  const thermal = find(/thermal/i, 'miner');
  const bsod = find(/blue screen/i, 'reliability');
  const locked = find(/locked/i, 'camera');
  const cpu = find(/cpu/i, 'ai');
  const upd = find(/updates? available/i, 'packages');
  if (bsod) picks.push(`- **Blue screen** last night — the NVIDIA driver (nvlddmkm.sys) crashed; a driver update usually fixes it. [[${bsod.id}]]`);
  if (locked) picks.push(`- **Camera** took a snapshot from your MacBook Air while the PC was locked. [[${locked.id}]]`);
  if (thermal && picks.length < 3) picks.push(`- **Miner** slowed for 13 min when the GPU touched 86°C during a game, then recovered on its own. [[${thermal.id}]]`);
  if (cpu && picks.length < 3) picks.push(`- **rust-analyzer** held 38% CPU while you were away. [[${cpu.id}]]`);
  if (upd && picks.length < 3) picks.push(`- **11 updates** are waiting, including a Windows update. [[${upd.id}]]`);
  for (const e of es) {
    if (picks.length >= 3) break;
    if (!picks.some((p) => p.includes(`[[${e.id}]]`))) picks.push(`- **${e.title}**${e.detail ? ` — ${e.detail}` : ''}. [[${e.id}]]`);
  }
  const lead = att
    ? `**${events} events** in ${prose(c.window)}; **${att} still need${att === 1 ? 's' : ''} you**${priv ? `, and the camera or mic was used ${priv}×` : ''}.`
    : `A quiet stretch — **${events} events** in ${prose(c.window)} and nothing that needs you${priv ? `; the camera or mic was used ${priv}×` : ''}.`;
  return [lead, '', ...picks.slice(0, 3)].join('\n');
}

/** Legacy summarize-timeline: only hours (the agent's contract) — so it uses the same digest with its own counts. */
function legacyDigest(hours: number): string {
  const since = now() - hours * 3600e3;
  const es = timeline().filter((e) => e.ts > since);
  return digestFrom({
    window: `the last ${hours} hours`,
    counts: { events: es.length, attention: es.filter((e) => isBad(e.level) && !e.acked).length, privacy: es.filter((e) => ['camera', 'mic', 'screen'].includes(e.source)).length },
    events: es.filter((e) => isBad(e.level)),
  });
}

type Ev = { id?: string; ts?: number; source?: string; level?: string; title?: string; detail?: string | null; device?: string | null; data?: Record<string, unknown> | null };
type ExplainCtx = { event?: Ev; around?: Ev[]; system?: Record<string, unknown> | null };

const mins = (a?: number, b?: number) => (a && b ? Math.max(1, Math.round(Math.abs(a - b) / MIN)) : null);

function proposal(action: string, title: string, args: Body, reason: string, dangerous = false): Proposal {
  return { proposal_id: '', action, title, args, reason, dangerous, status: 'proposed', source: 'ask', created_ms: Date.now() };
}

/** Explanation that correlates the event with what happened around it (±10 min) and the current state. */
function explain(c: ExplainCtx): { text: string; actions: Proposal[] } {
  const e = c.event ?? {};
  const around = (c.around ?? []).filter((a) => a.id !== e.id);
  const sys = c.system ?? {};
  const t = e.title ?? 'This event';
  const near = (re: RegExp) => around.find((a) => re.test(`${a.title} ${a.detail ?? ''}`));
  const gpuNow = typeof sys.gpu_temp_c === 'number' ? Math.round(sys.gpu_temp_c) : null;

  if (e.source === 'miner' && /thermal/i.test(t)) {
    const game = near(/started|launched/i);
    const gap = mins(game?.ts, e.ts);
    return {
      text: [
        `The **thermal guard trimmed the miner's hashrate because the GPU touched 86°C**${game ? ` ${gap} min after **${(game.title ?? '').replace(/ started$/, '')}** launched` : ''} — the game and the miner were both pushing the GPU at once.`,
        '',
        `It dropped back under 80°C and the miner **returned to full speed on its own after 13 min**.${gpuNow != null ? ` The GPU is at ${gpuNow}°C right now.` : ''} Nothing is wrong; the guard starts easing off at 85°C and only stops mining at 89°C.`,
        '',
        'If the slowdowns bother you, raise the guard a little or let the miner sit out while you play.',
      ].join('\n'),
      actions: [
        proposal('miner.set_thermal', 'Raise thermal guard to 87°C', { limit_c: 87 }, 'Fewer slowdowns; mining still stops at 89°C.'),
        proposal('miner.pause', 'Pause miner while gaming', {}, 'Frees the GPU now; resume it from Miner later.'),
      ],
    };
  }
  if (['camera', 'mic', 'screen'].includes(e.source ?? '')) {
    const locked = !!e.data?.locked || /locked/i.test(t);
    const dev = e.device ?? 'a paired device';
    const what = e.source === 'camera' ? 'camera' : e.source === 'mic' ? 'microphone' : 'screen';
    const unlock = near(/connected|unlocked|signed in/i);
    return {
      text: [
        `**${dev}** used the PC ${what}${locked ? ' **while the PC was locked**' : ''}${e.detail ? ` (${e.detail})` : ''}.`,
        '',
        locked
          ? `Nobody was at the PC and ${unlock ? `the only other activity nearby was “${unlock.title}”` : 'there was no other activity within 10 minutes'}, so this was a remote check rather than someone in the room. If you didn't do it from ${dev}, block it.`
          : `This matches a normal remote check from ${dev}${unlock ? ` — it connected just before (“${unlock.title}”)` : ''}. The ${what} light was on while it streamed.`,
      ].join('\n'),
      actions: e.device && !/^\d/.test(e.device) ? [proposal('devices.set_permission', `Block ${what} access from ${e.device}`, { device: e.device, [e.source ?? 'camera']: false }, `${e.device} keeps its other permissions.`)] : [],
    };
  }
  if (e.source === 'reliability') {
    const mod = String(e.data?.module ?? '');
    const miner = near(/miner/i);
    return {
      text: [
        mod === 'nvlddmkm.sys'
          ? `Windows stopped with **${e.detail?.split(' · ')[0] ?? 'a stop error'}** inside **nvlddmkm.sys — the NVIDIA display driver** (version ${e.data?.driver ?? 'unknown'}). This code means the driver touched memory it shouldn't have, which is almost always a driver bug rather than bad hardware.`
          : `**${t}**${mod ? ` in ${mod}` : ''}. Windows restarted the process on its own.`,
        '',
        miner ? `It happened while the miner was loading the GPU (“${miner.title}”), which makes driver crashes more likely.` : 'Nothing else unusual happened in the 10 minutes before it.',
        '',
        'Updating the GPU driver is the usual fix; if it happens again, the crash dump points to the exact call.',
      ].join('\n'),
      actions: [proposal('packages.check', 'Check for driver updates', { manager: 'winget' }, 'Looks for a newer NVIDIA driver.'), ...(miner ? [proposal('miner.stop', 'Stop miner until updated', {}, 'Takes the GPU load off the crashing driver.')] : [])],
    };
  }
  if (e.source === 'auth' && isBad(e.level)) {
    return {
      text: `**${e.device ?? 'An unknown device'}** tried the pairing code 3 times and got it wrong, so pairing locked for 10 minutes. It isn't one of your paired devices. If that wasn't you on another computer, someone on your network is poking at the PC — nothing got in.`,
      actions: [proposal('power.lock', 'Lock PC now', {}, 'Locks Windows; your devices stay paired.')],
    };
  }
  if (e.source === 'ai' && /cpu/i.test(t)) {
    const name = String(e.data?.process ?? 'rust-analyzer.exe');
    return {
      text: `**${name}** (the Rust language server from your editor) re-indexed a project while you were away and held ${e.data?.cpu ?? 38}% CPU for 6 min. That's normal after a branch switch or dependency update; it settled on its own.`,
      actions: [proposal('process.kill_by_name', `End ${name.replace(/\.exe$/, '')}`, { name }, 'Your editor restarts it when needed.', true)],
    };
  }
  if (e.source === 'packages' && /available/i.test(t)) {
    return { text: `**${t}** — ${e.detail ?? ''}. The Windows one needs a restart; the rest install in the background.`, actions: [proposal('packages.upgrade_all', 'Install all updates', {}, 'Runs every package manager one after another.', true)] };
  }
  if (e.source === 'network' && isBad(e.level)) {
    return { text: `**${t}** — ${e.detail ?? ''}. The router stopped answering, so this was your network rather than the PC.`, actions: [proposal('network.speedtest', 'Run speed test', {}, 'Checks the connection is healthy now.')] };
  }
  if (e.source === 'battery' && /charge limit/i.test(t)) {
    return { text: `ASUS battery care now stops charging at **${e.data?.limit ?? 80}%**. Keeping the battery below full most of the time slows its wear when the PC lives on the charger.`, actions: [proposal('perf.set_charge_limit', 'Set limit to 60%', { limit: 60 }, 'Best for a PC that is almost always plugged in.')] };
  }
  const why: Record<string, string> = {
    auth: 'This is about which devices can control your PC. Pairing needs the 6-digit code shown on the PC.',
    miner: 'The miner runs on the GPU when the PC is idle or on schedule.',
    packages: 'Package managers (winget, apt, npm, Windows Update) were checked or updated by the agent.',
    power: 'The PC changed power state — sleep, wake or charger.',
    battery: 'The battery level or battery care setting changed.',
    perf: 'The ASUS performance profile changed.',
    network: 'Your network connection changed or a test finished.',
    processes: 'An app started or was ended from AlwaysOn.',
    ai: 'The assistant did some background work, like refreshing your briefing.',
    agent: 'The AlwaysOn agent itself started, restarted or updated.',
    files: 'Files were transferred between a paired device and this PC.',
  };
  return {
    text: [
      `**${t}**${e.detail ? ` — ${e.detail}` : ''}.`,
      '',
      why[e.source ?? ''] ?? 'The agent logged this so you have a record of what happened on your PC.',
      around.length ? `Around the same time: ${around.slice(0, 2).map((a) => `“${a.title}”`).join(' and ')}.` : '',
      '',
      isBad(e.level) ? "**Worth a look** if you didn't expect it." : '**Nothing to do** — this is just for your records.',
    ]
      .filter((l, i, a) => l || a[i - 1])
      .join('\n'),
    actions: [],
  };
}

function explainStream(body: Body, signal?: AbortSignal | null): Response {
  const { text, actions } = explain(body as ExplainCtx);
  return X.sse(async function* (sig) {
    yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3.8-flash-medium', feature: 'explain-event' }];
    await X.sleep(380, sig);
    const words = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < words.length; i += 2) {
      yield ['delta', { text: words.slice(i, i + 2).join('') }];
      await X.sleep(22 + Math.random() * 30, sig);
    }
    yield ['actions', actions];
    yield ['done', { text, model: 'gemini-3.8-flash-medium', latency_ms: 1600, actions }];
  }, signal);
}

// ------------------------------------------------------------------------------------------ routes

export const routes: MockRoute[] = [
  ['GET', /^\/timeline$/, (_b, _m, q) => ({ entries: query(q) })],
  ['GET', /^\/timeline\/days$/, (_b, _m, q) => days(q)],
  ['GET', /^\/timeline\/mutes$/, () => ({ rules: mutes })],
  [
    'POST',
    /^\/timeline\/mutes$/,
    (b) => {
      const source = String(b.source ?? '');
      const match = String(b.match ?? '');
      if (!source || !match) throw X.fail(400, 'source and match are required');
      const rule: Mute = { id: `mu${Date.now().toString(36)}`, source, match, label: String(b.label ?? match), created_ms: now() };
      mutes.push(rule);
      return rule;
    },
  ],
  [
    'DELETE',
    /^\/timeline\/mutes\/([\w-]+)$/,
    (_b, m) => {
      const i = mutes.findIndex((r) => r.id === m[1]);
      if (i < 0) throw X.fail(404, 'No such rule');
      mutes.splice(i, 1);
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/timeline\/ack$/,
    (b) => {
      const ids = Array.isArray(b.ids) ? new Set((b.ids as unknown[]).map(String)) : null;
      const before = Number(b.all_before_ms) || 0;
      const value = b.acked !== false;
      if (!ids && !before) throw X.fail(400, 'ids or all_before_ms required');
      let count = 0;
      for (const e of timeline()) {
        if ((ids && ids.has(e.id)) || (before && e.ts < before && isBad(e.level))) {
          if (!!e.acked !== value) count++;
          e.acked = value;
        }
      }
      return { ok: true, count };
    },
  ],
  [
    'GET',
    /^\/timeline\/([\w-]+)$/,
    (_b, m) => {
      const e = timeline().find((x) => x.id === m[1]);
      if (!e) throw X.fail(404, 'That event is no longer in the timeline');
      return e;
    },
  ],
];

export const raw: MockRaw[] = [
  ['POST', /^\/ai\/summarize-timeline$/, (body, init) => X.sseText(legacyDigest(Number(body.hours ?? 24)), init.signal, { feature: 'summarize-timeline' })],
  ['POST', /^\/ai\/explain-event$/, (body, init) => explainStream(body, init.signal)],
];

export const ask: Record<string, (body: Body) => string> = {
  timeline: () => legacyDigest(24),
  'timeline.digest': (b) => digestFrom((b.data ?? {}) as Ctx),
  'timeline.event': (b) => explain((b.data ?? {}) as ExplainCtx).text,
};

/** Proposals for /ai/ask (merged by ext/monitor.ts; consumed once ext.ts/index.ts read `askActions`). */
export const askActions: Record<string, (body: Body) => Proposal[]> = {
  'timeline.event': (b) => explain((b.data ?? {}) as ExplainCtx).actions,
};

const ok = () => ({ ok: true });
export const actions: MockAction[] = [
  { id: 'miner.set_thermal', title: 'Set miner thermal guard', args: { limit_c: 'number' }, dangerous: false, run: (a) => (addTimeline('miner', 'info', `Thermal guard set to ${a.limit_c}°C`), ok()) },
  {
    id: 'devices.set_permission',
    title: 'Change what a device may access',
    args: { device: 'string', camera: 'boolean?', mic: 'boolean?', screen: 'boolean?' },
    dangerous: false,
    run: (a) => {
      const what = ['camera', 'mic', 'screen'].filter((k) => a[k] === false);
      addTimeline('auth', 'info', `${a.device} can no longer use the ${what.join(', ').replace('mic', 'microphone') || 'PC'}`, undefined);
      return ok();
    },
  },
  { id: 'timeline.digest.send', title: 'Send the daily digest to your devices', args: { hours: 'number?' }, dangerous: false, run: ok },

  // quick fixes from the timeline (packages.upgrade is real; the rest are gaps — see the header)
  {
    id: 'packages.upgrade',
    title: 'Upgrade packages',
    args: { manager: 'string', ids: 'string[]?' },
    dangerous: false,
    run: (a) => {
      const ids = Array.isArray(a.ids) ? (a.ids as string[]) : [];
      const winup = a.manager === 'winupdate';
      const what = ids.join(', ') || (winup ? 'Windows updates' : `${a.manager} updates`);
      addTimeline('packages', 'info', winup ? 'Retrying Windows Update' : `Upgrading ${what}`, winup ? `${what} · downloading 412 MB` : String(a.manager));
      setTimeout(() => addTimeline('packages', 'success', `Installed ${what}`, winup ? 'Windows Update · restart to finish' : String(a.manager)), 5200);
      return { job: `j${Date.now().toString(36)}` };
    },
  },
  {
    id: 'pairing.block',
    title: 'Block pairing from an address',
    args: { ip: 'string' },
    dangerous: false,
    run: (a) => (addTimeline('auth', 'info', `Blocked ${a.ip}`, 'Pairing requests from it are ignored'), ok()),
  },
  {
    id: 'pairing.revoke_codes',
    title: 'Revoke pairing codes',
    args: null,
    dangerous: false,
    run: () => (addTimeline('auth', 'info', 'Pairing codes revoked', 'Codes shown on the PC no longer work · paired devices stay signed in'), { ok: true, revoked: 1 }),
  },
  {
    id: 'driver.rollback',
    title: 'Roll back a driver',
    args: { module: 'string', vendor: 'string?' },
    dangerous: true,
    run: async (a) => {
      await new Promise((r) => setTimeout(r, 1400));
      const v = a.vendor ? `${a.vendor} ` : '';
      addTimeline('reliability', 'success', `${v}driver rolled back`, `566.14 → 565.90 · ${a.module || 'display driver'} · display restarted`);
      return { ok: true, from: '566.14', to: '565.90' };
    },
  },
  {
    id: 'network.block_device',
    title: 'Block a device on your network',
    args: { mac: 'string?', ip: 'string?', name: 'string?' },
    dangerous: false,
    run: (a) => (addTimeline('network', 'info', `Blocked ${a.name ?? a.ip ?? a.mac}`, [a.ip, a.mac].filter(Boolean).join(' · ') || undefined), ok()),
  },
];
