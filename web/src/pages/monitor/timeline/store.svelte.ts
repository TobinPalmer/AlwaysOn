// Review (acknowledge) and mute state. The server is the source of truth when it supports it
// (gaps: POST /timeline/ack, GET/POST/DELETE /timeline/mutes); localStorage keeps it working on agents
// that don't (404/501) and offline.

import { api, ApiError } from '$lib/core/api';
import { pref } from '../util';
import { kindKey, type Ev } from './model';

const gone = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.unsupported);

// ------------------------------------------------------------------ reviewed

type ReviewPref = { ids: string[]; before: number };
const reviewPref = pref<ReviewPref>('timeline.reviewed', { ids: [], before: 0 });

class Reviews {
  ids = $state.raw<Set<string>>(new Set(reviewPref.get().ids));
  before = $state(reviewPref.get().before);
  /** the agent stores acks (false once it 404/501s) */
  server = $state<boolean | null>(null);

  has(e: Ev) {
    return e.acked || e.ts < this.before || this.ids.has(e.id);
  }

  #save() {
    reviewPref.set({ ids: [...this.ids].slice(-600), before: this.before });
  }

  async #post(body: Record<string, unknown>) {
    if (this.server === false) return;
    try {
      await api.post('/timeline/ack', body);
      this.server = true;
    } catch (e) {
      if (gone(e)) this.server = false;
    }
  }

  mark(ids: string[]) {
    const next = new Set(this.ids);
    for (const id of ids) next.add(id);
    this.ids = next;
    this.#save();
    void this.#post({ ids });
  }

  /** Every attention event before `ms` (plus the given ids, so undo knows what changed). */
  markAll(ms: number, ids: string[]) {
    const prev = { ids: this.ids, before: this.before };
    this.before = Math.max(this.before, ms);
    this.mark(ids);
    void this.#post({ all_before_ms: ms });
    return prev;
  }

  unmark(ids: string[], restore?: { ids: Set<string>; before: number }) {
    if (restore) {
      this.ids = restore.ids;
      this.before = restore.before;
    } else {
      const next = new Set(this.ids);
      for (const id of ids) next.delete(id);
      this.ids = next;
    }
    this.#save();
    void this.#post({ ids, acked: false });
  }
}
export const reviews = new Reviews();

// ------------------------------------------------------------------ mutes

export interface MuteRule {
  id: string;
  source: string;
  /** title with digits folded to # (see kindKey) */
  match: string;
  label: string;
  created_ms?: number;
}
const mutePref = pref<MuteRule[]>('timeline.mutes', []);

class Mutes {
  rules = $state.raw<MuteRule[]>(mutePref.get());
  server = $state<boolean | null>(null);
  #loaded = false;

  muted(e: Ev) {
    if (!this.rules.length) return false;
    const k = kindKey(e);
    return this.rules.some((r) => r.source === e.source && r.match === k);
  }

  async load() {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const r = await api.get<{ rules: MuteRule[] }>('/timeline/mutes');
      this.server = true;
      // keep local-only rules (made while the agent didn't support mutes) alongside the server's
      const local = this.rules.filter((l) => l.id.startsWith('local-') && !r.rules.some((s) => s.source === l.source && s.match === l.match));
      this.rules = [...r.rules, ...local];
      mutePref.set(this.rules);
    } catch (e) {
      if (gone(e)) this.server = false;
    }
  }

  async add(e: Ev): Promise<MuteRule> {
    const body = { source: e.source, match: kindKey(e), label: e.rawTitle };
    let rule: MuteRule = { id: `local-${Date.now().toString(36)}`, ...body, created_ms: Date.now() };
    if (this.server !== false) {
      try {
        rule = await api.post<MuteRule>('/timeline/mutes', body);
        this.server = true;
      } catch (err) {
        if (gone(err)) this.server = false;
        else throw err;
      }
    }
    this.rules = [...this.rules, rule];
    mutePref.set(this.rules);
    return rule;
  }

  async remove(rule: MuteRule) {
    this.rules = this.rules.filter((r) => r.id !== rule.id);
    mutePref.set(this.rules);
    if (this.server === false || rule.id.startsWith('local-')) return;
    try {
      await api.del(`/timeline/mutes/${encodeURIComponent(rule.id)}`);
    } catch (e) {
      if (gone(e)) this.server = false;
    }
  }
}
export const mutes = new Mutes();
