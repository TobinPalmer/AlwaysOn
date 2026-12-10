// Mock extension for Settings + Your PC (settings team). Everything here is a *designed* endpoint the
// Rust agent doesn't have yet (listed as backend gaps), except the /health override, which adds
// realistic latency and a "restarting" window so the Connection test and Restart Agent feel real.
//
//   GET    /push/vapid                 → {public_key}
//   POST   /push/subscribe             {subscription, categories, quiet} → {ok, id}
//   DELETE /push/subscribe             {endpoint?} → {ok}
//   POST   /push/test                  → {ok, sent}
//   GET    /agent/status               → {pid, started_ms, memory_bytes, cpu_pct, threads, bind, data_dir, log_path, config_path, reboot_pending, last_error}
//   POST   /agent/restart              → {ok, restarting, eta_s}
//   GET    /agent/update               → {current, latest, available, channel, published_ms, size_bytes, notes[], checked_ms}
//   POST   /agent/update               → {ok, version, eta_s}; progress on topic `agent.update`
//                                         {phase: downloading|verifying|installing|restarting|failed, pct, bytes, total, version, error?},
//                                         then the agent restarts (GET /health 503 until it is back on the new version)
//   GET    /agent/logs?lines=&level=&q=&since=  → {lines:[{ts, level, target, msg}], path}
//   GET    /network/wol/config         → {supported, enabled, adapter, mac, wake_on:{magic_packet, pattern}}
//   PUT    /network/wol/config         {enabled} → same

import type { Body, MockRoute } from '../ext';
import { fail, publish, sleep } from '../ext';
import { S } from '../sim';

const now = () => Date.now();
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

/** Mock-only: `#/<route>?fail=<what>` forces an error for that call so error states can be shot. */
const forced = (what: string) => new URLSearchParams(location.hash.split('?')[1] ?? '').get('fail')?.split(',').includes(what) ?? false;

// ------------------------------------------------------------------ agent state

const A = {
  version: '0.9.0',
  latest: '0.9.2',
  started: now() - 26 * HOUR - 14 * MIN,
  restartingUntil: 0,
  updating: false,
  checked: now() - 3 * HOUR - 12 * MIN,
};

const RELEASE_NOTES = [
  'Screen sharing has about 30% less lag over Tailscale',
  'The miner eases off gradually when the GPU runs hot, instead of pausing',
  'New: alerts on your phone for high temperatures, miner stops and an offline PC',
  'Fixed: custom fan curves could reset after the PC woke from sleep',
  'Fixed: Wi‑Fi signal showed 0% on some Intel adapters',
];
const UPDATE_SIZE = 9_841_152;

function agentStatus() {
  const restarting = now() < A.restartingUntil;
  return {
    pid: restarting ? null : 18244 + (A.started % 97),
    version: A.version,
    started_ms: A.started,
    memory_bytes: Math.round((44 + Math.sin(now() / 60000) * 3 + rnd(0, 1.5)) * 2 ** 20),
    cpu_pct: Math.round(rnd(0.2, 1.1) * 10) / 10,
    threads: 38,
    bind: '0.0.0.0:7777',
    tls: false,
    data_dir: 'C:\\ProgramData\\AlwaysOn',
    log_path: 'C:\\ProgramData\\AlwaysOn\\logs\\agent.log',
    config_path: 'C:\\ProgramData\\AlwaysOn\\config.toml',
    reboot_pending: false,
    last_error: null as string | null,
    restarting,
  };
}

// ------------------------------------------------------------------ logs (ring buffer that grows while you watch)

type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error';
interface LogLine {
  ts: number;
  level: Level;
  target: string;
  msg: string;
}

const TEMPLATES: [Level, string, () => string][] = [
  ['info', 'ao_http', () => `GET /api/v1/system 200 ${Math.round(rnd(1, 6))}ms (iPhone)`],
  ['info', 'ao_http', () => `GET /api/v1/miner 200 ${Math.round(rnd(2, 9))}ms (iPhone)`],
  ['debug', 'ao_hub', () => `publish system → ${Math.round(rnd(1, 3))} subscriber(s), ${Math.round(rnd(3, 5))}.${Math.round(rnd(0, 9))} KB`],
  ['debug', 'ao_hub', () => `publish network → 1 subscriber(s)`],
  ['info', 'ao_system', () => `gpu sample: ${Math.round(S.gpuTemp)}°C, ${Math.round(rnd(95, 118))} W, fan ${Math.round(rnd(48, 62))}%`],
  ['debug', 'ao_system', () => `nvml poll took ${Math.round(rnd(3, 11))}ms`],
  ['info', 'ao_miner', () => `prl: accepted share (diff ${Math.round(rnd(18, 42))}k) — ${(S.prlHash / 1e6).toFixed(1)} MH/s`],
  ['info', 'ao_miner', () => `prl: new job from pool (height ${(812_400 + Math.floor(now() / 30000) % 1000).toLocaleString('en-US')})`],
  ['warn', 'ao_miner', () => `prl: pool latency spike ${Math.round(rnd(280, 460))}ms (eu.heropool.net:1180)`],
  ['info', 'ao_ai', () => `briefing refreshed in ${(rnd(1.4, 2.6)).toFixed(1)}s (gemini-3.8-flash-medium, warm)`],
  ['debug', 'ao_ai', () => `warm session kept alive (gemini-3.8-flash-medium, 1 of 1)`],
  ['info', 'ao_ws', () => `client subscribed: system, miner, network (iPhone)`],
  ['warn', 'ao_system', () => `disk C: ${Math.round(rnd(81, 84))}% full`],
  ['info', 'ao_packages', () => `winget: ${Math.round(rnd(3, 5))} updates available`],
  ['trace', 'ao_hub', () => `ping from iPhone (rtt ${Math.round(rnd(6, 18))}ms)`],
];

const LOG: LogLine[] = [];
let lastGen = now() - 40 * MIN;

function seedLogs() {
  if (LOG.length) return;
  const t0 = now() - 40 * MIN;
  const fixed: [number, Level, string, string][] = [
    [0, 'info', 'ao_agent', `AlwaysOn agent ${A.version} starting (pid 18244, windows x86_64)`],
    [400, 'info', 'ao_agent', 'config loaded from C:\\ProgramData\\AlwaysOn\\config.toml'],
    [900, 'info', 'ao_http', 'listening on 0.0.0.0:7777 (LAN) and 100.101.4.12:7777 (Tailscale)'],
    [1400, 'info', 'ao_system', 'NVML ready: NVIDIA GeForce RTX 5080 Laptop GPU (driver 581.29)'],
    [1900, 'warn', 'ao_system', 'ASUS ACPI fan interface not found via WMI; falling back to Armoury Crate service'],
    [2600, 'info', 'ao_ai', 'agy found at C:\\Users\\tobin\\.local\\bin\\agy.exe — AI enabled'],
    [3100, 'info', 'ao_miner', 'BzMiner 22.1.0 found; thermal guard at 83°C'],
    [6 * MIN, 'error', 'ao_extras', 'calendar: ICS fetch failed (timeout after 10s) — will retry in 10 min'],
    [16 * MIN, 'info', 'ao_extras', 'calendar: ICS fetched (14 events)'],
    [22 * MIN, 'warn', 'ao_miner', 'prl: socket reconnect (pool closed connection) — resumed in 0.8s'],
  ];
  for (const [dt, level, target, msg] of fixed) LOG.push({ ts: t0 + dt, level, target, msg });
  for (let t = t0 + 4000; t < now(); t += rnd(4000, 26000)) {
    const [level, target, f] = pick(TEMPLATES);
    LOG.push({ ts: Math.round(t), level, target, msg: f() });
  }
  LOG.sort((a, b) => a.ts - b.ts);
  lastGen = now();
}

function grow() {
  seedLogs();
  let t = lastGen;
  while ((t += rnd(700, 2600)) < now()) {
    const [level, target, f] = pick(TEMPLATES);
    LOG.push({ ts: Math.round(t), level, target, msg: f() });
  }
  lastGen = now();
  if (LOG.length > 3000) LOG.splice(0, LOG.length - 3000);
}

const RANK: Record<Level, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4 };

function logs(q: URLSearchParams) {
  grow();
  const lines = Math.min(1000, Number(q.get('lines') ?? 300));
  const levels = (q.get('level') ?? '').split(',').filter(Boolean) as Level[];
  const min = q.get('min') as Level | null;
  const text = (q.get('q') ?? '').toLowerCase();
  const since = Number(q.get('since') ?? 0);
  const out = LOG.filter(
    (l) =>
      l.ts > since &&
      (!levels.length || levels.includes(l.level)) &&
      (!min || RANK[l.level] >= RANK[min]) &&
      (!text || l.msg.toLowerCase().includes(text) || l.target.includes(text)),
  );
  return { lines: out.slice(-lines), path: agentStatus().log_path, total: LOG.length };
}

// ------------------------------------------------------------------ push + wol

const P = { subs: new Map<string, Body>() };
const W = { enabled: false };

function wolConfig() {
  return {
    supported: true,
    enabled: W.enabled,
    adapter: 'Intel(R) Wi-Fi 7 BE200 320MHz',
    interface: 'Wi-Fi',
    mac: 'A4:C3:F0:85:1B:2E',
    wake_on: { magic_packet: W.enabled, pattern: false },
    note: 'Wake on Wi-Fi works from sleep only, not from shut down.',
  };
}

// A real-looking base64url P-256 public key (65 bytes uncompressed → 87 chars).
const VAPID = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';

// ------------------------------------------------------------------ routes

export const routes: MockRoute[] = [
  [
    'GET',
    /^\/health$/,
    async () => {
      await sleep(rnd(6, 26));
      if (now() < A.restartingUntil) fail(503, 'The agent is restarting', 'internal');
      // `?noname=1`: an older agent whose /health has no identity (Pair shows the no-name fallback)
      if (forced('noname') || new URLSearchParams(location.hash.split('?')[1] ?? '').has('noname')) return { ok: true, app: 'alwayson', version: A.version };
      return { ok: true, app: 'alwayson', version: A.version, name: 'Zephyrus', hostname: 'ZEPHYRUS-G16', addr: '192.168.1.42' };
    },
  ],
  ['GET', /^\/devices$/, () => (forced('devices') ? fail(503, 'Couldn’t load devices', 'internal') : { devices: S.devices })],

  // push
  ['GET', /^\/push\/vapid$/, () => ({ public_key: VAPID })],
  [
    'POST',
    /^\/push\/subscribe$/,
    (b) => {
      const sub = (b.subscription ?? {}) as { endpoint?: string };
      const id = sub.endpoint ?? 'mock-endpoint';
      P.subs.set(id, b);
      return { ok: true, id: 'ps_' + Math.abs(hash(id)).toString(36) };
    },
  ],
  ['DELETE', /^\/push\/subscribe$/, () => (P.subs.clear(), { ok: true })],
  [
    'POST',
    /^\/push\/test$/,
    async () => {
      await sleep(600);
      setTimeout(() => publish('alert', { level: 'info', title: 'Test notification', body: 'Notifications from Zephyrus are working.', source: 'push' }), 900);
      return { ok: true, sent: Math.max(1, P.subs.size) };
    },
  ],

  // agent maintenance
  ['GET', /^\/agent\/status$/, () => (forced('agent') ? fail(503, 'Couldn’t read agent status', 'internal') : agentStatus())],
  [
    'POST',
    /^\/agent\/restart$/,
    async () => {
      await sleep(400);
      A.restartingUntil = now() + 3800;
      A.started = A.restartingUntil;
      LOG.push({ ts: now(), level: 'info', target: 'ao_agent', msg: 'restart requested from iPhone — shutting down modules' });
      return { ok: true, restarting: true, eta_s: 4 };
    },
  ],
  [
    'GET',
    /^\/agent\/update$/,
    async (_b, _m, q) => {
      await sleep(rnd(500, 900));
      if (forced('update')) fail(503, 'Couldn’t reach the update server', 'internal');
      if (q.get('check') === '1') A.checked = now();
      const available = A.version !== A.latest;
      return {
        current: A.version,
        latest: A.latest,
        available,
        channel: 'stable',
        published_ms: now() - 2 * 24 * HOUR - 5 * HOUR,
        size_bytes: UPDATE_SIZE,
        notes: RELEASE_NOTES,
        checked_ms: A.checked,
      };
    },
  ],
  [
    'POST',
    /^\/agent\/update$/,
    async () => {
      if (A.version === A.latest) fail(409, 'Already up to date', 'conflict');
      if (A.updating) fail(409, 'An update is already running', 'conflict');
      await sleep(300);
      A.updating = true;
      void runUpdate();
      return { ok: true, version: A.latest, eta_s: 14 };
    },
  ],
  ['GET', /^\/agent\/logs$/, (_b, _m, q) => (forced('logs') ? fail(503, 'Couldn’t read the log file', 'internal') : logs(q))],

  // wake-on-lan config for this PC
  ['GET', /^\/network\/wol\/config$/, () => wolConfig()],
  [
    'PUT',
    /^\/network\/wol\/config$/,
    async (b) => {
      await sleep(500);
      W.enabled = !!b.enabled;
      return wolConfig();
    },
  ],
];

/** Download → verify → install → restart, published on `agent.update` like the agent would. */
async function runUpdate() {
  const target = A.latest;
  const total = UPDATE_SIZE;
  const emit = (phase: string, pct: number, extra: Record<string, unknown> = {}) =>
    publish('agent.update', { phase, pct, bytes: Math.round((total * Math.min(pct, 100)) / 100), total, version: target, ...extra });
  LOG.push({ ts: now(), level: 'info', target: 'ao_update', msg: `update to ${target} requested from iPhone` });
  let pct = 0;
  while (pct < 100) {
    await sleep(180);
    pct = Math.min(100, pct + rnd(4, 11));
    emit('downloading', pct);
  }
  emit('verifying', 100);
  await sleep(900);
  LOG.push({ ts: now(), level: 'info', target: 'ao_update', msg: `downloaded ${target} (9.4 MB, signature ok)` });
  emit('installing', 100);
  await sleep(1100);
  emit('restarting', 100);
  await sleep(250);
  LOG.push({ ts: now(), level: 'info', target: 'ao_agent', msg: `restarting into ${target}` });
  A.version = target;
  A.restartingUntil = now() + 3200;
  A.started = A.restartingUntil;
  A.checked = now();
  A.updating = false;
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

// ------------------------------------------------------------------ AI answers (/ai/ask by topic)

export const ask: Record<string, (body: Body) => string> = {
  'agent.health': (b) => {
    const d = (b.data ?? {}) as { cpu_temp?: number; gpu_temp?: number; mem_pct?: number; disk_pct?: number; updates?: number; agent_mem_mb?: number };
    return `Your PC is **healthy**.\n\n- **CPU** ${Math.round(d.cpu_temp ?? 64)}°C and **GPU** ${Math.round(d.gpu_temp ?? S.gpuTemp)}°C, both well under their throttle points\n- **Memory** ${Math.round(d.mem_pct ?? 58)}% used — plenty of headroom\n- **Disk C:** ${Math.round(d.disk_pct ?? 82)}% full; worth clearing some space before it passes 90%\n- **Agent** is using ${Math.round(d.agent_mem_mb ?? 45)} MB and answered every request in the last hour\n- **${d.updates ?? 4} app updates** are waiting, none needs a restart\n\nNothing needs you right now. If you want, I can clear temporary files to free about 11 GB.`;
  },
  'agent.logs': (b) => {
    const d = (b.data ?? {}) as { lines?: string[] };
    const lines = d.lines ?? [];
    const warns = lines.filter((l) => / WARN /.test(l)).length;
    const errs = lines.filter((l) => / ERROR /.test(l)).length;
    return `**Summary:** ${lines.length} lines, ${errs} error${errs === 1 ? '' : 's'} and ${warns} warning${warns === 1 ? '' : 's'}.\n\n${errs ? '- **Calendar fetch timed out** once; it succeeded on the next try 10 minutes later, so it was a network blip.\n' : ''}- **Pool latency spikes / reconnects** are from the mining pool, not your PC. The miner resumed within a second each time.\n- **Fan interface fallback** at startup is expected on this ASUS model; fan control still works through Armoury Crate.\n- **Disk C: above 80%** keeps appearing; free some space to silence it.\n\n**Nothing to fix in the agent.**`;
  },
  'agent.capability': (b) => {
    const d = (b.data ?? {}) as { cap?: string; label?: string };
    return `**${d.label ?? d.cap}** is available because the agent found what it needs on this PC. You can turn individual features off in the agent's config.toml if you'd rather not expose them to your phone.`;
  },
};
