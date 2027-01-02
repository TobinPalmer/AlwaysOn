// Types for the extras module (crates/ao-extras): weather, calendar, AI usage, VPN, Bluetooth/AirPods,
// automations, shortcuts, remote shell. See docs/API.md "Extras (`ao-extras`)".

// ------------------------------------------------------------------ weather (topic `weather`)

export interface WeatherLocation {
	latitude: number;
	longitude: number;
	name: string;
	source: 'config' | 'ipwho.is' | 'ip-api' | string;
	fetched_ms: number;
}

export interface WeatherCurrent {
	time: string; // local ISO without offset (Open-Meteo, `timezone`)
	temp: number;
	feels_like: number;
	humidity: number;
	precip: number;
	code: number; // WMO weather code
	condition: string; // "Partly cloudy"
	icon: string; // icon key, e.g. "partly-cloudy-day"
	cloud_cover: number;
	wind: number;
	wind_dir: number;
	gust: number;
	pressure: number;
	visibility: number;
	uv: number;
	is_day: boolean;
}

export interface WeatherHour {
	time: string;
	temp: number;
	feels_like: number;
	precip_prob: number;
	precip: number;
	code: number;
	condition: string;
	icon: string;
	wind: number;
	humidity: number;
	uv: number;
}

export interface WeatherDay {
	date: string; // YYYY-MM-DD
	code: number;
	condition: string;
	icon: string;
	max: number;
	min: number;
	sunrise: string;
	sunset: string;
	precip_prob: number;
	precip_sum: number;
	uv_max: number;
	wind_max: number;
}

export interface WeatherAqi {
	us_aqi: number | null;
	category: 'Good' | 'Moderate' | 'Unhealthy for sensitive groups' | 'Unhealthy' | 'Very unhealthy' | 'Hazardous' | null | (string & {});
	pm2_5: number | null;
	pm10: number | null;
	ozone: number | null;
	no2: number | null;
}

export interface WeatherTopic {
	location: WeatherLocation;
	units: { temp: '°F' | '°C'; wind: 'mph' | 'km/h'; precip: 'in' | 'mm'; system: 'imperial' | 'metric' };
	timezone: string;
	current: WeatherCurrent;
	today: WeatherDay | null;
	hourly: WeatherHour[]; // next 24 h
	daily: WeatherDay[]; // 7 days
	aqi: WeatherAqi | null;
	updated_ms: number;
	error?: string;
}

// ------------------------------------------------------------------ calendar (topic `calendar`)

export interface CalendarEvent {
	id: string;
	title: string;
	/** RFC 3339 with offset, or YYYY-MM-DD for all-day events. */
	start: string;
	/** Exclusive end, same format as start. */
	end: string;
	all_day: boolean;
	location?: string;
	url?: string;
	calendar: string;
	color?: string;
	start_ms: number;
	end_ms: number;
}

export interface CalendarSource {
	name: string;
	kind: 'zebar' | 'ics';
	ok: boolean;
	count: number;
	error?: string;
}

export interface CalendarTopic {
	events: CalendarEvent[];
	/** Next upcoming (or in-progress) timed event. */
	next: CalendarEvent | null;
	/** Up to 5 upcoming events (absent on older agents). */
	upcoming?: CalendarEvent[];
	sources: CalendarSource[];
	range: { from_ms: number; to_ms: number };
	updated_ms: number;
}

// ------------------------------------------------------------------ AI usage (topic `usage.ai`)

export interface CodexWindow {
	used_percent: number | null;
	window_minutes: number | null;
	resets_at_ms: number | null;
}

export interface CodexUsage {
	available: boolean;
	/** Smallest window (5 h). */
	hourly?: CodexWindow | null;
	/** Largest window (weekly). */
	weekly?: CodexWindow | null;
	plan?: string | null;
	limit_reached?: string | null;
	/** Timestamp of the session log line the numbers came from. */
	as_of?: string | null;
	credits?: { has_credits: boolean; unlimited: boolean; balance: string };
}

export interface AgyBucket {
	id: string;
	name: string;
	remaining_pct: number;
	used_pct: number;
	reset: unknown | null;
}

export interface AgyPool {
	remaining_pct: number;
	used_pct: number;
	models: number;
	reset: unknown | null;
}

export interface AntigravityUsage {
	available: boolean;
	error?: string;
	description?: string;
	groups?: { name: string; description: string; buckets: AgyBucket[] }[];
	pools?: Partial<Record<'gemini_pro' | 'gemini_flash' | 'claude_gpt', AgyPool>>;
}

export interface UsageAiTopic {
	codex: CodexUsage;
	antigravity: AntigravityUsage;
	/** Shortcuts into antigravity.pools (null when unavailable). */
	gemini: AgyPool | null;
	gemini_flash: AgyPool | null;
	claude: AgyPool | null;
	updated_ms: number;
}

// ------------------------------------------------------------------ VPN (topic `vpn`)

export interface IpVanishStatus {
	installed: boolean;
	connected: boolean;
	protocol?: 'ikev2' | 'wireguard' | 'openvpn' | null;
	country?: string;
	country_code?: string;
	server?: string;
	/** PNG flag from the IPVanish app, base64 (use `data:image/png;base64,…`). */
	flag_png_base64?: string | null;
	requires_windows_dialog?: boolean;
	can_reconnect?: boolean;
	/** Only IKEv2 (Windows RAS) connections can be disconnected by the agent. */
	can_disconnect?: boolean;
}

export interface VpnProfile {
	name: string;
	server: string | null;
	tunnel: string;
	status: 'Connected' | 'Disconnected' | string;
	remember_credential?: boolean;
}

export interface CyberGhostStatus {
	native?: boolean;
	ready: boolean;
	setup: string | null;
	state?: 'Connected' | 'Connecting' | 'Disconnected' | string;
	connected?: boolean;
	remote?: string | null;
	proto?: string | null;
	openvpn_found?: boolean;
	has_ovpn?: boolean;
	has_credentials?: boolean;
}

export interface CyberGhostSettings {
	openvpn_path: string | null;
	block_ipv6: boolean;
	redirect_gateway: boolean;
	disable_dco: boolean;
}

export interface CyberGhostConfig {
	ready: boolean;
	setup: string | null;
	openvpn_found: boolean;
	openvpn_detected_path: string | null;
	data_dir: string;
	has_ovpn: boolean;
	ovpn_content: string;
	ovpn_summary: {
		remote: string | null;
		port: string | null;
		proto: string | null;
		missing_files: string[];
	};
	has_credentials: boolean;
	has_password: boolean;
	username: string;
	extra_files: string[];
	settings: CyberGhostSettings;
}

export interface VpnSettings {
	preferred_vpn: string | null;
	auto_connect_on_boot: boolean;
	interval_s: number;
	idle_interval_s: number;
}

export interface VpnTopic {
	connected: boolean;
	/** Name of the connected VPN (IPVanish or a profile). */
	name: string | null;
	preferred?: string | null;
	ipvanish: IpVanishStatus;
	cyberghost?: CyberGhostStatus | null;
	profiles: VpnProfile[];
	updated_ms: number;
}

export interface VpnActionResponse {
	ok: boolean;
	message?: string;
}

// ------------------------------------------------------------------ Tailscale (cap `tailscale`, /vpn/tailscale)

export interface TailscalePeer {
	id: string;
	/** First label of the MagicDNS name. */
	name: string;
	dns: string;
	/** Lowercased except `iOS`. */
	os: string;
	/** Prefers IPv4. */
	ip: string;
	online: boolean;
	last_seen_ms: number;
	/** DERP region when relayed; null when direct or offline. */
	relay: string | null;
	exit_node_option: boolean;
	is_exit_node: boolean;
	rx_bytes: number;
	tx_bytes: number;
}

/** `GET /vpn/tailscale` (and the up/down/exit-node replies). `installed:false, backend_state:"NoState"` without the CLI. */
export interface TailscaleStatus {
	installed: boolean;
	backend_state: 'Running' | 'Stopped' | 'NeedsLogin' | 'Starting' | 'NoState' | (string & {});
	tailnet: string;
	user: string;
	magic_dns: boolean;
	self: { name: string; os: string; ip: string; dns: string };
	exit_node_id: string | null;
	peers: TailscalePeer[];
}

// ------------------------------------------------------------------ Bluetooth / AirPods

export interface AirPodsPart {
	percent: number | null;
	charging: boolean;
}

/** Topic `airpods` (from the Zebar AirPods helper). */
export interface AirPodsTopic {
	connected: boolean;
	name?: string;
	left?: AirPodsPart | null;
	right?: AirPodsPart | null;
	case?: AirPodsPart | null;
	/** min(left, right) */
	min_percent?: number;
	error?: string;
	stale?: boolean;
}

export interface BluetoothDevice {
	address: string; // AA:BB:CC:DD:EE:FF
	name: string;
	connected: boolean;
	battery: number | null;
	kind: 'classic' | 'le';
}

/** Topic `bluetooth`. */
export interface BluetoothTopic {
	devices: BluetoothDevice[];
	airpods: AirPodsTopic | null;
	updated_ms: number;
}

// ------------------------------------------------------------------ action sequences (shared)

export interface ActionStep {
	/** Action id from GET /actions. */
	action: string;
	args?: Record<string, unknown>;
	delay_s?: number;
	continue_on_error?: boolean;
}

export interface StepResult {
	action: string;
	ok: boolean;
	result?: unknown;
	error?: string;
}

export interface RunResult {
	ok: boolean;
	ts: number;
	duration_ms: number;
	reason: string;
	steps: StepResult[];
}

// ------------------------------------------------------------------ automations (topic `automations`)

export type CompareOp = '>' | '>=' | '<' | '<=' | '==' | '!=' | 'contains';
export type PowerOn = 'battery' | 'plugged' | 'change';
export type Weekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

export type AutomationTrigger =
	| { type: 'schedule'; cron?: string; time?: string; weekdays?: Weekday[] }
	| { type: 'metric'; path: string; op: CompareOp; value: number | string | boolean; for_s?: number }
	| { type: 'event'; topic: string; level?: string; source?: string; contains?: string }
	| { type: 'power'; on: PowerOn }
	| { type: 'manual' };

export type AutomationCondition =
	| { type: 'metric'; path: string; op: CompareOp; value: number | string | boolean }
	| { type: 'time'; from: string; to: string; weekdays?: Weekday[] }
	| { type: 'power'; on: PowerOn };

export interface Automation {
	id: string;
	name: string;
	description?: string;
	enabled: boolean;
	trigger: AutomationTrigger;
	conditions: AutomationCondition[];
	actions: ActionStep[];
	cooldown_s: number;
	allow_dangerous: boolean;
	/** Also emit an `alert` when it runs. */
	notify?: boolean;
	template?: string;
	created_ms: number;
	updated_ms: number;
	last_run_ms: number | null;
	last_result: RunResult | null;
	run_count: number;
}

/** Body for POST /automations (PUT /automations/{id} accepts any subset). */
export type AutomationInput = Pick<Automation, 'name' | 'trigger' | 'actions'> &
	Partial<Pick<Automation, 'description' | 'enabled' | 'conditions' | 'cooldown_s' | 'allow_dangerous' | 'notify' | 'template'>>;

export interface AutomationsTopic {
	automations: Automation[];
	updated_ms: number;
}

// ------------------------------------------------------------------ shortcuts (topic `shortcuts`)

export interface Shortcut {
	id: string;
	name: string;
	/** Lucide icon name. */
	icon: string;
	/** CSS colour. */
	color: string;
	actions: ActionStep[];
	order: number;
	created_ms: number;
	updated_ms: number;
	last_run_ms: number | null;
	last_result: RunResult | null;
	/** Contains dangerous actions → POST /shortcuts/{id}/run needs { confirm: true }. */
	dangerous: boolean;
}

export type ShortcutInput = Pick<Shortcut, 'name' | 'actions'> & Partial<Pick<Shortcut, 'icon' | 'color' | 'order'>>;

export interface ShortcutsTopic {
	shortcuts: Shortcut[];
	updated_ms: number;
}

// ------------------------------------------------------------------ shell (topics `shell`, `shell.output`)

export type ShellKind = 'powershell' | 'pwsh' | 'cmd' | 'wsl' | 'bash';
export type ShellJobStatus = 'running' | 'success' | 'failed' | 'cancelled' | 'timeout' | 'error';

export interface ShellRunReq {
	shell?: ShellKind; // default powershell on Windows, bash elsewhere
	command: string;
	cwd?: string;
	timeout_s?: number; // default 300, max 3600
	/** Must be true. */
	confirm: true;
	/** Wait and return {job,status,code,output}. */
	wait?: boolean;
}

export interface ShellRunResult {
	job: string;
	status: ShellJobStatus;
	code: number | null;
	output: string;
	truncated: boolean;
}

export interface ShellJob {
	id: string;
	shell: ShellKind;
	command: string;
	cwd: string | null;
	status: ShellJobStatus;
	code: number | null;
	started_ms: number;
	ended_ms: number | null;
	line_count: number;
	/** Only in GET /shell/jobs/{id} (last 2000 lines). */
	lines?: { stream: 'stdout' | 'stderr'; line: string }[];
}

export interface ShellTopic {
	jobs: ShellJob[];
	running: number;
}

/** Topic `shell.output` (emit): a line, or the final `{job, done, status, code}`. */
export type ShellOutput =
	| { job: string; line: string; stream: 'stdout' | 'stderr' }
	| { job: string; done: true; status: ShellJobStatus; code: number | null };
