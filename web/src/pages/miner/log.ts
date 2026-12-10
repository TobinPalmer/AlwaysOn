// BzMiner log line classification + search-highlight splitting (Log page and the tab preview).

import type { MinerLogLine } from '$lib/types/miner';

export type LogKind = 'ok' | 'bad' | 'job' | 'stat' | 'warn' | 'info';

export function classify(l: MinerLogLine): LogKind {
  const s = l.line.toLowerCase();
  if (l.stream === 'stderr' || /\b(error|rejected|failed|fatal|exited with code [1-9]|cuda error|timed out|lost)\b/.test(s)) return 'bad';
  if (/(spike|reconnect|throttl|warning|retry|thermal)/.test(s)) return 'warn';
  if (/accepted|first share|mining$/.test(s)) return 'ok';
  if (/new job|stratum|connect|authorized/.test(s)) return 'job';
  if (/[kmg]?h\/s/.test(s)) return 'stat';
  return 'info';
}

export const KIND_COLOR: Record<LogKind, string> = {
  ok: 'var(--good)',
  bad: 'var(--bad)',
  job: 'var(--cool)',
  stat: 'var(--accent)',
  warn: 'var(--warn)',
  info: 'var(--label-2)',
};

/** Split text into [plain, match, plain, match…] chunks for highlighting (case-insensitive). */
export function splitMatches(text: string, q: string): { t: string; hit: boolean }[] {
  if (!q) return [{ t: text, hit: false }];
  const out: { t: string; hit: boolean }[] = [];
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  let i = 0;
  while (i < text.length) {
    const j = lower.indexOf(ql, i);
    if (j < 0) {
      out.push({ t: text.slice(i), hit: false });
      break;
    }
    if (j > i) out.push({ t: text.slice(i, j), hit: false });
    out.push({ t: text.slice(j, j + q.length), hit: true });
    i = j + q.length;
  }
  return out;
}

const tf = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const logTime = (ts: number) => tf.format(ts);

const full = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' });
/** "Tue 7:12:41 PM" — the long form for titles / the expanded line. */
export const logTimeFull = (ts: number) => full.format(ts);

const p2 = (n: number) => String(n).padStart(2, '0');
/** "12:41" (mm:ss) — compact gutter timestamp. */
export const logClock = (ts: number) => {
  const d = new Date(ts);
  return `${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};

/** BzMiner's "new job #… from host:port …" chatter — collapsed into runs on the Log page. */
export const NEW_JOB = /^new job\b/i;
const JOB_HOST = /from\s+([\w.-]+(?::\d+)?)/i;
export const jobHost = (line: string) => JOB_HOST.exec(line)?.[1] ?? null;

export type LogItem<R> = { t: 'line'; r: R } | { t: 'jobs'; key: number; rows: R[]; host: string | null };

/**
 * Fold runs of `min`+ consecutive new-job lines (same coin) into one `jobs` item keyed by the first
 * row's id (stable while the run grows live).
 */
export function foldJobs<R extends { id: number; coin: string; line: string }>(rows: R[], min = 2): LogItem<R>[] {
  const out: LogItem<R>[] = [];
  let run: R[] = [];
  const flush = () => {
    if (run.length >= min) out.push({ t: 'jobs', key: run[0].id, rows: run, host: jobHost(run[0].line) });
    else for (const r of run) out.push({ t: 'line', r });
    run = [];
  };
  for (const r of rows) {
    if (NEW_JOB.test(r.line) && (!run.length || run[0].coin === r.coin)) run.push(r);
    else {
      flush();
      if (NEW_JOB.test(r.line)) run.push(r);
      else out.push({ t: 'line', r });
    }
  }
  flush();
  return out;
}

/** Plain-text export: "2026-12-10 19:12:41 [prl] stdout  line". */
export function logText(rows: MinerLogLine[]): string {
  const iso = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  };
  return rows.map((r) => `${iso(r.ts)} [${r.coin}] ${r.stream === 'stderr' ? 'ERR ' : ''}${r.line}`).join('\n') + '\n';
}
