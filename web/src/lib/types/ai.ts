// Types for the AI module (crates/ao-ai). See docs/API.md "AI (`ao-ai`)" and docs/AI.md.

export interface AiModel {
	id: string; // e.g. "gemini-3.8-flash-low"
	name: string; // display name
	family: 'gemini' | 'claude' | 'other';
	provider?: 'gemini' | 'purdue' | 'openai' | 'antigravity' | string;
	effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
	quota_remaining: number | null; // 0..1
}

export interface AiModelsResponse {
	models: AiModel[];
	defaults: { chat: string; fast: string; vision: string };
	effort: AiEffort | null;
}

export type AiEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AiQuotaEntry {
	group: string;
	model: string;
	remaining_pct: number | null;
	reset: string | null;
}

export interface AiSessionInfo {
	id: number;
	model: string;
	schema: string | null;
	state: 'idle' | 'busy' | string;
	turns: number;
	age_s: number;
	idle_s: number;
}

export interface AiModelStats {
	calls: number;
	errors: number;
	cold_starts: number;
	input_tokens: number;
	output_tokens: number;
	avg_latency_ms: number;
	avg_first_delta_ms: number;
}

export interface AiRecentCall {
	ts: number;
	feature: string;
	model: string;
	warm: boolean;
	ok: boolean;
	latency_ms: number;
	first_delta_ms: number | null;
	input_tokens: number;
	output_tokens: number;
	error?: string;
}

export interface AiRunnerStatus {
	sessions: AiSessionInfo[];
	busy: number;
	spawning: number;
	queued: number;
	max_processes: number;
	warm_keys: string[];
	stats: Record<string, AiModelStats>;
	recent: AiRecentCall[];
}

export interface AiStatus {
	ready: boolean;
	enabled: boolean;
	agy_path: string | null;
	defaults: {
		chat: string;
		fast: string;
		vision: string;
		features: Record<string, string>;
	};
	effort: AiEffort | null;
	warm_sessions: number;
	runner: AiRunnerStatus;
	quota: AiQuotaEntry[] | null;
	briefing_generated_ms: number | null;
	anomalies_enabled: boolean;
	uptime_s: number;
}

/** GET /ai/settings (full config) */
export interface AiSettings {
	enabled: boolean;
	agy_path: string | null;
	workdir: string;
	chat_model: string;
	fast_model: string;
	purdue_backup_enabled?: boolean;
	purdue_backup_configured?: boolean;
	purdue_backup_model?: string;
	purdue_backup_reason?: string | null;
	vision_model: string | null;
	effort: AiEffort | null;
	warm_per_model: number;
	warm_keepalive_min: number;
	max_processes: number;
	max_turns_per_session: number;
	max_session_tokens: number;
	idle_timeout_s: number;
	max_session_age_s: number;
	turn_timeout_s: number;
	queue_timeout_s: number;
	briefing_interval_min: number;
	briefing_morning: string; // "HH:MM" or ""
	anomalies_enabled: boolean;
	anomaly_interval_s: number;
	anomaly_max_per_hour: number;
}

/** PUT /ai/settings body: every field optional. `effort: ""` / `vision_model: ""` / `agy_path: ""` clear. */
export type AiSettingsPatch = Partial<
	Pick<
		AiSettings,
		| 'chat_model'
		| 'fast_model'
		| 'purdue_backup_enabled'
		| 'warm_per_model'
		| 'warm_keepalive_min'
		| 'briefing_interval_min'
		| 'briefing_morning'
		| 'anomalies_enabled'
		| 'anomaly_max_per_hour'
	>
> & { vision_model?: string; effort?: AiEffort | '' | 'default'; agy_path?: string };

// ---------------------------------------------------------------- proposals (AI-suggested actions)

export type ProposalStatus = 'proposed' | 'running' | 'executed' | 'failed' | 'rejected';

export interface Proposal {
	proposal_id: string;
	action: string; // action id from GET /actions
	title: string;
	args: Record<string, unknown>;
	reason: string;
	dangerous: boolean;
	status: ProposalStatus;
	result?: unknown;
	error?: string;
	source: string; // chat | command | ask | vision | log-doctor | process | fan-curve | automation
	created_ms: number;
}

// ---------------------------------------------------------------- SSE (text/event-stream)
// Events: meta → delta* → actions? → done | error

export interface AiUsage {
	input_tokens: number;
	output_tokens: number;
	thinking_tokens: number;
	cache_read_tokens: number;
}

export interface AiMetaEvent {
	request_id: string; // pass to POST /ai/cancel
	model: string;
	feature: string;
	thread_id?: string; // chat
	title?: string; // chat
	[extra: string]: unknown;
}

export interface AiDeltaEvent {
	text: string;
}

export type AiActionsEvent = Proposal[];

export interface AiDoneEvent {
	request_id: string;
	text: string; // full answer (Markdown) without the actions block
	model: string;
	usage: AiUsage;
	latency_ms: number;
	first_delta_ms: number | null;
	warm: boolean;
	actions: Proposal[];
	thread_id?: string;
	[extra: string]: unknown;
}

export interface AiErrorEvent {
	error: string; // "cancelled" when aborted
	request_id: string;
}

export type AiSseEvent =
	| { event: 'meta'; data: AiMetaEvent }
	| { event: 'delta'; data: AiDeltaEvent }
	| { event: 'actions'; data: AiActionsEvent }
	| { event: 'done'; data: AiDoneEvent }
	| { event: 'error'; data: AiErrorEvent };

// ---------------------------------------------------------------- chat

export type AiAttachment =
	| { kind: 'image'; data_base64: string; name?: string } // raw base64 or data: URL
	| { kind: 'screen' }
	| { kind: 'camera' };

export interface AiChatRequest {
	thread_id?: string;
	message: string;
	model?: string;
	attachments?: AiAttachment[];
}

export interface AiMessage {
	role: 'user' | 'assistant';
	text: string;
	ts: number;
	attachments?: Array<'image' | 'screen' | 'camera'>;
	actions?: Proposal[];
	model?: string;
	error?: string;
}

export interface AiThread {
	id: string;
	title: string;
	created_ms: number;
	updated_ms: number;
	model?: string;
	messages: AiMessage[];
}

export interface AiThreadSummary {
	id: string;
	title: string;
	created_ms: number;
	updated_ms: number;
	messages: number;
	preview: string;
}

// ---------------------------------------------------------------- other requests

export interface AiAskRequest {
	topic: string; // "process", "gpu", "package update", "miner status", "log", "error"…
	question?: string;
	data: unknown;
	model?: string;
}

export interface AiVisionRequest {
	source: 'screen' | 'camera' | 'image';
	prompt?: string;
	data_base64?: string; // source=image
	model?: string;
}

export interface AiSummarizeRequest {
	hours?: number; // default 24
	model?: string;
}

export interface AiProcessInsightRequest {
	pid: number;
	name?: string;
	model?: string;
}

export interface AiLogDoctorRequest {
	source: string; // "packages", "miner", "upgrade job 12"…
	lines: string | string[];
	model?: string;
}

export interface AiCommandRequest {
	text: string;
	execute?: boolean; // auto-run NON-dangerous actions
	model?: string;
}

export interface AiCommandResponse {
	reply: string;
	actions: Proposal[]; // still need confirmation (dangerous, or execute=false)
	executed: Proposal[]; // status executed | failed
	model: string;
	latency_ms: number;
	warm: boolean;
}

export interface AiBriefing {
	text: string;
	bullets: string[];
	generated_ms: number;
	model: string;
	kind?: 'morning' | 'status';
}

export interface AiBriefingResponse {
	briefing: AiBriefing | null;
}

export type FanCurve = [number, number][]; // 8 × [temp_c, fan_pct]

export interface AiFanCurveResponse {
	curves: { cpu: FanCurve; gpu: FanCurve };
	explanation: string;
	proposal: Proposal | null; // perf.set_fan_curve, if that action exists
	model: string;
	latency_ms: number;
}

export interface AutomationCondition {
	topic?: string;
	path: string;
	op: '>' | '<' | '>=' | '<=' | '==' | '!=' | 'contains';
	value: unknown;
	for_s?: number;
}

export interface AutomationDraft {
	name: string;
	enabled: boolean;
	trigger: { kind: 'schedule' | 'topic' | 'event'; cron?: string; topic?: string; condition?: AutomationCondition };
	conditions?: AutomationCondition[];
	actions: { action: string; args?: Record<string, unknown> }[];
	cooldown_s: number;
	notify?: boolean;
}

export interface AiAutomationResponse {
	automation: AutomationDraft;
	explanation: string;
	warnings: string[];
	proposal: Proposal | null; // automations.create, if registered
	model: string;
	latency_ms: number;
}

export interface AnomalyFlag {
	key: string;
	title: string;
	detail: Record<string, unknown>;
}

export interface AnomalyCheck {
	ts: number;
	flags: AnomalyFlag[];
	new: number;
	rate_limited: boolean;
	explanation: string | null;
	model?: string;
	error?: string;
}

export interface Anomaly {
	ts: number;
	flags: AnomalyFlag[];
	title: string;
	explanation: string | null;
	model: string | null;
	error: string | null;
}

export interface AiAnomaliesResponse {
	enabled: boolean;
	interval_s: number;
	max_per_hour: number;
	recent: Anomaly[];
	last_check: AnomalyCheck | null;
}
