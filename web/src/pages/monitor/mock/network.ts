// Mock: network status (extra interfaces), LAN devices, ping, Wake-on-LAN and an animated speed test.
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockAction, MockRaw, MockRoute } from '$lib/mock/ext';
import type { ArpEntry, NetworkStatus, PingResult, SpeedState } from '$lib/types/system';
import { network as baseNetwork } from '$lib/mock/sim';
import * as X from '$lib/mock/ext';
import { now, rnd, round } from './shared';
import { addTimeline } from './timeline';

// ------------------------------------------------------------------------------------------ network

const DEVICES: ArpEntry[] = [
  { ip: '192.168.1.1', mac: '04:D9:F5:3A:11:C0', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.10', mac: '00:11:32:9C:4E:21', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.12', mac: 'A4:83:E7:2B:90:5D', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.20', mac: 'DC:A6:32:71:0E:8A', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.23', mac: '00:D9:D1:6F:A2:14', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.31', mac: '48:A6:B8:05:77:E2', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.38', mac: 'F4:F5:D8:C1:3B:60', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.44', mac: '3C:22:FB:8E:19:A7', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.57', mac: '24:0A:C4:D2:6B:13', kind: 'dynamic', iface: 'Wi-Fi' },
  { ip: '192.168.1.255', mac: 'FF:FF:FF:FF:FF:FF', kind: 'static', iface: 'Wi-Fi' },
  { ip: '224.0.0.22', mac: '01:00:5E:00:00:16', kind: 'static', iface: 'Wi-Fi' },
  { ip: '172.24.168.5', mac: '00:15:5D:E1:7A:02', kind: 'dynamic', iface: 'vEthernet (WSL)' },
];

function network(): NetworkStatus {
  const n = baseNetwork();
  const [wifi, ...rest] = n.interfaces;
  return {
    ...n,
    interfaces: [
      wifi,
      { name: 'Ethernet', description: 'Realtek Gaming 2.5GbE Family Controller', kind: 'ethernet', up: false, mac: '9C:6B:00:41:2E:7F', ipv4: [], ipv6: [], gateway: null, dns: [], speed_mbps: null, default: false },
      { name: 'Tailscale', description: 'Tailscale Tunnel', kind: 'vpn', up: true, mac: null, ipv4: ['100.101.7.42/32'], ipv6: ['fd7a:115c:a1e0::6a01:72a/128'], gateway: null, dns: ['100.100.100.100'], speed_mbps: 100, default: false },
      ...rest,
    ],
  };
}

async function ping(body: Body): Promise<PingResult> {
  const host = String(body.host ?? '').trim();
  const count = Math.max(1, Math.min(10, Number(body.count ?? 4)));
  if (!host) X.fail(400, 'host is required');
  if (!/^[a-z0-9.:-]+$/i.test(host) || (!host.includes('.') && !host.includes(':') && host !== 'localhost')) X.fail(400, `Couldn't resolve ${host}`);
  const known: Record<string, [string, number]> = {
    '1.1.1.1': ['1.1.1.1', 12],
    '8.8.8.8': ['8.8.8.8', 15],
    'google.com': ['142.250.72.14', 14],
    'cloudflare.com': ['104.16.132.229', 12],
    'github.com': ['140.82.112.4', 21],
    localhost: ['127.0.0.1', 0.1],
  };
  const lan = /^192\.168\./.test(host) || /^10\./.test(host);
  const [ip, base] = known[host] ?? [lan || /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : `93.184.${Math.round(rnd(1, 254))}.${Math.round(rnd(1, 254))}`, lan ? 2.4 : rnd(18, 60)];
  const dead = lan && !DEVICES.some((d) => d.ip === host);
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    await X.sleep(dead ? 400 : 160 + base * 2);
    if (!dead && Math.random() > 0.02) times.push(round(Math.max(0.1, base + (Math.random() - 0.3) * Math.max(1, base * 0.25)), 1));
  }
  const avg = times.length ? round(times.reduce((a, b) => a + b, 0) / times.length, 1) : null;
  return { host, sent: count, received: times.length, loss_pct: round(((count - times.length) / count) * 100, 0), times_ms: times, min_ms: times.length ? Math.min(...times) : null, avg_ms: avg, max_ms: times.length ? Math.max(...times) : null, ip: dead ? null : ip };
}

function wol(body: Body) {
  const mac = String(body.mac ?? '').trim().toUpperCase().replace(/-/g, ':');
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) X.fail(400, 'Invalid MAC address');
  addTimeline('network', 'info', 'Sent Wake-on-LAN packet', mac);
  return { ok: true as const, mac, broadcast: String(body.broadcast ?? '255.255.255.255'), port: Number(body.port ?? 9) };
}

const speedIdle = (): SpeedState => ({ running: false, phase: 'idle', ping_ms: null, jitter_ms: null, down_mbps: null, up_mbps: null, progress: 0, server: null, error: null, started_ms: null, finished_ms: null });
let speed: SpeedState = speedIdle();

async function runSpeed() {
  const put = (p: Partial<SpeedState>) => {
    speed = { ...speed, ...p };
    X.publish('network.speedtest', speed);
  };
  put({ running: true, phase: 'ping', ping_ms: null, jitter_ms: null, down_mbps: null, up_mbps: null, progress: 0, server: 'Cloudflare SJC', error: null, started_ms: now(), finished_ms: null });
  for (let i = 1; i <= 6; i++) {
    await X.sleep(220);
    put({ progress: (i / 6) * 0.1, ping_ms: round(rnd(10, 14), 1), jitter_ms: round(rnd(0.8, 2.4), 1) });
  }
  const downTarget = rnd(820, 940);
  put({ phase: 'down' });
  for (let i = 1; i <= 28; i++) {
    await X.sleep(220);
    const ramp = 1 - Math.exp(-i / 5);
    put({ progress: 0.1 + (i / 28) * 0.5, down_mbps: round(downTarget * ramp * rnd(0.94, 1.04), 1) });
  }
  put({ down_mbps: round(downTarget, 1) });
  const upTarget = rnd(36, 44);
  put({ phase: 'up' });
  for (let i = 1; i <= 22; i++) {
    await X.sleep(220);
    const ramp = 1 - Math.exp(-i / 4);
    put({ progress: 0.6 + (i / 22) * 0.4, up_mbps: round(upTarget * ramp * rnd(0.92, 1.05), 1) });
  }
  put({ running: false, phase: 'done', up_mbps: round(upTarget, 1), progress: 1, finished_ms: now() });
  addTimeline('network', 'success', 'Speed test finished', `${Math.round(speed.down_mbps ?? 0)} Mbps down · ${Math.round(speed.up_mbps ?? 0)} Mbps up · ${Math.round(speed.ping_ms ?? 0)} ms`);
}

export const routes: MockRoute[] = [
  ['GET', /^\/network\/devices$/, () => ({ devices: DEVICES })],
  ['POST', /^\/network\/ping$/, (b) => ping(b)],
  ['POST', /^\/network\/wol$/, (b) => wol(b)],
  ['GET', /^\/network\/speedtest$/, () => speed],
  [
    'POST',
    /^\/network\/speedtest$/,
    () => {
      if (speed.running) X.fail(409, 'A speed test is already running');
      void runSpeed();
      return { ok: true, started: true };
    },
  ],
];

export const topics = {
  network,
  'network.speedtest': () => speed,
};

export const cadence = { 'network.speedtest': 0 };

export const actions: MockAction[] = [
  { id: 'network.wol', title: 'Wake device', args: { mac: 'string' }, dangerous: false, run: (a) => wol(a) },
];

export const ask: Record<string, (body: Body) => string> = {
  network: () =>
    'Your connection looks **healthy**: Wi-Fi 6E on the 6 GHz band, 12 ms to Cloudflare, and the last speed test hit roughly 900 Mbps down / 40 Mbps up.\n\nUpload is the bottleneck — that\'s your ISP plan, not the Wi-Fi. If video calls stutter, plug in the 2.5 GbE port; it\'s currently unplugged.',
};
