// Types for the packages module (crates/ao-packages). See docs/API.md "Packages (`ao-packages`)".

export type PackageManagerId =
	| 'winget'
	| 'winupdate'
	| 'apt'
	| 'cargo'
	| 'npm'
	| 'pnpm'
	| 'rustup'
	| 'agy'
	| 'brew'
	| 'rustup-wsl'
	| 'cargo-wsl'
	| 'npm-wsl'
	| 'pnpm-wsl'
	| 'agy-wsl'
	| (string & {});

export interface PackageUpdate {
	id: string;
	name: string;
	current: string;
	latest: string;
	/** winget source (`winget` / `msstore`), apt suite, `crates.io`… */
	source?: string;
	/** winget: needs explicit targeting (pinned / excluded from `upgrade --all`). */
	explicit?: boolean;
	/** winget truncated the id with "…" – can't be upgraded individually. */
	truncated?: boolean;
	/** Extra info (Windows Update KB / size, rustup toolchain…). */
	detail?: string;
}

export interface ManagerFeatures {
	check: boolean;
	upgrade_selected: boolean;
	search: boolean;
	install: boolean;
	uninstall: boolean;
}

export interface PackageManagerStatus {
	id: PackageManagerId;
	name: string;
	/** `host` = native on the agent OS, `linux` = inside WSL (Windows host) or native Linux. */
	side: 'host' | 'linux' | null;
	available: boolean;
	checking: boolean;
	updates: PackageUpdate[];
	error?: string;
	version?: string;
	last_check_ms: number | null;
	features: ManagerFeatures;
	/** Running job for this manager. */
	busy_job?: string;
}

export type PackageJobStatus = 'running' | 'success' | 'partial' | 'failed' | 'cancelled';

export interface PackageStepResult {
	label: string;
	pkgs: string[];
	ok: boolean;
	code: number;
}

export interface PackageJob {
	id: string;
	manager: PackageManagerId;
	kind: 'upgrade' | 'install' | 'uninstall';
	ids: string[];
	status: PackageJobStatus;
	started_ms: number;
	finished_ms: number | null;
	steps_total: number;
	steps_done: number;
	current: string | null;
	results: PackageStepResult[];
	/** Only filled by `GET /packages/jobs/{id}` (and history entries). */
	log_tail: string[];
}

export type PackageJobBrief = Pick<
	PackageJob,
	'id' | 'manager' | 'kind' | 'status' | 'started_ms' | 'finished_ms' | 'steps_total' | 'steps_done' | 'current'
>;

/** Hub topic `packages` and `GET /packages`. */
export interface PackagesTopic {
	managers: PackageManagerStatus[];
	total_updates: number;
	last_check_ms: number | null;
	checking: boolean;
	/** The running job, else the most recent one. */
	job: PackageJobBrief | null;
	jobs: PackageJob[];
	upgrade_all_running: boolean;
}

/** Hub topic `packages.log` (emit). */
export interface PackagesLogLine {
	job: string;
	line: string;
	/** `meta` = agent-generated progress lines ("▶ step", "✓ exit code 0", "cancelled"). */
	stream: 'stdout' | 'stderr' | 'meta';
}

export interface PackageSearchHit {
	id: string;
	name: string;
	version: string;
	source?: string;
	description?: string;
}

// ---- request bodies
export interface PackagesCheckReq {
	manager?: PackageManagerId;
	/** Wait for completion and return the snapshot. */
	wait?: boolean;
}
export interface PackagesUpgradeReq {
	manager: PackageManagerId;
	ids?: string[];
}
export interface PackagesInstallReq {
	manager: PackageManagerId;
	id: string;
	source?: string;
	/** Required (true) for uninstall. */
	confirm?: boolean;
}
export interface JobResponse {
	job: string;
}
export interface UpgradeAllResponse {
	ok: boolean;
	/** Managers queued (run sequentially). */
	managers: PackageManagerId[];
}
