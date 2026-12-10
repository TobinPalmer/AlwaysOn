// Mock: network status (extra interfaces), LAN devices (hostname + vendor), ping, DNS timing,
// traceroute, Wake-on-LAN (a sleeping desktop that answers pings ~8 s after the magic packet), an
// animated + cancellable speed test with history, per-app bandwidth and data totals, and the AI
// diagnose answer. Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the
// monitor mock eagerly, so module-level use would hit the circular import).

import type { Body, MockAction, MockRoute } from '$lib/mock/ext';
import type { ArpEntry, NetworkStatus, PingResult, SpeedState } from '$lib/types/system';
import type { Proposal } from '$lib/types/ai';
import { network as baseNetwork, S } from '$lib/mock/sim';
import * as X from '$lib/mock/ext';
import { GB, MB, now, rnd, round } from './shared';
import { addTimeline } from './timeline';

// ------------------------------------------------------------------------------------------ network

type Dev = ArpEntry & { hostname: string | null; vendor: string | null };

const DESKTOP = { ip: '192.168.1.50', mac: 'B4:2E:99:6C:3D:F1' };
let desktopWoke = 0; // ms the magic packet reached the sleeping desktop (0 = asleep)
const desktopUp = () => desktopWoke > 0 && now() - desktopWoke > 8000;

const DEVICES: Dev[] = [
  { ip: '192.168.1.1', mac: '04:D9:F5:3A:11:C0', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'RT-AX86U', vendor: 'ASUSTek' },
  { ip: '192.168.1.10', mac: '00:11:32:9C:4E:21', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'DS920plus', vendor: 'Synology' },
  { ip: '192.168.1.12', mac: 'A4:83:E7:2B:90:5D', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'Tobins-MacBook-Pro', vendor: 'Apple' },
  { ip: '192.168.1.20', mac: 'DC:A6:32:71:0E:8A', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'pihole', vendor: 'Raspberry Pi' },
  { ip: '192.168.1.23', mac: '00:D9:D1:6F:A2:14', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'PS5-Living-Room', vendor: 'Sony Interactive' },
  { ip: '192.168.1.31', mac: '48:A6:B8:05:77:E2', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'Sonos-Arc', vendor: 'Sonos' },
  { ip: '192.168.1.38', mac: 'F4:F5:D8:C1:3B:60', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'Kitchen-Nest-Mini', vendor: 'Google' },
  { ip: '192.168.1.44', mac: '3C:22:FB:8E:19:A7', kind: 'dynamic', iface: 'Wi-Fi', hostname: 'Tobins-iPhone', vendor: 'Apple' },
  { ip: '192.168.1.57', mac: '24:0A:C4:D2:6B:13', kind: 'dynamic', iface: 'Wi-Fi', hostname: null, vendor: 'Espressif' },
  { ip: '192.168.1.63', mac: 'DA:7F:21:9B:04:C6', kind: 'dynamic', iface: 'Wi-Fi', hostname: null, vendor: 'Private' },
  { ip: '192.168.1.255', mac: 'FF:FF:FF:FF:FF:FF', kind: 'static', iface: 'Wi-Fi', hostname: null, vendor: null },
  { ip: '224.0.0.22', mac: '01:00:5E:00:00:16', kind: 'static', iface: 'Wi-Fi', hostname: null, vendor: null },
  { ip: '172.24.168.5', mac: '00:15:5D:E1:7A:02', kind: 'dynamic', iface: 'vEthernet (WSL)', hostname: null, vendor: 'Microsoft' },
];
const devices = (): Dev[] => (desktopUp() ? [...DEVICES.slice(0, 4), { ...DESKTOP, kind: 'dynamic', iface: 'Wi-Fi', hostname: 'TOBIN-DESKTOP', vendor: 'Gigabyte' }, ...DEVICES.slice(4)] : DEVICES);

// Wi-Fi band switch (network.wifi_band) and adapter restart change what the topic reports.
let band: '5 GHz' | '6 GHz' | '2.4 GHz' = '5 GHz';
let restartingUntil = 0;

function network(): NetworkStatus {
  const n = baseNetwork();
  const [wifiIf, ...rest] = n.interfaces;
  const six = band === '6 GHz';
  const two = band === '2.4 GHz';
  const wifi = n.wifi && {
    ...n.wifi,
    ssid: six ? 'Lighthouse 6E' : two ? 'Lighthouse' : n.wifi.ssid,
    band,
    channel: six ? 37 : two ? 6 : n.wifi.channel,
    signal: six ? 74 : two ? 91 : n.wifi.signal,
    rx_mbps: six ? 2402 : two ? 286 : n.wifi.rx_mbps,
    tx_mbps: six ? 2041 : two ? 229 : n.wifi.tx_mbps,
  };
  const down = now() < restartingUntil;
  return {
    ...n,
    online: !down,
    wifi: down ? null : wifi,
    ssid: down ? null : (wifi?.ssid ?? null),
    signal: down ? null : (wifi?.signal ?? null),
    latency_ms: down ? null : n.latency_ms,
    interfaces: [
      { ...wifiIf, up: !down, speed_mbps: wifi?.rx_mbps ?? wifiIf.speed_mbps },
      { name: 'Ethernet', description: 'Realtek Gaming 2.5GbE Family Controller', kind: 'ethernet', up: false, mac: '9C:6B:00:41:2E:7F', ipv4: [], ipv6: [], gateway: null, dns: [], speed_mbps: null, default: false },
      { name: 'Tailscale', description: 'Tailscale Tunnel', kind: 'vpn', up: true, mac: null, ipv4: ['100.101.7.42/32'], ipv6: ['fd7a:115c:a1e0::6a01:72a/128'], gateway: null, dns: ['100.100.100.100'], speed_mbps: 100, default: false },
      ...rest,
    ],
  };
}

// ------------------------------------------------------------------------------------------ ping

const KNOWN: Record<string, [string, number]> = {
  '1.1.1.1': ['1.1.1.1', 12],
  '1.0.0.1': ['1.0.0.1', 12],
  '8.8.8.8': ['8.8.8.8', 15],
  'google.com': ['142.250.72.14', 14],
  'cloudflare.com': ['104.16.132.229', 12],
  'github.com': ['140.82.112.4', 21],
  'netflix.com': ['54.155.178.5', 19],
  localhost: ['127.0.0.1', 0.1],
};

function resolve(host: string): { ip: string; base: number; lan: boolean } {
  if (!/^[a-z0-9.:-]+$/i.test(host) || (!host.includes('.') && !host.includes(':') && host !== 'localhost')) X.fail(400, `Couldn't resolve ${host}`);
  const lan = /^192\.168\./.test(host) || /^10\./.test(host);
  const k = KNOWN[host];
  if (k) return { ip: k[0], base: k[1], lan };
  // stable fake address per host name
  let h = 0;
  for (const c of host) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const ip = lan || /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : `93.184.${(h % 250) + 2}.${((h >> 8) % 250) + 2}`;
  return { ip, base: lan ? (host === '192.168.1.1' ? 2.1 : 3.4) : 18 + (h % 40), lan };
}

async function ping(body: Body): Promise<PingResult> {
  const host = String(body.host ?? '').trim();
  const count = Math.max(1, Math.min(20, Number(body.count ?? 4)));
  if (!host) X.fail(400, 'host is required');
  const { ip, base, lan } = resolve(host);
  const alive = !lan || devices().some((d) => d.ip === host);
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    if (!alive) {
      await X.sleep(1000);
      continue;
    }
    // ~2% loss, ~4% spikes (bufferbloat while Steam downloads)
    const lost = Math.random() < 0.02;
    const spike = Math.random() < 0.04 ? rnd(25, 70) : 0;
    const t = round(Math.max(0.1, base + (Math.random() - 0.3) * Math.max(1, base * 0.22) + spike), 1);
    await X.sleep(Math.min(900, 120 + t * 2));
    if (!lost) times.push(t);
  }
  const avg = times.length ? round(times.reduce((a, b) => a + b, 0) / times.length, 1) : null;
  return { host, sent: count, received: times.length, loss_pct: round(((count - times.length) / count) * 100, 0), times_ms: times, min_ms: times.length ? Math.min(...times) : null, avg_ms: avg, max_ms: times.length ? Math.max(...times) : null, ip: alive ? ip : null };
}

// ------------------------------------------------------------------------------------------ DNS / traceroute

async function dns(body: Body) {
  const host = String(body.host ?? '').trim().toLowerCase();
  if (!host) X.fail(400, 'host is required');
  const { ip } = resolve(host);
  const cached = Math.random() < 0.3;
  const servers: [string, string, number][] = [
    ['192.168.1.1', 'Router', cached ? rnd(1.5, 3) : rnd(16, 32)],
    ['1.1.1.1', 'Cloudflare', rnd(9, 14)],
    ['8.8.8.8', 'Google', rnd(13, 22)],
  ];
  await X.sleep(Math.max(...servers.map((s) => s[2])) * 4 + 120);
  return {
    host,
    results: servers.map(([server, label, ms]) => ({ server, label, ms: round(ms, 1), addresses: [ip], error: null as string | null })),
  };
}

async function traceroute(body: Body) {
  const host = String(body.host ?? '').trim();
  if (!host) X.fail(400, 'host is required');
  const { ip, base, lan } = resolve(host);
  const r3 = (ms: number) => [0, 1, 2].map(() => round(ms + rnd(-0.6, 1.4), 1));
  const path: { ip: string | null; host: string | null; ms: number }[] = lan
    ? [{ ip: host, host: devices().find((d) => d.ip === host)?.hostname ?? null, ms: 2.4 }]
    : [
        { ip: '192.168.1.1', host: 'RT-AX86U', ms: 1.9 },
        { ip: '96.120.88.1', host: null, ms: 8.6 },
        { ip: '68.86.103.29', host: 'po-302-1228-rur01.sanjose.ca.sfba.comcast.net', ms: 9.4 },
        { ip: null, host: null, ms: 0 },
        { ip: '96.108.42.165', host: 'be-399-ar01.santaclara.ca.sfba.comcast.net', ms: 10.8 },
        { ip: '68.86.143.94', host: 'be-3651-pe01.529bryant.ca.ibone.comcast.net', ms: 11.6 },
        { ip, host: host === ip ? (host === '1.1.1.1' ? 'one.one.one.one' : null) : host, ms: base },
      ];
  await X.sleep(1600 + path.length * 180);
  return {
    host,
    ip,
    hops: path.map((h, i) => ({ hop: i + 1, ip: h.ip, host: h.host, rtt_ms: h.ip ? r3(h.ms) : null })),
  };
}

// ------------------------------------------------------------------------------------------ wake on LAN

function wol(body: Body) {
  const mac = String(body.mac ?? '').trim().toUpperCase().replace(/-/g, ':');
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) X.fail(400, 'Invalid MAC address');
  if (mac === DESKTOP.mac && !desktopUp()) desktopWoke = now();
  addTimeline('network', 'info', 'Sent Wake-on-LAN packet', mac);
  return { ok: true as const, mac, broadcast: String(body.broadcast ?? '255.255.255.255'), port: Number(body.port ?? 9) };
}

// ------------------------------------------------------------------------------------------ speed test

interface SpeedResult {
  ts: number;
  down_mbps: number;
  up_mbps: number;
  ping_ms: number;
  jitter_ms: number;
  server: string;
}

const MIN = 60e3;
const DAY = 86400e3;
const LAST = now() - 31 * MIN;

// 20 results over ~3 weeks: nightly 03:00 runs plus a few manual ones, one bad evening ~6 days ago.
const history: SpeedResult[] = (() => {
  const out: SpeedResult[] = [];
  const at3 = (daysAgo: number) => {
    const d = new Date(now() - daysAgo * DAY);
    d.setHours(3, 0, 0, 0);
    return d.getTime();
  };
  const plan: [number, number, number][] = [
    // [ts, down, up]
    [at3(19), 921, 41.6],
    [at3(18), 903, 40.2],
    [at3(17), 934, 42.1],
    [at3(16), 897, 39.8],
    [at3(15), 918, 41.0],
    [at3(14) + 19.5 * 3600e3, 864, 38.7],
    [at3(13), 926, 41.9],
    [at3(12), 909, 40.6],
    [at3(11), 887, 40.1],
    [at3(10), 931, 42.4],
    [at3(9), 915, 41.2],
    [at3(8), 902, 40.9],
    [at3(6) + 20.75 * 3600e3, 518, 37.2],
    [at3(5), 896, 40.4],
    [at3(4), 924, 41.7],
    [at3(3), 911, 40.8],
    [at3(2) + 18 * 3600e3, 879, 39.6],
    [at3(1), 928, 41.5],
    [at3(0), 906, 40.3],
    [LAST, 912, 41.2],
  ];
  for (const [ts, d, u] of plan) out.push({ ts, down_mbps: d, up_mbps: u, ping_ms: round(d < 600 ? 31 : rnd(10.5, 13.5), 1), jitter_ms: round(d < 600 ? 9.4 : rnd(0.9, 2.4), 1), server: 'Cloudflare SJC' });
  out[out.length - 1].ping_ms = 12;
  out[out.length - 1].jitter_ms = 1.8;
  return out;
})();

let speed: SpeedState = { running: false, phase: 'done', ping_ms: 12, jitter_ms: 1.8, down_mbps: 912, up_mbps: 41.2, progress: 1, server: 'Cloudflare SJC', error: null, started_ms: LAST - 19e3, finished_ms: LAST };
let run = 0; // bumps on every start/cancel so a stale loop stops publishing

async function runSpeed(short: boolean) {
  const id = ++run;
  const put = (p: Partial<SpeedState>) => {
    if (id !== run) throw new Error('cancelled');
    speed = { ...speed, ...p };
    X.publish('network.speedtest', speed);
  };
  const step = short ? 160 : 220;
  const [np, nd, nu] = short ? [4, 14, 10] : [6, 28, 22];
  try {
    put({ running: true, phase: 'ping', ping_ms: null, jitter_ms: null, down_mbps: null, up_mbps: null, progress: 0, server: 'Cloudflare SJC', error: null, started_ms: now(), finished_ms: null });
    for (let i = 1; i <= np; i++) {
      await X.sleep(step);
      put({ progress: (i / np) * 0.1, ping_ms: round(rnd(10, 14), 1), jitter_ms: round(rnd(0.8, 2.4), 1) });
    }
    // the Steam download and miner share the line → a bit under the usual ~910
    const downTarget = rnd(820, 935) * (band === '6 GHz' ? 1.03 : 1);
    put({ phase: 'down' });
    for (let i = 1; i <= nd; i++) {
      await X.sleep(step);
      const ramp = 1 - Math.exp(-i / (nd / 5.6));
      put({ progress: 0.1 + (i / nd) * 0.5, down_mbps: round(downTarget * ramp * rnd(0.94, 1.04), 1) });
    }
    put({ down_mbps: round(downTarget, 1) });
    const upTarget = rnd(36, 44);
    put({ phase: 'up' });
    for (let i = 1; i <= nu; i++) {
      await X.sleep(step);
      const ramp = 1 - Math.exp(-i / (nu / 5.5));
      put({ progress: 0.6 + (i / nu) * 0.4, up_mbps: round(upTarget * ramp * rnd(0.92, 1.05), 1) });
    }
    put({ running: false, phase: 'done', up_mbps: round(upTarget, 1), progress: 1, finished_ms: now() });
    history.push({ ts: now(), down_mbps: speed.down_mbps ?? 0, up_mbps: speed.up_mbps ?? 0, ping_ms: speed.ping_ms ?? 0, jitter_ms: speed.jitter_ms ?? 0, server: speed.server ?? 'Cloudflare' });
    if (history.length > 20) history.splice(0, history.length - 20);
    addTimeline('network', 'success', 'Speed test finished', `${Math.round(speed.down_mbps ?? 0)} Mbps down · ${Math.round(speed.up_mbps ?? 0)} Mbps up · ${Math.round(speed.ping_ms ?? 0)} ms`);
  } catch {
    /* cancelled: cancel() already published the idle state */
  }
}

function startSpeed(body: Body) {
  if (speed.running) X.fail(409, 'A speed test is already running');
  void runSpeed(Number(body.duration_s ?? 0) > 0 && Number(body.duration_s) <= 8);
  return { ok: true, started: true };
}

function cancelSpeed() {
  if (!speed.running) return { ok: true, cancelled: false };
  run++;
  speed = { ...speed, running: false, phase: 'idle', progress: 0, error: 'cancelled', finished_ms: null };
  X.publish('network.speedtest', speed);
  return { ok: true, cancelled: true };
}

// ------------------------------------------------------------------------------------------ apps / usage

interface AppState {
  paused: boolean;
  limit_bps: number | null;
}
const appState: Record<string, AppState> = {};
const st = (name: string) => (appState[name] ??= { paused: false, limit_bps: null });

// share of S.rx / S.tx (bits/s) per app; bzminer is fixed pool chatter
const APPS: { name: string; pid: number; rx: number; tx: number; today: number }[] = [
  { name: 'steam', pid: 8412, rx: 0.5, tx: 0.03, today: 9.4 * GB },
  { name: 'chrome', pid: 11240, rx: 0.17, tx: 0.12, today: 2.1 * GB },
  { name: 'OneDrive', pid: 6624, rx: 0.02, tx: 0.46, today: 1.6 * GB },
  { name: 'svchost', pid: 1432, rx: 0.09, tx: 0.02, today: 640 * MB },
  { name: 'Spotify', pid: 13020, rx: 0.06, tx: 0.01, today: 212 * MB },
  { name: 'Discord', pid: 9904, rx: 0.04, tx: 0.05, today: 168 * MB },
  { name: 'alwayson-agent', pid: 3120, rx: 0.01, tx: 0.04, today: 54 * MB },
];

function apps() {
  const list = APPS.map((a) => {
    const s = st(a.name);
    const cap = (v: number) => (s.paused ? 0 : s.limit_bps != null ? Math.min(v, s.limit_bps) : v);
    return { name: a.name, pid: a.pid, rx_bps: Math.round(cap(S.rx * a.rx * rnd(0.85, 1.15))), tx_bps: Math.round(cap(S.tx * a.tx * rnd(0.85, 1.15))), today_bytes: Math.round(a.today), paused: s.paused, limit_bps: s.limit_bps };
  });
  if (S.minerOn) {
    const s = st('bzminer');
    const cap = (v: number) => (s.paused ? 0 : s.limit_bps != null ? Math.min(v, s.limit_bps) : v);
    list.splice(2, 0, { name: 'bzminer', pid: 4120, rx_bps: Math.round(cap(rnd(0.32, 0.4) * 1e6)), tx_bps: Math.round(cap(rnd(0.1, 0.14) * 1e6)), today_bytes: Math.round(1.3 * GB), paused: s.paused, limit_bps: s.limit_bps });
  }
  return { apps: list.sort((a, b) => b.rx_bps + b.tx_bps - (a.rx_bps + a.tx_bps)) };
}

function appName(a: Body) {
  const name = String(a.name ?? '').trim();
  if (!name) X.fail(400, 'name is required');
  return name;
}

const usage = (() => {
  const days = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(now() - (29 - i) * DAY);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const rx = (weekend ? rnd(14, 26) : rnd(6, 15)) * GB * (i === 22 ? 2.6 : 1);
    return { date: d.toISOString().slice(0, 10), rx_bytes: Math.round(rx), tx_bytes: Math.round(rx * rnd(0.12, 0.22)) };
  });
  days[29] = { ...days[29], rx_bytes: Math.round(14.2 * GB), tx_bytes: Math.round(3.1 * GB) };
  return days;
})();

function usageNow() {
  const monthStart = new Date();
  monthStart.setDate(1);
  const key = monthStart.toISOString().slice(0, 7);
  const month = usage.filter((d) => d.date.startsWith(key));
  const sum = (k: 'rx_bytes' | 'tx_bytes') => month.reduce((a, d) => a + d[k], 0);
  const today = usage[usage.length - 1];
  return { today: { rx_bytes: today.rx_bytes, tx_bytes: today.tx_bytes }, month: { rx_bytes: sum('rx_bytes'), tx_bytes: sum('tx_bytes'), start: `${key}-01` }, days: usage, cap_bytes: 1.2e12 };
}

// ------------------------------------------------------------------------------------------ routes

export const routes: MockRoute[] = [
  ['GET', /^\/network\/devices$/, () => ({ devices: devices() })],
  ['POST', /^\/network\/ping$/, (b) => ping(b)],
  ['POST', /^\/network\/dns$/, (b) => dns(b)],
  ['POST', /^\/network\/traceroute$/, (b) => traceroute(b)],
  ['POST', /^\/network\/wol$/, (b) => wol(b)],
  ['GET', /^\/network\/speedtest$/, () => speed],
  ['GET', /^\/network\/speedtest\/history$/, () => ({ results: history.slice(-20) })],
  ['POST', /^\/network\/speedtest\/cancel$/, () => cancelSpeed()],
  ['POST', /^\/network\/speedtest$/, (b) => startSpeed(b)],
  ['GET', /^\/network\/apps$/, () => apps()],
  ['GET', /^\/network\/usage$/, () => usageNow()],
];

export const topics = {
  network,
  'network.speedtest': () => speed,
};

export const cadence = { 'network.speedtest': 0 };

export const actions: MockAction[] = [
  { id: 'network.wol', title: 'Wake device', args: { mac: 'string' }, dangerous: false, run: (a) => wol(a) },
  { id: 'network.speedtest', title: 'Run speed test', args: { duration_s: 'number?' }, dangerous: false, run: (a) => (speed.running ? { ok: true, started: false } : startSpeed(a)) },
  { id: 'network.speedtest_cancel', title: 'Cancel speed test', args: null, dangerous: false, run: () => cancelSpeed() },
  {
    id: 'network.wifi_band',
    title: 'Switch Wi-Fi band',
    args: { band: 'string' },
    dangerous: false,
    run: async (a) => {
      const b = String(a.band ?? '').replace(/\s*ghz$/i, '');
      if (!['2.4', '5', '6'].includes(b)) X.fail(400, 'band must be 2.4 GHz, 5 GHz or 6 GHz');
      await X.sleep(1200);
      band = `${b} GHz` as typeof band;
      X.publish('network', network());
      addTimeline('network', 'info', `Switched Wi-Fi to ${band}`, band === '6 GHz' ? 'Lighthouse 6E · channel 37' : undefined);
      return { ok: true, band };
    },
  },
  {
    id: 'network.restart_adapter',
    title: 'Restart network adapter',
    args: { name: 'string' },
    dangerous: true,
    run: async (a) => {
      const name = String(a.name ?? 'Wi-Fi');
      restartingUntil = now() + 5000;
      X.publish('network', network());
      setTimeout(() => X.publish('network', network()), 5200);
      addTimeline('network', 'warn', `Restarted ${name} adapter`, 'Offline for about 5 seconds');
      return { ok: true, name };
    },
  },
  { id: 'network.app_pause', title: 'Pause app network', args: { name: 'string' }, dangerous: false, run: (a) => ((st(appName(a)).paused = true), addTimeline('network', 'info', `Paused network for ${appName(a)}`), { ok: true }) },
  { id: 'network.app_resume', title: 'Resume app network', args: { name: 'string' }, dangerous: false, run: (a) => (Object.assign(st(appName(a)), { paused: false, limit_bps: null }), { ok: true }) },
  {
    id: 'network.app_limit',
    title: 'Limit app bandwidth',
    args: { name: 'string', limit_bps: 'number?' },
    dangerous: false,
    run: (a) => {
      const v = a.limit_bps == null ? null : Number(a.limit_bps);
      if (v != null && !(v > 0)) X.fail(400, 'limit_bps must be positive');
      Object.assign(st(appName(a)), { limit_bps: v, paused: false });
      return { ok: true, limit_bps: v };
    },
  },
];

// ------------------------------------------------------------------------------------------ AI

interface DiagData {
  signal?: number | null;
  band?: string | null;
  gateway_ms?: number | null;
  gateway_loss?: number | null;
  internet_ms?: number | null;
  internet_loss?: number | null;
  jitter_ms?: number | null;
  dns_ms?: number | null;
  down_mbps?: number | null;
  up_mbps?: number | null;
  usual_down_mbps?: number | null;
  top_app?: string | null;
  complaint?: string | null;
}

function diagnose(body: Body): string {
  const d = ((body.data ?? {}) as DiagData) || {};
  const parts: string[] = [];
  const down = d.down_mbps ?? null;
  const usual = d.usual_down_mbps ?? null;
  const slow = down != null && usual != null && down < usual * 0.8;
  const wifiOk = (d.signal ?? 100) >= 60;
  const lanOk = (d.gateway_ms ?? 0) < 10 && !(d.gateway_loss ?? 0);
  const netOk = (d.internet_ms ?? 0) < 40 && !(d.internet_loss ?? 0);
  if (lanOk && netOk && !slow) parts.push(`**Your connection is healthy right now.** Wi-Fi to the router answers in ${d.gateway_ms ?? '–'} ms and Cloudflare in ${d.internet_ms ?? '–'} ms with no lost packets${down != null ? `, and the short test hit **${Math.round(down)} Mbps**${usual ? ` — in line with your usual ${Math.round(usual)}` : ''}` : ''}.`);
  else if (!lanOk) parts.push(`**The slowdown is between this PC and your router.** Pings to the router take ${d.gateway_ms ?? '–'} ms${d.gateway_loss ? ` and ${d.gateway_loss}% are lost` : ''} — on a healthy Wi-Fi link that should be under 5 ms.`);
  else if (!netOk) parts.push(`**Your Wi-Fi is fine; the problem is past the router.** The router answers in ${d.gateway_ms} ms but Cloudflare takes ${d.internet_ms} ms${d.internet_loss ? ` with ${d.internet_loss}% loss` : ''}, which points at your ISP.`);
  else parts.push(`**Download is below your usual.** The short test reached ${Math.round(down ?? 0)} Mbps against your usual ${Math.round(usual ?? 0)} Mbps, while latency stayed low — so the line is being shared, not failing.`);
  if (d.top_app) parts.push(`**${d.top_app}** is the biggest user on the line right now${d.top_app === 'steam' ? ' (a game update)' : ''}; it competes with everything else for the same bandwidth.`);
  if (S.minerOn) parts.push('The miner keeps a constant connection to its pool. It is light (well under 1 Mbps) but it does add a little latency under load; pausing it rules it out.');
  if (d.band && !/6/.test(d.band)) parts.push(`You're on the **${d.band}** band at ${d.signal ?? '–'}% signal. Your router also broadcasts **6 GHz** (Wi-Fi 6E), which is less crowded and roughly doubles the link rate at this distance.`);
  else if (!wifiOk) parts.push(`Wi-Fi signal is only ${d.signal}%. Moving closer to the router or switching bands would help.`);
  if (d.dns_ms != null && d.dns_ms > 40) parts.push(`DNS lookups through the router take ${Math.round(d.dns_ms)} ms; Cloudflare answers much faster.`);
  parts.push('If it still feels slow after that, restart the Wi-Fi adapter — it drops you offline for a few seconds.');
  return parts.join('\n\n');
}

export const ask: Record<string, (body: Body) => string> = {
  'network.diagnose': diagnose,
  network: () =>
    `Your connection looks **healthy**: ${band === '6 GHz' ? 'Wi-Fi 6E on the 6 GHz band' : `Wi-Fi 6 on the ${band} band`}, about 12 ms to Cloudflare, and the last speed test hit roughly ${Math.round(speed.down_mbps ?? 900)} Mbps down / ${Math.round(speed.up_mbps ?? 40)} Mbps up.\n\nUpload is the bottleneck — that's your ISP plan, not the Wi-Fi. Steam is the biggest user right now. If video calls stutter, plug in the 2.5 GbE port; it's currently unplugged.`,
};

const propose = (action: string, title: string, args: Record<string, unknown>, reason: string, dangerous = false): Proposal =>
  X.registerProposal({ proposal_id: '', action, title, args, reason, dangerous, status: 'proposed', source: 'ask', created_ms: Date.now() });

/** Proposals for /ai/ask by topic prefix (merged by lib/mock/ext/monitor.ts). */
export const askActions: Record<string, (body: Body) => Proposal[]> = {
  'network.diagnose': () => {
    const out: Proposal[] = [];
    if (band !== '6 GHz') out.push(propose('network.wifi_band', 'Switch to 6 GHz', { band: '6 GHz' }, 'Less crowded band; about twice the link rate here.'));
    if (S.minerOn) out.push(propose('miner.pause', 'Pause miner pool traffic', {}, 'Rules out the miner as the cause. Resume any time.'));
    out.push(propose('network.restart_adapter', 'Restart Wi-Fi adapter', { name: 'Wi-Fi' }, 'Offline for about 5 seconds.', true));
    return out;
  },
};
