// VPN page helpers: shapes for the endpoints the page uses beyond docs/API.md (marked "gap"), labels, flags.
import type { IconName } from '$lib/ui/icons';
import type { IpVanishStatus, TailscalePeer, TailscaleStatus, VpnTopic, AutomationInput } from '$lib/types/extras';

export type { TailscaleStatus };

/** `TailscalePeer` + `addrs` (gap: last known `ip:port` endpoints from `tailscale status --json`, used to find a LAN MAC for Wake-on-LAN). */
export type TsPeer = TailscalePeer & { addrs?: string[] };

/** IPVanish protocols; the agent reports plain `openvpn` today (gap: UDP/TCP split). */
export type VpnProto = 'wireguard' | 'ikev2' | 'openvpn' | 'openvpn_udp' | 'openvpn_tcp';

/** `VpnTopic` + fields the page uses when the agent sends them (gap: city, kill_switch, traffic, openvpn_udp/tcp). */
export type Vpn = Omit<VpnTopic, 'ipvanish'> & {
  since_ms?: number | null;
  ipvanish: Omit<IpVanishStatus, 'protocol'> & { protocol?: VpnProto | null; city?: string | null; kill_switch?: boolean | null };
  /** bytes through the tunnel since `since_ms` (gap) */
  traffic?: { rx_bytes: number; tx_bytes: number } | null;
};

/** gap: `GET /vpn/public-ip?refresh=1` — the network topic's `public` (ip/country/colo) plus geo/ISP */
export interface PublicIpInfo {
  ip: string;
  city: string | null;
  region: string | null;
  country: string | null;
  country_code: string | null;
  isp: string | null;
  /** true when the address belongs to a VPN/hosting range */
  vpn: boolean;
  fetched_ms: number;
}

/** gap: `GET /vpn/servers` */
export interface VpnCity {
  name: string;
  servers: number;
  /** 0-100 */
  load: number;
  ping_ms: number;
}
export interface VpnCountry {
  code: string;
  name: string;
  cities: VpnCity[];
}
export interface VpnLoc {
  country_code: string;
  city: string;
}
export interface VpnServers {
  countries: VpnCountry[];
  fastest: { country_code: string; city: string; ping_ms: number; load: number } | null;
  /** from the IPVanish app's settings, so they match the PC (gap; `PUT /vpn/favorites {country_code, city, favorite}`) */
  favorites: VpnLoc[];
  recents: VpnLoc[];
  updated_ms: number;
}

/** gap: `POST /vpn/leak-test` */
export type LeakLevel = 'pass' | 'warn' | 'fail';
export interface LeakCheck {
  id: 'ip' | 'dns' | 'webrtc' | 'ipv6' | 'killswitch' | (string & {});
  label: string;
  level: LeakLevel;
  /** short value shown on the right (an IP, "Blocked"…) */
  value: string;
  detail: string;
}
export interface LeakTest {
  ok: boolean;
  ran_ms: number;
  duration_ms: number;
  public: PublicIpInfo;
  checks: LeakCheck[];
}

/** gap: `POST /vpn/tailscale/ping {id}` (`tailscale ping`, which also reports the path) */
export interface TsPing {
  id: string;
  ip: string;
  latency_ms: number | null;
  path: 'direct' | 'derp' | 'timeout';
  relay: string | null;
  endpoint: string | null;
}

export const PROTOCOL: Record<string, string> = { wireguard: 'WireGuard', ikev2: 'IKEv2', openvpn: 'OpenVPN', openvpn_udp: 'OpenVPN UDP', openvpn_tcp: 'OpenVPN TCP' };

export const PROTOCOLS: { id: string; label: string; sub: string; badge?: string }[] = [
  { id: 'wireguard', label: 'WireGuard', sub: 'Fastest and most modern. Best for everyday use.', badge: 'Recommended' },
  { id: 'ikev2', label: 'IKEv2', sub: 'Reconnects quickly when the network changes. AlwaysOn can disconnect it remotely.' },
  { id: 'openvpn_udp', label: 'OpenVPN UDP', sub: 'Widely compatible, a little slower than WireGuard.' },
  { id: 'openvpn_tcp', label: 'OpenVPN TCP', sub: 'Gets through strict hotel and office firewalls. Slowest.' },
];

export function osIcon(os: string): IconName {
  const o = os.toLowerCase();
  if (o === 'ios' || o === 'android') return 'phone';
  if (o === 'macos' || o === 'windows') return 'laptop';
  return 'server';
}

export function osLabel(os: string) {
  const o = os.toLowerCase();
  return ({ ios: 'iOS', android: 'Android', macos: 'macOS', windows: 'Windows', linux: 'Linux' } as Record<string, string>)[o] ?? os;
}

/** "2h 14m" / "38m 05s" / "45s" for a live connected-for counter */
export function since(ms: number, now: number) {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

export const flagSrc = (b64: string | null | undefined) => (b64 ? `data:image/png;base64,${b64}` : null);

/** bytes/s → Mbps number for the throughput readout */
export const mbps = (bps: number) => (bps * 8) / 1e6;
export const fmtMbps = (v: number) => (v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(1) : v.toFixed(2));

export const loadTone = (load: number) => (load >= 80 ? 'bad' : load >= 60 ? 'warn' : 'good');

/** a private LAN address from a Tailscale endpoint list ("192.168.1.20:41641" → "192.168.1.20") */
export function lanAddr(addrs: string[] | undefined): string | null {
  for (const a of addrs ?? []) {
    const ip = a.replace(/^\[|\](:\d+)?$/g, '').replace(/:\d+$/, '');
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return ip;
  }
  return null;
}

// ------------------------------------------------------------------------------------ rules

/** Auto-connect rules are real automations, recognised by their `template` tag. */
export interface VpnRule {
  template: string;
  title: string;
  sub: string;
  icon: IconName;
  cap?: string;
  build: () => AutomationInput;
}

const connect = { action: 'vpn.connect', args: { name: 'IPVanish' } };

export const RULES: VpnRule[] = [
  {
    template: 'vpn.miner',
    title: 'Connect When the Miner Starts',
    sub: 'Pool traffic always leaves through IPVanish',
    icon: 'pickaxe',
    cap: 'miner',
    build: () => ({
      name: 'Connect VPN when mining starts',
      description: 'Turns IPVanish on as soon as the miner starts mining.',
      template: 'vpn.miner',
      enabled: true,
      trigger: { type: 'metric', path: 'miner.state', op: '==', value: 'mining', for_s: 0 },
      conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
      actions: [connect],
      cooldown_s: 300,
    }),
  },
  {
    template: 'vpn.torrent',
    title: 'Connect When qBittorrent Opens',
    sub: 'Before the first peer connects',
    icon: 'download',
    build: () => ({
      name: 'Connect VPN for qBittorrent',
      description: 'Turns IPVanish on when qbittorrent.exe starts.',
      template: 'vpn.torrent',
      enabled: true,
      trigger: { type: 'event', topic: 'process', contains: 'qbittorrent.exe' },
      conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
      actions: [connect],
      cooldown_s: 60,
    }),
  },
  {
    template: 'vpn.wifi',
    title: 'Always On Untrusted Wi-Fi',
    sub: 'Open networks with no password',
    icon: 'wifi',
    build: () => ({
      name: 'Connect VPN on open Wi-Fi',
      description: 'Turns IPVanish on when the PC joins a Wi-Fi network without a password.',
      template: 'vpn.wifi',
      enabled: true,
      trigger: { type: 'metric', path: 'network.wifi.auth', op: '==', value: 'Open', for_s: 0 },
      conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
      actions: [connect],
      cooldown_s: 120,
      notify: true,
    }),
  },
  {
    template: 'vpn.reconnect',
    title: 'Reconnect If It Drops',
    sub: 'After 30 s, then notifies your phone',
    icon: 'refresh',
    build: () => ({
      name: 'Reconnect VPN when it drops',
      description: 'Reconnects IPVanish if it has been down for 30 seconds and sends a notification.',
      template: 'vpn.reconnect',
      enabled: true,
      trigger: { type: 'metric', path: 'vpn.connected', op: '==', value: false, for_s: 30 },
      conditions: [],
      actions: [connect, { action: 'alert.send', args: { title: 'VPN dropped — reconnected', body: 'IPVanish went down and AlwaysOn reconnected it.', level: 'warning' } }],
      cooldown_s: 120,
    }),
  },
];

// ------------------------------------------------------------------------------------ flags
// Simplified vector flags (no emoji allowed). Unknown codes fall back to a code badge.
type Flag = { h?: string[]; v?: string[]; cross?: [bg: string, fg: string, nordic?: boolean]; disc?: [bg: string, fg: string]; svg?: string };
export const FLAGS: Record<string, Flag> = {
  DE: { h: ['#000', '#dd0000', '#ffce00'] },
  NL: { h: ['#ae1c28', '#fff', '#21468b'] },
  AT: { h: ['#ed2939', '#fff', '#ed2939'] },
  PL: { h: ['#fff', '#dc143c'] },
  FR: { v: ['#002395', '#fff', '#ed2939'] },
  IT: { v: ['#009246', '#fff', '#ce2b37'] },
  IE: { v: ['#169b62', '#fff', '#ff883e'] },
  BE: { v: ['#000', '#fae042', '#ed2939'] },
  ES: { svg: '<rect width="30" height="20" fill="#aa151b"/><rect y="5" width="30" height="10" fill="#f1bf00"/>' },
  CH: { svg: '<rect width="30" height="20" fill="#da291c"/><rect x="13" y="4" width="4" height="12" fill="#fff"/><rect x="9" y="8" width="12" height="4" fill="#fff"/>' },
  SE: { cross: ['#006aa7', '#fecc00', true] },
  NO: { svg: '<rect width="30" height="20" fill="#ba0c2f"/><rect x="8" width="6" height="20" fill="#fff"/><rect y="7" width="30" height="6" fill="#fff"/><rect x="9.5" width="3" height="20" fill="#00205b"/><rect y="8.5" width="30" height="3" fill="#00205b"/>' },
  JP: { disc: ['#fff', '#bc002d'] },
  SG: { svg: '<rect width="30" height="10" fill="#ef3340"/><rect y="10" width="30" height="10" fill="#fff"/><circle cx="7" cy="5" r="3.2" fill="#fff"/><circle cx="8.2" cy="5" r="3" fill="#ef3340"/>' },
  CA: { svg: '<rect width="30" height="20" fill="#fff"/><rect width="7.5" height="20" fill="#d52b1e"/><rect x="22.5" width="7.5" height="20" fill="#d52b1e"/><path d="M15 5l1.2 2.6 1.8-.8-.6 3.7 1.8-1.2.4 1.4 1.6-.3-.9 2.1.8.5-3.4 2.2.3 1.3H15.5v2.5h-1v-2.5h-2.5l.3-1.3-3.4-2.2.8-.5-.9-2.1 1.6.3.4-1.4 1.8 1.2-.6-3.7 1.8.8z" fill="#d52b1e"/>' },
  US: { svg: '<rect width="30" height="20" fill="#fff"/>' + [0, 2, 4, 6, 8, 10, 12].map((i) => `<rect y="${(i * 20) / 13}" width="30" height="${20 / 13}" fill="#b22234"/>`).join('') + '<rect width="13" height="10.8" fill="#3c3b6e"/>' },
  GB: { svg: '<rect width="30" height="20" fill="#012169"/><path d="M0 0l30 20M30 0L0 20" stroke="#fff" stroke-width="4"/><path d="M0 0l30 20M30 0L0 20" stroke="#c8102e" stroke-width="1.6"/><path d="M15 0v20M0 10h30" stroke="#fff" stroke-width="6"/><path d="M15 0v20M0 10h30" stroke="#c8102e" stroke-width="3.4"/>' },
  AU: { svg: '<rect width="30" height="20" fill="#012169"/><g transform="scale(.5)"><path d="M0 0l30 20M30 0L0 20" stroke="#fff" stroke-width="4"/><path d="M0 0l30 20M30 0L0 20" stroke="#c8102e" stroke-width="1.6"/><path d="M15 0v20M0 10h30" stroke="#fff" stroke-width="6"/><path d="M15 0v20M0 10h30" stroke="#c8102e" stroke-width="3.4"/></g><circle cx="7.5" cy="15" r="2" fill="#fff"/><circle cx="22" cy="5" r="1" fill="#fff"/><circle cx="25" cy="10" r="1" fill="#fff"/><circle cx="22" cy="16" r="1" fill="#fff"/><circle cx="19" cy="9" r="1" fill="#fff"/>' },
  BR: { svg: '<rect width="30" height="20" fill="#009c3b"/><path d="M15 3l11 7-11 7-11-7z" fill="#ffdf00"/><circle cx="15" cy="10" r="4" fill="#002776"/>' },
  MX: { v: ['#006847', '#fff', '#ce1126'] },
};

export function flagSvg(code: string | null | undefined): string | null {
  const f = code ? FLAGS[code.toUpperCase()] : undefined;
  if (!f) return null;
  if (f.svg) return f.svg;
  if (f.h) return f.h.map((c, i, a) => `<rect y="${(i * 20) / a.length}" width="30" height="${20 / a.length + 0.2}" fill="${c}"/>`).join('');
  if (f.v) return f.v.map((c, i, a) => `<rect x="${(i * 30) / a.length}" width="${30 / a.length + 0.2}" height="20" fill="${c}"/>`).join('');
  if (f.cross) return `<rect width="30" height="20" fill="${f.cross[0]}"/><rect x="9" width="4" height="20" fill="${f.cross[1]}"/><rect y="8" width="30" height="4" fill="${f.cross[1]}"/>`;
  if (f.disc) return `<rect width="30" height="20" fill="${f.disc[0]}"/><circle cx="15" cy="10" r="6" fill="${f.disc[1]}"/>`;
  return null;
}

/** "San Jose, Comcast" / "Zürich, Switzerland" for the public-IP row */
export function placeLine(p: Pick<PublicIpInfo, 'city' | 'country' | 'isp'> | null | undefined) {
  if (!p) return '';
  return [p.city ?? p.country, p.isp].filter(Boolean).join(', ');
}
