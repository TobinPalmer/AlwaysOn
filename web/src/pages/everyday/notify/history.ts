// Send to PC persistence: recents, scheduled sends and phrases.
// Server-side on agents that have the `/notify/*` endpoints (so they survive reinstalls and show on
// every phone), with a localStorage copy as an instant-paint cache and the fallback for older agents.
import { api, ApiError } from '$lib/core/api';
import { caps } from '$lib/core/session.svelte.js';
import { MAX_SENDS, isMode, type Mode, type Reply, type Sent, type SendMode } from '../send';
import type { Repeat } from './when';

const LKEY = 'ao.everyday.sends';

/** Server shapes (`at_ms` rather than `at`). */
interface WireReply {
  text: string;
  at_ms: number;
  by?: string | null;
}
export interface WireSent extends Omit<Sent, 'at' | 'reply'> {
  at_ms: number;
  reply?: WireReply | null;
}

export const fromWireReply = (r: WireReply | null | undefined): Reply | null => (r ? { text: r.text, at: r.at_ms, by: r.by ?? undefined } : null);
const fromWire = (w: WireSent): Sent => ({ ...w, at: w.at_ms, reply: fromWireReply(w.reply) });
const toWire = (s: Sent): WireSent => ({ ...s, at_ms: s.at, reply: s.reply ? { text: s.reply.text, at_ms: s.reply.at, by: s.reply.by } : null });

const unsupported = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 501 || e.status === 405);

/** The agent keeps history itself (unknown caps = try it). */
export const hasServerHistory = () => !caps.known || caps.has('notify_history');
export const hasSchedule = () => !caps.known || caps.has('notify_schedule');
export const hasReplies = () => !caps.known || caps.has('notify_actions');
export const hasReplyInput = () => !caps.known || caps.has('notify_reply_input');
export const hasReceipts = () => !caps.known || caps.has('notify_receipts');
export const hasRepeat = () => !caps.known || caps.has('notify_repeat');
export const hasTtsStop = () => !caps.known || caps.has('tts_stop');

// ------------------------------------------------------------------------------------------ local cache

export function loadLocal(): Sent[] {
  try {
    const v = JSON.parse(localStorage.getItem(LKEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.text === 'string' && isMode(x.mode) && x.mode !== 'attention').slice(0, MAX_SENDS) : [];
  } catch {
    return [];
  }
}

export function saveLocal(list: Sent[]) {
  try {
    localStorage.setItem(LKEY, JSON.stringify(list.slice(0, MAX_SENDS)));
  } catch {
    /* private mode */
  }
}

// ------------------------------------------------------------------------------------------ history

export interface History {
  list: Sent[];
  /** true when the list came from the agent (shared across phones) */
  server: boolean;
}

// Sends that couldn't be recorded on the agent (it was offline or erroring) wait here and are
// pushed up the next time the history loads, so the list on every phone catches up.
const PKEY = 'ao.everyday.sends.pending';

function pendingIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(PKEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function setPending(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(PKEY, JSON.stringify([...new Set(ids)].slice(0, MAX_SENDS)));
    else localStorage.removeItem(PKEY);
  } catch {
    /* private mode */
  }
}
export const pendingCount = () => pendingIds().length;

/**
 * The agent's history (after pushing anything that's waiting to sync). Throws when the agent has
 * history but couldn't be reached — the caller shows its local copy with a retry.
 */
export async function loadHistory(): Promise<History> {
  if (hasServerHistory()) {
    try {
      const r = await api.get<{ entries: WireSent[] }>('/notify/history', { timeoutMs: 8000 });
      let list = (r.entries ?? []).filter((e) => isMode(e.mode)).map(fromWire);
      const waiting = pendingIds();
      if (waiting.length) {
        const have = new Set(list.map((x) => x.id));
        const up = loadLocal().filter((x) => waiting.includes(x.id) && !have.has(x.id));
        const failed: string[] = [];
        for (const s of [...up].reverse()) {
          try {
            await api.post('/notify/history', toWire(s), { timeoutMs: 8000 });
          } catch {
            failed.push(s.id);
          }
        }
        setPending(failed);
        list = [...up, ...list].sort((a, b) => b.at - a.at).slice(0, MAX_SENDS);
      }
      saveLocal(list);
      return { list, server: true };
    } catch (e) {
      if (!unsupported(e)) throw e;
    }
  }
  return { list: loadLocal(), server: false };
}

/** Record a send. Returns the server's copy (it may carry a reply already). */
export async function addHistory(s: Sent, server: boolean): Promise<Sent> {
  if (!server) return s;
  try {
    const r = await api.post<{ entry: WireSent }>('/notify/history', toWire(s));
    return r?.entry ? fromWire(r.entry) : s;
  } catch (e) {
    // the send itself worked; remember to record it once the agent answers again
    if (!unsupported(e)) setPending([...pendingIds(), s.id]);
    return s;
  }
}

export async function removeHistory(id: string, server: boolean) {
  setPending(pendingIds().filter((x) => x !== id));
  if (server) await api.del(`/notify/history/${encodeURIComponent(id)}`);
}

export async function clearHistory(server: boolean) {
  setPending([]);
  if (server) await api.del('/notify/history');
}

export async function restoreHistory(list: Sent[], server: boolean) {
  if (server) for (const s of [...list].reverse()) await addHistory(s, true);
}

// ------------------------------------------------------------------------------------------ scheduled

export interface Scheduled {
  id: string;
  at: number;
  mode: Exclude<Mode, 'drop'>;
  title?: string;
  text: string;
  rate?: number;
  voice?: string;
  actions?: string[];
  reply_input?: boolean;
  /** attention: the volume to ring at */
  vol?: number;
  repeat?: Repeat;
  device?: string;
}
interface WireScheduled extends Omit<Scheduled, 'at'> {
  at_ms: number;
}

export async function loadScheduled(): Promise<Scheduled[] | null> {
  if (!hasSchedule()) return null;
  try {
    const r = await api.get<{ scheduled: WireScheduled[] }>('/notify/scheduled', { timeoutMs: 8000 });
    return (r.scheduled ?? []).map((w) => ({ ...w, at: w.at_ms })).sort((a, b) => a.at - b.at);
  } catch (e) {
    if (unsupported(e)) return null;
    throw e;
  }
}

export async function schedule(s: Omit<Scheduled, 'id'>): Promise<Scheduled> {
  const { at, ...rest } = s;
  const r = await api.post<{ scheduled: WireScheduled }>('/notify/schedule', { ...rest, at_ms: at });
  return { ...r.scheduled, at: r.scheduled.at_ms };
}

/** Change a scheduled send (`PATCH`); agents without it get the old one replaced. */
export async function updateScheduled(id: string, s: Omit<Scheduled, 'id'>): Promise<Scheduled> {
  const { at, ...rest } = s;
  try {
    const r = await api.patch<{ scheduled: WireScheduled }>(`/notify/scheduled/${encodeURIComponent(id)}`, { ...rest, at_ms: at });
    return { ...r.scheduled, at: r.scheduled.at_ms };
  } catch (e) {
    if (!unsupported(e)) throw e;
    const next = await schedule(s);
    await unschedule(id).catch(() => {});
    return next;
  }
}

export async function unschedule(id: string) {
  await api.del(`/notify/scheduled/${encodeURIComponent(id)}`);
}

export type { SendMode };
