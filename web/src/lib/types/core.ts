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
  | 'power' | 'files' | 'network' | 'speedtest' | 'wol' | 'media' | 'audio' | 'brightness' | 'clipboard' | 'notify'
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

/**
 * Severity used by timeline, alerts and automations. The agent sends `warning`; `warn` is the
 * legacy spelling (still accepted on input, and sent by older agents). Use `normLevel()` from
 * `$lib/core/timeline` to fold `warn` into `warning` before comparing.
 */
export type Level = 'info' | 'success' | 'warning' | 'warn' | 'error';

export interface TimelineEntry {
  id: string;
  ts: number;
  source: string;
  level: Level;
  title: string;
  detail?: string;
  /** Optional deep link / extra data some sources attach. */
  data?: unknown;
}

/** `GET /timeline?limit=&before=&source=` (older agents returned a bare array). */
export interface TimelineResponse {
  entries: TimelineEntry[];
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


/** Hub `alert` topic (emit): agent-wide notifications surfaced as toasts. */
export interface AlertEvent {
  level: Level;
  title: string;
  body?: string;
  source?: string;
}

// Topic payload types live in the module files — import them from there:
//   system.ts   SystemSample (`system`), PerfState (`perf`), PowerState (`power`), NetworkStatus (`network`)
//   desktop.ts  MediaState (`media`), AudioState (`audio`), DisplayState (`display`), ViewerState (`camera`/`mic`/`screen`)
//   miner.ts    MinerStatus (`miner`)          packages.ts  PackagesTopic (`packages`)
//   extras.ts   WeatherTopic, CalendarTopic, VpnTopic, AirPodsTopic, UsageAiTopic, ShortcutsTopic, AutomationsTopic
//   ai.ts       AiBriefing (`ai.briefing`), Proposal, AiStatus
