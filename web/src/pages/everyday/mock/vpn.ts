// Mock data for the VPN page (merged by lib/mock/ext/everyday.ts).
// Real endpoints: /vpn, /vpn/connect|disconnect|open|refresh, /vpn/tailscale(/up|/down|/exit-node).
// Gap endpoints (see the page's report): /vpn/servers, /vpn/location, /vpn/protocol, /vpn/kill-switch,
// /vpn/public-ip, /vpn/leak-test, /vpn/tailscale/ping, plus `city`/`kill_switch`/`traffic` on the topic.
import { publish, sleep, fail, type MockRoute, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, hash } from './util';
import type { TailscaleStatus } from '$lib/types/extras';
import type { LeakCheck, LeakTest, PublicIpInfo, TsPing, Vpn, VpnCountry, VpnLoc, VpnProto, VpnServers } from '../vpn';

// ============================================================================================= catalog

const CATALOG: [code: string, name: string, cities: [name: string, servers: number, ping: number][]][] = [
  ['US', 'United States', [['San Jose', 64, 9], ['Los Angeles', 182, 14], ['Seattle', 71, 22], ['Dallas', 96, 41], ['Chicago', 120, 52], ['Atlanta', 88, 62], ['New York', 214, 71], ['Miami', 66, 78]]],
  ['CA', 'Canada', [['Vancouver', 22, 28], ['Toronto', 48, 68], ['Montreal', 19, 75]]],
  ['MX', 'Mexico', [['Mexico City', 8, 58]]],
  ['GB', 'United Kingdom', [['London', 156, 142], ['Manchester', 34, 148]]],
  ['IE', 'Ireland', [['Dublin', 18, 138]]],
  ['NL', 'Netherlands', [['Amsterdam', 132, 146]]],
  ['FR', 'France', [['Paris', 74, 147]]],
  ['DE', 'Germany', [['Frankfurt', 118, 151], ['Berlin', 26, 158]]],
  ['CH', 'Switzerland', [['Zürich', 41, 159], ['Geneva', 12, 156]]],
  ['ES', 'Spain', [['Madrid', 22, 156], ['Barcelona', 14, 161]]],
  ['IT', 'Italy', [['Milan', 24, 160]]],
  ['AT', 'Austria', [['Vienna', 10, 163]]],
  ['BE', 'Belgium', [['Brussels', 12, 149]]],
  ['SE', 'Sweden', [['Stockholm', 30, 168]]],
  ['NO', 'Norway', [['Oslo', 9, 171]]],
  ['PL', 'Poland', [['Warsaw', 16, 170]]],
  ['JP', 'Japan', [['Tokyo', 58, 108], ['Osaka', 14, 115]]],
  ['SG', 'Singapore', [['Singapore', 46, 172]]],
  ['AU', 'Australia', [['Sydney', 52, 154], ['Melbourne', 30, 162]]],
  ['BR', 'Brazil', [['São Paulo', 20, 182]]],
];

/** load drifts every few minutes so the picker feels live */
const loadOf = (city: string) => {
  const bucket = Math.floor(now() / (3 * MIN));
  return 18 + (hash(`${city}:${bucket}`) % 70);
};
const pingOf = (city: string, base: number) => Math.round(base + (hash(`${city}:${Math.floor(now() / 20e3)}`) % 7) - 2);

function servers(): VpnServers {
  const countries: VpnCountry[] = CATALOG.map(([code, name, cities]) => ({
    code,
    name,
    cities: cities.map(([c, n, p]) => ({ name: c, servers: n, load: loadOf(c), ping_ms: pingOf(c, p) })),
  }));
  let best: VpnServers['fastest'] = null;
  for (const c of countries)
    for (const ci of c.cities) {
      const score = ci.ping_ms + ci.load * 0.4;
      if (!best || score < best.ping_ms + best.load * 0.4) best = { country_code: c.code, city: ci.name, ping_ms: ci.ping_ms, load: ci.load };
    }
  return { countries, fastest: best, favorites: [...FAVS], recents: [...RECENTS], updated_ms: now() };
}

const FAVS: VpnLoc[] = [{ country_code: 'US', city: 'Los Angeles' }, { country_code: 'JP', city: 'Tokyo' }];
const RECENTS: VpnLoc[] = [{ country_code: 'CH', city: 'Zürich' }, { country_code: 'NL', city: 'Amsterdam' }, { country_code: 'US', city: 'New York' }];

const cityCode = (city: string) => city.normalize('NFD').replace(/[^a-zA-Z]/g, '').slice(0, 3).toLowerCase();

// ============================================================================================= state

const FLAG_CH =
  'iVBORw0KGgoAAAANSUhEUgAAACEAAAAYCAIAAAD78wNdAAAALklEQVR42mO4pSlDa8Qwagct7PiPCkbtGI52/CcFjNoxasdoHhy1Y7SuHTR2AACQGn2N3mRB+wAAAABJRU5ErkJggg==';
const V = {
  cc: 'CH',
  city: 'Zürich',
  server: 'zrh-c03',
  protocol: 'wireguard' as VpnProto,
  kill: true,
  since: now() - 2 * HOUR - 14 * MIN,
  ras: { Work: false } as Record<string, boolean>,
};
const countryName = (cc: string) => CATALOG.find((c) => c[0] === cc)?.[1] ?? cc;

function vpnTopic(): Vpn {
  const on = S.vpn;
  const ras = Object.entries(V.ras).find(([, c]) => c)?.[0] ?? null;
  const secs = (now() - V.since) / 1000;
  return {
    connected: on || !!ras,
    name: on ? 'IPVanish' : ras,
    ipvanish: {
      installed: true,
      connected: on,
      protocol: V.protocol,
      country: on ? countryName(V.cc) : undefined,
      country_code: on ? V.cc : undefined,
      city: on ? V.city : null,
      server: on ? `${V.server}.ipvanish.com` : undefined,
      flag_png_base64: on && V.cc === 'CH' ? FLAG_CH : null,
      requires_windows_dialog: false,
      can_reconnect: true,
      can_disconnect: true,
      kill_switch: V.kill,
    },
    profiles: [
      { name: 'IPVanish', server: `${V.server}.ipvanish.com`, tunnel: V.protocol === 'ikev2' ? 'IKEv2' : 'Automatic', status: on ? 'Connected' : 'Disconnected', remember_credential: true },
      { name: 'Work', server: 'vpn.acme-corp.com', tunnel: 'IKEv2', status: V.ras.Work ? 'Connected' : 'Disconnected', remember_credential: true },
    ],
    updated_ms: now(),
    since_ms: on ? V.since : null,
    traffic: on ? { rx_bytes: Math.round(secs * 236e3 + 48e6), tx_bytes: Math.round(secs * 31e3 + 6e6) } : null,
  };
}

// ============================================================================================= public IP / leak test

const HOME: PublicIpInfo = { ip: '73.158.42.17', city: 'San Jose', region: 'California', country: 'United States', country_code: 'US', isp: 'Comcast', vpn: false, fetched_ms: 0 };
const ISPS = ['M247', 'Datacamp', 'Highwinds', 'Leaseweb'];

function publicIp(): PublicIpInfo {
  if (S.vpn) {
    const h = hash(V.city + V.server);
    return { ip: `${[185, 89, 146, 212][h % 4]}.${(h >> 3) % 250}.${(h >> 7) % 250}.${(h >> 11) % 250}`, city: V.city, region: null, country: countryName(V.cc), country_code: V.cc, isp: ISPS[h % ISPS.length], vpn: true, fetched_ms: now() };
  }
  if (T.running && T.exit === 'n5') return { ip: '45.77.112.9', city: 'New York', region: 'New York', country: 'United States', country_code: 'US', isp: 'Vultr', vpn: true, fetched_ms: now() };
  return { ...HOME, fetched_ms: now() };
}

function leakTest(): LeakTest {
  const on = S.vpn;
  const pub = publicIp();
  const exit = T.running && !!T.exit;
  const hidden = on || exit;
  const checks: LeakCheck[] = [
    hidden
      ? { id: 'ip', label: 'IP Address', level: 'pass', value: pub.ip, detail: `Sites see ${pub.city}, ${pub.isp} — not your home connection.` }
      : { id: 'ip', label: 'IP Address', level: 'fail', value: pub.ip, detail: `Your home address (${pub.isp}, ${pub.city}) is visible to every site.` },
    on
      ? { id: 'dns', label: 'DNS', level: 'pass', value: 'IPVanish', detail: 'Lookups go to 198.18.0.1 inside the tunnel.' }
      : { id: 'dns', label: 'DNS', level: 'fail', value: 'Comcast', detail: '75.75.75.75 can log every site this PC looks up.' },
    hidden
      ? { id: 'webrtc', label: 'WebRTC', level: 'pass', value: 'Hidden', detail: 'Browsers only reveal the tunnel address.' }
      : { id: 'webrtc', label: 'WebRTC', level: 'fail', value: 'Exposed', detail: `STUN requests reveal ${HOME.ip} and 192.168.1.42.` },
    on
      ? { id: 'ipv6', label: 'IPv6', level: 'pass', value: 'Blocked', detail: 'IPv6 traffic can’t bypass the tunnel.' }
      : { id: 'ipv6', label: 'IPv6', level: 'warn', value: 'Visible', detail: '2601:646:8d01::4a2 identifies your home network.' },
    V.kill
      ? { id: 'killswitch', label: 'Kill Switch', level: on ? 'pass' : 'warn', value: on ? 'Armed' : 'Idle', detail: on ? 'Internet stops if the tunnel drops, so nothing leaks.' : 'Only protects you while IPVanish is connected.' }
      : { id: 'killswitch', label: 'Kill Switch', level: 'warn', value: 'Off', detail: 'If the tunnel drops, traffic falls back to Comcast.' },
  ];
  return { ok: checks.every((c) => c.level === 'pass'), ran_ms: now(), duration_ms: 1840, public: pub, checks };
}

// ============================================================================================= tailscale

const T = {
  running: true,
  exit: null as string | null,
  peers: [
    { id: 'n1', name: 'tobins-iphone', os: 'iOS', ip: '100.88.12.4', online: true, last_seen_ms: 0, relay: null, exit_node_option: false, rx: 182e6, tx: 41e6, lat: 38, addrs: ['172.58.21.9:41641'] },
    { id: 'n2', name: 'macbook-air', os: 'macOS', ip: '100.101.7.33', online: true, last_seen_ms: 0, relay: 'sfo', exit_node_option: false, rx: 2.1e9, tx: 640e6, lat: 86, addrs: [] },
    { id: 'n3', name: 'homelab', os: 'linux', ip: '100.64.20.2', online: true, last_seen_ms: 0, relay: null, exit_node_option: true, rx: 9.4e9, tx: 3.3e9, lat: 3, addrs: ['192.168.1.10:41641'] },
    { id: 'n7', name: 'studio-pc', os: 'windows', ip: '100.94.61.15', online: false, last_seen_ms: now() - 9 * HOUR - 12 * MIN, relay: null, exit_node_option: false, rx: 0, tx: 0, lat: 2, addrs: ['192.168.1.20:41641'] },
    { id: 'n4', name: 'pixel-8', os: 'android', ip: '100.92.44.18', online: false, last_seen_ms: now() - 3 * HOUR - 20 * MIN, relay: null, exit_node_option: false, rx: 0, tx: 0, lat: 40, addrs: [] },
    { id: 'n5', name: 'nyc-vps', os: 'linux', ip: '100.70.3.91', online: true, last_seen_ms: 0, relay: 'nyc', exit_node_option: true, rx: 520e6, tx: 98e6, lat: 74, addrs: ['45.77.112.9:41641'] },
    { id: 'n6', name: 'moms-ipad', os: 'iOS', ip: '100.79.150.6', online: false, last_seen_ms: now() - 4 * 24 * HOUR, relay: null, exit_node_option: false, rx: 0, tx: 0, lat: 60, addrs: [] },
  ],
};
function tailscale(): TailscaleStatus & { peers: { addrs: string[] }[] } {
  return {
    installed: true,
    backend_state: T.running ? 'Running' : 'Stopped',
    tailnet: 'tobin.github',
    user: 'tobin@github',
    magic_dns: true,
    self: { name: 'zephyrus', os: 'windows', ip: '100.101.4.12', dns: 'zephyrus.tail4c2e.ts.net' },
    exit_node_id: T.exit,
    peers: T.peers.map(({ rx, tx, lat: _lat, ...p }) => ({
      ...p,
      online: T.running && p.online,
      relay: T.running && p.online ? p.relay : null,
      last_seen_ms: p.online && T.running ? now() : p.last_seen_ms || now() - 6 * MIN,
      is_exit_node: p.id === T.exit,
      rx_bytes: rx,
      tx_bytes: tx,
      dns: `${p.name}.tail4c2e.ts.net`,
    })),
  };
}

// ============================================================================================= routes

let reconnecting = false;
async function reconnect() {
  if (!S.vpn) return;
  reconnecting = true;
  S.vpn = false;
  publish('vpn', vpnTopic());
  await sleep(1300);
  S.vpn = true;
  V.since = now();
  reconnecting = false;
  publish('vpn', vpnTopic());
}

const vpnRoutes: MockRoute[] = [
  ['GET', /^\/vpn$/, () => vpnTopic()],
  [
    'POST',
    /^\/vpn\/(connect|disconnect)$/,
    async (b, m) => {
      const name = (b.name as string | undefined) ?? 'IPVanish';
      await sleep(m[1] === 'connect' ? 1100 : 600);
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
  ['GET', /^\/vpn\/servers$/, async () => (await sleep(350), servers())],
  [
    'POST',
    /^\/vpn\/location$/,
    async (b) => {
      const all = servers();
      let cc = (b.country_code as string | null | undefined) ?? null;
      let city = (b.city as string | null | undefined) ?? null;
      if (!cc) ({ country_code: cc, city } = all.fastest!);
      const c = all.countries.find((x) => x.code === cc) ?? fail(404, 'Unknown country');
      const ci = (city ? c.cities.find((x) => x.name === city) : [...c.cities].sort((a, z) => a.ping_ms + a.load * 0.4 - (z.ping_ms + z.load * 0.4))[0]) ?? fail(404, 'Unknown city');
      V.cc = c.code;
      V.city = ci.name;
      const i = RECENTS.findIndex((r) => r.country_code === c.code && r.city === ci.name);
      if (i >= 0) RECENTS.splice(i, 1);
      RECENTS.unshift({ country_code: c.code, city: ci.name });
      RECENTS.length = Math.min(RECENTS.length, 5);
      V.server = `${cityCode(ci.name)}-${['a', 'b', 'c'][hash(ci.name) % 3]}${String((hash(ci.name + now()) % 40) + 1).padStart(2, '0')}`;
      if (S.vpn) await reconnect();
      else await sleep(250);
      return vpnTopic();
    },
  ],
  [
    'POST',
    /^\/vpn\/protocol$/,
    async (b) => {
      const p = String(b.protocol ?? '');
      if (!['wireguard', 'ikev2', 'openvpn_udp', 'openvpn_tcp'].includes(p)) fail(400, 'Unknown protocol');
      V.protocol = p as VpnProto;
      if (S.vpn) await reconnect();
      else await sleep(250);
      return vpnTopic();
    },
  ],
  [
    'POST',
    /^\/vpn\/kill-switch$/,
    async (b) => {
      await sleep(400);
      V.kill = !!b.enabled;
      publish('vpn', vpnTopic());
      return vpnTopic();
    },
  ],
  [
    'PUT',
    /^\/vpn\/favorites$/,
    async (b) => {
      await sleep(150);
      const loc = { country_code: String(b.country_code), city: String(b.city) };
      const i = FAVS.findIndex((f) => f.country_code === loc.country_code && f.city === loc.city);
      if (b.favorite && i < 0) FAVS.push(loc);
      if (!b.favorite && i >= 0) FAVS.splice(i, 1);
      return { favorites: [...FAVS] };
    },
  ],
  ['GET', /^\/vpn\/public-ip$/, async () => (await sleep(reconnecting ? 1200 : 450), publicIp())],
  ['POST', /^\/vpn\/leak-test$/, async () => (await sleep(1800), leakTest())],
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
  [
    'POST',
    /^\/vpn\/tailscale\/ping$/,
    async (b): Promise<TsPing> => {
      const p = T.peers.find((x) => x.id === b.id || x.name === b.id) ?? fail(404, 'Unknown device');
      if (!T.running) fail(409, 'Turn Tailscale on first');
      if (!p.online) return (await sleep(1500), { id: p.id, ip: p.ip, latency_ms: null, path: 'timeout', relay: null, endpoint: null });
      await sleep(250 + p.lat * 4);
      const jitter = (Math.random() - 0.4) * Math.max(1, p.lat * 0.12);
      return { id: p.id, ip: p.ip, latency_ms: Math.max(1, Math.round(p.lat + jitter)), path: p.relay ? 'derp' : 'direct', relay: p.relay, endpoint: p.relay ? null : (p.addrs[0] ?? null) };
    },
  ],
];

// ============================================================================================= AI

export const ext: MockExt = {
  routes: vpnRoutes,
  topics: { vpn: vpnTopic },
  ask: {
    'vpn.protect': (b) => {
      const d = b.data as { ok?: boolean; failed?: string[]; connected?: boolean } | null;
      if (d?.ok) return 'You’re **protected** — every check passed and sites only see the IPVanish address.';
      return `**Not protected:** ${d?.failed?.length ? d.failed.join(', ') : 'your real address'} ${d?.failed && d.failed.length > 1 ? 'are' : 'is'} visible. Connecting IPVanish fixes all of it.`;
    },
    vpn: (b) => {
      const q = String(b.question ?? '').toLowerCase();
      const d = b.data as { connected?: boolean; location?: string | null; protocol?: string | null; tailscale?: { exit_node?: string | null } | null } | null;
      if (/tailscale|exit/.test(q))
        return `**Tailscale** is a private network between your own devices — it doesn’t hide your traffic from websites by itself.\n\n- **homelab** is a **direct** connection (3 ms) and **macbook-air** is relayed through San Francisco, so it’s slower.\n- ${d?.tailscale?.exit_node ? `All internet traffic is going out through **${d.tailscale.exit_node}**, so sites see that device’s IP.` : 'No **exit node** is set, so normal internet traffic goes out your own connection (or IPVanish when it’s on).'}\n- Using an exit node **and** IPVanish together usually breaks one of them — pick one.`;
      if (/fast|server|location|speed/.test(q))
        return `For speed, pick a server **close to the PC**: **San Jose** or **Los Angeles** answer in under 15 ms. ${d?.location ? `You’re on **${d.location}** now, which adds ~150 ms because traffic crosses the Atlantic.` : ''}\n\nUse a far-away country only when you need to *appear* there (streaming, region-locked sites).`;
      if (d && d.connected === false)
        return 'You’re **not connected** to a VPN right now, so websites and your ISP can see your real IP address.\n\nThat’s fine at home. On public Wi-Fi (cafés, airports, hotels), turn **IPVanish** on first.';
      return `You’re connected to **IPVanish in ${d?.location ?? 'Zürich'}** over **${d?.protocol ?? 'WireGuard'}**, the fastest protocol IPVanish offers. Sites see a ${d?.location?.split(',').pop()?.trim() ?? 'Swiss'} address.\n\nIf a streaming site blocks you, switch to a US city from **Location**.`;
    },
  },
};
