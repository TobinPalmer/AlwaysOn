// Assistant chat state: threads (cached locally for instant paint + offline reading, synced with the
// agent's /ai/threads), streaming replies over SSE, stop/regenerate, Command mode and action proposals.
//
// Local cache: `ao.assistant.threads` (≤40 threads, ≤80 messages each, small JPEG thumbnails).
// Prefs:       `ao.assistant` → { model, speak, cmd, trusted, trustedTitles, archiveDays }.

import { api, ApiError } from '$lib/core/api';
import { sse } from '$lib/core/sse';
import { runProposed } from '$lib/core/ai';
import { runAction } from '$lib/core/actions';
import { haptic } from '$lib/core/haptics';
import { Typewriter } from '$lib/core/typewriter.svelte.js';
import type { AiAttachment, AiCommandResponse, AiDoneEvent, AiMessage, AiMetaEvent, AiThread, AiThreadSummary, Proposal, ProposalStatus } from '$lib/types/ai';
import { plainText, previewText } from './md';
import { speak, stopSpeaking, SpeechStream } from './speech';
import { reversal, snapshot, type Undo } from './undo';
import { deltaFor, jobFor, notifyLocal, type Delta, type Job } from './delta';
import { thumbOf } from './images';

/** Inline live widget a reply asks for (`done.widgets`). */
export type Widget =
  | { kind: 'sparkline'; metric: string; window_ms?: number; label?: string }
  | { kind: 'processes'; sort?: 'cpu' | 'mem'; limit?: number; label?: string };

/** A memory the assistant saved mid-chat (`memory` SSE event). */
export interface MemoryNote {
  id: string;
  text: string;
  undone?: boolean;
}

export type ContextType = 'processes' | 'events' | 'file' | 'clipboard';

export interface Attachment {
  id: string;
  kind: 'image' | 'screen' | 'camera' | 'context';
  /** small data: URL kept in the cache */
  thumb?: string;
  /** full data: URL (images only; memory only) */
  data?: string;
  name?: string;
  /** screen: which display ('all' or a display id) */
  display?: string;
  /** context attachments: text sent along with the message */
  ctx?: { type: ContextType; summary: string; text: string };
}

/** One streamed tool step ("Reading sensors", "Checking miner"). */
export interface Step {
  id: string;
  label: string;
  state: 'running' | 'done' | 'error';
}

/** One version of an assistant reply (regenerate keeps the earlier ones: ‹ 2/3 ›). */
export interface Variant {
  text: string;
  props?: Prop[];
  model?: string;
  stats?: MsgStats;
  ts: number;
  steps?: Step[];
  followups?: string[];
  sources?: string[];
  status?: Msg['status'];
  error?: string;
  widgets?: Widget[];
  memoriesUsed?: { id: string; text: string }[];
  routeReason?: string;
}

export interface Prop {
  id: string;
  action: string;
  title: string;
  args: Record<string, unknown>;
  reason: string;
  dangerous: boolean;
  status: ProposalStatus;
  error?: string;
  proposal_id?: string;
  /** expected effect shown before confirming ("~78°C · −12% hashrate") */
  effect?: string;
  /** when it finished running (executed or failed) */
  done_ms?: number;
  /** how to reverse it (from live state captured before it ran); absent = not reversible */
  undo?: Undo;
  undone?: boolean;
  /** plan step toggle (multi-step plans); default on */
  on?: boolean;
  /** ran on its own because the action is always allowed */
  auto?: boolean;
  /** what changed ("Volume 60 → 30%") */
  delta?: Delta;
  /** still running on the PC after the call returned (installs, restarts) */
  job?: Job;
  /** inline image returned by capture actions (`screen.screenshot`, `camera.snapshot`) */
  image?: string;
  thumb?: string;
}

/** An action Command mode ("Run without asking") already ran. */
export interface Ran {
  title: string;
  ok: boolean;
  action?: string;
  args?: Record<string, unknown>;
  error?: string;
  done_ms?: number;
  undo?: Undo;
  undone?: boolean;
  image?: string;
  thumb?: string;
}

function imageFromResult(v: unknown): string | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  for (const k of ['image', 'data_url', 'data_base64', 'jpeg_base64'] as const) {
    const raw = o[k];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const s = raw.trim();
    if (s.startsWith('data:image/')) return s;
    if (/^[A-Za-z0-9+/=\r\n]{64,}$/.test(s)) return `data:image/jpeg;base64,${s.replace(/\s+/g, '')}`;
  }
  return undefined;
}

function imageFromMsg(m: Msg | undefined): string | undefined {
  if (!m) return undefined;
  for (let i = (m.props?.length ?? 0) - 1; i >= 0; i--) {
    const p = m.props![i];
    if (p.status === 'executed' && !p.undone && (p.image || p.thumb)) return p.image ?? p.thumb;
  }
  for (let i = (m.ran?.length ?? 0) - 1; i >= 0; i--) {
    const r = m.ran![i];
    if (r.ok && !r.undone && (r.image || r.thumb)) return r.image ?? r.thumb;
  }
  return undefined;
}

export interface MsgStats {
  latency_ms: number;
  first_delta_ms: number | null;
  input: number;
  output: number;
  warm: boolean;
}

export interface Msg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  ts: number;
  atts?: Attachment[];
  props?: Prop[];
  ran?: Ran[];
  model?: string;
  mode?: 'command';
  status?: 'pending' | 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
  stats?: MsgStats;
  /** streamed tool progress */
  steps?: Step[];
  /** suggested next prompts (last reply only) */
  followups?: string[];
  /** live data the answer used ('sensors', 'miner', 'updates', …) */
  sources?: string[];
  /** every version of this reply once regenerated (the shown one mirrors variants[variant]) */
  variants?: Variant[];
  variant?: number;
  /** user message edited in place */
  edited?: boolean;
  /** memories the assistant saved while answering */
  memory?: MemoryNote[];
  /** memories the answer drew on (`done.memories_used`) */
  memoriesUsed?: { id: string; text: string }[];
  /** inline live widgets (sparkline, processes) */
  widgets?: Widget[];
  /** why Auto picked this model (`meta.route_reason`) */
  routeReason?: string;
}

export interface Thread {
  id: string;
  title: string;
  created_ms: number;
  updated_ms: number;
  messages: Msg[];
  count: number;
  preview: string;
  /** exists on the agent */
  synced: boolean;
  /** messages fetched from the agent at least once */
  full?: boolean;
  pinned?: boolean;
  renamed?: boolean;
  /** the chat's own model when it differs from the default (summary/thread `model`) */
  model?: string;
}

interface Prefs {
  model: string;
  speak: boolean;
  cmd: boolean;
  /** action ids that run without asking (never dangerous ones) */
  trusted?: string[];
  trustedTitles?: Record<string, string>;
  /** auto-archive chats untouched for this many days (0 = off) */
  archiveDays?: number;
}

const KEY = 'ao.assistant.threads';
const PREFS = 'ao.assistant';
const PINS = 'ao.assistant.pins';
const OUTBOX = 'ao.assistant.outbox';

/** a prompt the user pinned to the top of the home grid */
export interface PinnedPrompt {
  id: string;
  title: string;
  prompt: string;
  icon?: string;
  tint?: string;
  command?: boolean;
  screen?: boolean;
  /** a daily automation that asks this prompt */
  schedule?: { automation_id?: string; time: string; days: 'daily' | 'weekdays' };
  ts: number;
}

/** a message typed while the hub was offline */
export interface QueuedMsg {
  id: string;
  text: string;
  thread: string | null;
  ts: number;
}

const MAX_THREADS = 40;
const MAX_MSGS = 80;

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const toProp = (p: Proposal): Prop => ({
  id: p.proposal_id,
  action: p.action,
  title: p.title,
  args: p.args ?? {},
  reason: p.reason ?? '',
  dangerous: !!p.dangerous,
  status: p.status ?? 'proposed',
  error: p.error,
  proposal_id: p.proposal_id,
  effect: (p as Proposal & { effect?: string }).effect || undefined,
});

// Context attachments (processes, event log, a file, the clipboard) travel inside the message text
// after this marker until the agent accepts `{kind:"text"}` attachments. The UI never shows it.
const CTX = '\n\n<!--ao:context-->\n';
const CTX_LABEL: Record<ContextType, string> = { processes: 'Running processes', events: 'Recent errors (Event Log)', file: 'File', clipboard: 'PC clipboard' };

export function withContext(text: string, atts: Attachment[]): string {
  const ctx = atts.filter((a) => a.kind === 'context' && a.ctx);
  if (!ctx.length) return text;
  const blocks = ctx.map((a) => `### ${a.name || CTX_LABEL[a.ctx!.type]}\n\`\`\`text\n${a.ctx!.text.slice(0, 6000)}\n\`\`\``);
  return `${text}${CTX}Attached from the PC (use it to answer):\n\n${blocks.join('\n\n')}`;
}

/** The user's own words, without attached context. */
export const stripContext = (text: string) => {
  const i = text.indexOf(CTX);
  return i < 0 ? text : text.slice(0, i);
};

const toVariant = (m: Msg): Variant => ({ text: m.text, props: m.props, model: m.model, stats: m.stats, ts: m.ts, steps: m.steps, followups: m.followups, sources: m.sources, status: m.status, error: m.error, widgets: m.widgets, memoriesUsed: m.memoriesUsed, routeReason: m.routeReason });

const asWidgets = (v: unknown): Widget[] | undefined =>
  Array.isArray(v) ? (v.filter((w) => w && typeof w === 'object' && (w.kind === 'sparkline' || w.kind === 'processes')) as Widget[]) : undefined;
const asMemories = (v: unknown): { id: string; text: string }[] | undefined =>
  Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? { id: x, text: x } : { id: String(x?.id ?? ''), text: String(x?.text ?? '') })).filter((x) => x.text) : undefined;

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : typeof e === 'string' ? e : 'Something went wrong');

function readJson<T>(k: string, fallback: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function mergeMessages(local: Msg[], server: AiMessage[]): Msg[] {
  const pool = local.filter((m) => m.mode !== 'command');
  const out: Msg[] = [];
  let k = 0;
  for (const sm of server) {
    let match: Msg | undefined;
    for (let j = k; j < pool.length; j++) {
      const p = pool[j];
      if (p.role === sm.role && (Math.abs(p.ts - sm.ts) < 180e3 || p.text.slice(0, 48) === sm.text.slice(0, 48))) {
        match = p;
        k = j + 1;
        break;
      }
    }
    const props = sm.actions?.map((a) => {
      const lp = match?.props?.find((x) => x.id === a.proposal_id);
      const sp = toProp(a);
      return lp && lp.status !== 'proposed' ? { ...sp, status: lp.status, error: lp.error, done_ms: lp.done_ms, undo: lp.undo, undone: lp.undone, auto: lp.auto, delta: lp.delta, job: lp.job } : sp;
    });
    const text = sm.role === 'user' ? stripContext(sm.text) : sm.text;
    // reply metadata the agent persists on each message (steps, sources, follow-ups, widgets, memories, route)
    const meta = sm as AiMessage & { steps?: Step[]; sources?: string[]; followups?: string[]; widgets?: unknown; memories_used?: unknown; route_reason?: string };
    out.push({
      ...(match ?? {}),
      id: match?.id ?? uid(),
      role: sm.role,
      text: text || match?.text || '',
      ts: sm.ts,
      model: sm.model ?? match?.model,
      atts: match?.atts ?? sm.attachments?.map((kind) => ({ id: uid(), kind })),
      props: props ?? match?.props,
      steps: match?.steps ?? (Array.isArray(meta.steps) ? meta.steps.map((s) => ({ ...s })) : undefined),
      sources: match?.sources ?? (Array.isArray(meta.sources) ? meta.sources : undefined),
      followups: match ? match.followups : Array.isArray(meta.followups) ? meta.followups : undefined,
      widgets: match?.widgets ?? asWidgets(meta.widgets),
      memoriesUsed: match?.memoriesUsed ?? asMemories(meta.memories_used),
      routeReason: match?.routeReason ?? meta.route_reason,
      error: sm.error,
      status: sm.error ? 'error' : match?.status === 'stopped' ? 'stopped' : 'done',
    });
  }
  // only the latest reply keeps its follow-up chips
  for (let i = 0; i < out.length - 1; i++) if (out[i].followups) out[i].followups = undefined;
  const last = server.length ? server[server.length - 1].ts : 0;
  const extras = local.filter((m) => m.mode === 'command' || (m.ts > last + 1 && !out.some((o) => o.id === m.id) && !pool.slice(0, k).includes(m)));
  return [...out, ...extras].sort((a, b) => a.ts - b.ts);
}

class ChatStore {
  threads = $state<Thread[]>([]);
  currentId = $state<string | null>(null);
  /** model id ('' = the agent's default chat model) */
  model = $state('');
  speakReplies = $state(false);
  commandMode = $state(false);
  /** action ids that run without asking (see `setTrusted`) */
  trusted = $state<string[]>([]);
  /** display titles for `trusted` ("Switch to Silent") */
  trustedTitles = $state<Record<string, string>>({});
  /** auto-archive chats older than this many days (0 = off) */
  archiveDays = $state(0);

  busy = $state(false);
  streamingId = $state<string | null>(null);
  speakingId = $state<string | null>(null);
  syncing = $state(false);
  loadingThread = $state(false);
  syncError = $state<string | null>(null);
  /** a question handed over from another page (see `askAssistant`) */
  pending = $state<{ text: string; command?: boolean; screen?: boolean } | null>(null);
  readonly tw = new Typewriter();

  #ac: AbortController | null = null;
  #requestId: string | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | 0 = 0;
  #inited = false;
  #voice: SpeechStream | null = null;

  current = $derived(this.threads.find((t) => t.id === this.currentId) ?? null);

  init() {
    if (this.#inited) return;
    this.#inited = true;
    const p = readJson<Partial<Prefs>>(PREFS, {});
    this.model = p.model ?? '';
    this.speakReplies = !!p.speak;
    this.commandMode = !!p.cmd;
    this.trusted = Array.isArray(p.trusted) ? p.trusted.filter((x) => typeof x === 'string') : [];
    this.trustedTitles = p.trustedTitles && typeof p.trustedTitles === 'object' ? p.trustedTitles : {};
    this.archiveDays = p.archiveDays === 30 || p.archiveDays === 90 ? p.archiveDays : 0;
    this.threads = readJson<Thread[]>(KEY, []).map((t) => ({
      ...t,
      messages: (t.messages ?? []).map((m) => (m.status === 'streaming' || m.status === 'pending' ? { ...m, status: 'stopped' as const } : m)),
    }));
    // jobs still running on the PC when the app was closed
    for (const t of this.threads) for (const m of t.messages) for (const p of m.props ?? []) if (p.job && !p.job.done) this.#watchJob(p);
  }

  // ------------------------------------------------------------ trust ("Always allow")

  isTrusted(action: string): boolean {
    return this.trusted.includes(action);
  }

  /** Always allow (or stop allowing) an action. Dangerous actions can be listed but still always ask. */
  setTrusted(action: string, on: boolean, title?: string) {
    const has = this.trusted.includes(action);
    if (on && !has) this.trusted = [...this.trusted, action];
    else if (!on && has) this.trusted = this.trusted.filter((x) => x !== action);
    if (on && title) this.trustedTitles = { ...this.trustedTitles, [action]: title };
    else if (!on && action in this.trustedTitles) {
      const { [action]: _gone, ...rest } = this.trustedTitles;
      this.trustedTitles = rest;
    }
    this.savePrefs();
  }

  /** Run the proposals of a reply that are always allowed (never dangerous ones: those need the hold). */
  #autoRun(m: Msg) {
    for (const p of m.props ?? []) {
      if (p.status !== 'proposed' || p.dangerous || !this.isTrusted(p.action)) continue;
      p.auto = true;
      void this.runProp(m, p);
    }
  }

  // ------------------------------------------------------------ archive

  isArchived(t: Thread): boolean {
    return !!this.archiveDays && !t.pinned && t.id !== this.currentId && Date.now() - t.updated_ms > this.archiveDays * 86400e3;
  }

  setArchiveDays(days: number) {
    this.archiveDays = days === 30 || days === 90 ? days : 0;
    this.savePrefs();
  }

  savePrefs() {
    try {
      // keep keys other parts of the app store here (e.g. pinned prompts)
      const prev = readJson<Record<string, unknown>>(PREFS, {});
      const next: Prefs = { model: this.model, speak: this.speakReplies, cmd: this.commandMode, trusted: this.trusted, trustedTitles: this.trustedTitles, archiveDays: this.archiveDays };
      localStorage.setItem(PREFS, JSON.stringify({ ...prev, ...next }));
    } catch {
      /* private mode */
    }
  }

  save() {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = 0;
      const snap = (n: number, thumbs: boolean) =>
        JSON.stringify(
          [...this.threads]
            .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updated_ms - a.updated_ms)
            .slice(0, n)
            .map((t) => ({
              ...t,
              messages: t.messages.slice(-MAX_MSGS).map((m) => ({
                ...m,
                atts: m.atts?.map(({ data: _d, thumb, ...a }) => (thumbs ? { ...a, thumb } : a)),
                props: m.props?.map(({ image: _i, thumb, ...p }) => (thumbs ? { ...p, thumb } : p)),
                ran: m.ran?.map(({ image: _i, thumb, ...r }) => (thumbs ? { ...r, thumb } : r)),
              })),
            })),
        );
      for (const [n, thumbs] of [
        [MAX_THREADS, true],
        [20, true],
        [20, false],
        [8, false],
      ] as const) {
        try {
          localStorage.setItem(KEY, snap(n, thumbs));
          return;
        } catch {
          /* quota: shrink and retry */
        }
      }
    }, 350);
  }

  // ------------------------------------------------------------ pinned prompts + offline outbox

  /** the user's own favourite prompts, shown first on the home grid */
  pinnedPrompts = $state<PinnedPrompt[]>(readJson<PinnedPrompt[]>(PINS, []));
  /** messages typed while the hub was offline; sent on reconnect */
  outbox = $state<QueuedMsg[]>(readJson<QueuedMsg[]>(OUTBOX, []));
  #flushing = false;

  #persist(k: string, v: unknown) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  }

  isPinned(prompt: string) {
    return this.pinnedPrompts.some((p) => p.prompt === prompt);
  }

  pinPrompt(p: Omit<PinnedPrompt, 'id' | 'ts'>) {
    if (this.isPinned(p.prompt)) return;
    this.pinnedPrompts = [{ ...p, id: uid(), ts: Date.now() }, ...this.pinnedPrompts].slice(0, 12);
    this.#persist(PINS, this.pinnedPrompts);
  }

  unpinPrompt(prompt: string) {
    this.pinnedPrompts = this.pinnedPrompts.filter((p) => p.prompt !== prompt);
    this.#persist(PINS, this.pinnedPrompts);
  }

  setPinSchedule(prompt: string, schedule: PinnedPrompt['schedule']) {
    this.pinnedPrompts = this.pinnedPrompts.map((p) => (p.prompt === prompt ? { ...p, schedule } : p));
    this.#persist(PINS, this.pinnedPrompts);
  }

  /** queue a message while offline; it lands in the open chat (or a new local one) */
  enqueue(text: string) {
    text = text.trim();
    if (!text) return;
    const t = this.#ensureThread(text);
    this.outbox = [...this.outbox, { id: uid(), text, thread: t.id, ts: Date.now() }];
    this.#touch(t, text);
    this.save();
    this.#persist(OUTBOX, this.outbox);
  }

  dequeue(id: string) {
    this.outbox = this.outbox.filter((q) => q.id !== id);
    this.#persist(OUTBOX, this.outbox);
  }

  /** send everything queued, oldest first; returns how many went out */
  async flushOutbox(): Promise<number> {
    if (this.#flushing || this.busy || !this.outbox.length) return 0;
    this.#flushing = true;
    let n = 0;
    try {
      while (this.outbox.length) {
        const q = this.outbox[0];
        this.dequeue(q.id);
        const t = q.thread ? this.threads.find((x) => x.id === q.thread) : null;
        if (t) this.currentId = t.id;
        else if (this.currentId && q.thread) this.currentId = null;
        await this.send(q.text);
        n++;
      }
    } finally {
      this.#flushing = false;
    }
    return n;
  }

  // ------------------------------------------------------------ server sync

  async refresh() {
    this.syncing = true;
    try {
      const r = await api.get<{ threads: AiThreadSummary[] }>('/ai/threads');
      const seen = new Set<string>();
      for (const s of r.threads ?? []) {
        seen.add(s.id);
        const pinned = (s as AiThreadSummary & { pinned?: boolean }).pinned;
        // AiThreadSummary.model: the chat's own model (null = the default)
        const model = (s as AiThreadSummary & { model?: string | null }).model;
        const t = this.threads.find((x) => x.id === s.id);
        if (t) {
          if (pinned != null) t.pinned = pinned;
          if (!t.renamed) t.title = s.title || t.title;
          if (s.updated_ms > t.updated_ms) t.full = false;
          t.updated_ms = Math.max(t.updated_ms, s.updated_ms);
          t.count = s.messages;
          t.preview = s.preview ? previewText(s.preview) : t.preview;
          t.synced = true;
          if (model !== undefined) t.model = model || undefined;
        } else {
          this.threads.push({ id: s.id, title: s.title || 'Chat', created_ms: s.created_ms, updated_ms: s.updated_ms, messages: [], count: s.messages, preview: previewText(s.preview ?? ''), synced: true, pinned: pinned || undefined, model: model || undefined });
        }
      }
      // deleted on another device (keep the one we're looking at / streaming into)
      this.threads = this.threads.filter((t) => !t.synced || seen.has(t.id) || t.id === this.currentId);
      this.syncError = null;
      this.save();
    } catch (e) {
      this.syncError = errText(e);
    } finally {
      this.syncing = false;
    }
  }

  async open(id: string | null) {
    stopSpeaking();
    this.speakingId = null;
    this.currentId = id;
    const t = this.current;
    if (!t || !t.synced || (t.full && t.messages.length)) return;
    if (this.busy && this.streamingId && t.messages.some((m) => m.id === this.streamingId)) return;
    this.loadingThread = !t.messages.length;
    try {
      const r = await api.get<AiThread>(`/ai/threads/${encodeURIComponent(id!)}`);
      const live = this.threads.find((x) => x.id === r.id);
      if (!live || (this.busy && live.messages.some((m) => m.id === this.streamingId))) return;
      live.messages = mergeMessages(live.messages, r.messages ?? []);
      if (!live.renamed && r.title) live.title = r.title;
      if (r.model !== undefined) live.model = r.model || undefined;
      live.count = r.messages?.length ?? live.count;
      live.full = true;
      this.save();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') {
        // gone on the agent: keep the local copy as a local-only thread
        t.synced = false;
      } else if (!t.messages.length) this.syncError = errText(e);
    } finally {
      this.loadingThread = false;
    }
  }

  newChat() {
    if (this.busy) this.stop();
    stopSpeaking();
    this.speakingId = null;
    this.currentId = null;
  }

  #ensureThread(seed: string): Thread {
    if (this.current) return this.current;
    const now = Date.now();
    const title = seed.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat';
    this.threads.unshift({ id: 'local-' + uid(), title, created_ms: now, updated_ms: now, messages: [], count: 0, preview: '', synced: false, full: true });
    this.currentId = this.threads[0].id;
    return this.threads[0];
  }

  #touch(t: Thread, preview?: string) {
    t.updated_ms = Date.now();
    t.count = t.messages.length;
    if (preview) t.preview = previewText(preview, 140);
  }

  // ------------------------------------------------------------ chat

  async send(text: string, atts: Attachment[] = [], opts: { regenerate?: boolean; variants?: Variant[] } = {}) {
    text = text.trim();
    if (this.busy || (!text && !atts.length)) return;
    if (this.commandMode && !atts.length && !opts.regenerate) return this.runCommand(text);
    stopSpeaking();
    this.speakingId = null;
    const t = this.#ensureThread(text || 'Photo');
    const prevBot = t.messages.findLast((m) => m.role === 'assistant');
    if (!opts.regenerate) {
      t.messages.push({ id: uid(), role: 'user', text, ts: Date.now(), atts: atts.length ? atts : undefined, status: 'done' });
    }
    t.messages.push({ id: uid(), role: 'assistant', text: '', ts: Date.now() + 1, status: 'pending', model: this.model || undefined });
    const bot = t.messages[t.messages.length - 1];
    if (opts.variants?.length) {
      bot.variants = [...opts.variants, toVariant(bot)];
      bot.variant = bot.variants.length - 1;
    }
    // follow-ups belong to the latest reply only
    for (const m of t.messages) if (m !== bot && m.followups) m.followups = undefined;
    this.#touch(t, text);
    this.tw.reset();
    this.streamingId = bot.id;
    this.busy = true;
    this.#requestId = null;
    const ac = (this.#ac = new AbortController());

    const attachments: AiAttachment[] = atts
      .filter((a) => a.kind !== 'context')
      .map((a) => (a.data ? { kind: 'image', data_base64: a.data, name: a.name ?? a.kind } : a.kind === 'image' ? { kind: 'image', data_base64: a.thumb ?? '', name: a.name } : { kind: a.kind as 'screen' | 'camera' }));
    const carry = !atts.length ? imageFromMsg(prevBot) : undefined;
    const sendAtts: AiAttachment[] = attachments.length ? attachments : carry ? [{ kind: 'image', data_base64: carry, name: 'latest-capture.jpg' }] : [];
    const onlyCtx = !attachments.length && atts.length > 0;
    const body = {
      thread_id: t.synced ? t.id : undefined,
      message: withContext(text || (onlyCtx ? 'Take a look at this and tell me what stands out.' : 'What’s in this picture?'), atts),
      model: this.model || undefined,
      attachments: sendAtts.length ? sendAtts : undefined,
      regenerate: opts.regenerate || undefined,
    };

    let gotDone = false;
    // "Read replies aloud": speak sentences as they stream in rather than after the whole reply
    let voice: SpeechStream | null = null;
    if (this.speakReplies) {
      voice = new SpeechStream({ onend: () => this.speakingId === bot.id && (this.speakingId = null) });
      this.#voice = voice;
    }
    try {
      for await (const ev of sse('/ai/chat', body, { signal: ac.signal })) {
        const j = ev.json as Record<string, unknown> | undefined;
        if (ev.event === 'meta') {
          const m = j as unknown as AiMetaEvent;
          this.#requestId = m.request_id ?? null;
          if (m.model) bot.model = m.model;
          if (m.thread_id && t.id !== m.thread_id) {
            const wasCurrent = this.currentId === t.id;
            const dupe = this.threads.findIndex((x) => x.id === m.thread_id && x !== t);
            if (dupe >= 0) this.threads.splice(dupe, 1);
            t.id = m.thread_id;
            if (wasCurrent) this.currentId = t.id;
          }
          if (m.thread_id) t.synced = true;
          if (m.title && !t.renamed) t.title = m.title;
          const src = (j as { sources?: unknown }).sources;
          if (Array.isArray(src)) bot.sources = src.map(String);
          const why = (j as { route_reason?: unknown }).route_reason;
          if (typeof why === 'string' && why) bot.routeReason = why;
        } else if (ev.event === 'attachment') {
          const attEv = j as { index?: unknown; data_url?: unknown } | undefined;
          const idx = typeof attEv?.index === 'number' ? attEv.index : -1;
          const url = typeof attEv?.data_url === 'string' ? attEv.data_url : '';
          const mine = t.messages.findLast((m) => m.role === 'user');
          const visual = (mine?.atts ?? []).filter((a) => a.kind !== 'context');
          const target = idx >= 0 ? visual[idx] : undefined;
          if (target && url.startsWith('data:image/')) {
            target.data = url;
            void thumbOf(url, 560).then((th) => {
              target.thumb = th;
              this.save();
            });
          }
        } else if (ev.event === 'memory') {
          // the assistant saved something to memory while answering: {id, text, source: 'ai'}
          const mem = j as { id?: unknown; text?: unknown } | undefined;
          if (!mem?.text) continue;
          // assign then re-read: `??=` on a $state proxy yields the raw array, and pushes to it aren't seen
          bot.memory ??= [];
          bot.memory.push({ id: String(mem.id ?? uid()), text: String(mem.text) });
          haptic('light');
        } else if (ev.event === 'step') {
          // tool progress: {id, label, state: running|done|error}
          const s = j as unknown as Partial<Step> | undefined;
          if (!s?.label && !s?.id) continue;
          const id = String(s.id ?? s.label);
          bot.steps ??= [];
          const steps = bot.steps;
          const cur = steps.find((x) => x.id === id);
          const state = s.state === 'done' || s.state === 'error' ? s.state : 'running';
          if (cur) {
            cur.state = state;
            if (s.label) cur.label = s.label;
          } else steps.push({ id, label: String(s.label ?? id), state });
        } else if (ev.event === 'delta' || ev.event === 'message') {
          const piece = typeof j === 'object' && j ? String((j.text ?? j.delta ?? '') as string) : ev.data;
          if (!piece) continue;
          bot.status = 'streaming';
          bot.text += piece;
          this.tw.push(piece);
          if (voice) {
            if (this.speakingId !== bot.id && !voice.finished) this.speakingId = bot.id;
            voice.push(bot.text);
          }
        } else if (ev.event === 'actions') {
          const list = (Array.isArray(j) ? j : []) as Proposal[];
          bot.props = list.map(toProp);
          haptic('light');
          this.#autoRun(bot);
        } else if (ev.event === 'done') {
          const d = j as unknown as AiDoneEvent | undefined;
          gotDone = true;
          if (d) {
            if (d.text && d.text.length >= bot.text.length - 2) {
              // keep the typewriter in sync if the final text differs from the streamed one
              if (!d.text.startsWith(bot.text)) {
                this.tw.reset();
                this.tw.push(d.text);
              } else if (d.text.length > bot.text.length) this.tw.push(d.text.slice(bot.text.length));
              bot.text = d.text;
            }
            if (d.model) bot.model = d.model;
            if (d.actions?.length) bot.props = d.actions.map((a) => bot.props?.find((p) => p.id === a.proposal_id) ?? toProp(a));
            bot.stats = {
              latency_ms: d.latency_ms ?? 0,
              first_delta_ms: d.first_delta_ms ?? null,
              input: d.usage?.input_tokens ?? 0,
              output: d.usage?.output_tokens ?? 0,
              warm: !!d.warm,
            };
            const extra = d as AiDoneEvent & { followups?: unknown; sources?: unknown; widgets?: unknown; memories_used?: unknown; route_reason?: unknown };
            if (Array.isArray(extra.followups)) bot.followups = extra.followups.map(String).slice(0, 3);
            if (Array.isArray(extra.sources)) bot.sources = extra.sources.map(String);
            const widgets = asWidgets(extra.widgets);
            if (widgets?.length) bot.widgets = widgets;
            const used = asMemories(extra.memories_used);
            if (used?.length) bot.memoriesUsed = used;
            if (typeof extra.route_reason === 'string' && extra.route_reason) bot.routeReason = extra.route_reason;
            this.#autoRun(bot);
            if (d.thread_id && t.id !== d.thread_id && t.id.startsWith('local-')) {
              const wasCurrent = this.currentId === t.id;
              t.id = d.thread_id;
              t.synced = true;
              if (wasCurrent) this.currentId = t.id;
            }
          }
          bot.status = 'done';
          for (const s of bot.steps ?? []) if (s.state === 'running') s.state = 'done';
        } else if (ev.event === 'error') {
          const e = (j as { error?: string } | undefined)?.error ?? ev.data;
          if (e === 'cancelled') bot.status = 'stopped';
          else {
            bot.status = 'error';
            bot.error = e || 'The assistant ran into a problem.';
          }
        }
      }
      if (!gotDone && bot.status !== 'error' && bot.status !== 'stopped') {
        if (bot.text) bot.status = 'stopped';
        else {
          bot.status = 'error';
          bot.error = 'The reply ended early.';
        }
      }
    } catch (e) {
      if (ac.signal.aborted) bot.status = 'stopped';
      else {
        bot.status = 'error';
        bot.error = errText(e);
      }
    } finally {
      this.tw.end();
      if (this.#ac === ac) this.#ac = null;
      this.busy = false;
      for (const s of bot.steps ?? []) if (s.state === 'running') s.state = bot.status === 'error' ? 'error' : 'done';
      if (bot.variants && bot.variant != null) bot.variants[bot.variant] = toVariant(bot);
      this.#touch(t, bot.text || text);
      t.full = true;
      this.save();
      if (bot.status === 'done') haptic('success');
      else if (bot.status === 'error') haptic('error');
      if (voice) {
        if (bot.status === 'done' && bot.text) {
          voice.push(bot.text);
          voice.end();
        } else voice.stop();
        if (this.#voice === voice) this.#voice = null;
      }
      if (bot.status === 'done' && t.messages.length <= 2) void this.autoTitle(t.id);
    }
  }

  stop() {
    if (!this.busy) return;
    haptic('medium');
    const id = this.#requestId;
    if (id) void api.post('/ai/cancel', { request_id: id }).catch(() => {});
    const bot = this.current?.messages.find((m) => m.id === this.streamingId);
    if (bot && this.tw.shown) {
      bot.text = this.tw.shown;
      bot.status = 'stopped';
    }
    this.tw.reset();
    this.streamingId = null;
    this.#ac?.abort();
  }

  /** Text to show for a message (typewriter while streaming). */
  display(m: Msg): string {
    if (m.id === this.streamingId && !this.tw.done && (this.busy || this.tw.shown.length < m.text.length)) return this.tw.shown;
    return m.text;
  }

  isTyping(m: Msg): boolean {
    return m.id === this.streamingId && (this.busy || !this.tw.done);
  }

  async regenerate(botId: string) {
    const t = this.current;
    if (!t || this.busy) return;
    const i = t.messages.findIndex((m) => m.id === botId);
    if (i < 0) return;
    let u = i - 1;
    while (u >= 0 && t.messages[u].role !== 'user') u--;
    if (u < 0) return;
    const user = t.messages[u];
    const old = t.messages[i];
    const failedBeforeServer = old.status === 'error' && !t.synced;
    // keep the earlier answer(s) so you can flip back: ‹ 1/2 ›
    const keep = old.status === 'error' || !old.text ? (old.variants ?? []).filter((v) => v.text) : old.variants ? old.variants.map((v, k) => (k === old.variant ? toVariant(old) : v)) : [toVariant(old)];
    t.messages.splice(i, 1);
    // (the tap haptic lives in the button that called this)
    if (user.mode === 'command') {
      t.messages.splice(u, 1);
      return this.runCommand(user.text);
    }
    if (failedBeforeServer) {
      // the agent never saw this turn: send it fresh
      t.messages.splice(u, 1);
      return this.#asChat(() => this.send(user.text, user.atts ?? []));
    }
    await this.send(user.text, user.atts ?? [], { regenerate: true, variants: keep });
  }

  /** Number of versions of this reply (1 unless regenerated). */
  variantCount(m: Msg): number {
    return m.variants?.length ?? 1;
  }

  /** Index of the version being shown (0-based). */
  variantIndex(m: Msg): number {
    return m.variant ?? (m.variants ? m.variants.length - 1 : 0);
  }

  /** Show another version of a regenerated reply. */
  showVariant(m: Msg, i: number) {
    const vs = m.variants;
    if (!vs || i < 0 || i >= vs.length || this.isTyping(m)) return;
    const cur = this.variantIndex(m);
    if (i === cur) return;
    vs[cur] = toVariant(m);
    const v = vs[i];
    m.text = v.text;
    m.props = v.props;
    m.model = v.model;
    m.stats = v.stats;
    m.steps = v.steps;
    m.sources = v.sources;
    m.widgets = v.widgets;
    m.memoriesUsed = v.memoriesUsed;
    m.routeReason = v.routeReason;
    m.status = v.status ?? 'done';
    m.error = v.error;
    m.variant = i;
    haptic('select');
    this.save();
  }

  /** Run `fn` as a plain chat turn even when "Run without asking" is on (send reads the mode synchronously). */
  #asChat<T>(fn: () => Promise<T>): Promise<T> {
    const was = this.commandMode;
    this.commandMode = false;
    try {
      return fn();
    } finally {
      this.commandMode = was;
    }
  }

  /** Send a suggested follow-up as a chat message. */
  followup(text: string) {
    haptic('light');
    return this.#asChat(() => this.send(text));
  }

  /**
   * Edit a message of yours in place: everything after it is dropped and the edited question is asked
   * again. The last turn is re-asked on the same thread (`regenerate` + new text); an earlier turn
   * forks the thread on the agent so the original conversation stays in your chats.
   */
  async editMessage(u: Msg, text: string) {
    const t = this.current;
    text = text.trim();
    if (!t || this.busy || !text) return;
    const i = t.messages.findIndex((m) => m.id === u.id);
    if (i < 0 || t.messages[i].role !== 'user') return;
    if (text === t.messages[i].text) return;
    const atts = t.messages[i].atts ?? [];
    const lastTurn = !t.messages.slice(i + 1).some((m) => m.role === 'user');
    haptic('light');
    if (lastTurn && t.synced && u.mode !== 'command' && !atts.some((a) => a.kind === 'context')) {
      t.messages.splice(i + 1);
      t.messages[i].text = text;
      t.messages[i].edited = true;
      return this.#asChat(() => this.send(text, atts, { regenerate: true }));
    }
    // fork: the messages before this one become a new chat, then ask the edited question there
    const before = t.messages.slice(0, i).map((m) => ({ ...m, followups: undefined }));
    const keep = before.filter((m) => m.mode !== 'command').length;
    let id = 'local-' + uid();
    let synced = false;
    if (t.synced && keep > 0) {
      try {
        const r = await api.post<AiThreadSummary>(`/ai/threads/${encodeURIComponent(t.id)}/fork`, { keep });
        if (r?.id) {
          id = r.id;
          synced = true;
        }
      } catch {
        /* older agents: continue as a local chat (the agent starts a fresh thread on send) */
      }
    }
    const now = Date.now();
    this.threads.unshift({ id, title: t.title, created_ms: now, updated_ms: now, messages: before, count: before.length, preview: '', synced, full: true, renamed: t.renamed });
    this.currentId = id;
    await this.#asChat(() => this.send(text, atts));
    const mine = this.current?.messages.findLast((m) => m.role === 'user');
    if (mine) mine.edited = true;
    this.save();
  }

  // ------------------------------------------------------------ command mode ("Run without asking")

  async runCommand(text: string) {
    if (this.busy || !text.trim()) return;
    stopSpeaking();
    const t = this.#ensureThread(text);
    t.messages.push({ id: uid(), role: 'user', text, ts: Date.now(), mode: 'command', status: 'done' });
    t.messages.push({ id: uid(), role: 'assistant', text: '', ts: Date.now() + 1, mode: 'command', status: 'pending' });
    const bot = t.messages[t.messages.length - 1];
    this.#touch(t, text);
    this.busy = true;
    this.streamingId = null;
    const ac = (this.#ac = new AbortController());
    const snap = snapshot();
    try {
      const r = await api.post<AiCommandResponse>('/ai/command', { text, execute: true, model: undefined }, { signal: ac.signal, timeoutMs: 60000 });
      const doneAt = Date.now();
      bot.text = r.reply ?? '';
      bot.ran = (r.executed ?? []).map((p) => {
        const ok = p.status === 'executed';
        const image = ok ? imageFromResult(p.result) : undefined;
        const row: Ran = { title: p.title ?? 'Action', ok, action: p.action, args: p.args ?? {}, error: p.error, done_ms: doneAt, undo: ok ? reversal(p.action, p.args ?? {}, snap) : undefined, image };
        if (image) {
          void thumbOf(image, 560).then((th) => {
            row.thumb = th;
            this.save();
          });
        }
        return row;
      });
      bot.props = (r.actions ?? []).filter((p) => (p.status ?? 'proposed') === 'proposed').map(toProp);
      bot.status = 'done';
      haptic(bot.ran.some((x) => !x.ok) ? 'warning' : 'success');
      if (this.speakReplies && bot.text) void this.speak(bot);
    } catch (e) {
      if (ac.signal.aborted) {
        bot.status = 'stopped';
        bot.text = bot.text || '';
      } else {
        bot.status = 'error';
        bot.error = errText(e);
        haptic('error');
      }
    } finally {
      if (this.#ac === ac) this.#ac = null;
      this.busy = false;
      this.#touch(t, bot.text || text);
      this.save();
    }
  }

  /**
   * A one-tap tile for something that can't be undone (lock, sleep, restart…): instead of running it,
   * post your request and a local proposal card, so it only happens after an explicit confirm (no
   * model round-trip; confirming runs the action directly through `runProposed`).
   */
  proposeLocal(text: string, p: { action: string; title: string; args?: Record<string, unknown>; reason?: string; effect?: string; dangerous?: boolean }) {
    if (this.busy) return;
    stopSpeaking();
    const t = this.#ensureThread(text);
    const now = Date.now();
    t.messages.push({ id: uid(), role: 'user', text, ts: now, status: 'done' });
    t.messages.push({
      id: uid(),
      role: 'assistant',
      text: 'This one can’t be undone, so confirm first:',
      ts: now + 1,
      status: 'done',
      props: [{ id: uid(), action: p.action, title: p.title, args: p.args ?? {}, reason: p.reason ?? 'You asked for it', effect: p.effect, dangerous: !!p.dangerous, status: 'proposed' }],
    });
    this.#touch(t, text);
    haptic('light');
    this.save();
  }

  /** Undo an action Command mode already ran. */
  async undoRan(m: Msg, i: number) {
    const r = m.ran?.[i];
    if (!r?.undo || r.undone) return;
    try {
      await runAction(r.undo.action, r.undo.args, { silent: true });
      r.undone = true;
      haptic('success');
    } catch (e) {
      haptic('error');
      throw e;
    } finally {
      this.save();
    }
  }

  // ------------------------------------------------------------ proposals

  /** Run (or retry) a proposed action. Captures how to undo it first. */
  async runProp(m: Msg, p: Prop, opts: { quiet?: boolean } = {}) {
    if (p.status === 'running' || p.status === 'executed') return;
    const retry = p.status === 'failed';
    const before = snapshot();
    const undo = reversal(p.action, p.args, before);
    p.status = 'running';
    p.error = undefined;
    p.undone = false;
    try {
      // a failed proposal is spent on the agent (confirm answers 409), so a retry runs the action directly
      const result = await runProposed({ id: p.id, action: p.action, title: p.title, args: p.args, dangerous: p.dangerous, reason: p.reason, proposal_id: retry ? undefined : p.proposal_id });
      const image = imageFromResult(result);
      p.status = 'executed';
      p.undo = undo;
      p.delta = deltaFor(p.action, p.args, before, result, p.effect);
      p.job = jobFor(p.action, p.title, result);
      if (image) {
        p.image = image;
        void thumbOf(image, 560).then((th) => {
          p.thumb = th;
          this.save();
        });
      }
      if (p.job) this.#watchJob(p);
      if (!opts.quiet) haptic('success');
    } catch (e) {
      p.status = 'failed';
      p.error = errText(e);
      if (!opts.quiet) haptic('error');
    } finally {
      p.done_ms = Date.now();
      void m;
      this.save();
    }
  }

  #jobTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Mark a long-running job finished when its expected time is up, with a local notification. */
  #watchJob(p: Prop) {
    const j = p.job;
    if (!j || j.done || this.#jobTimers.has(p.id)) return;
    const left = Math.max(0, j.started_ms + j.eta_ms - Date.now());
    this.#jobTimers.set(
      p.id,
      setTimeout(() => {
        this.#jobTimers.delete(p.id);
        if (!p.job) return;
        p.job.done = true;
        haptic('success');
        void notifyLocal(`${p.title}: done`, 'Finished on your PC.', `ao-job-${p.id}`);
        this.save();
      }, left),
    );
  }

  /** Forget a memory the assistant saved in this reply (GET + PUT /ai/memory without it). */
  async forgetMemory(m: Msg, id: string) {
    const note = m.memory?.find((x) => x.id === id);
    if (!note || note.undone) return;
    note.undone = true;
    try {
      const r = await api.get<{ items: { id: string }[] }>('/ai/memory');
      const items = (r.items ?? []).filter((x) => x.id !== id);
      await api.put('/ai/memory', { items });
      haptic('success');
    } catch (e) {
      note.undone = false;
      haptic('error');
      throw e;
    } finally {
      this.save();
    }
  }

  /** Run every enabled step of a multi-step plan, in order. */
  async runPlan(m: Msg, props: Prop[]) {
    const steps = props.filter((p) => p.on !== false && (p.status === 'proposed' || p.status === 'failed'));
    for (const p of props) if (p.on === false && p.status === 'proposed') this.dismissProp(p, true);
    for (const p of steps) await this.runProp(m, p, { quiet: true });
    haptic(steps.some((p) => p.status === 'failed') ? 'warning' : 'success');
  }

  /** Reverse an executed proposal. */
  async undoProp(m: Msg, p: Prop) {
    if (!p.undo || p.undone || p.status !== 'executed') return;
    try {
      await runAction(p.undo.action, p.undo.args, { silent: true });
      p.undone = true;
      haptic('success');
    } catch (e) {
      haptic('error');
      throw e;
    } finally {
      void m;
      this.save();
    }
  }

  dismissProp(p: Prop, quiet = false) {
    p.status = 'rejected';
    if (!quiet) haptic('tick');
    if (p.proposal_id) void api.post('/ai/actions/reject', { proposal_id: p.proposal_id }).catch(() => {});
    this.save();
  }

  // ------------------------------------------------------------ threads

  /** PATCH /ai/threads/{id} (title / pinned). Local-only threads just stay local. */
  #patchThread(t: Thread, body: { title?: string; pinned?: boolean; model?: string | null }) {
    if (!t.synced) return Promise.resolve();
    return api.patch(`/ai/threads/${encodeURIComponent(t.id)}`, body);
  }

  /** Rename locally now and on the agent; rolls back and rethrows when the agent refuses. */
  async rename(id: string, title: string): Promise<void> {
    const t = this.threads.find((x) => x.id === id);
    const next = title.trim().slice(0, 80);
    if (!t || !next || next === t.title) return;
    const prev = { title: t.title, renamed: t.renamed };
    t.title = next;
    t.renamed = true;
    this.save();
    try {
      await this.#patchThread(t, { title: next });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') return; // gone on the agent: keep the local name
      t.title = prev.title;
      t.renamed = prev.renamed;
      this.save();
      throw e;
    }
  }

  /**
   * Remember the model on the open chat (PATCH /ai/threads/{id} `{model}`; null = back to the default)
   * so reopening it on any device answers with the same model. Best effort: the local pick still applies.
   */
  setThreadModel(model: string) {
    const t = this.current;
    if (!t || !t.messages.length) return;
    const prev = t.model;
    t.model = model || undefined;
    this.save();
    void this.#patchThread(t, { model: model || null }).catch(() => {
      t.model = prev;
      this.save();
    });
  }

  /** Pin is kept locally (works offline) and mirrored to the agent when it supports `pinned`. */
  togglePin(id: string) {
    const t = this.threads.find((x) => x.id === id);
    if (!t) return;
    t.pinned = !t.pinned;
    this.save();
    void this.#patchThread(t, { pinned: t.pinned }).catch(() => {});
  }

  /** Ask the agent for a short title (POST /ai/threads/{id}/title) and keep it. */
  async generateTitle(id: string): Promise<string | null> {
    const t = this.threads.find((x) => x.id === id);
    if (!t || !t.synced) return null;
    const r = await api.post<{ title: string }>(`/ai/threads/${encodeURIComponent(id)}/title`, {});
    const title = r.title?.trim().slice(0, 80);
    const live = this.threads.find((x) => x.id === id);
    if (!title || !live) return null;
    live.title = title;
    live.renamed = true; // keep it over the agent's first-message title
    this.save();
    void this.#patchThread(live, { title }).catch(() => {});
    return title;
  }

  #titled = new Set<string>();
  /** After the first exchange: replace the first-message title with an AI one (once, never over a manual rename). */
  async autoTitle(id: string): Promise<void> {
    const t = this.threads.find((x) => x.id === id);
    if (!t || !t.synced || t.renamed || this.#titled.has(id)) return;
    if (!t.messages.some((m) => m.role === 'assistant' && m.text)) return;
    this.#titled.add(id);
    try {
      await this.generateTitle(id);
    } catch {
      this.#titled.delete(id); // try again after the next reply
    }
  }

  /** Chats whose title or (loaded) messages mention `q`, with the matching snippet. */
  searchLocal(q: string): ThreadMatch[] {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    const out: ThreadMatch[] = [];
    for (const t of this.threads) {
      const m = [...t.messages].reverse().find((x) => x.text && stripContext(x.text).toLowerCase().includes(needle));
      if (m) out.push({ id: t.id, text: snippet(stripContext(m.text), needle), ts: m.ts });
      else if (t.title.toLowerCase().includes(needle)) out.push({ id: t.id, text: t.preview, ts: t.updated_ms });
      else if (t.preview.toLowerCase().includes(needle)) out.push({ id: t.id, text: snippet(t.preview, needle), ts: t.updated_ms });
    }
    return out;
  }

  /** Full-text search on the agent (GET /ai/threads?q=), covering chats this device never opened. */
  async searchServer(q: string, signal?: AbortSignal): Promise<ThreadMatch[]> {
    const r = await api.get<{ threads: (AiThreadSummary & { match?: { text: string; ts: number } | null })[] }>('/ai/threads', { query: { q }, signal });
    const out: ThreadMatch[] = [];
    for (const s of r.threads ?? []) {
      if (!this.threads.some((t) => t.id === s.id)) {
        this.threads.push({ id: s.id, title: s.title || 'Chat', created_ms: s.created_ms, updated_ms: s.updated_ms, messages: [], count: s.messages, preview: previewText(s.preview ?? ''), synced: true });
      }
      out.push({ id: s.id, text: s.match?.text ? snippet(s.match.text, q.trim().toLowerCase()) : previewText(s.preview ?? ''), ts: s.match?.ts ?? s.updated_ms });
    }
    return out;
  }

  /** Remove locally now; returns an undo + a commit (deletes on the agent). */
  remove(id: string): { undo: () => void; commit: () => void } {
    const i = this.threads.findIndex((x) => x.id === id);
    if (i < 0) return { undo: () => {}, commit: () => {} };
    const [t] = this.threads.splice(i, 1);
    const wasCurrent = this.currentId === id;
    if (wasCurrent) this.currentId = null;
    this.save();
    let undone = false;
    return {
      undo: () => {
        undone = true;
        this.threads.splice(Math.min(i, this.threads.length), 0, t);
        this.save();
        // put the user back in the chat they deleted (unless they've moved on to another one since)
        if (wasCurrent && this.currentId == null) void this.open(t.id);
      },
      commit: () => {
        if (undone || !t.synced) return;
        void api.del(`/ai/threads/${encodeURIComponent(t.id)}`).catch(() => {});
      },
    };
  }

  transcript(t: Thread): string {
    return [
      `# ${t.title}`,
      '',
      ...t.messages
        .filter((m) => m.text)
        .map((m) => `**${m.role === 'user' ? 'You' : 'Assistant'}:** ${m.text}`)
        .flatMap((s) => [s, '']),
    ]
      .join('\n')
      .trim();
  }

  // ------------------------------------------------------------ speech

  async speak(m: Msg) {
    if (this.speakingId === m.id) {
      stopSpeaking();
      this.speakingId = null;
      return;
    }
    this.speakingId = m.id;
    await speak(plainText(m.text));
    if (this.speakingId === m.id) this.speakingId = null;
  }

  stopSpeaking() {
    stopSpeaking();
    this.speakingId = null;
  }
}

export const chat = new ChatStore();

export interface ThreadMatch {
  id: string;
  /** snippet around the first hit */
  text: string;
  ts: number;
}

/** ~90 chars around the first hit of `needle` (lowercase), with ellipses. */
function snippet(text: string, needle: string): string {
  const flat = plainText(text).replace(/\s+/g, ' ').trim();
  const i = flat.toLowerCase().indexOf(needle);
  if (i < 0 || flat.length <= 90) return flat;
  const start = Math.max(0, i - 28);
  const end = Math.min(flat.length, start + 90);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}

/**
 * Hand a question to the Assistant tab from anywhere in the app and switch to it:
 *   askAssistant('Why is my GPU so hot?')
 *   askAssistant('Lock the PC', { command: true })        // Command mode (does it)
 *   askAssistant('What is on my screen?', { screen: true }) // attaches a screenshot first
 * Tab roots don't receive route params, so this goes through the store rather than the URL.
 */
export async function askAssistant(text: string, opts: { command?: boolean; screen?: boolean } = {}) {
  chat.init();
  chat.pending = { text, ...opts };
  const { nav } = await import('$lib/router/router.svelte.js');
  if (nav.activeTab !== 'assistant') nav.tab('assistant');
  else if (nav.depth > 0) nav.popToRoot();
}
