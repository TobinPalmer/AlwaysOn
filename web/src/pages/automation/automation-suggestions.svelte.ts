// Automations' "Suggested for You" source: automations proposed from usage patterns, with the evidence
// ("seen 9× in 2 weeks"). Rendered by ListSuggest (shared with Shortcuts); dismissing is permanent
// (server + localStorage) with Undo.
//   API (backend gap, mocked): GET  /automations/suggestions → {suggestions: Suggestion[]}
//                              POST /automations/suggestions/{id}/dismiss
//   Older agents: a local heuristic over GET /timeline (shortcut runs that repeat at the same hour).

import type { AutomationInput, Shortcut, ShortcutInput, Weekday } from '$lib/types/extras';
import { api, ApiError } from '$lib/core/api';
import { getTimeline } from '$lib/core/timeline';
import type { SuggestItem } from './ListSuggest.svelte';

export interface Suggestion {
  id: string;
  title: string;
  why: string;
  evidence: { count: number; days: number; label: string };
  icon?: string;
  color?: string;
  input: AutomationInput;
}

const KEY = 'ao.automations.dismissedSuggestions';

function readDismissed(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
}

/** "seen 9× in 2 weeks" → "Seen 9 times in 2 weeks" (the same words Shortcuts uses) */
function evidenceText(s: Suggestion): string {
  const { count, days } = s.evidence;
  if (count && days) {
    const span = days % 7 === 0 ? `${days / 7} week${days === 7 ? '' : 's'}` : `${days} days`;
    return `Seen ${count} time${count === 1 ? '' : 's'} in ${span}`;
  }
  return s.evidence.label.charAt(0).toUpperCase() + s.evidence.label.slice(1);
}

/** it already runs a single shortcut: "Make Shortcut" would only duplicate it */
const onlyRunsAShortcut = (s: Suggestion) => s.input.actions.length > 0 && s.input.actions.every((a) => a.action === 'shortcut.run');

export function toItem(s: Suggestion): SuggestItem {
  return { key: s.id, title: s.title, why: s.why, evidence: evidenceText(s), icon: s.icon ?? 'sparkle', color: s.color ?? 'blue', shortcut: !onlyRunsAShortcut(s) };
}

/** what the automation editor is opened with */
export function automationSeed(s: Suggestion): AutomationInput & { icon?: string; color?: string } {
  return { ...($state.snapshot(s.input) as AutomationInput), ...(s.icon ? { icon: s.icon } : {}), ...(s.color ? { color: s.color } : {}) };
}

/** what the shortcut editor is opened with (Shortcuts reads it on ?new=1&seed=1) */
export function shortcutSeed(s: Suggestion): ShortcutInput {
  return { name: s.title, icon: s.icon, color: s.color, actions: $state.snapshot(s.input.actions) as AutomationInput['actions'] };
}

const SEED_KEY = 'ao.shortcuts.seed';
/** hand a prefilled shortcut to the Shortcuts page across navigation */
export function stashShortcutSeed(seed: ShortcutInput) {
  try {
    sessionStorage.setItem(SEED_KEY, JSON.stringify(seed));
  } catch {
    /* private mode: the editor opens empty */
  }
}
export function takeShortcutSeed(): ShortcutInput | null {
  try {
    const raw = sessionStorage.getItem(SEED_KEY);
    sessionStorage.removeItem(SEED_KEY);
    return raw ? (JSON.parse(raw) as ShortcutInput) : null;
  } catch {
    return null;
  }
}

class AutomationSuggestions {
  all = $state<Suggestion[]>([]);
  dismissed = $state<string[]>(readDismissed());
  loading = $state(false);

  /** not dismissed and not already an automation */
  shown(existing: string[]): Suggestion[] {
    const names = existing.map((n) => n.trim().toLowerCase());
    return this.all.filter((s) => !this.dismissed.includes(s.id)).filter((s) => !names.includes(s.title.toLowerCase()) && !names.includes(s.input.name.toLowerCase()));
  }

  async load(signal?: AbortSignal) {
    this.loading = true;
    try {
      const r = await api.get<{ suggestions: Suggestion[] }>('/automations/suggestions', { signal });
      this.all = r.suggestions ?? [];
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) this.all = await fromTimeline(signal);
    } finally {
      this.loading = false;
    }
  }

  #save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.dismissed.slice(-100)));
    } catch {
      /* private mode */
    }
  }
  dismiss(id: string) {
    this.dismissed = [...this.dismissed.filter((x) => x !== id), id];
    this.#save();
  }
  /** Undo: local only (the server keeps its dismissal until the next suggestion pass) */
  undismiss(id: string) {
    this.dismissed = this.dismissed.filter((x) => x !== id);
    this.#save();
  }
  /** after the Undo window: tell the server too */
  commitDismiss(id: string) {
    if (this.dismissed.includes(id)) api.post(`/automations/suggestions/${encodeURIComponent(id)}/dismiss`).catch(() => {});
  }
}

export const suggestions = new AutomationSuggestions();

/** Fallback: shortcuts run by hand ≥ 4× in 2 weeks at about the same hour → a schedule. */
async function fromTimeline(signal?: AbortSignal): Promise<Suggestion[]> {
  try {
    const since = Date.now() - 14 * 86400_000;
    const [entries, sc] = await Promise.all([
      getTimeline({ source: 'shortcuts', since, limit: 500 }, signal),
      api.get<{ shortcuts: Shortcut[] }>('/shortcuts', { signal }).then((r) => r.shortcuts),
    ]);
    const groups = new Map<string, { name: string; hour: number; days: Set<number>; n: number }>();
    for (const e of entries) {
      const m = /^Shortcut [“"](.+?)[”"] ran/.exec(e.title);
      if (!m) continue;
      const d = new Date(e.ts);
      const k = `${m[1]}@${d.getHours()}`;
      const g = groups.get(k) ?? { name: m[1], hour: d.getHours(), days: new Set<number>(), n: 0 };
      g.n++;
      g.days.add(d.getDay());
      groups.set(k, g);
    }
    const WD: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return [...groups.values()]
      .filter((g) => g.n >= 4)
      .sort((a, b) => b.n - a.n)
      .flatMap((g) => {
        const s = sc.find((x) => x.name === g.name);
        if (!s) return [];
        const weekdays = g.days.size >= 6 ? [] : [...g.days].sort().map((i) => WD[i]);
        const time = `${String(g.hour).padStart(2, '0')}:00`;
        const h12 = `${g.hour % 12 || 12} ${g.hour >= 12 ? 'PM' : 'AM'}`;
        // the title says exactly what the evidence found: 'Movie night Fri & Sat at 8 PM'
        const daysTxt = !weekdays.length ? 'daily' : weekdays.join() === 'mon,tue,wed,thu,fri' ? 'weekdays' : [...g.days].sort().map((i) => NAMES[i]).join(' & ');
        return [
          {
            id: `tl-${s.id}-${g.hour}`,
            title: `${s.name} ${daysTxt} at ${h12}`,
            why: `You run “${s.name}” around ${h12}${weekdays.length ? ` on ${daysTxt}` : ' most days'}.`,
            evidence: { count: g.n, days: 14, label: `seen ${g.n}× in 2 weeks` },
            icon: s.icon,
            color: s.color,
            input: { name: `${s.name} ${daysTxt} at ${h12}`, trigger: { type: 'schedule', time, weekdays }, actions: [{ action: 'shortcut.run', args: { id: s.id } }] },
          } satisfies Suggestion,
        ];
      });
  } catch {
    return [];
  }
}
