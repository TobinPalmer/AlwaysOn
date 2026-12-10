// Where keystrokes land: the PC's focused window from the live `windows` topic ({windows:[{…, focused}]},
// published every 3 s). Used by the Input page's target line and the Gemini / agent sheets so they can
// say “Typing into VS Code · control.ts” / “Will press Ctrl+A in VS Code” instead of “whichever window
// has focus”.
//
//   const focus = new FocusedWindow();   // in a component (subscribes while read in a reactive context)
//   focus.app      'VS Code'           (short, spoken name) or null when unknown
//   focus.doc      'control.ts'        (what's open in it, from the title) or null
//   focus.label    'VS Code · control.ts'
//   focus.icon     authed icon URL or null
import { topic } from '$lib/core/live.svelte.js';
import { authedUrl } from '$lib/core/api';
import type { WindowInfo, WindowsState } from '$lib/types/desktop';

const SHORT: Record<string, string> = {
  'Visual Studio Code': 'VS Code',
  'Google Chrome': 'Chrome',
  'Microsoft Edge': 'Edge',
  'Windows Terminal': 'Terminal',
  'Windows Explorer': 'File Explorer',
  'Microsoft Word': 'Word',
  'Microsoft Excel': 'Excel',
  'Microsoft Outlook': 'Outlook',
  'Microsoft Teams': 'Teams',
};

/** “Visual Studio Code” → “VS Code” */
export const shortApp = (name: string) => SHORT[name] ?? name;

/** What's open in the window: the title minus the app name and unsaved markers (“● a.ts — repo — Visual Studio Code” → “a.ts”). */
export function docOf(w: Pick<WindowInfo, 'title' | 'app'>): string | null {
  let t = w.title.replace(/^[●•*]\s*/, '').trim();
  const app = w.app.toLowerCase();
  // drop a trailing “ — App” / “ - App” (keep hyphens inside e.g. song titles)
  const parts = t.split(/\s+[—–-]\s+/);
  const last = parts[parts.length - 1]?.toLowerCase() ?? '';
  if (parts.length > 1 && (last === app || app.includes(last) || last.includes(app))) t = t.slice(0, t.toLowerCase().lastIndexOf(last)).replace(/\s+[—–-]\s*$/, '');
  // first em-dash segment is the document (“a.ts — repo” → “a.ts”)
  const d = (t.split(/\s+[—–]\s+/)[0] ?? '').replace(/^\*/, '').trim();
  const dl = d.toLowerCase();
  if (!d || dl.includes(app) || app.includes(dl) || dl === shortApp(w.app).toLowerCase()) return null;
  return d;
}

function iconOf(w: WindowInfo, size: number): string | null {
  const u = w.icon_url || (w.pid ? `/windows/icon?pid=${w.pid}` : '');
  if (!u) return null;
  if (/^(data:|blob:|https?:)/.test(u)) return u;
  const [path, qs] = u.replace(/^\/api\/v1/, '').split('?');
  const q: Record<string, string | number> = Object.fromEntries(new URLSearchParams(qs ?? ''));
  return authedUrl(path, { ...q, size });
}

export class FocusedWindow {
  #t = topic<WindowsState>('windows');

  /** the focused, non-minimised window (null until the topic arrives, or when the desktop has focus) */
  get win(): WindowInfo | null {
    return this.#t.value?.windows?.find((w) => w.focused && !w.minimized) ?? null;
  }
  get app(): string | null {
    const w = this.win;
    return w ? shortApp(w.app) : null;
  }
  get doc(): string | null {
    const w = this.win;
    return w ? docOf(w) : null;
  }
  get label(): string | null {
    const a = this.app;
    if (!a) return null;
    const d = this.doc;
    return d ? `${a} · ${d}` : a;
  }
  get icon(): string | null {
    const w = this.win;
    return w ? iconOf(w, 40) : null;
  }
  /** topic is stale (offline / cached) — say “last seen” rather than asserting */
  get stale(): boolean {
    return this.#t.stale;
  }
}
