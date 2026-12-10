// Local clipboard history (the agent has no history endpoint): last 30 text items, newest first.

export interface ClipEntry {
  id: string;
  text: string;
  source: 'pc' | 'phone' | 'ai';
  at: number;
  pinned?: boolean;
}

const KEY = 'ao.clipboard.history';
const MAX = 30;

export function loadHistory(): ClipEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as ClipEntry[];
    return Array.isArray(v) ? v.filter((e) => typeof e?.text === 'string') : [];
  } catch {
    return [];
  }
}

export function saveHistory(list: ClipEntry[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* quota / private mode */
  }
}

/** Adds (or bumps) an entry; identical text moves to the top instead of duplicating. */
export function remember(list: ClipEntry[], text: string, source: ClipEntry['source']): ClipEntry[] {
  const t = text.trim();
  if (!t) return list;
  const old = list.find((e) => e.text.trim() === t);
  const rest = list.filter((e) => e !== old);
  const entry: ClipEntry = { id: old?.id ?? Math.random().toString(36).slice(2, 10), text, source: old?.source === 'ai' ? 'ai' : source, at: Date.now(), pinned: old?.pinned };
  const pinned = rest.filter((e) => e.pinned);
  const others = rest.filter((e) => !e.pinned);
  return entry.pinned ? [entry, ...pinned, ...others].slice(0, MAX) : [...pinned, entry, ...others].slice(0, MAX);
}

export function firstLine(text: string, max = 80): string {
  const line = text.trim().split(/\r?\n/).find((l) => l.trim()) ?? '';
  const s = line.trim().replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function stats(text: string): string {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const lines = text.split(/\r?\n/).length;
  const parts = [`${words.toLocaleString()} word${words === 1 ? '' : 's'}`, `${text.length.toLocaleString()} characters`];
  if (lines > 1) parts.push(`${lines} lines`);
  return parts.join(' · ');
}

export type AiKind = 'cleanup' | 'translate' | 'summarize';

export const AI_KINDS: { id: AiKind; label: string; verb: string; icon: import('$lib/ui/icons').IconName; blurb: string }[] = [
  { id: 'cleanup', label: 'Clean Up', verb: 'Cleaning up', icon: 'wand', blurb: 'Fix spelling, spacing and punctuation' },
  { id: 'translate', label: 'Translate', verb: 'Translating', icon: 'text', blurb: 'Into another language' },
  { id: 'summarize', label: 'Summarize', verb: 'Summarizing', icon: 'sparkle', blurb: 'The key points, briefly' },
];

export const LANGS = ['English', 'Spanish', 'French', 'German', 'Portuguese', 'Japanese', 'Chinese', 'Korean'];

export const PROMPTS: Record<AiKind, (lang: string) => string> = {
  cleanup: () => 'Clean up this text: fix spelling, grammar, spacing and punctuation, keep the meaning, tone and structure. Reply with only the cleaned text.',
  translate: (lang) => `Translate this text into ${lang}. Keep formatting and line breaks. Reply with only the translation.`,
  summarize: () => 'Summarize this text in a few short bullet points. Reply with only the summary.',
};
