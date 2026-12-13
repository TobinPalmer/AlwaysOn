// VPN page helpers: shapes for the endpoints the page uses beyond docs/API.md (marked "gap"), labels, flags.
import type { IconName } from '$lib/ui/icons';
import { getTarget } from '$lib/core/api';
import type { IpVanishStatus, TailscalePeer, TailscaleStatus as BaseTailscaleStatus, VpnTopic, AutomationInput } from '$lib/types/extras';

/**
 * `TailscalePeer` + gap fields from `tailscale status --json`: `addrs` (last known `ip:port` endpoints, used to find a
 * LAN MAC for Wake-on-LAN), `key_expiry_ms` (node key expiry; null = expiry disabled), `created_ms`, `tags`.
 */
export type TsPeer = TailscalePeer & { addrs?: string[]; key_expiry_ms?: number | null; created_ms?: number | null; tags?: string[] };

/** gap: `tailscale serve status --json`, trimmed — what this PC shares on the tailnet (Serve) or the internet (Funnel). */
export interface TsServe {
  /** "https://zephyrus.tail4c2e.ts.net" or ":8443" */
  url: string;
  /** "http://127.0.0.1:8787" / a folder path */
  target: string;
  funnel: boolean;
}

/** `TailscaleStatus` + gap fields: self key expiry and Serve/Funnel status. */
export type TailscaleStatus = Omit<BaseTailscaleStatus, 'peers' | 'self'> & {
  self: BaseTailscaleStatus['self'] & { key_expiry_ms?: number | null };
  peers: TsPeer[];
  serve?: TsServe[] | null;
  /**
   * gap: the agent saw *this request* arrive from a tailnet address (100.64.0.0/10 / fd7a:115c:a1e0::/48) —
   * catches setups the page's host can't reveal (a custom domain or reverse proxy in front of Tailscale).
   */
  via_tailscale?: boolean;
};

// ------------------------------------------------------------------------------------ lockout protection

/**
 * gap: changes that can cut the phone off accept `revert_after_s`; the agent schedules the inverse change and
 * answers with a ticket. Unless the phone keeps it (`POST /vpn/revert/{token}/keep`) before `revert_at_ms`,
 * the agent undoes it by itself — the "Keep this display setting?" safety net, run on the PC.
 */
export interface RevertTicket {
  revert_token: string;
  revert_at_ms: number;
}
export type Revertable<T> = T & Partial<RevertTicket>;
/** what a guarded change does */
export type GuardKind = 'ts-off' | 'exit' | 'kill' | 'connect';
/** gap: `GET /vpn/revert` → `{pending}` — changes still waiting to be kept (restores the countdown after a reload) */
export interface PendingRevert {
  token: string;
  kind: GuardKind;
  /** "Tailscale off" */
  label: string;
  revert_at_ms: number;
}
/** seconds the agent waits for the phone to keep a guarded change */
export const REVERT_S = 60;

/** one confirm-then-keep flow (vpn/Guard.svelte) */
export interface GuardAsk {
  kind: GuardKind;
  risk: Exclude<Risk, null>;
  icon: IconName;
  /** sheet title: "Turn Off Tailscale?" */
  title: string;
  /** bold first line: "You'll lose this connection to Zephyrus." */
  lead: string;
  /** "Turn it back on from the PC." */
  body: string;
  /** hold button: "Hold to Turn Off" */
  hold: string;
  /** state after the change, for the countdown: "Tailscale is off" */
  done: string;
  /** what the PC does at the deadline, after "Zephyrus will": "turn Tailscale back on" */
  undo: string;
  /** state after an undo: "Tailscale is back on" */
  undone: string;
  /** performs the change (passing `revertS` when the safety net is on); false = it failed (already reported) */
  run: (revertS: number | null) => Promise<Partial<RevertTicket>[] | false>;
}

/** host this session talks to: the active computer's origin, else the page's own host (the PWA is served by the agent) */
export function currentHost(): string {
  const o = getTarget()?.origin;
  if (o) {
    try {
      return new URL(o).hostname;
    } catch {
      /* fall through */
    }
  }
  return typeof location !== 'undefined' ? location.hostname : '';
}

/**
 * Whether a change can end this session: `cut` = it will (Tailscale off while connected through it, a new public
 * IP while connected over the internet), `may` = it can (kill switch / exit node / tunnel routes can strand the
 * tailnet), null = safe from here (LAN / same machine).
 */
export type Risk = 'cut' | 'may' | null;
export function riskOf(kind: GuardKind, route: Route): Risk {
  const remote = route === 'tailscale' || route === 'internet';
  if (kind === 'ts-off') return route === 'tailscale' ? 'cut' : null;
  if (kind === 'connect') return route === 'internet' ? 'cut' : route === 'tailscale' ? 'may' : null;
  return remote ? 'may' : null;
}

/** gap: `POST /vpn/tailscale/login` → the URL `tailscale login` prints (open it on any device to sign the PC in). */
export interface TsLogin {
  auth_url: string | null;
  /** already signed in (backend_state Running/Stopped) */
  done?: boolean;
}

/** gap: `POST /vpn/tailscale/taildrop?peer=<id>` multipart → files land in the peer's Taildrop inbox. */
export interface TaildropResult {
  ok: boolean;
  peer: string;
  files: { name: string; size: number }[];
}

/** IPVanish protocols; the agent reports plain `openvpn` today (gap: UDP/TCP split). */
export type VpnProto = 'wireguard' | 'ikev2' | 'openvpn' | 'openvpn_udp' | 'openvpn_tcp';

/**
 * `VpnTopic` + fields the page uses when the agent sends them (gap: city, kill_switch, dns_protection, traffic,
 * openvpn_udp/tcp). `country`/`city` are the location picked in the IPVanish app, also while disconnected.
 */
export type Vpn = Omit<VpnTopic, 'ipvanish'> & {
  since_ms?: number | null;
  ipvanish: Omit<IpVanishStatus, 'protocol'> & {
    protocol?: VpnProto | null;
    city?: string | null;
    kill_switch?: boolean | null;
    /** IPVanish › Settings › DNS leak protection (gap; `POST /vpn/dns-protection {enabled}` → `Vpn`) */
    dns_protection?: boolean | null;
  };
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

/** gap: `POST /vpn/ping {servers:[{country_code, city}]}` — the PC pings each IPVanish location (3 probes each) */
export interface VpnPingResult {
  country_code: string;
  city: string;
  ping_ms: number | null;
  loss_pct: number;
  load: number;
}
export interface VpnPingReply {
  results: VpnPingResult[];
  measured_ms: number;
}

/** gap: `GET /vpn/history?days=7` — connection events (incl. unexpected drops) and per-day tunnel data */
export interface VpnEvent {
  ts: number;
  kind: 'connect' | 'disconnect' | 'drop' | 'reconnect';
  name: string;
  /** "Zürich, Switzerland" */
  location: string | null;
  /** session length for disconnect/drop */
  duration_s: number | null;
  bytes: number | null;
  /** who did it: "phone", "rule", "pc", "agent" */
  by: string | null;
}
export interface VpnDay {
  /** local midnight, epoch ms */
  day: number;
  bytes: number;
  connected_s: number;
  drops: number;
}
export interface VpnHistory {
  events: VpnEvent[];
  days: VpnDay[];
}

/** one checkbox in the leak test's "Fix it" — built by the page from the failed checks and what's installed */
export interface FixOption {
  id: 'connect' | 'settings' | 'dns' | 'kill' | (string & {});
  label: string;
  sub: string;
}

// ------------------------------------------------------------------------------------ split tunnelling

/** `exclude`: everything uses IPVanish except the listed apps; `include`: only the listed apps use it */
export type SplitMode = 'exclude' | 'include';
export type SplitKind = 'miner' | 'game' | 'browser' | 'app';
export interface SplitApp {
  /** stable id: the exe path lower-cased */
  id: string;
  name: string;
  /** full exe path on the PC */
  path: string;
  /** data: URL of the exe's icon */
  icon?: string | null;
  kind?: SplitKind;
  /** in the list but switched off = treated like the rest of the PC */
  enabled: boolean;
}
/** gap: `GET /vpn/split-tunnel` / `PUT /vpn/split-tunnel {mode, apps}` → the IPVanish app's split-tunnel settings */
export interface SplitTunnel {
  mode: SplitMode;
  apps: SplitApp[];
  updated_ms?: number;
}
/** an app the picker offers (running processes + installed games) */
export interface SplitCandidate {
  id: string;
  name: string;
  path: string;
  icon?: string | null;
  kind: SplitKind;
  running: boolean;
}
/** classify an exe for the leading glyph */
export function splitKind(name: string, path: string): SplitKind {
  const s = `${name} ${path}`.toLowerCase();
  if (/xmrig|t-rex|trex|lolminer|gminer|nbminer|teamredminer|srbminer|miner/.test(s)) return 'miner';
  if (/steamapps|epic games|xboxgames|\\games\\|riot|battle\.net/.test(s)) return 'game';
  if (/chrome|msedge|firefox|brave|opera|vivaldi|arc\.exe|safari/.test(s)) return 'browser';
  return 'app';
}

/** a speed test result remembered on the phone, keyed by whether the tunnel was up (network.speedtest topic) */
export interface SpeedRun {
  via: string | null;
  ping_ms: number | null;
  down_mbps: number | null;
  up_mbps: number | null;
  server: string | null;
  ts: number;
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

/** device glyph from the OS plus a hint from the device name ("moms-ipad" → tablet, "studio-pc" → desktop) */
export function osIcon(os: string, name = ''): IconName {
  const o = os.toLowerCase();
  const n = name.toLowerCase();
  if (o === 'ios' || o === 'ipados' || o === 'android') return /ipad|tab|pad\b/.test(n) ? 'tablet' : 'phone';
  if (o === 'macos') return /imac|mini|studio|pro-desk|desktop/.test(n) ? 'desktop' : 'laptop';
  if (o === 'windows') return /book|laptop|zephyrus|surface|xps|thinkpad|notebook/.test(n) ? 'laptop' : 'desktop';
  if (o === 'linux' || o === 'freebsd') return /laptop|book|framework|thinkpad/.test(n) ? 'laptop' : 'server';
  return 'devices';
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

/**
 * How this phone reaches the PC, from the page's own host (the PWA is served by the agent): MagicDNS / 100.64.0.0/10
 * means the tailnet, a private range means the LAN. Changes that cut that route need a guard.
 */
export type Route = 'tailscale' | 'lan' | 'local' | 'internet';
export function routeOf(host: string, self?: { ip: string; dns: string } | null): Route {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1') return 'local';
  if (h.endsWith('.ts.net') || (self && (h === self.ip || h === self.dns.toLowerCase()))) return 'tailscale';
  const m = /^100\.(\d+)\./.exec(h);
  if (m && +m[1] >= 64 && +m[1] <= 127) return 'tailscale';
  if (/^fd7a:115c:a1e0:/.test(h)) return 'tailscale';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith('.local') || h.endsWith('.lan')) return 'lan';
  return 'internet';
}

/** "in 3 days" style key-expiry tone: warn inside 14 days, bad when expired */
export function keyState(ms: number | null | undefined, now: number): 'ok' | 'soon' | 'expired' | null {
  if (!ms) return null;
  if (ms <= now) return 'expired';
  return ms - now < 14 * 86400e3 ? 'soon' : 'ok';
}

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
  /** short, sentence case — fits next to a switch on a 375 pt phone */
  title: string;
  /** what happens while the rule is on */
  sub: string;
  /** what happens while it's off — the subtitle always describes the current state */
  subOff: string;
  icon: IconName;
  tint: 'accent' | 'good' | 'warn' | 'bad' | 'cool';
  cap?: string;
  build: (vpnName?: string) => AutomationInput;
}

const connect = (name: string) => ({ action: 'vpn.connect', args: { name } });
/** the automation engine's game signal (same as Automations' gaming template) */
const GAME = 'steam';

export function rulesFor(vpnName = 'IPVanish'): VpnRule[] {
  const n = vpnName || 'IPVanish';
  return [
    {
      template: 'vpn.miner',
      title: 'When mining starts',
      sub: `Pool traffic leaves through ${n}`,
      subOff: 'Mining traffic uses your normal connection',
      icon: 'pickaxe',
      tint: 'warn',
      cap: 'miner',
      build: (target = n) => ({
        name: 'Connect VPN when mining starts',
        description: `Turns ${target} on as soon as the miner starts mining.`,
        template: 'vpn.miner',
        enabled: true,
        trigger: { type: 'metric', path: 'miner.state', op: '==', value: 'mining', for_s: 0 },
        conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
        actions: [connect(target)],
        cooldown_s: 300,
      }),
    },
    {
      template: 'vpn.torrent',
      title: 'When qBittorrent opens',
      sub: `${n} is up before the first peer connects`,
      subOff: `Torrents use your home IP unless ${n} is on`,
      icon: 'download',
      tint: 'cool',
      build: (target = n) => ({
        name: 'Connect VPN for qBittorrent',
        description: `Turns ${target} on when qbittorrent.exe starts.`,
        template: 'vpn.torrent',
        enabled: true,
        trigger: { type: 'event', topic: 'process', contains: 'qbittorrent.exe' },
        conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
        actions: [connect(target)],
        cooldown_s: 60,
      }),
    },
    {
      template: 'vpn.wifi',
      title: 'On open Wi-Fi',
      sub: `${n} turns on when a network has no password`,
      subOff: 'Open networks use your normal connection',
      icon: 'wifi',
      tint: 'accent',
      build: (target = n) => ({
        name: 'Connect VPN on open Wi-Fi',
        description: `Turns ${target} on when the PC joins a Wi-Fi network without a password.`,
        template: 'vpn.wifi',
        enabled: true,
        trigger: { type: 'metric', path: 'network.wifi.auth', op: '==', value: 'Open', for_s: 0 },
        conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
        actions: [connect(target)],
        cooldown_s: 120,
        notify: true,
      }),
    },
    {
      template: 'vpn.reconnect',
      title: 'Reconnect if it drops',
      sub: 'Back on after 30 s, then your phone is notified',
      subOff: `If ${n} drops, it stays off until you reconnect`,
      icon: 'refresh',
      tint: 'good',
      build: (target = n) => ({
        name: 'Reconnect VPN when it drops',
        description: `Reconnects ${target} if it has been down for 30 seconds and sends a notification.`,
        template: 'vpn.reconnect',
        enabled: true,
        trigger: { type: 'metric', path: 'vpn.connected', op: '==', value: false, for_s: 30 },
        conditions: [],
        actions: [connect(target), { action: 'alert.send', args: { title: 'VPN dropped — reconnected', body: `${target} went down and AlwaysOn reconnected it.`, level: 'warning' } }],
        cooldown_s: 120,
      }),
    },
    {
      template: 'vpn.gaming',
      title: 'Pause while gaming',
      sub: `${n} pauses while a Steam game is open`,
      subOff: `Games go through ${n} whenever it’s on`,
      icon: 'gamepad',
      tint: 'bad',
      build: (target = n) => ({
        name: 'Pause VPN while gaming',
        description: `Disconnects ${target} while a Steam game is open for lower ping. Connect again from your phone when you’re done.`,
        template: 'vpn.gaming',
        enabled: true,
        trigger: { type: 'metric', path: 'windows', op: 'contains', value: GAME, for_s: 10 },
        conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: true }],
        actions: [{ action: 'vpn.disconnect', args: { name: target } }],
        cooldown_s: 300,
        notify: true,
      }),
    },
  ];
}

export const RULES: VpnRule[] = rulesFor('IPVanish');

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
