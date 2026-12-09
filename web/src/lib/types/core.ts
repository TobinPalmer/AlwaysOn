// Core API types (crates/alwayson + ao-core) and abridged hub-topic shapes from docs/API.md.
// Module-specific types live in sibling files written by each module's author
// (system.ts, miner.ts, packages.ts, ...). When a module file defines a richer type, prefer it.

export type ErrorCode = 'bad_request' | 'not_found' | 'unsupported' | 'conflict' | 'unauthorized' | 'internal';

export interface Health {
  ok: boolean;
  app?: string;
  version: string;
}

export type CapName =
  | 'system' | 'gpu' | 'battery' | 'fans' | 'perf' | 'fan_curves' | 'charge_limit' | 'gpu_mode' | 'processes'
  | 'power' | 'files' | 'network' | 'speedtest' | 'media' | 'audio' | 'brightness' | 'clipboard' | 'notify'
  | 'tts' | 'screen' | 'screen_stream' | 'camera' | 'mic' | 'talkback' | 'input' | 'windows' | 'apps' | 'miner'
  | 'packages' | 'ai' | 'weather' | 'calendar' | 'usage' | 'vpn' | 'airpods' | 'automations' | 'shortcuts'
  | 'shell' | 'glazewm' | (string & {});

export interface Info {
  name: string;
  hostname: string;
  os: 'windows' | 'linux' | 'macos' | string;
  version: string;
  started: number;
  caps: Record<string, boolean>;
  wsl?: { enabled: boolean; distro?: string };
}

export interface PairConfirmResponse {
  token: string;
  device: { id: string; name: string };
}

export interface Device {
  id: string;
  name: string;
  created: number;
  last_seen: number;
  user_agent: string;
  current: boolean;
}

export type Level = 'info' | 'success' | 'warn' | 'error';

export interface TimelineEntry {
  id: string;
  ts: number;
  source: string;
  level: Level;
  title: string;
  detail?: string;
}

export interface ActionSpec {
  id: string;
  title: string;
  args: Record<string, unknown> | null;
  dangerous: boolean;
}

export interface ActionResult<T = unknown> {
  ok: boolean;
  result?: T;
}

/** Server → client WebSocket frame. */
export interface WsFrame<T = unknown> {
  t: string;
  d?: T;
  ts?: number;
}

// ---------------------------------------------------------------------------------------------
// Abridged hub topic shapes (docs/API.md "Hub topics"). Optional fields = may be absent per OS.
// ---------------------------------------------------------------------------------------------

export interface SystemTopic {
  cpu: { usage: number; per_core: number[]; freq_mhz: number; name: string; cores: number; threads: number; temp_c?: number | null };
  mem: { used: number; total: number; swap_used: number; swap_total: number };
  gpu: {
    name: string; usage: number; mem_used: number; mem_total: number; temp_c?: number | null; power_w?: number | null;
    power_limit_w?: number | null; fan_pct?: number | null; clock_mhz?: number | null;
  }[];
  disks: { name: string; mount: string; used: number; total: number; fs: string }[];
  net: { rx_bps: number; tx_bps: number };
  battery?: {
    percent: number; state: 'charging' | 'discharging' | 'full' | 'unknown' | string; time_to_empty_s?: number | null;
    time_to_full_s?: number | null; power_w?: number | null; health_pct?: number | null; cycles?: number | null;
    design_wh?: number | null; full_wh?: number | null;
  } | null;
  fans: { name: string; rpm: number }[];
  uptime_s: number;
  process_count: number;
  load?: number[] | null;
}

export interface PerfTopic {
  mode: 'silent' | 'balanced' | 'turbo' | string;
  modes: string[];
  charge_limit?: number | null;
  gpu_mode?: string | null;
}

export interface MediaTopic {
  title: string;
  artist: string;
  album?: string;
  app?: string;
  playing: boolean;
  position_s?: number;
  duration_s?: number;
  artwork_url?: string | null;
  can_play?: boolean;
  can_pause?: boolean;
  can_next?: boolean;
  can_previous?: boolean;
  can_seek?: boolean;
}

export interface AudioTopic {
  volume: number;
  muted: boolean;
  mic_muted?: boolean;
  devices?: { id: string; name: string; default?: boolean }[];
}

export interface DisplayTopic {
  brightness?: number | null;
}

export interface PrivacyTopic {
  active: boolean;
  viewers: string[];
  since_ms?: number | null;
}

export interface MinerCoin {
  id: string;
  symbol: string;
  running: boolean;
  hashrate: number;
  hashrate_unit: string;
  accepted: number;
  rejected: number;
  pool: string;
  algo: string;
}

export interface MinerTopic {
  state: 'stopped' | 'starting' | 'running' | 'paused' | 'error' | string;
  message?: string;
  coins: MinerCoin[];
  gpu?: { temp_c?: number; power_w?: number; fan_pct?: number; usage?: number };
  earnings?: {
    session?: number; today_usd?: number; unpaid?: number; unpaid_usd?: number; price_usd?: number; daily_usd_estimate?: number;
  };
  uptime_s?: number;
  total_mining_seconds?: number;
  can_start?: boolean;
  can_stop?: boolean;
  thermal?: Record<string, unknown>;
}

export interface PackageUpdate {
  id: string;
  name: string;
  current: string;
  latest: string;
}

export interface PackagesTopic {
  managers: { id: string; name: string; available: boolean; checking: boolean; updates: PackageUpdate[] }[];
  last_check_ms?: number;
  job?: { id: string; manager: string; status: string; started_ms: number } | null;
}

export interface BriefingTopic {
  text: string;
  bullets: string[];
  generated_ms: number;
  model?: string;
}

export interface AlertEvent {
  level: Level;
  title: string;
  body?: string;
  source?: string;
}

/** Shapes below are provisional (module-owned); widgets read them defensively. */
export interface WeatherTopic {
  location?: string;
  temp_c: number;
  feels_c?: number;
  condition: string;
  icon?: string;
  high_c?: number;
  low_c?: number;
  precip_pct?: number;
  hourly?: { ts: number; temp_c: number; icon?: string; precip_pct?: number }[];
}

export interface CalendarEvent {
  id: string;
  title: string;
  start_ms: number;
  end_ms: number;
  location?: string;
  calendar?: string;
  all_day?: boolean;
}

export interface CalendarTopic {
  events: CalendarEvent[];
}
