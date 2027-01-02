// Types for the system module (crates/ao-system). See docs/API.md "System (`ao-system`)".
// Units: bytes for memory/disk sizes, bits per second for throughput, ms epoch for timestamps.

// ───────────── telemetry: topic `system`, GET /system ─────────────

export interface GpuInfo {
	index: number;
	name: string;
	usage: number | null; // %
	mem_used: number | null; // bytes
	mem_total: number | null; // bytes
	temp_c: number | null;
	power_w: number | null;
	power_limit_w: number | null;
	fan_pct: number | null;
	clock_mhz: number | null;
	mem_clock_mhz: number | null;
	source: 'nvml' | 'nvidia-smi';
}

export type BatteryState = 'charging' | 'discharging' | 'full' | 'empty' | 'idle' | 'unknown';

export interface BatteryInfo {
	percent: number;
	state: BatteryState;
	plugged: boolean;
	time_to_empty_s: number | null;
	time_to_full_s: number | null;
	power_w: number | null; // absolute charge/discharge rate
	health_pct: number | null; // full / design capacity
	cycles: number | null;
	design_wh: number | null;
	full_wh: number | null;
	energy_wh: number | null;
	voltage_v: number | null;
	temp_c: number | null;
	vendor: string | null;
	model: string | null;
}

export interface FanReading {
	name: string; // "CPU" | "GPU" | sensor label
	rpm: number;
}

export interface CpuSample {
	usage: number; // %
	per_core: number[]; // %
	freq_mhz: number;
	name: string;
	cores: number | null; // physical
	threads: number;
	temp_c: number | null;
}

export interface MemSample {
	used: number;
	total: number;
	available: number;
	percent: number;
	swap_used: number;
	swap_total: number;
}

export interface DiskSample {
	name: string;
	mount: string;
	used: number;
	total: number;
	fs: string;
	removable: boolean;
	/** Bytes/s since the previous sample (0 where the OS doesn't report it; absent on older agents). */
	read_bytes_s?: number;
	write_bytes_s?: number;
}

export interface TopProc {
	pid: number;
	name: string;
	cpu: number; // % of the whole machine
	mem: number; // bytes
}

export interface SystemSample {
	ts: number;
	cpu: CpuSample;
	mem: MemSample;
	gpu: GpuInfo[];
	disks: DiskSample[];
	net: { rx_bps: number; tx_bps: number };
	battery: BatteryInfo | null;
	fans: FanReading[];
	uptime_s: number;
	process_count: number;
	load: { one: number; five: number; fifteen: number } | null; // unix only
	top: { cpu: TopProc[]; mem: TopProc[] };
	/** Machine-wide disk throughput, bytes/s (absent on older agents). */
	disk_io?: { read_bytes_s: number; write_bytes_s: number };
	/** Seconds since the last keyboard/mouse input; null on Linux (absent on older agents). */
	idle_s?: number | null;
}

/** GET /system/history?points=&since= */
export interface HistPoint {
	ts: number;
	cpu: number;
	mem: number; // %
	cpu_temp: number | null;
	gpu: number | null; // % (first GPU)
	gpu_temp: number | null;
	gpu_power: number | null;
	rx_bps: number;
	tx_bps: number;
	battery: number | null; // %
	battery_w: number | null;
}

export interface SystemHistory {
	window_ms: number; // 600000
	points: HistPoint[]; // oldest first, downsampled to ≤ `points` (default 150)
}

/** GET /system/static */
export interface SystemStatic {
	hostname: string;
	os: {
		family: 'windows' | 'linux' | 'macos' | string;
		name: string | null;
		version: string | null;
		build: string | null;
		kernel: string | null;
		arch: string;
		wsl: boolean;
	};
	machine: { vendor: string | null; model: string | null; family: string | null; bios: string | null };
	cpu: { name: string; vendor: string; cores: number | null; threads: number };
	memory: { total: number; swap_total: number };
	gpus: { name: string; vram: number | null; vendor: string; source: string }[];
	boot_time_ms: number | null;
	agent_pid: number;
}

// ───────────── performance & fans: topic `perf`, /perf ─────────────

export type PerfMode = 'silent' | 'balanced' | 'turbo';
export type FanId = 'cpu' | 'gpu';
export type GpuMode = 'eco' | 'standard' | 'ultimate';

export interface CurvePoint {
	temp: number; // °C, 20-100, strictly increasing
	pct: number; // fan duty 0-100, non-decreasing
}

export interface FanCurve {
	points: CurvePoint[] | null; // effective curve (custom or BIOS default)
	custom: boolean;
	default: CurvePoint[] | null; // BIOS default for the mode
}

export interface PerfState {
	mode: PerfMode | null;
	mode_source: 'alwayson' | 'bios' | 'os' | 'unknown';
	modes: PerfMode[]; // empty → not supported
	backend: 'asus' | 'windows_power_mode' | 'platform_profile' | null;
	os_power_mode: PerfMode | null;
	charge_limit: number | null;
	charge_limit_supported: boolean;
	charge_limit_range: [number, number];
	gpu_mode: GpuMode | null;
	gpu_mode_supported: boolean;
	fan_curves_supported: boolean;
	fan_boost_supported?: boolean;
	curves: { mode: PerfMode; cpu: FanCurve; gpu: FanCurve } | null; // for the current mode
	custom_curve_modes: PerfMode[];
	sync_windows_power_mode: boolean;
	applied?: boolean; // only on POST /perf/curves: written to hardware now (curve's mode is active)
}

export interface CurveLimits {
	points: number;
	min_temp: number;
	max_temp: number;
	min_last_pct: number;
	hot_temp: number;
	hot_min_pct: number;
}

/** GET /perf/curves?mode= */
export interface PerfCurves {
	mode: PerfMode;
	cpu: FanCurve;
	gpu: FanCurve;
	limits: CurveLimits;
}

// ───────────── processes ─────────────

export interface ProcInfo {
	pid: number;
	parent: number | null;
	name: string;
	cpu: number; // % of the whole machine
	mem: number; // bytes
	user: string | null;
	exe: string | null;
	start_time_ms: number | null;
	status: string;
}

export interface ProcGroup {
	name: string;
	count: number;
	cpu: number;
	mem: number;
	pids: number[];
	exe: string | null;
	user: string | null;
}

export type ProcessSort = 'cpu' | 'mem' | 'name' | 'pid' | 'start' | 'count';

export type ProcessList =
	| { total: number; grouped: false; processes: ProcInfo[] }
	| { total: number; grouped: true; groups: ProcGroup[] };

export interface KillResult {
	pid: number;
	name: string;
	killed: boolean;
	error: string | null;
}

export interface KillByNameResult {
	name: string;
	killed: number;
	results: KillResult[];
}

// ───────────── power: topic `power`, /power ─────────────

export type PowerOp = 'lock' | 'sleep' | 'hibernate' | 'restart' | 'shutdown' | 'logout' | 'display_off';

export interface PowerState {
	supported: boolean;
	actions: PowerOp[];
	scheduled: PowerScheduled | null;
	keep_awake: { active: boolean; until_ms: number | null; display: boolean; since_ms: number | null };
}

export interface PowerScheduled {
	action: PowerOp;
	at_ms: number;
	in_s: number;
	/** Original delay (for a progress ring); absent on older agents. */
	delay_s?: number;
	/** When the schedule was made. */
	scheduled_ms?: number;
}

/** `GET /power/plans` (cap `power_plans`). Windows: scheme GUIDs; Linux: power-profiles-daemon names. */
export interface PowerPlan {
	id: string;
	name: string;
	active: boolean;
}
export interface PowerPlans {
	plans: PowerPlan[];
	active: string | null;
}

// ───────────── network: topics `network`, `network.speedtest` ─────────────

export type IfaceKind = 'ethernet' | 'wifi' | 'cellular' | 'loopback' | 'virtual' | 'vpn' | 'other';

export interface Iface {
	name: string;
	description: string | null;
	kind: IfaceKind;
	up: boolean;
	mac: string | null;
	ipv4: string[]; // CIDR, e.g. "192.168.1.20/24"
	ipv6: string[];
	gateway: string | null;
	dns: string[];
	speed_mbps: number | null;
	default: boolean;
}

export interface WifiInfo {
	ssid: string | null;
	signal: number | null; // 0-100 %
	bssid: string | null;
	radio: string | null;
	band: string | null;
	channel: number | null;
	rx_mbps: number | null;
	tx_mbps: number | null;
	auth: string | null;
	state: string | null;
	interface: string | null;
}

export interface PublicIp {
	ip: string;
	country: string | null;
	colo: string | null;
	fetched_ms: number;
}

export interface NetworkStatus {
	online: boolean;
	interfaces: Iface[];
	default_interface: string | null;
	local_ip: string | null;
	gateway: string | null;
	dns: string[];
	wifi: WifiInfo | null;
	ssid: string | null;
	signal: number | null;
	public_ip: string | null;
	public: PublicIp | null;
	latency_ms: number | null; // TCP connect to 1.1.1.1:443
	ts: number;
}

export interface PingResult {
	host: string;
	sent: number;
	received: number;
	loss_pct: number;
	times_ms: number[];
	min_ms: number | null;
	avg_ms: number | null;
	max_ms: number | null;
	ip: string | null;
}

export interface ArpEntry {
	ip: string;
	mac: string;
	kind: string; // dynamic | static | reachable | stale ...
	iface: string | null;
}

export type SpeedPhase = 'idle' | 'ping' | 'down' | 'up' | 'done' | 'error';

export interface SpeedState {
	running: boolean;
	phase: SpeedPhase;
	ping_ms: number | null;
	jitter_ms: number | null;
	down_mbps: number | null; // live estimate while phase === 'down'
	up_mbps: number | null;
	progress: number; // 0-1
	server: string | null; // e.g. "Cloudflare ORD"
	error: string | null;
	started_ms: number | null;
	finished_ms: number | null;
}

export interface WolResult {
	ok: true;
	mac: string;
	broadcast: string;
	port: number;
}

// ───────────── files ─────────────

export interface FileRoot {
	id: string; // home | recent | desktop | documents | downloads | pictures | videos | music | "drive:<mount>" | wsl
	name: string;
	path: string | null; // null for virtual roots (recent)
	kind: 'folder' | 'recent' | 'drive' | 'removable' | 'wsl' | string;
	total: number | null;
	free: number | null;
}

export interface FileRoots {
	quick: FileRoot[];
	drives: FileRoot[];
	other: FileRoot[];
	home: string | null;
	separator: '/' | '\\';
}

export interface FileEntry {
	name: string;
	path: string; // absolute, canonical
	kind: 'dir' | 'file' | 'symlink';
	size: number | null;
	modified_ms: number | null;
	hidden: boolean;
	ext: string | null; // lowercase, no dot
	mime: string | null;
}

export interface FileList {
	path: string;
	parent: string | null;
	entries: FileEntry[];
}

/** `GET /files/search?path=&q=&hidden=&limit=&depth=`; best matches first. */
export interface FileSearchResult {
	path: string;
	query: string;
	results: FileEntry[];
	scanned: number;
	/** Hit the 8 s / 200k-entry / `limit` cap. */
	truncated: boolean;
	elapsed_ms: number;
}

export interface UploadResult {
	uploaded: { name: string | null; path: string; size: number }[];
}

export interface DeleteResult {
	ok: true;
	deleted: number;
	permanent: boolean;
}
