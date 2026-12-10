// Tiny fuzzy matcher for search-as-you-type (command bar, pickers).
//
//   const m = fuzzy('proc', 'Processes')   // → { score: 100, hits: [0,1,2,3] } | null
//   rank(items, q, (it) => [it.title, it.summary])  // best first, null-scored dropped
//
// Scores: prefix 100 > word prefix 85 > substring 65 > acronym 60 > in-order subsequence (≤ 50).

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

export function fuzzy(query: string, text: string | undefined | null): FuzzyMatch | null {
  if (!text) return null;
  const q = fold(query.trim());
  if (!q) return null;
  const t = fold(text);
  // the folded string keeps one char per original char for Latin text (diacritics removed)
  const shorter = (base: number) => base - Math.min(10, (t.length - q.length) * 0.15);
  if (t.startsWith(q)) return { score: shorter(100), hits: range(0, q.length) };
  const wb = new RegExp(`(^|[\\s/\\-_.·(])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(t);
  if (wb) return { score: shorter(85), hits: range(wb.index + wb[1].length, q.length) };
  const i = t.indexOf(q);
  if (i >= 0) return { score: shorter(65), hits: range(i, q.length) };
  // acronym: "pm" → "Power Modes"
  const words = [...t.matchAll(/[a-z0-9]+/g)];
  if (q.length >= 2 && q.length <= words.length) {
    const initials = words.map((w) => w[0][0]).join('');
    const ai = initials.indexOf(q);
    if (ai >= 0) return { score: 60, hits: words.slice(ai, ai + q.length).map((w) => w.index!) };
  }
  if (q.length < 3) return null;
  // in-order subsequence with gap penalties
  const hits: number[] = [];
  let ti = 0;
  let gaps = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return null;
    if (hits.length && at !== hits[hits.length - 1] + 1) gaps += Math.min(4, at - hits[hits.length - 1] - 1);
    hits.push(at);
    ti = at + 1;
  }
  const score = 50 - gaps * 3 - hits[0];
  return score > 12 ? { score, hits } : null;
}

/** Rank items by their best field match (fields earlier in the list weigh more). */
export function rank<T>(items: T[], query: string, fields: (it: T) => (string | undefined | null)[], limit = Infinity) {
  const out: { item: T; score: number; hits: number[] }[] = [];
  for (const item of items) {
    let best: { score: number; hits: number[] } | null = null;
    fields(item).forEach((f, i) => {
      const m = fuzzy(query, f);
      if (!m) return;
      const s = m.score * (i === 0 ? 1 : 0.8 - i * 0.05);
      if (!best || s > best.score) best = { score: s, hits: i === 0 ? m.hits : [] };
    });
    if (best) out.push({ item, ...(best as { score: number; hits: number[] }) });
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
