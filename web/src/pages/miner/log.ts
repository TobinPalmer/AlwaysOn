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
