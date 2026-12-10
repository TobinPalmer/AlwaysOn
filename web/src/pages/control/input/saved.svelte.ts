// Saved Gemini commands: once a request has been turned into keys, it can be kept as a one-tap shortcut
// chip on the Input page. Stored on this phone only (localStorage) — replaying one never calls Gemini.

import type { Step } from './plan';

export interface SavedShortcut {
  id: string;
  label: string;
  steps: Step[];
}

const KEY = 'ao.input.saved';
const MAX = 12;

function load(): SavedShortcut[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as SavedShortcut[]).filter((s) => s && typeof s.label === 'string' && Array.isArray(s.steps)) : [];
  } catch {
    return [];
  }
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

class SavedShortcuts {
  list = $state<SavedShortcut[]>(load());

  private persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.list));
    } catch {
      /* private mode / quota — keep it for this session */
    }
  }

  find(label: string): SavedShortcut | undefined {
    const n = norm(label);
    return this.list.find((s) => norm(s.label) === n);
  }

  /** Save (or replace) a shortcut; only replayable steps (keys, text, waits) are kept. */
  add(label: string, steps: Step[]): SavedShortcut {
    const keep = steps.filter((s) => s.kind === 'key' || s.kind === 'text' || s.kind === 'wait');
    const prev = this.find(label);
    const item: SavedShortcut = { id: prev?.id ?? Math.random().toString(36).slice(2, 10), label: label.trim(), steps: keep };
    this.list = [item, ...this.list.filter((s) => s.id !== item.id)].slice(0, MAX);
    this.persist();
    return item;
  }

  remove(id: string) {
    this.list = this.list.filter((s) => s.id !== id);
    this.persist();
  }
}

export const savedShortcuts = new SavedShortcuts();
