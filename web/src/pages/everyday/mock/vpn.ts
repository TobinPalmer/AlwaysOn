// Mock data for the VPN page (merged by lib/mock/ext/everyday.ts).
import { publish, sleep, fail, type Body, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash, rnd, fmtTime, iso } from './util';
import type { VpnTopic } from '$lib/types/extras';

// ============================================================================================= vpn

const FLAG_CH =
  'iVBORw0KGgoAAAANSUhEUgAAACEAAAAYCAIAAAD78wNdAAAALklEQVR42mO4pSlDa8Qwagct7PiPCkbtGI52/CcFjNoxasdoHhy1Y7SuHTR2AACQGn2N3mRB+wAAAABJRU5ErkJggg==';
const V = {
  country: 'Switzerland', code: 'CH', server: 'zrh-c03', protocol: 'wireguard' as const, since: now() - 2 * HOUR - 14 * MIN,
  busy: false,
  ras: { Work: false } as Record<string, boolean>,
};
function vpnTopic(): VpnTopic & { since_ms?: number | null } {
  const on = S.vpn;
  const ras = Object.entries(V.ras).find(([, c]) => c)?.[0] ?? null;
  return {
    connected: on || !!ras,
    name: on ? 'IPVanish' : ras,
    ipvanish: { installed: true, connected: on, protocol: V.protocol, country: on ? V.country : undefined, country_code: on ? V.code : undefined, server: on ? `${V.server}.ipvanish.com` : undefined, flag_png_base64: on ? FLAG_CH : null, requires_windows_dialog: false, can_reconnect: true, can_disconnect: true },
    profiles: [
      { name: 'IPVanish', server: 'zrh-c03.ipvanish.com', tunnel: 'IKEv2', status: on ? 'Connected' : 'Disconnected', remember_credential: true },
      { name: 'Work', server: 'vpn.acme-corp.com', tunnel: 'IKEv2', status: V.ras.Work ? 'Connected' : 'Disconnected', remember_credential: true },
    ],
    updated_ms: now(),
    since_ms: on ? V.since : null,
  };
}
const vpnRoutes: MockRoute[] = [
  ['GET', /^\/vpn$/, () => vpnTopic()],
  [
    'POST',
    /^\/vpn\/(connect|disconnect)$/,
    async (b, m) => {
      const name = (b.name as string | undefined) ?? 'IPVanish';
      await sleep(m[1] === 'connect' ? 1800 : 700);
      if (name === 'IPVanish') {
        S.vpn = m[1] === 'connect';
        if (S.vpn) V.since = now();
      } else V.ras[name] = m[1] === 'connect';
      publish('vpn', vpnTopic());
      return { ok: true, message: `${name} ${m[1] === 'connect' ? 'connected' : 'disconnected'}` };
    },
  ],
  ['POST', /^\/vpn\/open$/, async () => (await sleep(300), { ok: true })],
  ['POST', /^\/vpn\/refresh$/, async () => (await sleep(500), publish('vpn', vpnTopic()), { ok: true })],
  ['GET', /^\/vpn\/tailscale$/, () => tailscale()],
  [
    'POST',
    /^\/vpn\/tailscale\/(up|down)$/,
    async (_b, m) => {
      await sleep(m[1] === 'up' ? 1400 : 600);
      T.running = m[1] === 'up';
      if (!T.running) T.exit = null;
      return tailscale();
    },
  ],
  [
    'POST',
    /^\/vpn\/tailscale\/exit-node$/,
    async (b) => {
      await sleep(900);
      const id = (b.id as string | null | undefined) ?? null;
      if (id && !T.peers.some((p) => p.id === id && p.exit_node_option && p.online)) fail(409, 'That device can’t be used as an exit node right now');
      if (!T.running) fail(409, 'Turn Tailscale on first');
      T.exit = id;
      return tailscale();
    },
  ],
];

// Tailscale: shaped like a trimmed `tailscale status --json` (no agent endpoint yet — see report).
const T = {
  running: true,
  exit: null as string | null,
  peers: [
    { id: 'n1', name: 'tobins-iphone', os: 'iOS', ip: '100.88.12.4', online: true, last_seen_ms: 0, relay: null, exit_node_option: false, rx: 182e6, tx: 41e6 },
    { id: 'n2', name: 'macbook-air', os: 'macOS', ip: '100.101.7.33', online: true, last_seen_ms: 0, relay: 'sfo', exit_node_option: false, rx: 2.1e9, tx: 640e6 },
    { id: 'n3', name: 'homelab', os: 'linux', ip: '100.64.20.2', online: true, last_seen_ms: 0, relay: null, exit_node_option: true, rx: 9.4e9, tx: 3.3e9 },
    { id: 'n4', name: 'pixel-8', os: 'android', ip: '100.92.44.18', online: false, last_seen_ms: now() - 3 * HOUR - 20 * MIN, relay: null, exit_node_option: false, rx: 0, tx: 0 },
    { id: 'n5', name: 'nyc-vps', os: 'linux', ip: '100.70.3.91', online: true, last_seen_ms: 0, relay: 'nyc', exit_node_option: true, rx: 520e6, tx: 98e6 },
    { id: 'n6', name: 'moms-ipad', os: 'iOS', ip: '100.79.150.6', online: false, last_seen_ms: now() - 4 * 24 * HOUR, relay: null, exit_node_option: false, rx: 0, tx: 0 },
  ],
};
function tailscale() {
  return {
    installed: true,
    backend_state: T.running ? 'Running' : 'Stopped',
    tailnet: 'tobin.github',
    user: 'tobin@github',
    magic_dns: true,
    self: { name: 'zephyrus', os: 'windows', ip: '100.101.4.12', dns: 'zephyrus.tail4c2e.ts.net' },
    exit_node_id: T.exit,
    peers: T.peers.map(({ rx, tx, ...p }) => ({
      ...p,
      online: T.running && p.online,
      last_seen_ms: p.online && T.running ? now() : p.last_seen_ms || now() - 6 * MIN,
      is_exit_node: p.id === T.exit,
      rx_bytes: rx,
      tx_bytes: tx,
      dns: `${p.name}.tail4c2e.ts.net`,
    })),
  };
}


export const ext: MockExt = {
  routes: vpnRoutes,
  topics: { vpn: vpnTopic },
  ask: {
  vpn: (b) => {
    const q = String(b.question ?? '').toLowerCase();
    const d = b.data as { connected?: boolean; tailscale?: { exit_node?: string | null } | null } | null;
    if (/tailscale|exit/.test(q))
      return `**Tailscale** is a private network between your own devices — it doesn’t hide your traffic from websites by itself.\n\n- **homelab** and **macbook-air** are reachable from this PC right now; homelab is a **direct** connection, so it’s fast.\n- ${d?.tailscale?.exit_node ? `All internet traffic is going out through **${d.tailscale.exit_node}**, so sites see that device’s IP.` : 'No **exit node** is set, so normal internet traffic goes out your own connection (or IPVanish when it’s on).'}\n- Using an exit node **and** IPVanish together usually breaks one of them — pick one.`;
    if (d && d.connected === false)
      return 'You’re **not connected** to a VPN right now, so websites and your ISP can see your real IP address.\n\nThat’s fine at home. On public Wi-Fi (cafés, airports, hotels), turn **IPVanish** on first.';
    return 'You’re connected to **IPVanish in Zürich** over **WireGuard**, which is the fastest and most modern protocol IPVanish offers. Your traffic leaves from a Swiss IP, so sites see you in Switzerland.\n\nIf streaming sites block you, switch to a US server from the IPVanish app.';
  },
  },
};
