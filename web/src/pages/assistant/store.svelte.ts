// Assistant chat state: threads (cached locally for instant paint + offline reading, synced with the
// agent's /ai/threads), streaming replies over SSE, stop/regenerate, Command mode and action proposals.
//
// Local cache: `ao.assistant.threads` (≤40 threads, ≤80 messages each, small JPEG thumbnails).
// Prefs:       `ao.assistant` → { model, speak, cmd }.

import { api, ApiError } from '$lib/core/api';
import { sse } from '$lib/core/sse';
import { command, runProposed } from '$lib/core/ai';
import { haptic } from '$lib/core/haptics';
import { Typewriter } from '$lib/core/typewriter.svelte';
import type { AiAttachment, AiDoneEvent, AiMessage, AiMetaEvent, AiThread, AiThreadSummary, Proposal, ProposalStatus } from '$lib/types/ai';
import { plainText } from './md';
import { speak, stopSpeaking } from './speech';

export interface Attachment {
  id: string;
  kind: 'image' | 'screen' | 'camera';
  /** small data: URL kept in the cache */
  thumb?: string;
  /** full data: URL (images only; memory only) */
  data?: string;
  name?: string;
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
  ran?: { title: string; ok: boolean }[];
  model?: string;
  mode?: 'command';
  status?: 'pending' | 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
  stats?: MsgStats;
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
}

interface Prefs {
  model: string;
  speak: boolean;
  cmd: boolean;
}

const KEY = 'ao.assistant.threads';
const PREFS = 'ao.assistant';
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
});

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
      return lp && lp.status !== 'proposed' ? { ...sp, status: lp.status, error: lp.error } : sp;
    });
    out.push({
      ...(match ?? {}),
      id: match?.id ?? uid(),
      role: sm.role,
      text: sm.text || match?.text || '',
      ts: sm.ts,
      model: sm.model ?? match?.model,
      atts: match?.atts ?? sm.attachments?.map((kind) => ({ id: uid(), kind })),
      props: props ?? match?.props,
      error: sm.error,
      status: sm.error ? 'error' : match?.status === 'stopped' ? 'stopped' : 'done',
    });
  }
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

  current = $derived(this.threads.find((t) => t.id === this.currentId) ?? null);

  init() {
    if (this.#inited) return;
    this.#inited = true;
    const p = readJson<Partial<Prefs>>(PREFS, {});
    this.model = p.model ?? '';
    this.speakReplies = !!p.speak;
    this.commandMode = !!p.cmd;
    this.threads = readJson<Thread[]>(KEY, []).map((t) => ({
      ...t,
      messages: (t.messages ?? []).map((m) => (m.status === 'streaming' || m.status === 'pending' ? { ...m, status: 'stopped' as const } : m)),
    }));
  }

  savePrefs() {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ model: this.model, speak: this.speakReplies, cmd: this.commandMode } satisfies Prefs));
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
              messages: t.messages.slice(-MAX_MSGS).map((m) => ({ ...m, atts: m.atts?.map(({ data: _d, thumb, ...a }) => (thumbs ? { ...a, thumb } : a)) })),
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

  // ------------------------------------------------------------ server sync

  async refresh() {
    this.syncing = true;
    try {
      const r = await api.get<{ threads: AiThreadSummary[] }>('/ai/threads');
      const seen = new Set<string>();
      for (const s of r.threads ?? []) {
        seen.add(s.id);
        const t = this.threads.find((x) => x.id === s.id);
        if (t) {
          if (!t.renamed) t.title = s.title || t.title;
          if (s.updated_ms > t.updated_ms) t.full = false;
          t.updated_ms = Math.max(t.updated_ms, s.updated_ms);
          t.count = s.messages;
          t.preview = s.preview || t.preview;
          t.synced = true;
        } else {
          this.threads.push({ id: s.id, title: s.title || 'Chat', created_ms: s.created_ms, updated_ms: s.updated_ms, messages: [], count: s.messages, preview: s.preview, synced: true });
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
    if (preview) t.preview = plainText(preview).slice(0, 140);
  }

  // ------------------------------------------------------------ chat

  async send(text: string, atts: Attachment[] = [], opts: { regenerate?: boolean } = {}) {
    text = text.trim();
    if (this.busy || (!text && !atts.length)) return;
    if (this.commandMode && !atts.length && !opts.regenerate) return this.runCommand(text);
    stopSpeaking();
    this.speakingId = null;
    const t = this.#ensureThread(text || 'Photo');
    if (!opts.regenerate) {
      t.messages.push({ id: uid(), role: 'user', text, ts: Date.now(), atts: atts.length ? atts : undefined, status: 'done' });
    }
    t.messages.push({ id: uid(), role: 'assistant', text: '', ts: Date.now() + 1, status: 'pending', model: this.model || undefined });
    const bot = t.messages[t.messages.length - 1];
    this.#touch(t, text);
    this.tw.reset();
    this.streamingId = bot.id;
    this.busy = true;
    this.#requestId = null;
    const ac = (this.#ac = new AbortController());

    const attachments: AiAttachment[] = atts.map((a) =>
      a.data ? { kind: 'image', data_base64: a.data, name: a.name ?? a.kind } : a.kind === 'image' ? { kind: 'image', data_base64: a.thumb ?? '', name: a.name } : { kind: a.kind },
    );
    const body = {
      thread_id: t.synced ? t.id : undefined,
      message: text || 'What’s in this picture?',
      model: this.model || undefined,
      attachments: attachments.length ? attachments : undefined,
      regenerate: opts.regenerate || undefined,
    };

    let gotDone = false;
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
        } else if (ev.event === 'delta' || ev.event === 'message') {
          const piece = typeof j === 'object' && j ? String((j.text ?? j.delta ?? '') as string) : ev.data;
          if (!piece) continue;
          bot.status = 'streaming';
          bot.text += piece;
          this.tw.push(piece);
        } else if (ev.event === 'actions') {
          const list = (Array.isArray(j) ? j : []) as Proposal[];
          bot.props = list.map(toProp);
          haptic('light');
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
            if (d.thread_id && t.id !== d.thread_id && t.id.startsWith('local-')) {
              const wasCurrent = this.currentId === t.id;
              t.id = d.thread_id;
              t.synced = true;
              if (wasCurrent) this.currentId = t.id;
            }
          }
          bot.status = 'done';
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
      this.#touch(t, bot.text || text);
      t.full = true;
      this.save();
      if (bot.status === 'done') haptic('success');
      else if (bot.status === 'error') haptic('error');
      if (bot.status === 'done' && this.speakReplies && bot.text) void this.speak(bot);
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
    const failedBeforeServer = t.messages[i].status === 'error' && !t.synced;
    t.messages.splice(i, 1);
    haptic('light');
    if (user.mode === 'command') {
      t.messages.splice(u, 1);
      return this.runCommand(user.text);
    }
    if (failedBeforeServer) {
      // the agent never saw this turn: send it fresh
      t.messages.splice(u, 1);
      const was = this.commandMode;
      this.commandMode = false;
      await this.send(user.text, user.atts ?? []);
      this.commandMode = was;
      return;
    }
    await this.send(user.text, user.atts ?? [], { regenerate: true });
  }

  // ------------------------------------------------------------ command mode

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
    try {
      const r = await command(text, ac.signal);
      bot.text = r.reply ?? '';
      bot.ran = r.ran.map((x) => ({ title: x.title ?? 'Action', ok: x.ok }));
      bot.props = r.actions.map((a) => ({
        id: a.id,
        action: a.action,
        title: a.title,
        args: a.args ?? {},
        reason: a.reason ?? '',
        dangerous: !!a.dangerous,
        status: 'proposed' as const,
        proposal_id: a.proposal_id,
      }));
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

  // ------------------------------------------------------------ proposals

  async runProp(m: Msg, p: Prop) {
    if (p.status === 'running' || p.status === 'executed') return;
    p.status = 'running';
    p.error = undefined;
    try {
      await runProposed({ id: p.id, action: p.action, title: p.title, args: p.args, dangerous: p.dangerous, reason: p.reason, proposal_id: p.proposal_id });
      p.status = 'executed';
      haptic('success');
    } catch (e) {
      p.status = 'failed';
      p.error = errText(e);
      haptic('error');
    } finally {
      void m;
      this.save();
    }
  }

  dismissProp(p: Prop) {
    p.status = 'rejected';
    haptic('tick');
    if (p.proposal_id) void api.post('/ai/actions/reject', { proposal_id: p.proposal_id }).catch(() => {});
    this.save();
  }

  // ------------------------------------------------------------ threads

  rename(id: string, title: string) {
    const t = this.threads.find((x) => x.id === id);
    if (!t || !title.trim()) return;
    t.title = title.trim().slice(0, 80);
    t.renamed = true;
    this.save();
  }

  togglePin(id: string) {
    const t = this.threads.find((x) => x.id === id);
    if (!t) return;
    t.pinned = !t.pinned;
    this.save();
  }

  /** Remove locally now; returns an undo + a commit (deletes on the agent). */
  remove(id: string): { undo: () => void; commit: () => void } {
    const i = this.threads.findIndex((x) => x.id === id);
    if (i < 0) return { undo: () => {}, commit: () => {} };
    const [t] = this.threads.splice(i, 1);
    if (this.currentId === id) this.currentId = null;
    this.save();
    let undone = false;
    return {
      undo: () => {
        undone = true;
        this.threads.splice(Math.min(i, this.threads.length), 0, t);
        this.save();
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
  const { nav } = await import('$lib/router/router.svelte');
  if (nav.activeTab !== 'assistant') nav.tab('assistant');
  else if (nav.depth > 0) nav.popToRoot();
}
