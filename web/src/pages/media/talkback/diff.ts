// Word-level diff for the "Say it for me" AI rewrite preview: which words the assistant kept,
// dropped and added. LCS over normalised words (case / punctuation-insensitive); whitespace is
// carried on the token so the output re-joins exactly.

export type DiffOp = 'same' | 'add' | 'del';
export interface DiffTok {
  text: string;
  op: DiffOp;
}
/** a run of same-op words; `gap` is the whitespace after it (kept outside the highlight) */
export interface DiffRun extends DiffTok {
  gap: string;
}

const words = (s: string) => s.match(/\S+\s*/g) ?? [];
const key = (w: string) => w.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}']+/gu, '');

/** diff `a` (original) → `b` (rewrite): `{ from, to }` token lists to render each side */
export function wordDiff(a: string, b: string): { from: DiffRun[]; to: DiffRun[]; changed: number } {
  const A = words(a);
  const B = words(b);
  const ka = A.map(key);
  const kb = B.map(key);
  const n = A.length;
  const m = B.length;
  // LCS table (phrases are short: ≤ 300 chars)
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = ka[i] && ka[i] === kb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const from: DiffTok[] = [];
  const to: DiffTok[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ka[i] && ka[i] === kb[j]) {
      from.push({ text: A[i++], op: 'same' });
      to.push({ text: B[j++], op: 'same' });
    } else if (L[i + 1][j] >= L[i][j + 1]) from.push({ text: A[i++], op: 'del' });
    else to.push({ text: B[j++], op: 'add' });
  }
  while (i < n) from.push({ text: A[i++], op: 'del' });
  while (j < m) to.push({ text: B[j++], op: 'add' });
  const changed = to.filter((t) => t.op === 'add').length + from.filter((t) => t.op === 'del').length;
  return { from: runs(from), to: runs(to), changed };
}

/** merge neighbours with the same op into one run; the run's trailing space is split off (`gap`)
 *  so highlights hug the words */
function runs(toks: DiffTok[]): DiffRun[] {
  const out: DiffRun[] = [];
  for (const t of toks) {
    const last = out[out.length - 1];
    if (last && last.op === t.op) last.text += last.gap + t.text;
    else out.push({ text: t.text, op: t.op, gap: '' });
    const cur = out[out.length - 1];
    const trimmed = cur.text.trimEnd();
    cur.gap = cur.text.slice(trimmed.length);
    cur.text = trimmed;
  }
  return out;
}
