// AI Log Doctor for the miner (POST /ai/log-doctor, SSE — docs/API.md "AI").
//
//   const r = await runLogDoctor(signal, { onText: (t) => tw.push(t), onActions: (a) => (fixes = a) });
//   const r = await runLogDoctor(signal, { onText }, { lines: myLines });   // diagnose given lines
//
// Without `lines` it fetches the last `tail` (default 250) lines of `GET /miner/log` itself, so the
// home page's failed hero can call it with no Log page context. Events: meta → delta* → actions? →
// done | error. `actions` is a bare Proposal[]; `done.actions` repeats it — proposals are delivered
// once to onActions as ProposedAction[] (render with <ProposalChips>, run via runProposed).
// Resolves with the full text + proposals; rejects on error (not on abort — then it resolves with
// what it had, `aborted: true`).

import { api } from '$lib/core/api';
import { sse } from '$lib/core/sse';
import { proposalsFrom, type ProposedAction } from '$lib/core/ai';
import type { MinerLogLine } from '$lib/types/miner';
import { logTime } from './log';

export interface DoctorHandlers {
  /** streamed Markdown chunk */
  onText?: (chunk: string) => void;
  /** proposed fixes (pending, need confirm) — called at most once */
  onActions?: (actions: ProposedAction[]) => void;
  /** `meta` event (request_id, model…) */
  onMeta?: (meta: Record<string, unknown>) => void;
}

export interface DoctorOptions {
  /** lines to diagnose (already formatted); default: fetch the tail of /miner/log */
  lines?: string[];
  /** only this coin's lines when fetching */
  coin?: string;
  /** how many lines to fetch / send (default 250) */
  tail?: number;
  /**
   * The supervisor's restart count (`coin.restarts`). The log ring may only hold the last few
   * crashes, so this is sent as a leading context line — the diagnosis then quotes the same number
   * as the hero ("crashed 5 times") instead of counting exit lines itself.
   */
  restarts?: number;
}

export interface DoctorResult {
  text: string;
  actions: ProposedAction[];
  lines: number;
  model?: string;
  aborted?: boolean;
}

/** "12:04:31 [prl] share accepted…" — the line format the doctor reads. */
export const doctorLine = (l: MinerLogLine) => `${logTime(l.ts)} [${l.coin}] ${l.line}`;

export async function runLogDoctor(signal: AbortSignal, h: DoctorHandlers = {}, opts: DoctorOptions = {}): Promise<DoctorResult> {
  const tail = opts.tail ?? 250;
  let lines = opts.lines;
  if (!lines) {
    const r = await api.get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: tail, ...(opts.coin ? { coin: opts.coin } : {}) }, signal });
    lines = r.lines.map(doctorLine);
  }
  lines = lines.slice(-tail);
  if (opts.restarts != null && opts.restarts > 0) lines = [contextLine(opts.restarts), ...lines];
  const out: DoctorResult = { text: '', actions: [], lines: lines.length };
  const deliver = (v: unknown) => {
    if (out.actions.length) return;
    const list = proposalsFrom(v);
    if (!list.length) return;
    out.actions = list;
    h.onActions?.(list);
  };
  try {
    for await (const ev of sse('/ai/log-doctor', { source: 'miner', lines }, { signal })) {
      if (ev.event === 'meta') {
        const m = (ev.json ?? {}) as Record<string, unknown>;
        if (typeof m.model === 'string') out.model = m.model;
        h.onMeta?.(m);
        continue;
      }
      if (ev.event === 'actions') {
        deliver(ev.json);
        continue;
      }
      if (ev.event === 'done') {
        deliver(ev.json);
        break;
      }
      if (ev.event === 'error') {
        const j = ev.json as { error?: string } | undefined;
        if (j?.error === 'cancelled') return { ...out, aborted: true };
        throw new Error(j?.error ?? (ev.data || 'The Log Doctor ran into a problem'));
      }
      const j = ev.json as { text?: string; delta?: string } | string | undefined;
      const piece = typeof j === 'string' ? j : j && typeof j === 'object' ? (j.text ?? j.delta) : ev.data;
      if (piece) {
        out.text += piece;
        h.onText?.(piece);
      }
    }
  } catch (e) {
    if (signal.aborted) return { ...out, aborted: true };
    throw e;
  }
  return out;
}

/** "supervisor context: 5 crashes this session (restart count 5)" — parsed by the mock, read by the model. */
export const contextLine = (restarts: number) => `supervisor context: ${restarts} crash${restarts === 1 ? '' : 'es'} this session (restart count ${restarts})`;

/** First Markdown paragraph, stripped of formatting. */
function firstParagraph(text: string): string {
  const first = text.split(/\n\s*\n/).find((p) => p.trim()) ?? '';
  return first
    .replace(/^\s*[-*]\s+/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/^(Summary|Diagnosis):\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whole sentences at the start of `s`. A sentence ends in . ! ? (or …) followed by whitespace + a
 * capital/quote/digit, or the end of the text, so "BzMiner 21.5.3" and "e.g. a" don't split.
 */
function sentences(s: string): string[] {
  const out: string[] = [];
  const re = /[.!?…]+["”’)]?(?=\s+["“(A-Z0-9]|\s*$)/g;
  let from = 0;
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(s))) {
    const end = mm.index + mm[0].length;
    out.push(s.slice(from, end).trim());
    from = end;
  }
  return out.filter(Boolean);
}

/**
 * A one- or two-sentence diagnosis for a hero/notification — always ends on a sentence boundary
 * (the second sentence only if both fit in ~150 characters), never mid-word. While a stream is still
 * arriving and no sentence has completed yet, returns '' — unless `final` (the stream ended), then
 * the paragraph as written.
 */
export function doctorHeadline(text: string, final = true, max = 150): string {
  const p = firstParagraph(text);
  const ss = sentences(p);
  if (!ss.length) return final ? p : '';
  return ss[1] && ss[0].length + ss[1].length + 1 <= max ? `${ss[0]} ${ss[1]}` : ss[0];
}

/**
 * Deterministic first read of a crash — runs instantly (and with AI off or offline) from the
 * supervisor's error and the log tail; the AI Doctor then refines it. Null when nothing matches.
 */
export function localDiagnosis(error: string | null | undefined, lines: string[] = []): string | null {
  const hay = [error ?? '', ...lines.slice(-80)].join('\n');
  const code = /exited with code (\d+)/i.exec(hay)?.[1];
  const quick = /within a minute|\(\d+ restarts? in \d+ min\)/i.test(hay);
  const after = quick ? ', each time within a minute of starting' : '';
  if (/illegal (memory )?address|illegal memory access|cuda error 700/i.test(hay))
    return `BzMiner crashed with a CUDA illegal memory access${after}. That usually means the GPU memory overclock or intensity is too aggressive.`;
  if (/out of memory|CUDA_ERROR_OUT_OF_MEMORY|cudaErrorMemoryAllocation|alloc(ation)? fail/i.test(hay))
    return `The GPU ran out of memory${after}. Another app may be using VRAM, or the intensity is too high.`;
  if (/xid|gpu has fallen off|device lost|launch timed out|TDR/i.test(hay))
    return `The graphics driver reset the GPU${after}. An unstable overclock or a driver crash is the usual cause.`;
  if (/invalid (wallet|address)|bad wallet|unauthori[sz]ed|login failed|auth/i.test(hay))
    return 'The pool rejected the login. Check the wallet address in Miner Settings.';
  if (/connection refused|timed out|could not resolve|dns|no route to host|stratum.*(error|fail)/i.test(hay))
    return 'BzMiner couldn’t keep a connection to the pool. The pool or your network may be down.';
  if (/no such file|not found|permission denied/i.test(hay)) return 'BzMiner couldn’t start. Check the BzMiner path in Miner Settings.';
  if (code && code !== '0') return `BzMiner exited with code ${code}${after}.`;
  return null;
}
