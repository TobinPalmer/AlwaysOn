// Types for the miner module (crates/ao-miner). See docs/API.md "Miner (`ao-miner`)" and docs/MINER.md.

export type MinerCoinId = 'prl' | 'erg' | 'xmr';

/** Overall / per-coin state. */
export type MinerState =
	| 'mining'
	| 'stopped'
	| 'paused'
	| 'starting'
	| 'stopping'
	| 'retrying'
	| 'cooling'
	| 'failed'
	| 'unavailable'
	| 'offline';

export interface MinerCoinEarnings {
	session: number | null; // coins earned since mining started (pool balance+paid delta)
	today: number | null;
	unpaid: number | null;
	lifetime: number | null;
	session_usd: number | null;
	today_usd: number | null;
	unpaid_usd: number | null;
}

export interface MinerCoin {
	id: MinerCoinId | string;
	symbol: string; // "PRL"
	name: string; // "Pearl"
	algo: string; // bzminer algo: pearl | ergo | randomx
	device: 'gpu' | 'cpu';
	state: MinerState;
	running: boolean;
	/** A BzMiner session not started by AlwaysOn (e.g. the old `pearl` script); controlled via its API only. */
	external: boolean;
	pid: number | null; // Linux pid of the launcher (WSL on Windows)
	desired: boolean; // user wants it mining
	paused: boolean; // user-paused
	enabled: boolean;
	wallet_configured: boolean;
	hashrate: number | null; // H/s (null unless mining)
	hashrate_unit: 'H/s';
	hashrate_text: string | null; // "28.4 MH/s" in the coin's display unit
	display_unit: string;
	accepted: number | null;
	rejected: number | null;
	stale: number | null;
	pool: string; // host
	pool_url: string;
	connected: boolean | null;
	latency_ms: number | null;
	worker: string;
	api_port: number;
	power_w: number | null;
	temp_c: number | null;
	efficiency: number | null; // H/W
	efficiency_text: string | null;
	uptime_s: number | null;
	restarts: number;
	next_retry_ms: number | null;
	error: string | null;
	hashrate_drop: boolean;
	/** While `hashrate_drop`: detection time, baseline H/s, % below baseline (absent on older agents). */
	hashrate_drop_info?: { since_ms: number; baseline: number; pct: number } | null;
	price_usd: number | null;
	est_daily_usd: number | null;
	earnings: MinerCoinEarnings | null;
}

export interface MinerGpu {
	name: string | null;
	temp_c: number | null;
	hotspot_c: number | null;
	/** Memory-junction temperature; null on most GeForce cards (absent on older agents). */
	mem_temp_c?: number | null;
	power_w: number | null;
	power_limit_w: number | null;
	fan_pct: number | null;
	usage: number | null; // %
	core_mhz: number | null;
	mem_mhz: number | null;
	vram_used_mib: number | null;
	vram_total_mib: number | null;
	temp_limit_c: number;
}

export type MinerThermalState = 'normal' | 'reducing' | 'cooling' | 'stopped';

export interface MinerThermal {
	state: MinerThermalState;
	sensor: 'gpu' | 'cpu';
	level: number; // duty-cycle stage (0 = none)
	temp_c: number | null;
	reduce_c: number;
	stop_c: number;
	until_ms: number | null; // when the current pause/stop ends (estimate)
	message: string | null;
}

export interface MinerRules {
	enabled: boolean;
	allowed: boolean;
	hold_reason: string | null; // e.g. "outside mining schedule", "on battery", "game running: eldenring.exe"
	idle_s: number | null;
	on_ac: boolean | null;
	schedule_active: boolean;
}

export interface MinerCoinEarningsDetail {
	session: number | null;
	session_usd: number | null;
	today: number | null;
	today_usd: number | null;
	unpaid: number | null;
	unpaid_usd: number | null;
	lifetime: number | null;
	lifetime_usd: number | null;
	paid: number | null;
	price_usd: number | null;
	est_daily_usd: number | null;
	min_payout: number | null;
}

export interface MinerEarnings {
	session: Record<string, number | null>; // per coin, coins
	session_usd: number | null;
	today: Record<string, number | null>;
	today_usd: number | null;
	unpaid: Record<string, number>;
	unpaid_usd: number | null;
	lifetime_usd: number | null;
	price_usd: Record<string, number>;
	daily_usd_estimate: number; // gross, from hashrate + network stats
	electricity_daily_usd: number;
	net_daily_usd: number;
	electricity_usd_per_kwh: number;
	by_coin: Record<string, MinerCoinEarningsDetail>;
	pool_updated_ms: number | null;
	price_updated_ms: number | null;
	error: string | null;
}

/** Topic `miner` (every 3 s, 1 s during transitions) and `GET /miner`. */
export interface MinerStatus {
	state: MinerState;
	message: string | null;
	vpn_start_message?: string | null;
	coins: MinerCoin[];
	gpu: MinerGpu;
	cpu: { temp_c: number | null; temp_limit_c: number };
	power_w: number | null; // miner power incl. extra_watts
	earnings: MinerEarnings;
	uptime_s: number | null;
	session_started_ms: number | null;
	total_mining_seconds: number;
	can_start: boolean;
	can_stop: boolean;
	thermal: MinerThermal; // worst of gpu/cpu
	thermal_gpu: MinerThermal;
	thermal_cpu: MinerThermal;
	rules: MinerRules;
	binary_ok: boolean | null;
	/** Python-project import state (absent on older agents). */
	legacy?: MinerLegacyStatus;
	updated_ms: number;
}

/** `MinerStatus.legacy`: all but `imported` are null until an import found something. */
export interface MinerLegacyStatus {
	imported: boolean;
	imported_ms: number | null;
	mining_seconds: number | null;
	history_points: number | null;
	fields: number | null;
	coins: string[] | null;
}

/** `GET /miner/history?range=1h|6h|24h|7d|30d` */
export type MinerHistoryRange = '1h' | '6h' | '24h' | '7d' | '30d';

export interface MinerHistoryPoint {
	ts: number; // unix ms (bucket start)
	hashrate?: Record<string, number>; // H/s per coin
	accepted?: Record<string, number>;
	gpu_temp_c?: number;
	cpu_temp_c?: number;
	power_w?: number;
	est_daily_usd?: number;
	net_daily_usd?: number;
	unpaid_usd?: number;
	earned?: Record<string, number>; // pool balance+paid per coin (coins)
}

export interface MinerHistory {
	range: MinerHistoryRange;
	from_ms: number;
	to_ms: number;
	step_s: number;
	points: MinerHistoryPoint[];
}

/** `GET /miner/earnings` */
export interface MinerPayment {
	ts: number; // unix seconds
	tx: string;
	amount: number; // coins
	fee: number;
}

export interface MinerPoolWorker {
	name: string;
	hashrate: number | null;
	last_share: number | null; // unix seconds
}

export interface MinerAccount {
	balance: number;
	paid: number;
	total: number;
	hashrate: number | null; // pool-side H/s
	last_share: number | null;
	shares_good: number | null;
	workers: MinerPoolWorker[];
	payments: MinerPayment[]; // newest first
}

export interface MinerNetwork {
	hashps: number;
	block_seconds: number;
	reward: number;
	pool_fee: number;
	min_payout: number | null;
}

export interface MinerEarningsCoin {
	id: string;
	symbol: string;
	name: string;
	wallet_configured: boolean;
	pool: string;
	pool_api: string | null;
	price_usd: number | null;
	network: MinerNetwork | null;
	account: MinerAccount | null;
	balance_usd: number | null;
	paid_usd: number | null;
	total_usd: number | null;
	fetched_ms: number | null;
	error: string | null;
}

export interface MinerEarningsReport {
	coins: MinerEarningsCoin[];
	price_updated_ms: number;
	market_error: string | null;
}

/** Topic `miner.log` and `GET /miner/log?lines=&coin=` → `{lines: MinerLogLine[]}` */
export interface MinerLogLine {
	ts: number;
	coin: string;
	stream: 'stdout' | 'stderr';
	line: string; // wallet addresses redacted
}

// ---- config (`GET/PUT /miner/config`, `[miner]` in config.toml) ----

export interface MinerCoinConfig {
	enabled: boolean;
	wallet: string;
	pool: string; // stratum+tcp://host:port
	api_port: number;
	worker: string;
	gpu_intensity: number; // 0 = BzMiner default
	cpu_threads: number; // 0 = auto
	cpu_reserve_threads: number;
	extra_args: string[];
}

export interface MinerThermalConfig {
	enabled: boolean;
	gpu_reduce_c: number;
	gpu_stop_c: number;
	cpu_reduce_c: number;
	cpu_stop_c: number;
	sustain_seconds: number;
	cooldown_seconds: number;
	resume_margin_c: number;
}

export interface MinerRestartConfig {
	limit: number;
	base_seconds: number;
	max_seconds: number;
	disconnect_seconds: number;
	healthy_reset_seconds: number;
}

export interface MinerScheduleWindow {
	days: string[]; // mon..sun; empty = every day
	start: string; // HH:MM
	end: string; // HH:MM (may wrap past midnight)
}

export interface MinerRulesConfig {
	enabled: boolean;
	require_idle: boolean; // Windows only
	idle_minutes: number;
	require_ac_power: boolean;
	windows: MinerScheduleWindow[];
	pause_processes: string[];
	gpu_busy_pct: number; // 0 = off
	resume_delay_seconds: number;
}

export interface MinerActionHook {
	id: string; // action id, e.g. "fans.set_mode"
	args: Record<string, unknown>;
}

export interface MinerConfig {
	enabled: boolean;
	bzminer_path: string;
	api_host: string;
	auto_start: boolean;
	cyberghost_on_start?: boolean;
	vpn_on_start_name?: string | null;
	resume_after_restart: boolean;
	default_coins: string[];
	coins: Record<string, MinerCoinConfig>;
	thermal: MinerThermalConfig;
	restart: MinerRestartConfig;
	rules: MinerRulesConfig;
	electricity_usd_per_kwh: number;
	extra_watts: number;
	pool_refresh_seconds: number;
	market_refresh_seconds: number;
	notify_desktop: boolean;
	on_start_action: MinerActionHook | null;
	on_stop_action: MinerActionHook | null;
	legacy: { dir: string; imported: boolean };
}

/** `PUT /miner/config` response. */
export interface MinerConfigSaved {
	ok: true;
	config: MinerConfig;
	restarted: string[];
}

/** `POST /miner/import-legacy` response. */
export interface MinerLegacyImport {
	found: boolean;
	coins: string[]; // coin ids that got settings
	fields: number; // number of settings imported
	mining_seconds: number | null;
	history_points: number;
}
