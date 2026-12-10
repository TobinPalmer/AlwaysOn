// Shared Terminal types: output rows (raw line + parsed ANSI tokens) and the job summary extras the
// mock already sends (backend gap: `preview`, `tail`, `waiting` on GET /shell/jobs).
import type { ShellJob } from '$lib/types/extras';
import { freshState, parseLine, stripAnsi, type SgrState, type Tok } from './ansi';

export type Stream = 'stdout' | 'stderr' | 'stdin';
export interface Row {
  stream: Stream;
  raw: string;
  plain: string;
  toks: Tok[];
}
export type Job = ShellJob & {
  /** first non-empty output line (ANSI stripped) */
  preview?: string | null;
  /** last non-empty output line */
  tail?: string | null;
  /** blocked on stdin (prompt shown) */
  waiting?: boolean;
};

/** Parse one streamed line. One SGR state per job: colours set on one line carry to the next. */
export function toRow(stream: string, raw: string, state: SgrState): Row {
  const s: Stream = stream === 'stderr' ? 'stderr' : stream === 'stdin' ? 'stdin' : 'stdout';
  if (s === 'stdin') return { stream: s, raw, plain: raw, toks: [{ text: raw, style: '', cls: '' }] };
  return { stream: s, raw, plain: stripAnsi(raw), toks: parseLine(raw, state) };
}
export function toRows(lines: { stream: string; line: string }[]): { rows: Row[]; state: SgrState } {
  const state = freshState();
  return { rows: lines.map((l) => toRow(l.stream, l.line, state)), state };
}
