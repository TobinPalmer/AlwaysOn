// Simulated PC for `?mock=1`. One mutable state object, topic builders that read it, and a ticking
// loop that random-walks metrics so every screen looks alive. Mutations (REST/actions) change the
// state and call `publish(topic)`; the mock socket fans frames out to subscribers.

import type { SystemSample, PerfState, PowerState, NetworkStatus, HistPoint, PerfMode } from '$lib/types/system';
import type { MediaState, AudioState, DisplayState, ViewerState, WindowsState } from '$lib/types/desktop';
import type { MinerStatus, MinerCoin, MinerThermal, MinerHistory, MinerHistoryPoint } from '$lib/types/miner';
import type { PackagesTopic, PackageManagerStatus } from '$lib/types/packages';
import type { WeatherTopic, CalendarTopic, CalendarEvent, VpnTopic, AirPodsTopic, UsageAiTopic, ShortcutsTopic, AutomationsTopic } from '$lib/types/extras';
import type { AiBriefing } from '$lib/types/ai';
import type { Device, TimelineEntry } from '$lib/types/core';

const GiB = 1024 ** 3;
const now = () => Date.now();
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** mean-reverting random walk */
const walk = (v: number, target: number, min: number, max: number, vol: number, pull = 0.12) =>
  clamp(v + (target - v) * pull + (Math.random() - 0.5) * vol, min, max);
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

// ------------------------------------------------------------------------------------------ state

const BOOT = now() - (3 * 86400 + 7 * 3600 + 22 * 60) * 1000;
const THREADS = 24;

interface Track {
  title: string;
  artist: string;
  album: string;
  duration: number;
  hue: [number, number];
}
const TRACKS: Track[] = [
  { title: 'Midnight City', artist: 'M83', album: "Hurry Up, We're Dreaming", duration: 243, hue: [18, 205] },
  { title: 'Nights', artist: 'Frank Ocean', album: 'Blonde', duration: 307, hue: [40, 150] },
  { title: 'Teardrop', artist: 'Massive Attack', album: 'Mezzanine', duration: 330, hue: [200, 20] },
  { title: 'Innerbloom', artist: 'RÜFÜS DU SOL', album: 'Bloom', duration: 578, hue: [170, 40] },
  { title: 'Archangel', artist: 'Burial', album: 'Untrue', duration: 238, hue: [220, 60] },
];

export const S = {
  // system
  cpu: 14,
  cpuTarget: 14,
  gpu: 62,
  mem: 0.46,
  cpuTemp: 58,
  gpuTemp: 66,
  rx: 1.8e6,
  tx: 0.3e6,
  battery: 76,
  plugged: true,
  // perf / power
  perfMode: 'balanced' as PerfMode,
  chargeLimit: 80,
  gpuMode: 'standard' as 'eco' | 'standard' | 'ultimate',
  keepAwake: false,
  keepAwakeSince: null as number | null,
  keepAwakeUntil: null as number | null,
  scheduled: null as PowerState['scheduled'],
  // desktop
  track: 0,
  playing: true,
  posBase: 74,
  posTs: now(),
  volume: 0.42,
  muted: false,
  micMuted: false,
  brightness: 0.72,
  // miner
  minerOn: true,
  minerStarted: now() - (5 * 3600 + 12 * 60) * 1000,
  totalMining: 412 * 3600,
  prlHash: 28.4e6,
  accepted: 1874,
  rejected: 3,
  unpaidPrl: 41.82,
  sessionPrl: 3.214,
  // packages
  checking: false,
  lastCheck: now() - 47 * 60 * 1000,
  updates: {
    winget: [
      { id: 'Microsoft.VisualStudioCode', name: 'Visual Studio Code', current: '1.106.2', latest: '1.107.0', source: 'winget' },
      { id: 'Google.Chrome', name: 'Google Chrome', current: '142.0.7444.176', latest: '143.0.7499.41', source: 'winget' },
      { id: 'Discord.Discord', name: 'Discord', current: '1.0.9214', latest: '1.0.9216', source: 'winget' },
      { id: 'Valve.Steam', name: 'Steam', current: '2.10.91.91', latest: '2.10.91.94', source: 'winget' },
      { id: 'Nvidia.GeForceExperience', name: 'NVIDIA App', current: '11.0.5.420', latest: '11.0.6.379', source: 'winget' },
    ],
    winupdate: [{ id: 'KB5072033', name: '2025-12 Cumulative Update for Windows 11', current: '26200.7171', latest: '26200.7309', detail: '812 MB' }],
    apt: [
      { id: 'libssl3t64', name: 'libssl3t64', current: '3.0.13-0ubuntu3.5', latest: '3.0.13-0ubuntu3.6', source: 'noble-security' },
      { id: 'openssl', name: 'openssl', current: '3.0.13-0ubuntu3.5', latest: '3.0.13-0ubuntu3.6', source: 'noble-security' },
      { id: 'git', name: 'git', current: '1:2.43.0-1ubuntu7.2', latest: '1:2.43.0-1ubuntu7.3', source: 'noble-updates' },
    ],
    npm: [{ id: 'pnpm', name: 'pnpm', current: '10.22.0', latest: '10.24.1', source: 'npm' }],
    cargo: [],
    rustup: [],
  } as Record<string, PackageManagerStatus['updates']>,
  // misc
  vpn: false,
  devices: [
    { id: 'd_iphone', name: 'iPhone', created: now() - 34 * 86400e3, last_seen: now(), user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15', current: true },
    { id: 'd_ipad', name: 'iPad', created: now() - 21 * 86400e3, last_seen: now() - 2 * 86400e3, user_agent: 'Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15', current: false },
    { id: 'd_mac', name: 'MacBook Air', created: now() - 9 * 86400e3, last_seen: now() - 5 * 3600e3, user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', current: false },
  ] as Device[],
  briefingAt: now() - 12 * 60 * 1000,
  history: [] as HistPoint[],
};

// ------------------------------------------------------------------------------------------ builders

function perCore(): number[] {
  return Array.from({ length: THREADS }, (_, i) => round(clamp(S.cpu * (i < 6 ? 1.6 : 0.7) + rnd(-8, 8), 0, 100)));
}

const TOP_CPU = [
  ['bzminer', 3.1],
  ['Code', 2.4],
  ['chrome', 1.9],
  ['Discord', 0.8],
  ['dwm', 0.6],
] as const;

export function system(): SystemSample {
  const cpuW = 18 + S.cpu * 0.9;
  return {
    ts: now(),
    cpu: { usage: round(S.cpu), per_core: perCore(), freq_mhz: Math.round(2400 + S.cpu * 22), name: 'AMD Ryzen AI 9 HX 370', cores: 12, threads: THREADS, temp_c: round(S.cpuTemp) },
    mem: { used: Math.round(S.mem * 32 * GiB), total: 32 * GiB, available: Math.round((1 - S.mem) * 32 * GiB), percent: round(S.mem * 100), swap_used: 1.2 * GiB, swap_total: 8 * GiB },
    gpu: [
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 5080 Laptop GPU',
        usage: Math.round(S.gpu),
        mem_used: Math.round((S.minerOn ? 5.6 : 1.1) * GiB),
        mem_total: 8 * GiB,
        temp_c: Math.round(S.gpuTemp),
        power_w: round(S.minerOn ? 68 + rnd(-3, 3) : 9 + rnd(-1, 1)),
        power_limit_w: 150,
        fan_pct: Math.round(clamp((S.gpuTemp - 40) * 1.6, 0, 100)),
        clock_mhz: S.minerOn ? 1785 : 420,
        mem_clock_mhz: S.minerOn ? 8001 : 405,
        source: 'nvml',
      },
    ],
    disks: [
      { name: 'Windows', mount: 'C:\\', used: 612 * GiB, total: 953 * GiB, fs: 'NTFS', removable: false, read_bytes_s: Math.round(rnd(0, 2.4e6)), write_bytes_s: Math.round(rnd(0, 1.1e6)) },
      { name: 'Data', mount: 'D:\\', used: 1210 * GiB, total: 1863 * GiB, fs: 'NTFS', removable: false, read_bytes_s: 0, write_bytes_s: Math.round(rnd(0, 1.2e5)) },
    ],
    net: { rx_bps: Math.round(S.rx), tx_bps: Math.round(S.tx) },
    battery: {
      percent: Math.round(S.battery),
      state: !S.plugged ? 'discharging' : S.battery >= S.chargeLimit - 0.5 ? 'full' : 'charging',
      plugged: S.plugged,
      time_to_empty_s: S.plugged ? null : Math.round(S.battery * 160),
      time_to_full_s: S.plugged && S.battery < S.chargeLimit ? Math.round((S.chargeLimit - S.battery) * 95) : null,
      power_w: round(S.plugged ? (S.battery < S.chargeLimit ? 34 : 0) : cpuW),
      health_pct: 94,
      cycles: 87,
      design_wh: 90,
      full_wh: 84.6,
      energy_wh: round((84.6 * S.battery) / 100),
      voltage_v: 16.8,
      temp_c: 31,
      vendor: 'ASUSTeK',
      model: 'C41N2204',
    },
    fans: [
      { name: 'CPU', rpm: Math.round(clamp((S.cpuTemp - 40) * 110, 0, 6400)) },
      { name: 'GPU', rpm: Math.round(clamp((S.gpuTemp - 40) * 120, 0, 6800)) },
    ],
    uptime_s: Math.round((now() - BOOT) / 1000),
    process_count: 312 + Math.round(rnd(-4, 4)),
    disk_io: { read_bytes_s: Math.round(rnd(0, 2.4e6)), write_bytes_s: Math.round(rnd(0, 1.3e6)) },
    idle_s: Math.round((now() - BOOT) / 1000) % 1800,
    load: null,
    top: {
      cpu: TOP_CPU.map(([name, base], i) => ({ pid: 4120 + i * 311, name, cpu: round(name === 'bzminer' && !S.minerOn ? 0 : base * (S.cpu / 14) + rnd(-0.4, 0.4)), mem: (900 - i * 140) * 1024 ** 2 })),
      mem: [
        { pid: 7724, name: 'chrome', cpu: 1.9, mem: 3.4 * GiB },
        { pid: 5012, name: 'Code', cpu: 2.4, mem: 2.1 * GiB },
        { pid: 9930, name: 'vmmem', cpu: 0.4, mem: 1.8 * GiB },
        { pid: 4120, name: 'bzminer', cpu: 3.1, mem: 0.9 * GiB },
        { pid: 3301, name: 'Discord', cpu: 0.8, mem: 0.7 * GiB },
      ],
    },
  };
}

const curve = (pts: [number, number][]) => pts.map(([temp, pct]) => ({ temp, pct }));
export function perf(): PerfState {
  const def = curve([[30, 0], [45, 10], [55, 22], [62, 33], [70, 45], [78, 58], [86, 72], [95, 90]]);
  return {
    mode: S.perfMode,
    mode_source: 'alwayson',
    modes: ['silent', 'balanced', 'turbo'],
    backend: 'asus',
    os_power_mode: S.perfMode,
    charge_limit: S.chargeLimit,
    charge_limit_supported: true,
    charge_limit_range: [20, 100],
    gpu_mode: S.gpuMode,
    gpu_mode_supported: true,
    fan_curves_supported: true,
    curves: { mode: S.perfMode, cpu: { points: def, custom: false, default: def }, gpu: { points: def, custom: false, default: def } },
    custom_curve_modes: [],
    sync_windows_power_mode: true,
  };
}

export function power(): PowerState {
  return {
    supported: true,
    actions: ['lock', 'sleep', 'hibernate', 'restart', 'shutdown', 'logout', 'display_off'],
    scheduled: S.scheduled,
    keep_awake: { active: S.keepAwake, until_ms: S.keepAwakeUntil, display: false, since_ms: S.keepAwakeSince },
  };
}

export function network(): NetworkStatus {
  const wifi = { ssid: 'Lighthouse 5G', signal: 82, bssid: '9c:53:22:1a:44:e0', radio: '802.11ax', band: '5 GHz', channel: 149, rx_mbps: 1201, tx_mbps: 864, auth: 'WPA3-Personal', state: 'connected', interface: 'Wi-Fi' };
  return {
    online: true,
    interfaces: [
      { name: 'Wi-Fi', description: 'Intel(R) Wi-Fi 7 BE200 320MHz', kind: 'wifi', up: true, mac: 'A4:C3:F0:85:1B:2E', ipv4: ['192.168.1.42/24'], ipv6: ['fe80::4c1:9a2f:31e:7b10/64'], gateway: '192.168.1.1', dns: ['192.168.1.1'], speed_mbps: 1201, default: true },
      { name: 'vEthernet (WSL)', description: 'Hyper-V Virtual Ethernet Adapter', kind: 'virtual', up: true, mac: '00:15:5D:A2:11:09', ipv4: ['172.24.160.1/20'], ipv6: [], gateway: null, dns: [], speed_mbps: 10000, default: false },
    ],
    default_interface: 'Wi-Fi',
    local_ip: '192.168.1.42',
    gateway: '192.168.1.1',
    dns: ['192.168.1.1'],
    wifi,
    ssid: wifi.ssid,
    signal: wifi.signal,
    public_ip: '73.158.42.17',
    public: { ip: '73.158.42.17', country: 'US', colo: 'SJC', fetched_ms: now() - 240e3 },
    latency_ms: Math.round(rnd(11, 16)),
    ts: now(),
  };
}

function artwork(t: Track): string {
  const [a, b] = t.hue;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><radialGradient id="g" cx="30%" cy="25%" r="95%"><stop offset="0" stop-color="hsl(${a} 78% 62%)"/><stop offset=".55" stop-color="hsl(${(a + b) / 2} 55% 38%)"/><stop offset="1" stop-color="hsl(${b} 60% 16%)"/></radialGradient></defs><rect width="120" height="120" fill="url(#g)"/><circle cx="86" cy="84" r="22" fill="hsl(${b} 70% 75% / .22)"/></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

export function mediaPos(): number {
  const t = TRACKS[S.track];
  const p = S.playing ? S.posBase + (now() - S.posTs) / 1000 : S.posBase;
  return Math.min(p, t.duration);
}

export function media(): MediaState {
  const t = TRACKS[S.track];
  return {
    active: true,
    title: t.title,
    artist: t.artist,
    album: t.album,
    app: 'Spotify',
    app_id: 'Spotify.exe',
    playing: S.playing,
    status: S.playing ? 'playing' : 'paused',
    position_s: round(mediaPos()),
    duration_s: t.duration,
    position_ts: now(),
    artwork_url: artwork(t),
    can_play: true,
    can_pause: true,
    can_next: true,
    can_previous: true,
    can_seek: true,
  };
}

export function mediaCmd(cmd: string, body?: { position_s?: number }) {
  if (cmd === 'toggle') cmd = S.playing ? 'pause' : 'play';
  if (cmd === 'play' || cmd === 'pause') {
    S.posBase = mediaPos();
    S.posTs = now();
    S.playing = cmd === 'play';
  } else if (cmd === 'next' || cmd === 'previous') {
    if (cmd === 'previous' && mediaPos() > 5) S.posBase = 0;
    else S.track = (S.track + (cmd === 'next' ? 1 : TRACKS.length - 1)) % TRACKS.length;
    S.posBase = 0;
    S.posTs = now();
    S.playing = true;
  } else if (cmd === 'seek' && body?.position_s !== undefined) {
    S.posBase = clamp(body.position_s, 0, TRACKS[S.track].duration);
    S.posTs = now();
  }
}

export function audio(): AudioState {
  return {
    volume: round(S.volume, 2),
    muted: S.muted,
    mic_muted: S.micMuted,
    mic_volume: 0.8,
    devices: [
      { id: 'out-speakers', name: 'Speakers (Realtek(R) Audio)', default: true },
      { id: 'out-airpods', name: 'AirPods Pro', default: false },
      { id: 'out-hdmi', name: 'LG ULTRAGEAR (NVIDIA High Definition Audio)', default: false },
    ],
    inputs: [{ id: 'in-array', name: 'Microphone Array (Intel® Smart Sound)', default: true }],
    can_switch: true,
    sessions: [
      { id: 'sess-spotify', name: 'Spotify', app: 'Spotify.exe', pid: 6012, volume: 0.72, muted: false },
      { id: 'sess-chrome', name: 'Google Chrome', app: 'chrome.exe', pid: 7724, volume: 1, muted: false },
      { id: 'sess-discord', name: 'Discord', app: 'Discord.exe', pid: 1144, volume: 0.6, muted: false },
      { id: 'sess-system', name: 'System Sounds', app: 'system', pid: 0, volume: 0.5, muted: false },
    ],
  };
}

export const display = (): DisplayState => ({ brightness: round(S.brightness, 2) });
export const viewer = (): ViewerState => ({ active: false, viewers: [], since_ms: null });

export function windows(): WindowsState {
  const w = (id: number, title: string, app: string, exe: string, focused = false) => ({ id, title, app, exe, pid: id % 9000, focused, minimized: false, maximized: focused, icon_url: '', workspace: null });
  return {
    windows: [
      w(132450, 'alwayson — Visual Studio Code', 'Visual Studio Code', 'Code.exe', true),
      w(88210, 'Pull requests · GitHub — Google Chrome', 'Google Chrome', 'chrome.exe'),
      w(66012, 'Spotify Premium', 'Spotify', 'Spotify.exe'),
      w(70144, '#general — Discord', 'Discord', 'Discord.exe'),
      w(41290, 'Windows Terminal', 'Terminal', 'WindowsTerminal.exe'),
    ],
    workspaces: null,
    glazewm: false,
  };
}

// --- miner

function thermal(sensor: 'gpu' | 'cpu', temp: number): MinerThermal {
  const reduce = sensor === 'gpu' ? 80 : 90;
  return { state: temp > reduce ? 'reducing' : 'normal', sensor, level: temp > reduce ? 1 : 0, temp_c: Math.round(temp), reduce_c: reduce, stop_c: reduce + 7, until_ms: null, message: null };
}

const PRL_USD = 0.3125;
export function miner(): MinerStatus {
  const on = S.minerOn;
  const daily = on ? (S.prlHash / 28.4e6) * 3.42 : 0;
  const prl: MinerCoin = {
    id: 'prl',
    symbol: 'PRL',
    name: 'Pearl',
    algo: 'pearl',
    device: 'gpu',
    state: on ? 'mining' : 'stopped',
    running: on,
    external: false,
    pid: on ? 2231 : null,
    desired: on,
    paused: false,
    enabled: true,
    wallet_configured: true,
    hashrate: on ? Math.round(S.prlHash) : null,
    hashrate_unit: 'H/s',
    hashrate_text: on ? `${(S.prlHash / 1e6).toFixed(1)} MH/s` : null,
    display_unit: 'MH/s',
    accepted: on ? S.accepted : null,
    rejected: on ? S.rejected : null,
    stale: on ? 1 : null,
    pool: 'pearl.herominers.com',
    pool_url: 'stratum+tcp://pearl.herominers.com:1190',
    connected: on,
    latency_ms: on ? Math.round(rnd(38, 46)) : null,
    worker: 'zephyrus',
    api_port: 4014,
    power_w: on ? round(68 + rnd(-2, 2)) : null,
    temp_c: on ? Math.round(S.gpuTemp) : null,
    efficiency: on ? Math.round(S.prlHash / 68) : null,
    efficiency_text: on ? `${(S.prlHash / 68 / 1e3).toFixed(0)} kH/W` : null,
    uptime_s: on ? Math.round((now() - S.minerStarted) / 1000) : null,
    restarts: 0,
    next_retry_ms: null,
    error: null,
    hashrate_drop: false,
    hashrate_drop_info: null,
    price_usd: PRL_USD,
    est_daily_usd: round(daily, 2),
    earnings: { session: S.sessionPrl, today: 9.71, unpaid: S.unpaidPrl, lifetime: 1288.4, session_usd: round(S.sessionPrl * PRL_USD, 2), today_usd: round(9.71 * PRL_USD, 2), unpaid_usd: round(S.unpaidPrl * PRL_USD, 2) },
  };
  const erg: MinerCoin = {
    ...prl,
    id: 'erg',
    symbol: 'ERG',
    name: 'Ergo',
    algo: 'ergo',
    state: 'stopped',
    running: false,
    desired: false,
    enabled: false,
    pid: null,
    hashrate: null,
    hashrate_text: null,
    accepted: null,
    rejected: null,
    stale: null,
    pool: 'erg.2miners.com',
    pool_url: 'stratum+tcp://erg.2miners.com:8888',
    connected: null,
    latency_ms: null,
    power_w: null,
    temp_c: null,
    efficiency: null,
    efficiency_text: null,
    uptime_s: null,
    price_usd: 0.84,
    est_daily_usd: null,
    earnings: null,
    display_unit: 'MH/s',
  };
  const elec = on ? round((78 * 24 * 0.16) / 1000, 2) : 0;
  return {
    state: on ? 'mining' : 'stopped',
    message: on ? 'Mining Pearl on the RTX 5080' : 'Stopped',
    coins: [prl, erg],
    gpu: { name: 'RTX 5080 Laptop', temp_c: Math.round(S.gpuTemp), hotspot_c: Math.round(S.gpuTemp + 11), mem_temp_c: null, power_w: on ? round(68 + rnd(-2, 2)) : 9, power_limit_w: 150, fan_pct: Math.round(clamp((S.gpuTemp - 40) * 1.6, 0, 100)), usage: Math.round(S.gpu), core_mhz: on ? 1785 : 420, mem_mhz: on ? 8001 : 405, vram_used_mib: on ? 5734 : 1100, vram_total_mib: 16303, temp_limit_c: 87 },
    cpu: { temp_c: Math.round(S.cpuTemp), temp_limit_c: 95 },
    power_w: on ? 78 : null,
    earnings: {
      session: { prl: S.sessionPrl },
      session_usd: round(S.sessionPrl * PRL_USD, 2),
      today: { prl: 9.71 },
      today_usd: round(9.71 * PRL_USD, 2),
      unpaid: { prl: S.unpaidPrl },
      unpaid_usd: round(S.unpaidPrl * PRL_USD, 2),
      lifetime_usd: round(1288.4 * PRL_USD, 2),
      price_usd: { prl: PRL_USD, erg: 0.84 },
      daily_usd_estimate: round(daily, 2),
      electricity_daily_usd: elec,
      net_daily_usd: round(daily - elec, 2),
      electricity_usd_per_kwh: 0.16,
      by_coin: {},
      pool_updated_ms: now() - 90e3,
      price_updated_ms: now() - 300e3,
      error: null,
    },
    uptime_s: on ? Math.round((now() - S.minerStarted) / 1000) : null,
    session_started_ms: on ? S.minerStarted : null,
    total_mining_seconds: Math.round(S.totalMining),
    can_start: !on,
    can_stop: on,
    thermal: thermal('gpu', S.gpuTemp),
    thermal_gpu: thermal('gpu', S.gpuTemp),
    thermal_cpu: thermal('cpu', S.cpuTemp),
    rules: { enabled: true, allowed: true, hold_reason: null, idle_s: 1260, on_ac: S.plugged, schedule_active: true },
    binary_ok: true,
    legacy: { imported: true, imported_ms: BOOT - 3 * 86400e3, mining_seconds: 1204380, history_points: 6120, fields: 7, coins: ['prl'] },
    updated_ms: now(),
  };
}

export function setMiner(on: boolean) {
  if (on === S.minerOn) return;
  S.minerOn = on;
  if (on) {
    S.minerStarted = now();
    S.sessionPrl = 0;
    S.prlHash = 26.1e6;
  }
}

/** GET /miner/history — smooth-ish synthetic series ending at the live hashrate. */
export function minerHistory(range: string): MinerHistory {
  const span = ({ '1h': 1, '6h': 6, '24h': 24, '7d': 168, '30d': 720 } as Record<string, number>)[range] ?? 1;
  const n = 120;
  const step = (span * 3600e3) / n;
  const t0 = now() - span * 3600e3;
  const points: MinerHistoryPoint[] = [];
  for (let i = 0; i < n; i++) {
    const ts = t0 + i * step;
    const on = S.minerOn ? ts >= S.minerStarted : false;
    const wobble = Math.sin(i / 7) * 0.5e6 + Math.sin(i / 2.3) * 0.25e6 + (Math.random() - 0.5) * 0.35e6;
    const hr = on ? 28.2e6 + wobble : 0;
    points.push({ ts, hashrate: { prl: hr }, gpu_temp_c: on ? 66 + wobble / 1e6 : 44, power_w: on ? 118 : 12, net_daily_usd: on ? 2.6 : 0 });
  }
  return { range: range as MinerHistory['range'], from_ms: t0, to_ms: now(), step_s: Math.round(step / 1000), points };
}

// --- packages

const MANAGERS: [string, string, 'host' | 'linux', string][] = [
  ['winget', 'winget', 'host', '1.12.350'],
  ['winupdate', 'Windows Update', 'host', '26200'],
  ['apt', 'apt (Ubuntu 24.04)', 'linux', '2.8.3'],
  ['npm', 'npm', 'host', '11.6.2'],
  ['cargo', 'cargo', 'linux', '1.91.1'],
  ['rustup', 'rustup', 'linux', '1.28.2'],
];

export function packages(): PackagesTopic {
  const managers: PackageManagerStatus[] = MANAGERS.map(([id, name, side, version]) => ({
    id,
    name,
    side,
    available: true,
    checking: S.checking,
    updates: S.updates[id] ?? [],
    version,
    last_check_ms: S.lastCheck,
    features: { check: true, upgrade_selected: id !== 'winupdate', search: id !== 'winupdate', install: id !== 'winupdate', uninstall: id !== 'winupdate' },
  }));
  return {
    managers,
    total_updates: managers.reduce((n, m) => n + m.updates.length, 0),
    last_check_ms: S.lastCheck,
    checking: S.checking,
    job: null,
    jobs: [],
    upgrade_all_running: false,
  };
}

// --- extras

const iso = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
const COND: [string, string, number][] = [
  ['Clear', 'clear-day', 0],
  ['Mostly clear', 'mostly-clear-day', 1],
  ['Partly cloudy', 'partly-cloudy-day', 2],
  ['Overcast', 'overcast', 3],
  ['Light rain', 'rain', 61],
];

export function weather(): WeatherTopic {
  const h0 = new Date();
  h0.setMinutes(0, 0, 0);
  const hour = h0.getHours();
  const tempAt = (h: number) => round(54 + 9 * Math.sin(((h - 9) / 24) * 2 * Math.PI), 0);
  const isDay = hour >= 7 && hour < 17;
  const c = COND[2];
  const hourly = Array.from({ length: 24 }, (_, i) => {
    const hh = (hour + i) % 24;
    const cc = i > 14 && i < 19 ? COND[4] : COND[(i >> 2) % 3];
    const night = hh < 7 || hh >= 17;
    return { time: iso(h0.getTime() + i * 3600e3), temp: tempAt(hh), feels_like: tempAt(hh) - 2, precip_prob: cc[2] === 61 ? 60 : 5 + i, precip: cc[2] === 61 ? 0.02 : 0, code: cc[2], condition: cc[0], icon: night ? cc[1].replace('day', 'night') : cc[1], wind: 8, humidity: 62, uv: night ? 0 : 3 };
  });
  const day = (i: number) => {
    const d = new Date(Date.now() + i * 86400e3);
    const cc = COND[[2, 4, 3, 1, 0, 2, 1][i]];
    return { date: d.toISOString().slice(0, 10), code: cc[2], condition: cc[0], icon: cc[1], max: 63 - (i % 3) * 2, min: 47 + (i % 2), sunrise: '07:14', sunset: '16:52', precip_prob: cc[2] === 61 ? 70 : 10, precip_sum: cc[2] === 61 ? 0.18 : 0, uv_max: 3, wind_max: 12 };
  };
  const daily = Array.from({ length: 7 }, (_, i) => day(i));
  return {
    location: { latitude: 37.77, longitude: -122.42, name: 'San Francisco', source: 'ipwho.is', fetched_ms: now() - 3600e3 },
    units: { temp: '°F', wind: 'mph', precip: 'in', system: 'imperial' },
    timezone: 'America/Los_Angeles',
    current: { time: iso(Date.now()), temp: tempAt(hour), feels_like: tempAt(hour) - 2, humidity: 64, precip: 0, code: c[2], condition: c[0], icon: isDay ? c[1] : c[1].replace('day', 'night'), cloud_cover: 48, wind: 9, wind_dir: 280, gust: 16, pressure: 1018, visibility: 16000, uv: isDay ? 3 : 0, is_day: isDay },
    today: daily[0],
    hourly,
    daily,
    aqi: { us_aqi: 28, category: 'Good', pm2_5: 6.1, pm10: 11, ozone: 41, no2: 9 },
    updated_ms: now() - 8 * 60e3,
  };
}

const EVENTS: [number, number, string, string, string?][] = [
  // [start offset minutes, duration minutes, title, calendar, location]
  [-150, 30, 'Standup', 'Work', 'Google Meet'],
  [38, 45, 'Design review', 'Work', 'Room 4B'],
  [180, 60, 'Dentist', 'Personal', '450 Sutter St'],
  [330, 90, 'Climbing with Sam', 'Personal', 'Mission Cliffs'],
  [60 * 22, 30, '1:1 with Priya', 'Work', 'Zoom'],
  [60 * 26, 60, 'Lunch with Alex', 'Personal', 'Tartine'],
];

export function calendar(): CalendarTopic {
  const base = Math.floor(BOOT / 60e3) * 60e3; // stable ids/times across ticks
  const anchor = now() - ((now() - base) % (5 * 60e3)); // snap to 5 min so "in 38 min" doesn't drift oddly
  const events: CalendarEvent[] = EVENTS.map(([o, d, title, cal, location], i) => {
    const s = anchor + o * 60e3;
    const e = s + d * 60e3;
    return { id: `ev${i}`, title, start: new Date(s).toISOString(), end: new Date(e).toISOString(), all_day: false, location, calendar: cal, color: cal === 'Work' ? '#3b82f6' : '#f97316', start_ms: s, end_ms: e };
  });
  return {
    events,
    next: events.find((e) => e.end_ms > now()) ?? null,
    upcoming: events.filter((e) => e.end_ms > now()).slice(0, 5),
    sources: [{ name: 'Google', kind: 'ics', ok: true, count: events.length }],
    range: { from_ms: now() - 86400e3, to_ms: now() + 7 * 86400e3 },
    updated_ms: now() - 5 * 60e3,
  };
}

export const vpn = (): VpnTopic => ({
  connected: S.vpn,
  name: S.vpn ? 'IPVanish' : null,
  ipvanish: { installed: true, connected: S.vpn, protocol: 'wireguard', country: S.vpn ? 'Switzerland' : undefined, country_code: S.vpn ? 'CH' : undefined, server: S.vpn ? 'zrh-c03' : undefined, can_reconnect: true, can_disconnect: true },
  profiles: [{ name: 'IPVanish', server: 'zrh-c03.ipvanish.com', tunnel: 'IKEv2', status: S.vpn ? 'Connected' : 'Disconnected', remember_credential: true }],
  updated_ms: now(),
});

export const airpods = (): AirPodsTopic => ({
  connected: true,
  name: 'AirPods Pro',
  left: { percent: 84, charging: false },
  right: { percent: 79, charging: false },
  case: { percent: 62, charging: false },
  min_percent: 79,
});

export const usageAi = (): UsageAiTopic => {
  const pool = (remaining: number) => ({ remaining_pct: remaining, used_pct: 100 - remaining, models: 3, reset: null });
  return {
    codex: { available: true, hourly: { used_percent: 23, window_minutes: 300, resets_at_ms: now() + 2.4 * 3600e3 }, weekly: { used_percent: 41, window_minutes: 10080, resets_at_ms: now() + 3.2 * 86400e3 }, plan: 'pro' },
    antigravity: { available: true, pools: { gemini_pro: pool(72), gemini_flash: pool(94), claude_gpt: pool(58) } },
    gemini: pool(72),
    gemini_flash: pool(94),
    claude: pool(58),
    updated_ms: now() - 60e3,
  };
};

export const shortcuts = (): ShortcutsTopic => {
  const sc = (id: string, name: string, icon: string, color: string, actions: { action: string; args?: Record<string, unknown> }[], order: number) => ({ id, name, icon, color, actions, order, created_ms: BOOT, updated_ms: BOOT, last_run_ms: null, last_result: null, dangerous: false });
  return {
    shortcuts: [
      sc('s1', 'Movie night', 'film', '#f97316', [{ action: 'display.set_brightness', args: { value: 0.3 } }, { action: 'audio.set_volume', args: { value: 0.6 } }], 0),
      sc('s2', 'Focus', 'focus', '#6366f1', [{ action: 'perf.set_mode', args: { mode: 'silent' } }], 1),
      sc('s3', 'Leaving', 'lock', '#ef4444', [{ action: 'media.pause' }, { action: 'power.lock' }], 2),
    ],
    updated_ms: now(),
  };
};

export const automations = (): AutomationsTopic => ({ automations: [], updated_ms: now() });

// --- AI briefing (derived from the live state so it never contradicts the cards)

export function briefing(): AiBriefing {
  const cal = calendar().next;
  const pk = packages().total_updates;
  const mins = cal ? Math.max(1, Math.round((cal.start_ms - now()) / 60e3)) : 0;
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const bullets = [
    S.minerOn
      ? `Miner has been steady for ${Math.round((now() - S.minerStarted) / 3600e3)} h at ${(S.prlHash / 1e6).toFixed(1)} MH/s — about $${((S.prlHash / 28.4e6) * 3.42).toFixed(2)} a day.`
      : 'Miner is stopped; the GPU is idle.',
    cal ? `${cal.title} ${mins < 60 ? `in ${mins} min` : `at ${new Date(cal.start_ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}${cal.location ? ` · ${cal.location}` : ''}.` : 'Nothing else on your calendar today.',
    `${pk} updates are waiting, including a Windows cumulative update that needs a restart.`,
  ];
  return {
    text: `${greet}. Your PC is healthy and running cool — CPU near ${Math.round(S.cpu)}%, GPU at ${Math.round(S.gpuTemp)}°C under the miner.`,
    bullets,
    generated_ms: S.briefingAt,
    model: 'gemini-3-flash',
    kind: 'status',
  };
}

// --- timeline

export function timeline(): TimelineEntry[] {
  const e = (min: number, source: string, level: TimelineEntry['level'], title: string, detail?: string): TimelineEntry => ({ id: `t${min}`, ts: now() - min * 60e3, source, level, title, detail });
  return [
    e(3, 'ai', 'info', 'Briefing refreshed'),
    e(14, 'packages', 'info', '11 updates available', 'winget 5 · apt 3 · npm 1 · Windows Update 1'),
    e(52, 'auth', 'success', 'iPhone connected'),
    e(118, 'miner', 'success', 'Miner started', 'Pearl · RTX 5080 Laptop'),
    e(240, 'perf', 'info', 'Performance mode → Balanced'),
    e(380, 'power', 'warning', 'Woke from sleep', 'Lid opened'),
    e(1440, 'packages', 'success', 'Upgraded 4 packages', 'winget'),
  ];
}

// ------------------------------------------------------------------------------------------ history

function histPoint(ts: number): HistPoint {
  return { ts, cpu: round(S.cpu), mem: round(S.mem * 100), cpu_temp: round(S.cpuTemp), gpu: Math.round(S.gpu), gpu_temp: Math.round(S.gpuTemp), gpu_power: S.minerOn ? 68 : 9, rx_bps: Math.round(S.rx), tx_bps: Math.round(S.tx), battery: Math.round(S.battery), battery_w: 0 };
}

/** One simulation step (≈ every 2 s). */
export function step() {
  // occasional bursts of CPU activity (a build, a browser tab) then decay back to idle
  if (Math.random() < 0.06) S.cpuTarget = rnd(35, 70);
  else S.cpuTarget += (12 - S.cpuTarget) * 0.18;
  S.cpu = walk(S.cpu, S.cpuTarget, 2, 100, 6, 0.35);
  S.gpu = S.minerOn ? walk(S.gpu, 97, 80, 100, 2.5) : walk(S.gpu, 4, 0, 30, 3);
  S.mem = walk(S.mem, 0.46 + S.cpu / 900, 0.3, 0.9, 0.006);
  const tCpu = 44 + S.cpu * 0.42 + (S.perfMode === 'turbo' ? 4 : S.perfMode === 'silent' ? -3 : 0);
  S.cpuTemp = walk(S.cpuTemp, tCpu, 35, 100, 1.2, 0.25);
  S.gpuTemp = S.minerOn ? walk(S.gpuTemp, S.perfMode === 'silent' ? 70 : 66, 40, 90, 0.9, 0.15) : walk(S.gpuTemp, 44, 35, 90, 0.8, 0.12);
  S.rx = Math.random() < 0.08 ? rnd(8e6, 42e6) : walk(S.rx, 1.4e6, 0.05e6, 80e6, 0.6e6, 0.4);
  S.tx = Math.random() < 0.05 ? rnd(2e6, 9e6) : walk(S.tx, 0.25e6, 0.02e6, 20e6, 0.15e6, 0.4);
  if (S.plugged && S.battery < S.chargeLimit) S.battery = Math.min(S.chargeLimit, S.battery + 0.02);
  if (S.minerOn) {
    S.prlHash = walk(S.prlHash, 28.4e6, 24e6, 31e6, 0.35e6, 0.2);
    if (Math.random() < 0.35) S.accepted += 1;
    if (Math.random() < 0.004) S.rejected += 1;
    S.sessionPrl += 0.00079;
    S.unpaidPrl += 0.00079;
    S.totalMining += 2;
  }
  S.history.push(histPoint(now()));
  if (S.history.length > 400) S.history.splice(0, S.history.length - 400);
}

/** Seed ~10 min of plausible history so charts aren't empty on first open. */
export function seedHistory() {
  const n = 300;
  const t0 = now() - n * 2000;
  for (let i = 0; i < n; i++) {
    step();
    S.history[S.history.length - 1].ts = t0 + i * 2000;
  }
}

export const TOPICS: Record<string, () => unknown> = {
  system,
  perf,
  power,
  network,
  media,
  audio,
  display,
  camera: viewer,
  mic: viewer,
  screen: viewer,
  windows,
  miner,
  packages,
  weather,
  calendar,
  vpn,
  airpods,
  'usage.ai': usageAi,
  shortcuts,
  automations,
  'ai.briefing': briefing,
};

/** Topic → push cadence in ms (0 = on change only). */
export const CADENCE: Record<string, number> = {
  system: 2000,
  miner: 3000,
  network: 15000,
  media: 5000,
  calendar: 60000,
  'ai.briefing': 0,
};
