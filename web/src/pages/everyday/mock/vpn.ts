// Mock data for the VPN page (merged by lib/mock/ext/everyday.ts).
// Real endpoints: /vpn, /vpn/connect|disconnect|open|refresh, /vpn/tailscale(/up|/down|/exit-node).
// Gap endpoints (see the page's report): /vpn/servers, /vpn/location, /vpn/protocol, /vpn/kill-switch,
// /vpn/dns-protection, /vpn/public-ip, /vpn/leak-test, /vpn/ping, /vpn/history, /vpn/tailscale/ping,
// /vpn/tailscale/login, /vpn/tailscale/taildrop, /vpn/split-tunnel (GET/PUT) + /vpn/split-tunnel/candidates, plus
// `city`/`kill_switch`/`dns_protection`/`traffic` on the
// topic and `key_expiry_ms`/`addrs`/`serve`/`via_tailscale` on the Tailscale status; lockout protection:
// `revert_after_s` on /vpn/tailscale/down|exit-node, /vpn/kill-switch, /vpn/connect → `{revert_token, revert_at_ms}`,
// POST /vpn/revert/{token}/keep|undo, GET /vpn/revert.
// `?via=lan` (or `#/vpn?via=lan`) pretends the phone is on the PC's Wi-Fi, so nothing needs the safety net.
import { publish, sleep, fail, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, hash } from './util';
import type { CyberGhostConfig, VpnSettings } from '$lib/types/extras';
import type { GuardKind, LeakCheck, LeakTest, PendingRevert, PublicIpInfo, RevertTicket, SplitApp, SplitCandidate, SplitTunnel, TailscaleStatus, TaildropResult, TsLogin, TsPing, Vpn, VpnCountry, VpnDay, VpnEvent, VpnHistory, VpnLoc, VpnPingReply, VpnProto, VpnServers } from '../vpn';
import { splitKind } from '../vpn';

const DAY = 24 * HOUR;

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
  dns: false,
  since: now() - 2 * HOUR - 14 * MIN,
  ras: { Work: false, CyberGhost: false } as Record<string, boolean>,
  preferred: 'CyberGhost' as string | null,
  autoConnectOnBoot: false,
  intervalS: 5,
  idleIntervalS: 30,
};
const CG: CyberGhostConfig = {
  ready: true,
  setup: null,
  openvpn_found: true,
  openvpn_detected_path: 'C:\\Program Files\\CyberGhost 8\\Applications\\VPN\\Data\\OpenVPN\\x64\\openvpn.exe',
  data_dir: 'C:\\Users\\tobin\\AppData\\Local\\AlwaysOn\\vpn\\cyberghost',
  has_ovpn: true,
  ovpn_content: 'client\ndev tun\nproto udp\nremote us-chi.cg-dialup.net 443\nauth-user-pass credentials.txt\n',
  ovpn_summary: { remote: 'us-chi.cg-dialup.net', port: '443', proto: 'udp', missing_files: [] },
  has_credentials: true,
  has_password: true,
  username: 'cg-mock-user',
  extra_files: ['ca.crt', 'client.crt', 'client.key'],
  settings: { openvpn_path: null, block_ipv6: true, redirect_gateway: true, disable_dco: true },
};
export function connectMockCyberGhost() {
  V.ras.CyberGhost = true;
  publish('vpn', vpnTopic());
}
const countryName = (cc: string) => CATALOG.find((c) => c[0] === cc)?.[1] ?? cc;

function vpnTopic(): Vpn {
  const on = S.vpn;
  const ras = Object.entries(V.ras).find(([, c]) => c)?.[0] ?? null;
  const secs = (now() - V.since) / 1000;
  return {
    connected: on || !!ras,
    name: on ? 'IPVanish' : ras,
    preferred: V.preferred,
    ipvanish: {
      installed: true,
      connected: on,
      protocol: V.protocol,
      country: countryName(V.cc),
      country_code: V.cc,
      city: V.city,
      server: on ? `${V.server}.ipvanish.com` : undefined,
      flag_png_base64: on && V.cc === 'CH' ? FLAG_CH : null,
      requires_windows_dialog: false,
      can_reconnect: true,
      can_disconnect: true,
      kill_switch: V.kill,
      dns_protection: V.dns,
    },
    cyberghost: {
      ready: CG.ready,
      setup: CG.setup,
      state: V.ras.CyberGhost ? 'Connected' : 'Disconnected',
      connected: V.ras.CyberGhost,
      remote: CG.ovpn_summary.remote,
      proto: CG.ovpn_summary.proto,
      openvpn_found: CG.openvpn_found,
      has_ovpn: CG.has_ovpn,
      has_credentials: CG.has_credentials,
    },
    profiles: [
      { name: 'IPVanish', server: `${V.server}.ipvanish.com`, tunnel: V.protocol === 'ikev2' ? 'IKEv2' : 'Automatic', status: on ? 'Connected' : 'Disconnected', remember_credential: true },
      { name: 'CyberGhost', server: null, tunnel: 'OpenVPN', status: V.ras.CyberGhost ? 'Connected' : 'Disconnected' },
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
  if (V.ras.CyberGhost) return { ip: '198.51.100.25', city: 'Los Angeles', region: 'California', country: 'United States', country_code: 'US', isp: 'CyberGhost', vpn: true, fetched_ms: now() };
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
  const hidden = on || exit || V.ras.CyberGhost;
  const checks: LeakCheck[] = [
    hidden
      ? { id: 'ip', label: 'IP Address', level: 'pass', value: pub.ip, detail: `Sites see ${pub.city}, ${pub.isp} — not your home connection.` }
      : { id: 'ip', label: 'IP Address', level: 'fail', value: pub.ip, detail: `Your home address (${pub.isp}, ${pub.city}) is visible to every site.` },
    on && V.dns
      ? { id: 'dns', label: 'DNS', level: 'pass', value: 'IPVanish', detail: 'Lookups go to 198.18.0.1 inside the tunnel.' }
      : on
        ? { id: 'dns', label: 'DNS', level: 'fail', value: 'Comcast', detail: 'Windows still asks 75.75.75.75 outside the tunnel, so Comcast sees every site you visit.' }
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
  /** first load in a session shows the signed-out state when `?ts=login` is in the URL */
  loggedIn: !(typeof location !== 'undefined' && /[?&]ts=login\b/.test(location.search)),
  exit: null as string | null,
  selfKey: (now() + 5 * DAY + 3 * HOUR) as number | null,
  peers: [
    { id: 'n1', name: 'tobins-iphone', os: 'iOS', ip: '100.88.12.4', online: true, last_seen_ms: 0, relay: null, exit_node_option: false, rx: 182e6, tx: 41e6, lat: 38, addrs: ['172.58.21.9:41641'], key: now() + 142 * DAY },
    { id: 'n2', name: 'macbook-air', os: 'macOS', ip: '100.101.7.33', online: true, last_seen_ms: 0, relay: 'sfo', exit_node_option: false, rx: 2.1e9, tx: 640e6, lat: 86, addrs: [], key: now() + 9 * DAY },
    { id: 'n3', name: 'homelab', os: 'linux', ip: '100.64.20.2', online: true, last_seen_ms: 0, relay: null, exit_node_option: true, rx: 9.4e9, tx: 3.3e9, lat: 3, addrs: ['192.168.1.10:41641'], key: null as number | null },
    { id: 'n7', name: 'studio-pc', os: 'windows', ip: '100.94.61.15', online: false, last_seen_ms: now() - 9 * HOUR - 12 * MIN, relay: null, exit_node_option: true, rx: 0, tx: 0, lat: 2, addrs: ['192.168.1.20:41641'], key: now() + 61 * DAY },
    { id: 'n4', name: 'pixel-8', os: 'android', ip: '100.92.44.18', online: false, last_seen_ms: now() - 3 * HOUR - 20 * MIN, relay: null, exit_node_option: false, rx: 0, tx: 0, lat: 40, addrs: [], key: now() + 98 * DAY },
    { id: 'n5', name: 'nyc-vps', os: 'linux', ip: '100.70.3.91', online: true, last_seen_ms: 0, relay: 'nyc', exit_node_option: true, rx: 520e6, tx: 98e6, lat: 74, addrs: ['45.77.112.9:41641'], key: null as number | null },
    { id: 'n6', name: 'moms-ipad', os: 'iOS', ip: '100.79.150.6', online: false, last_seen_ms: now() - 4 * DAY, relay: null, exit_node_option: false, rx: 0, tx: 0, lat: 60, addrs: [], key: now() - 2 * DAY },
  ],
};
function tailscale(): TailscaleStatus {
  if (!T.loggedIn)
    return { installed: true, backend_state: 'NeedsLogin', tailnet: '', user: '', magic_dns: false, self: { name: 'zephyrus', os: 'windows', ip: '', dns: '' }, exit_node_id: null, peers: [], serve: null };
  return {
    installed: true,
    backend_state: T.running ? 'Running' : 'Stopped',
    tailnet: 'tobin.github',
    user: 'tobin@github',
    magic_dns: true,
    self: { name: 'zephyrus', os: 'windows', ip: '100.101.4.12', dns: 'zephyrus.tail4c2e.ts.net', key_expiry_ms: T.selfKey },
    exit_node_id: T.exit,
    serve: T.running ? [{ url: 'https://zephyrus.tail4c2e.ts.net', target: 'http://127.0.0.1:8787', funnel: false }] : [],
    peers: T.peers.map(({ rx, tx, lat: _lat, key, ...p }) => ({
      ...p,
      key_expiry_ms: key,
      created_ms: now() - 200 * DAY,
      tags: p.id === 'n3' || p.id === 'n5' ? ['tag:server'] : [],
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

// ============================================================================================= lockout safety net

/** the demo phone reaches the PC over its tailnet name unless `via=lan|local` is in the URL */
const viaTailscale = () => typeof location === 'undefined' || !/[?&](via)=(lan|local)\b/.test(location.search + location.hash);

interface Ticket {
  kind: GuardKind;
  label: string;
  at: number;
  timer: ReturnType<typeof setTimeout>;
  undo: () => void;
}
const TICKETS = new Map<string, Ticket>();
/** schedule the inverse of a change the agent just made; the PC runs `undo` unless the phone keeps it in time */
function armRevert(b: Record<string, unknown>, kind: GuardKind, label: string, undo: () => void): Partial<RevertTicket> {
  const s = Number(b.revert_after_s);
  if (!Number.isFinite(s) || s <= 0) return {};
  const token = `rv_${(hash(`${kind}:${now()}:${Math.random()}`) >>> 0).toString(36)}`;
  const at = now() + Math.min(600, s) * 1000;
  const timer = setTimeout(() => {
    TICKETS.delete(token);
    undo();
  }, at - now());
  TICKETS.set(token, { kind, label, at, timer, undo });
  return { revert_token: token, revert_at_ms: at };
}

// ============================================================================================= split tunnelling

/** a rounded app tile as an SVG data URL (stands in for the exe icon the agent would extract) */
const tile = (bg: string, fg: string, mark: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="${bg}"/>${mark.startsWith('<') ? mark : `<text x="24" y="31" font-family="-apple-system,Segoe UI,Inter,sans-serif" font-size="${mark.length > 2 ? 15 : 19}" font-weight="800" text-anchor="middle" fill="${fg}">${mark}</text>`}</svg>`)}`;
const ICON = {
  xmrig: tile('#f26822', '#fff', '<path d="M14 34 30 18m-4-4 8 8m-6-10c4-1 8 0 10 2s3 6 2 10" stroke="#fff" stroke-width="3.4" fill="none" stroke-linecap="round"/>'),
  steam: tile('#1b2838', '#fff', '<circle cx="29" cy="19" r="6" stroke="#fff" stroke-width="3" fill="none"/><circle cx="18" cy="31" r="4.5" fill="#fff"/><path d="M10 27l8 4 8-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>'),
  cs2: tile('#de9b35', '#1d1d1d', 'CS2'),
  rl: tile('#0a62c9', '#fff', 'RL'),
  chrome: tile('#ffffff', '#fff', '<circle cx="24" cy="24" r="15" fill="#db4437"/><path d="M24 24 11 31.5A15 15 0 0 0 24 39l7.5-13z" fill="#0f9d58"/><path d="M24 24h15a15 15 0 0 0-2-7.5L31.5 26z" fill="#f4b400"/><circle cx="24" cy="24" r="6.5" fill="#fff"/><circle cx="24" cy="24" r="5" fill="#4285f4"/>'),
  firefox: tile('#20123a', '#fff', '<circle cx="24" cy="24" r="14" fill="#ff7139"/><circle cx="25" cy="25" r="8" fill="#592acb"/>'),
  discord: tile('#5865f2', '#fff', '<rect x="12" y="15" width="24" height="18" rx="8" fill="#fff"/><circle cx="19.5" cy="24" r="2.3" fill="#5865f2"/><circle cx="28.5" cy="24" r="2.3" fill="#5865f2"/>'),
  spotify: tile('#121212', '#fff', '<circle cx="24" cy="24" r="14" fill="#1ed760"/><path d="M16 20c5-1.5 11-1 15.5 1.6M17 25c4-1.1 8.7-.7 12.3 1.4M18 29.6c3.2-.8 6.6-.5 9.4 1" stroke="#121212" stroke-width="2.4" fill="none" stroke-linecap="round"/>'),
  qbit: tile('#3d7ac4', '#fff', 'qB'),
  obs: tile('#302e31', '#fff', '<circle cx="24" cy="24" r="14" stroke="#fff" stroke-width="3" fill="none"/><circle cx="24" cy="17" r="4" fill="#fff"/><circle cx="18" cy="28" r="4" fill="#fff"/><circle cx="30" cy="28" r="4" fill="#fff"/>'),
  edge: tile('#0c59a4', '#fff', '<path d="M12 27c0-9 6-15 13-15 7 0 11 5 11 10H20c0 6 6 9 14 6-2 5-7 8-12 8-6 0-10-4-10-9z" fill="#3bd1e3"/>'),
};
const SPLIT_PATHS: Record<string, [name: string, path: string, icon: string]> = {
  cs2: ['Counter-Strike 2', 'D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\bin\\win64\\cs2.exe', ICON.cs2],
  steam: ['Steam', 'C:\\Program Files (x86)\\Steam\\steam.exe', ICON.steam],
  rl: ['Rocket League', 'C:\\Program Files\\Epic Games\\rocketleague\\Binaries\\Win64\\RocketLeague.exe', ICON.rl],
  xmrig: ['XMRig', 'C:\\Users\\tobin\\AppData\\Local\\AlwaysOn\\miners\\xmrig-6.21\\xmrig.exe', ICON.xmrig],
  chrome: ['Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ICON.chrome],
  firefox: ['Firefox', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe', ICON.firefox],
  edge: ['Microsoft Edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ICON.edge],
  discord: ['Discord', 'C:\\Users\\tobin\\AppData\\Local\\Discord\\app-1.0.9163\\Discord.exe', ICON.discord],
  spotify: ['Spotify', 'C:\\Users\\tobin\\AppData\\Roaming\\Spotify\\Spotify.exe', ICON.spotify],
  qbit: ['qBittorrent', 'C:\\Program Files\\qBittorrent\\qbittorrent.exe', ICON.qbit],
  obs: ['OBS Studio', 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe', ICON.obs],
};
const splitApp = (k: keyof typeof SPLIT_PATHS, enabled: boolean): SplitApp => {
  const [name, path, icon] = SPLIT_PATHS[k];
  return { id: path.toLowerCase(), name, path, icon, kind: splitKind(name, path), enabled };
};
const SPLIT: SplitTunnel = {
  mode: 'exclude',
  apps: [splitApp('cs2', true), splitApp('steam', true), splitApp('rl', false), splitApp('xmrig', false), splitApp('chrome', false)],
  updated_ms: now() - 4 * DAY,
};
/** what the add-app picker offers: running apps first, then installed games */
function splitCandidates(): { apps: SplitCandidate[] } {
  const running = new Set(['xmrig', 'steam', 'chrome', 'discord', 'spotify', 'obs', 'edge']);
  return {
    apps: (Object.keys(SPLIT_PATHS) as (keyof typeof SPLIT_PATHS)[]).map((k) => {
      const [name, path, icon] = SPLIT_PATHS[k];
      return { id: path.toLowerCase(), name, path, icon, kind: splitKind(name, path), running: running.has(k) };
    }),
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
      const on = m[1] === 'connect';
      await sleep(on ? 1100 : 600);
      const was = name === 'IPVanish' ? S.vpn : !!V.ras[name];
      if (name === 'IPVanish') {
        S.vpn = on;
        if (S.vpn) V.since = now();
      } else V.ras[name] = on;
      publish('vpn', vpnTopic());
      const ticket =
        on && !was
          ? armRevert(b, 'connect', `${name} connected`, () => {
              if (name === 'IPVanish') S.vpn = false;
              else V.ras[name] = false;
              publish('vpn', vpnTopic());
            })
          : {};
      return { ok: true, message: `${name} ${on ? 'connected' : 'disconnected'}`, ...ticket };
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
      const was = V.kill;
      V.kill = !!b.enabled;
      publish('vpn', vpnTopic());
      const ticket =
        V.kill && !was
          ? armRevert(b, 'kill', 'Kill switch on', () => {
              V.kill = was;
              publish('vpn', vpnTopic());
            })
          : {};
      return { ...vpnTopic(), ...ticket };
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
  [
    'POST',
    /^\/vpn\/dns-protection$/,
    async (b) => {
      await sleep(450);
      V.dns = !!b.enabled;
      publish('vpn', vpnTopic());
      return vpnTopic();
    },
  ],
  [
    'POST',
    /^\/vpn\/ping$/,
    async (b): Promise<VpnPingReply> => {
      const want = (Array.isArray(b.servers) ? b.servers : []) as VpnLoc[];
      const all = servers();
      await sleep(900 + want.length * 120);
      const results = want.map(({ country_code, city }) => {
        const ci = all.countries.find((c) => c.code === country_code)?.cities.find((c) => c.name === city);
        if (!ci) return { country_code, city, ping_ms: null, loss_pct: 100, load: 0 };
        // pinging through a far tunnel adds the detour; measured from the PC either way
        const real = Math.max(4, Math.round(ci.ping_ms * 0.9 + ci.load * 0.08 + (Math.random() - 0.5) * 4));
        return { country_code, city, ping_ms: real, loss_pct: ci.load > 80 ? 4 : 0, load: ci.load };
      });
      return { results, measured_ms: now() };
    },
  ],
  ['GET', /^\/vpn\/history$/, async () => (await sleep(500), history())],
  ['GET', /^\/vpn\/split-tunnel$/, async () => (await sleep(300), structuredClone(SPLIT))],
  ['GET', /^\/vpn\/split-tunnel\/candidates$/, async () => (await sleep(450), splitCandidates())],
  [
    'PUT',
    /^\/vpn\/split-tunnel$/,
    async (b) => {
      const mode = b.mode === 'include' ? 'include' : b.mode === 'exclude' ? 'exclude' : fail(400, 'mode must be include or exclude');
      const apps = (Array.isArray(b.apps) ? b.apps : fail(400, 'apps must be a list')) as SplitApp[];
      for (const a of apps) if (!a?.path || !/\.exe$/i.test(a.path)) fail(400, `${a?.name ?? 'That app'} isn’t a program IPVanish can route`);
      SPLIT.mode = mode;
      SPLIT.apps = apps.map((a) => ({ id: a.id || a.path.toLowerCase(), name: a.name, path: a.path, icon: a.icon ?? null, kind: a.kind ?? splitKind(a.name, a.path), enabled: a.enabled !== false }));
      SPLIT.updated_ms = now();
      // IPVanish re-reads split tunnelling on reconnect
      if (S.vpn) await reconnect();
      else await sleep(300);
      return structuredClone(SPLIT);
    },
  ],
  ['GET', /^\/vpn\/public-ip$/, async () => (await sleep(reconnecting ? 1200 : 450), publicIp())],
  ['POST', /^\/vpn\/leak-test$/, async () => (await sleep(1800), leakTest())],
  ['GET', /^\/vpn\/tailscale$/, () => ({ ...tailscale(), via_tailscale: viaTailscale() })],
  [
    'GET',
    /^\/vpn\/revert$/,
    () => ({ pending: [...TICKETS].map(([token, t]): PendingRevert => ({ token, kind: t.kind, label: t.label, revert_at_ms: t.at })) }),
  ],
  [
    'POST',
    /^\/vpn\/revert\/([^/]+)\/(keep|undo)$/,
    async (_b, m) => {
      const token = decodeURIComponent(m[1]);
      const t = TICKETS.get(token) ?? fail(404, 'That change was already undone');
      clearTimeout(t.timer);
      TICKETS.delete(token);
      if (m[2] === 'undo') {
        await sleep(700);
        t.undo();
      } else await sleep(250);
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/vpn\/tailscale\/login$/,
    async (): Promise<TsLogin> => {
      await sleep(700);
      if (T.loggedIn) return { auth_url: null, done: true };
      // pretend the user approves on the opened page a few seconds later
      setTimeout(() => (T.loggedIn = true), 6000);
      return { auth_url: `https://login.tailscale.com/a/${(hash(String(now())) % 0xffffff).toString(16)}c4e1` };
    },
  ],
  [
    'POST',
    /^\/vpn\/tailscale\/(up|down)$/,
    async (b, m) => {
      await sleep(m[1] === 'up' ? 1400 : 600);
      if (!T.loggedIn && m[1] === 'up') fail(409, 'Sign in to Tailscale on the PC first');
      const was = { running: T.running, exit: T.exit };
      T.running = m[1] === 'up';
      if (!T.running) T.exit = null;
      const ticket =
        was.running && !T.running
          ? armRevert(b, 'ts-off', 'Tailscale off', () => {
              T.running = true;
              T.exit = was.exit;
            })
          : {};
      return { ...tailscale(), via_tailscale: viaTailscale(), ...ticket };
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
      const was = T.exit;
      T.exit = id;
      const name = T.peers.find((p) => p.id === id)?.name;
      const ticket = id && id !== was ? armRevert(b, 'exit', `Exit node ${name}`, () => (T.exit = was)) : {};
      return { ...tailscale(), via_tailscale: viaTailscale(), ...ticket };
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
  [
    'GET',
    /^\/vpn\/settings$/,
    (): VpnSettings => ({
      preferred_vpn: V.preferred,
      auto_connect_on_boot: V.autoConnectOnBoot,
      interval_s: V.intervalS,
      idle_interval_s: V.idleIntervalS,
    }),
  ],
  [
    'PUT',
    /^\/vpn\/settings$/,
    (b): VpnSettings => {
      if ('preferred_vpn' in b) V.preferred = (b.preferred_vpn as string | null) ?? null;
      if (typeof b.auto_connect_on_boot === 'boolean') V.autoConnectOnBoot = b.auto_connect_on_boot;
      publish('vpn', vpnTopic());
      return {
        preferred_vpn: V.preferred,
        auto_connect_on_boot: V.autoConnectOnBoot,
        interval_s: V.intervalS,
        idle_interval_s: V.idleIntervalS,
      };
    },
  ],
  ['GET', /^\/vpn\/cyberghost\/config$/, () => CG],
  [
    'PUT',
    /^\/vpn\/cyberghost\/config$/,
    async (b) => {
      await sleep(200);
      if (typeof b.username === 'string') CG.username = b.username;
      if (typeof b.password === 'string' && b.password) CG.has_password = true;
      CG.has_credentials = !!CG.username && CG.has_password;
      if (typeof b.ovpn_content === 'string') {
        CG.ovpn_content = b.ovpn_content;
        CG.has_ovpn = b.ovpn_content.trim().length > 0;
      }
      if (b.settings && typeof b.settings === 'object') Object.assign(CG.settings, b.settings);
      if (Array.isArray(b.extra_files)) {
        for (const f of b.extra_files as { name?: string }[]) if (f?.name && !CG.extra_files.includes(f.name)) CG.extra_files.push(f.name);
      }
      CG.ready = CG.openvpn_found && CG.has_ovpn && CG.has_credentials;
      publish('vpn', vpnTopic());
      return CG;
    },
  ],
  [
    'POST',
    /^\/vpn\/cyberghost\/test$/,
    async () => {
      await sleep(600);
      V.ras.CyberGhost = true;
      publish('vpn', vpnTopic());
      return { ok: true, message: 'CyberGhost connected and WSL route verified' };
    },
  ],
];

const taildropRaw: MockRaw[] = [
  [
    'POST',
    /^\/vpn\/tailscale\/taildrop$/,
    async (_b, init, _m, q) => {
      const id = q.get('peer') ?? '';
      const p = T.peers.find((x) => x.id === id || x.name === id);
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (!p) return json(404, { error: 'Unknown device', code: 'not_found' });
      if (!T.running || !p.online) return json(409, { error: `${p.name} is offline — Taildrop needs both devices online`, code: 'conflict' });
      const files: TaildropResult['files'] = [];
      if (init.body instanceof FormData) for (const v of init.body.values()) if (v instanceof File) files.push({ name: v.name, size: v.size });
      await sleep(800 + Math.min(4000, files.reduce((a, f) => a + f.size, 0) / 4e5));
      return json(200, { ok: true, peer: p.name, files } satisfies TaildropResult);
    },
  ],
];

// ============================================================================================= history

function history(): VpnHistory {
  const t = now();
  const mid = new Date(t);
  mid.setHours(0, 0, 0, 0);
  const days: VpnDay[] = [];
  for (let i = 6; i >= 0; i--) {
    const h = hash(`vpnday:${i}`);
    const connected_s = i === 0 ? Math.round((t - mid.getTime()) / 1000 * 0.7) : 3600 * (2 + (h % 14));
    days.push({ day: mid.getTime() - i * DAY, bytes: Math.round(connected_s * (60e3 + (h % 9) * 30e3)), connected_s, drops: [0, 2, 0, 1, 0, 0, 1][6 - i] });
  }
  const loc = `${V.city}, ${countryName(V.cc)}`;
  const events: VpnEvent[] = [
    ...(S.vpn ? [{ ts: V.since, kind: 'reconnect' as const, name: 'IPVanish', location: loc, duration_s: null, bytes: null, by: 'rule' }] : []),
    { ts: t - 2 * HOUR - 21 * MIN, kind: 'drop', name: 'IPVanish', location: loc, duration_s: 5 * 3600 + 12 * 60, bytes: 3.1e9, by: null },
    { ts: t - 9 * HOUR, kind: 'connect', name: 'IPVanish', location: loc, duration_s: null, bytes: null, by: 'phone' },
    { ts: t - 11 * HOUR - 40 * MIN, kind: 'disconnect', name: 'IPVanish', location: 'Los Angeles, United States', duration_s: 2 * 3600 + 5 * 60, bytes: 1.4e9, by: 'rule' },
    { ts: t - 13 * HOUR - 45 * MIN, kind: 'connect', name: 'IPVanish', location: 'Los Angeles, United States', duration_s: null, bytes: null, by: 'rule' },
    { ts: t - DAY - 3 * HOUR, kind: 'drop', name: 'IPVanish', location: 'Amsterdam, Netherlands', duration_s: 47 * 60, bytes: 380e6, by: null },
    { ts: t - DAY - 4 * HOUR, kind: 'connect', name: 'Work', location: null, duration_s: null, bytes: null, by: 'pc' },
  ];
  return { events: events.slice(0, S.vpn ? 7 : 6), days };
}

export const ext: MockExt = {
  routes: vpnRoutes,
  raw: taildropRaw,
  topics: { vpn: vpnTopic },
  ask: {
    'vpn.protect': (b) => {
      const d = b.data as { ok?: boolean; failed?: { id: string; label: string; detail?: string }[] | string[]; connected?: boolean; torrent?: boolean; fix?: string | null } | null;
      const failed = (d?.failed ?? []).map((f) => (typeof f === 'string' ? { id: f.toLowerCase(), label: f } : f));
      const ids = new Set(failed.map((f) => f.id));
      if (d?.ok || !failed.length)
        return 'You’re **protected** — sites only see the IPVanish address.\n\nOne thing tests can’t see: **qBittorrent** can still slip out if the tunnel drops mid-download. In qBittorrent › Advanced › *Network interface*, pick **IPVanish** so it stops instead of leaking.';
      const lines: string[] = [];
      if (ids.has('ip')) lines.push(`- **IP address** — every site and torrent peer sees your Comcast address in San Jose. ${d?.fix ? `**${d.fix}** hides it.` : ''}`);
      if (ids.has('dns')) lines.push(d?.connected ? '- **DNS leak** — the tunnel is up, but Windows still asks Comcast to look up names, so your ISP sees every site. Turn on **DNS leak protection** in IPVanish.' : '- **DNS** — lookups go to Comcast; connecting fixes this too.');
      if (ids.has('webrtc')) lines.push('- **WebRTC** — browser calls and torrent clients use STUN, which reveals your home IP even behind some VPNs. With qBittorrent, bind it to the IPVanish adapter.');
      if (ids.has('ipv6')) lines.push('- **IPv6** — your IPv6 prefix is unique to your home; IPVanish blocks it once connected.');
      if (ids.has('killswitch')) lines.push('- **Kill switch** — if the tunnel drops, traffic falls back to Comcast without warning.');
      return `**Not protected** — ${failed.length} ${failed.length === 1 ? 'problem' : 'problems'}:\n\n${lines.join('\n')}`;
    },
    'vpn.fastest': (b) => {
      const d = b.data as { current?: string | null; results?: { place: string; ping_ms: number | null; load: number }[] } | null;
      const r = (d?.results ?? []).filter((x) => x.ping_ms != null).sort((a, z) => a.ping_ms! + a.load * 0.3 - (z.ping_ms! + z.load * 0.3));
      if (!r.length) return 'None of the servers answered — the PC may be offline.';
      const [best, next] = r;
      const cur = d?.current ? r.find((x) => x.place === d.current) : null;
      const gain = cur && cur !== best ? ` That’s **${cur.ping_ms! - best.ping_ms!} ms** faster than ${cur.place} right now.` : cur === best ? ' You’re already on it.' : '';
      return `**${best.place}** is your fastest server: **${best.ping_ms} ms** at ${best.load}% load.${gain}${next ? `\n\n${next.place} (${next.ping_ms} ms) is a close second if ${best.place} gets busy.` : ''}`;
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
