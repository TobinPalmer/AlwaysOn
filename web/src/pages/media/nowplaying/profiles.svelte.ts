// Sound Profiles for the per-app mixer (Gaming / Call / Movie + your own).
//
// Built-ins are category rules (voice chat, music, browser, alerts, game). The game is never
// guessed from its name: it's the app in the foreground, maximised/fullscreen window (`windows`
// topic: focused + maximized), matched to an audio session by pid, then exe — so Cyberpunk2077.exe,
// eldenring.exe or VALORANT-Win64-Shipping.exe all count, while a fullscreen browser doesn't.
//
// Long-press a profile to save the current per-app levels as it (stored on this phone; the
// built-in falls back to its rules on "Reset"). "+" saves the current mix as a new profile.

import type { IconName } from '$lib/ui/icons';
import type { WindowInfo } from '$lib/types/desktop';
import type { Session } from './types';

export type Cat = 'voice' | 'music' | 'browser' | 'system' | 'game';
export interface Level {
  volume: number;
  muted: boolean;
}
export interface Rule {
  cat: Cat;
  volume: number;
  muted?: boolean;
}
export interface Profile {
  id: string;
  label: string;
  icon: IconName;
  builtin?: boolean;
  /** category rules (built-ins) */
  rules?: Rule[];
  /** saved per-app levels, keyed by exe (lower-case) — overrides `rules` */
  levels?: Record<string, Level>;
}

const BUILTIN: Profile[] = [
  {
    id: 'gaming',
    label: 'Gaming',
    icon: 'gamepad',
    builtin: true,
    rules: [
      { cat: 'game', volume: 1, muted: false },
      { cat: 'voice', volume: 0.9, muted: false },
      { cat: 'music', volume: 0.35 },
      { cat: 'browser', volume: 0.2 },
      { cat: 'system', volume: 0.3 },
    ],
  },
  {
    id: 'call',
    label: 'Call',
    icon: 'phone',
    builtin: true,
    rules: [
      { cat: 'voice', volume: 1, muted: false },
      { cat: 'game', volume: 0.4 },
      { cat: 'music', volume: 0.15 },
      { cat: 'browser', volume: 0.3 },
      { cat: 'system', volume: 0.2 },
    ],
  },
  {
    id: 'movie',
    label: 'Movie',
    icon: 'film',
    builtin: true,
    rules: [
      { cat: 'browser', volume: 1, muted: false },
      { cat: 'music', volume: 0, muted: true },
      { cat: 'voice', volume: 0.4, muted: true },
      { cat: 'system', volume: 0.1 },
    ],
  },
];

export const PROFILE_ICONS: IconName[] = ['sliders', 'headphones', 'music', 'moon', 'coffee', 'briefcase', 'bed', 'mic', 'film', 'gamepad'];

// ---------------------------------------------------------------------------- categories

const VOICE = /discord|teams|zoom|slack|skype|webex|mumble|teamspeak|whatsapp/;
const MUSIC = /spotify|music|tidal|deezer|foobar|winamp|musicbee|itunes/;
const BROWSER = /chrome|msedge|edge|firefox|brave|opera|vivaldi|arc\b|browser/;
const lc = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/^.*[\\/]/, '');
const text = (s: Session) => `${s.name} ${s.app ?? ''}`.toLowerCase();
const isSystem = (s: Session) => lc(s.app) === 'system' || s.id.includes('system') || !s.pid;

/** The foreground fullscreen/maximised window, if it plays audio and isn't a browser/voice/music app. */
export function foregroundGame(windows: WindowInfo[], sessions: Session[]): { win: WindowInfo; session: Session } | null {
  const fg = windows.find((w) => w.focused && w.maximized && !w.minimized);
  if (!fg) return null;
  const session = sessions.find((s) => s.pid > 0 && s.pid === fg.pid) ?? sessions.find((s) => lc(s.app) === lc(fg.exe));
  if (!session || isSystem(session)) return null;
  if (VOICE.test(text(session)) || MUSIC.test(text(session)) || BROWSER.test(text(session))) return null;
  return { win: fg, session };
}

export function catOf(s: Session, gameId: string | null): Cat | null {
  if (gameId && s.id === gameId) return 'game';
  if (isSystem(s)) return 'system';
  const t = text(s);
  if (VOICE.test(t)) return 'voice';
  if (MUSIC.test(t)) return 'music';
  if (BROWSER.test(t)) return 'browser';
  return null;
}

export const keyOf = (s: Session) => (isSystem(s) ? 'system' : lc(s.app) || s.id);

/** Target state for a session under a profile, or null when the profile leaves it alone. */
export function target(p: Profile, s: Session, gameId: string | null): Session | null {
  if (p.levels) {
    const l = p.levels[keyOf(s)];
    return l ? { ...s, volume: l.volume, muted: l.muted } : null;
  }
  const c = catOf(s, gameId);
  const r = c ? p.rules?.find((x) => x.cat === c) : undefined;
  if (!r) return null;
  const muted = r.muted ?? s.muted;
  // Movie mutes music but keeps its level, so unmuting later restores it
  return { ...s, volume: muted && r.volume === 0 ? s.volume : r.volume, muted };
}

export function isActive(p: Profile, sessions: Session[], gameId: string | null): boolean {
  let n = 0;
  for (const s of sessions) {
    const t = target(p, s, gameId);
    if (!t) continue;
    n++;
    if (t.muted !== s.muted || (!t.muted && Math.abs(t.volume - s.volume) > 0.02)) return false;
  }
  return n > 0;
}

const CAT_LABEL: Record<Cat, string> = { game: 'game', voice: 'voice chat', music: 'music', browser: 'browser', system: 'alerts' };
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** One-line footnote: "Gaming: voice chat 90%, music 35%, browser 20%". */
export function describe(p: Profile, sessions: Session[], game: { win: WindowInfo; session: Session } | null): string {
  if (p.levels) {
    const parts = Object.entries(p.levels).map(([k, l]) => {
      const s = sessions.find((x) => keyOf(x) === k);
      const name = s?.name ?? k.replace(/\.exe$/, '');
      return `${name} ${l.muted ? 'muted' : pct(l.volume)}`;
    });
    return `${p.label} (your mix): ${parts.join(', ')}`;
  }
  const parts = (p.rules ?? [])
    .filter((r) => r.cat !== 'game' || game)
    .map((r) => {
      const name = r.cat === 'game' && game ? game.session.name : CAT_LABEL[r.cat];
      return `${name} ${r.muted && r.volume === 0 ? 'muted' : r.muted ? `${pct(r.volume)}, muted` : pct(r.volume)}`;
    });
  const gameRule = p.rules?.some((r) => r.cat === 'game');
  return `${p.label}: ${parts.join(', ')}${gameRule && !game ? '. Your game joins in when it’s fullscreen in front.' : ''}`;
}

// ---------------------------------------------------------------------------- store (this phone)

const KEY = 'ao.media.soundProfiles.v1';
interface Stored {
  /** saved levels for built-ins, by id */
  overrides: Record<string, Record<string, Level>>;
  custom: Profile[];
}
function load(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null') as Stored | null;
    if (v && typeof v === 'object') return { overrides: v.overrides ?? {}, custom: Array.isArray(v.custom) ? v.custom : [] };
  } catch {
    /* corrupt / private mode */
  }
  return { overrides: {}, custom: [] };
}

class Profiles {
  #s = $state<Stored>(load());

  get all(): Profile[] {
    return [...BUILTIN.map((b) => (this.#s.overrides[b.id] ? { ...b, levels: this.#s.overrides[b.id] } : b)), ...this.#s.custom];
  }
  snapshot(): Stored {
    return JSON.parse(JSON.stringify(this.#s)) as Stored;
  }
  restore(s: Stored) {
    this.#s = s;
    this.#save();
  }
  /** save the given levels as an existing profile */
  saveLevels(id: string, levels: Record<string, Level>) {
    if (BUILTIN.some((b) => b.id === id)) this.#s.overrides = { ...this.#s.overrides, [id]: levels };
    else this.#s.custom = this.#s.custom.map((c) => (c.id === id ? { ...c, levels } : c));
    this.#save();
  }
  create(label: string, icon: IconName, levels: Record<string, Level>): Profile {
    const p: Profile = { id: `p-${Date.now().toString(36)}`, label, icon, levels };
    this.#s.custom = [...this.#s.custom, p];
    this.#save();
    return p;
  }
  rename(id: string, label: string, icon: IconName) {
    this.#s.custom = this.#s.custom.map((c) => (c.id === id ? { ...c, label, icon } : c));
    this.#save();
  }
  reset(id: string) {
    const { [id]: _drop, ...rest } = this.#s.overrides;
    void _drop;
    this.#s.overrides = rest;
    this.#save();
  }
  remove(id: string) {
    this.#s.custom = this.#s.custom.filter((c) => c.id !== id);
    this.#save();
  }
  #save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.#s));
    } catch {
      /* storage full / private mode: keeps working for this session */
    }
  }
}

export const profiles = new Profiles();

/** Current per-app levels, keyed like saved profiles. */
export function levelsOf(sessions: Session[]): Record<string, Level> {
  return Object.fromEntries(sessions.map((s) => [keyOf(s), { volume: Math.round(s.volume * 100) / 100, muted: s.muted }]));
}
