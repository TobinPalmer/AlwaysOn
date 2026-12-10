// Tiny matcher for search-as-you-type (command bar, More search, pickers).
//
//   const m = fuzzy('proc', 'Processes')   // → { score: 100, hits: [0,1,2,3] } | null
//   rank(items, q, (it) => [it.title, it.summary])  // best first, null-scored dropped
//
// Deliberately tight — a match has to look like something a person meant:
//   prefix 100 > word prefix 85 > every word of a multi-word query word-prefixes 80
//   > contiguous substring (3+ chars) 65 > acronym/initials 60
//   > near-contiguous typo match (4+ chars, starts on a word, ≤ 2 skipped chars) ≤ 40.
// Scattered subsequences ('fan' → 'notiFicAtioNs') never match.

export interface FuzzyMatch {
  score: number;
  /** indexes of matched characters in the original string (for highlighting) */
  hits: number[];
}

export const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BOUNDARY = '(^|[\\s/\\-_.·(&,:])';

/** index of `q` at a word start in `t` (or -1) */
function wordPrefixAt(t: string, q: string, from = 0): number {
  const re = new RegExp(`${BOUNDARY}${esc(q)}`, 'g');
  re.lastIndex = from;
  const m = re.exec(t);
  return m ? m.index + m[1].length : -1;
}

export function fuzzy(query: string, text: string | undefined | null): FuzzyMatch | null {
  if (!text) return null;
  const q = fold(query.trim()).replace(/\s+/g, ' ');
  if (!q) return null;
  const t = fold(text);
  // the folded string keeps one char per original char for Latin text (diacritics removed)
  const shorter = (base: number) => base - Math.min(10, Math.max(0, t.length - q.length) * 0.15);
  if (t.startsWith(q)) return { score: shorter(100), hits: range(0, q.length) };
  const wp = wordPrefixAt(t, q);
  if (wp >= 0) return { score: shorter(85), hits: range(wp, q.length) };

  // multi-word query: every word must start a word in the text ("boost fan" → "Boost Fans")
  const tokens = q.split(' ').filter(Boolean);
  if (tokens.length > 1) {
    const hits: number[] = [];
    let ok = true;
    for (const tok of tokens) {
      const at = wordPrefixAt(t, tok);
      if (at < 0) {
        ok = false;
        break;
      }
      hits.push(...range(at, tok.length));
    }
    if (ok) return { score: shorter(80), hits: [...new Set(hits)].sort((a, b) => a - b) };
  }

  // contiguous substring inside a word — only for 3+ chars (2-letter fragments match everything)
  if (q.length >= 3) {
    const i = t.indexOf(q);
    if (i >= 0) return { score: shorter(65), hits: range(i, q.length) };
  }

  // acronym / initials over consecutive words: "pm" → "Power Modes", "stp" → "Send to PC"
  const words = [...t.matchAll(/[a-z0-9]+/g)];
  const compact = q.replace(/ /g, '');
  if (compact.length >= 2 && compact.length <= words.length) {
    const initials = words.map((w) => w[0][0]).join('');
    const ai = initials.indexOf(compact);
    if (ai >= 0) return { score: 60, hits: words.slice(ai, ai + compact.length).map((w) => w.index!) };
  }

  // typo tolerance: near-contiguous run that starts on a word ("procs" → "Processes")
  if (compact.length < 4) return null;
  const hits: number[] = [];
  let ti = 0;
  let gaps = 0;
  for (const ch of compact) {
    const at = t.indexOf(ch, ti);
    if (at < 0) return null;
    if (hits.length) gaps += at - hits[hits.length - 1] - 1;
    if (gaps > 2) return null;
    hits.push(at);
    ti = at + 1;
  }
  const start = hits[0];
  if (start > 0 && !/[\s/\-_.·(&,:]/.test(t[start - 1])) return null;
  return { score: 40 - gaps * 4, hits };
}

export interface Ranked<T> {
  item: T;
  score: number;
  /** highlight indexes in the first field (title) */
  hits: number[];
  /** highlight indexes in the second field (subtitle/summary), when it matched too */
  subHits: number[];
  /** index of the field that produced the best score */
  field: number;
}

/** Rank items by their best field match (fields earlier in the list weigh more). */
export function rank<T>(items: T[], query: string, fields: (it: T) => (string | undefined | null)[], limit = Infinity): Ranked<T>[] {
  const out: Ranked<T>[] = [];
  for (const item of items) {
    let best: { score: number; field: number } | null = null;
    let hits: number[] = [];
    let subHits: number[] = [];
    fields(item).forEach((f, i) => {
      const m = fuzzy(query, f);
      if (!m) return;
      if (i === 0) hits = m.hits;
      if (i === 1 && m.score >= 60) subHits = m.hits;
      const s = m.score * (i === 0 ? 1 : 0.8 - i * 0.05);
      if (!best || s > best.score) best = { score: s, field: i };
    });
    if (best) {
      const b = best as { score: number; field: number };
      out.push({ item, score: b.score, field: b.field, hits, subHits });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Split `text` into runs for highlighting matched characters. */
export function highlight(text: string, hits: number[]): { t: string; on: boolean }[] {
  if (!hits.length) return [{ t: text, on: false }];
  const set = new Set(hits);
  const runs: { t: string; on: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const on = set.has(i);
    const last = runs[runs.length - 1];
    if (last && last.on === on) last.t += text[i];
    else runs.push({ t: text[i], on });
  }
  return runs;
}
