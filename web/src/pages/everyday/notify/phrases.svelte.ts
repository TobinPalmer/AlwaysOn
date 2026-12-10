// The user's own quick phrases for Notify / Speak / Attention: add, edit, reorder, delete.
// Kept on the agent (`/notify/phrases`) when it has it so every phone shares them, cached locally.
import { api } from '$lib/core/api';
import { hasServerHistory } from './history';

export type PhraseKind = 'notify' | 'speak' | 'attention';
type Phrases = Record<PhraseKind, string[]>;

export const DEFAULT_PHRASES: Phrases = {
  notify: ['Dinner’s ready', 'Come downstairs', 'Leaving in 5 minutes', 'Can you call me?', 'Check your phone'],
  speak: ['Dinner’s ready!', 'Time to go!', 'Can you come here for a sec?', 'Bedtime in 10 minutes', 'Call me back'],
  attention: ['Over here!', 'Dinner’s ready!', 'Come here, please', 'Check your phone'],
};
export const MAX_PHRASE = 80;

const KEY = 'ao.everyday.phrases';

function loadLocal(): Phrases {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (v && typeof v === 'object') return { ...DEFAULT_PHRASES, ...clean(v) };
  } catch {
    /* fall through */
  }
  return structuredClone(DEFAULT_PHRASES);
}

function clean(v: Partial<Record<string, unknown>>): Partial<Phrases> {
  const out: Partial<Phrases> = {};
  for (const k of ['notify', 'speak', 'attention'] as const) {
    const a = v[k];
    if (Array.isArray(a)) out[k] = a.filter((s): s is string => typeof s === 'string' && !!s.trim()).slice(0, 24);
  }
  return out;
}

class PhraseStore {
  list = $state<Phrases>(loadLocal());
  #server = false;
  #loaded = false;

  async sync() {
    if (this.#loaded || !hasServerHistory()) return;
    this.#loaded = true;
    try {
      const r = await api.get<Partial<Phrases>>('/notify/phrases', { timeoutMs: 6000, retries: 0 });
      this.#server = true;
      const v = clean(r ?? {});
      if (Object.keys(v).length) {
        this.list = { ...this.list, ...v };
        this.#saveLocal();
      }
    } catch {
      /* older agent: this phone only */
    }
  }

  #saveLocal() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.list));
    } catch {
      /* private mode */
    }
  }

  #save() {
    this.#saveLocal();
    if (this.#server) api.put('/notify/phrases', this.list).catch(() => {});
  }

  set(kind: PhraseKind, next: string[]) {
    this.list = { ...this.list, [kind]: next };
    this.#save();
  }
  add(kind: PhraseKind, text: string) {
    const t = text.trim().slice(0, MAX_PHRASE);
    if (!t) return;
    this.set(kind, [t, ...this.list[kind].filter((p) => p !== t)]);
  }
  edit(kind: PhraseKind, from: string, to: string) {
    const t = to.trim().slice(0, MAX_PHRASE);
    if (!t) return this.remove(kind, from);
    this.set(kind, this.list[kind].map((p) => (p === from ? t : p)).filter((p, i, a) => a.indexOf(p) === i));
  }
  remove(kind: PhraseKind, text: string) {
    this.set(kind, this.list[kind].filter((p) => p !== text));
  }
  move(kind: PhraseKind, text: string, by: number) {
    const a = [...this.list[kind]];
    const i = a.indexOf(text);
    const j = Math.max(0, Math.min(a.length - 1, i + by));
    if (i < 0 || i === j) return;
    a.splice(i, 1);
    a.splice(j, 0, text);
    this.set(kind, a);
  }
  reset(kind: PhraseKind) {
    this.set(kind, [...DEFAULT_PHRASES[kind]]);
  }
}

export const phrases = new PhraseStore();
