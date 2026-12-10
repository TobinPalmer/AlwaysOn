// Persisted UI settings (localStorage `ao.settings`). The inline script in index.html applies the
// same attributes before first paint; keep the two in sync.

export type Appearance = 'system' | 'light' | 'dark';
export type Density = 'comfortable' | 'compact';
export type MotionPref = 'system' | 'on' | 'off'; // 'on' = reduce motion

export const ACCENTS = [
  { id: 'blue', name: 'Blue' },
  { id: 'teal', name: 'Teal' },
  { id: 'green', name: 'Green' },
  { id: 'amber', name: 'Amber' },
  { id: 'orange', name: 'Orange' },
  { id: 'red', name: 'Red' },
  { id: 'pink', name: 'Pink' },
  { id: 'graphite', name: 'Graphite' },
] as const;
export type Accent = (typeof ACCENTS)[number]['id'];

export interface Settings {
  appearance: Appearance;
  accent: Accent;
  density: Density;
  haptics: boolean;
  reduceMotion: MotionPref;
  trueBlack: boolean;
  /** Home widget order + hidden set (managed by the Home edit mode). `sizes`/`stacks` are optional extras. */
  widgets?: { order: string[]; hidden: string[]; sizes?: Record<string, WidgetSize>; stacks?: string[][] };
  /** Quick Controls widget: which toggles show, in order (undefined = defaults). */
  toggles?: string[];
  /** Control tab tile layout (undefined = defaults). */
  controls?: { order: string[]; hidden: string[] };
  /** Tab opened on launch. */
  defaultTab?: 'home' | 'control' | 'miner' | 'assistant' | 'more';
  /** More: pinned route paths (user-chosen) and recently visited paths (newest first, max 8). */
  pinned?: string[];
  recents?: string[];
  /** First-run coach marks already shown (by id, e.g. 'tabbar-longpress', 'home-search'). */
  coach?: Record<string, boolean>;
  /** Notification prefs (Web Push). */
  notifications?: NotificationPrefs;
  /** AI/privacy prefs (client side; model/briefing schedule also live in PUT /ai/settings). */
  ai?: AiPrefs;
  /** App lock / confirmations. */
  security?: SecurityPrefs;
  /** Remote connection: preferred base URL when away from the LAN (empty = same origin). */
  connection?: { remoteUrl?: string; prefer?: 'auto' | 'lan' | 'remote' };
}

export type WidgetSize = 'small' | 'medium' | 'large';

export interface NotificationPrefs {
  enabled: boolean;
  categories: Record<'temps' | 'miner' | 'updates' | 'camera' | 'offline' | string, boolean>;
  quiet?: { enabled: boolean; from: string; to: string };
}

export interface AiPrefs {
  share: { screenshots: boolean; files: boolean; camera: boolean };
  briefing: { enabled: boolean; morning: boolean; sections?: Record<string, boolean> };
}

export interface SecurityPrefs {
  lock: boolean;
  /** minutes in background before re-locking (0 = immediately) */
  autoLockMin: number;
  /** WebAuthn credential id (base64url) registered for app lock */
  credentialId?: string;
  /** require hold/confirm for power + camera actions */
  confirmSensitive: boolean;
}

const KEY = 'ao.settings';
const DEFAULTS: Settings = {
  appearance: 'system',
  accent: 'blue',
  density: 'comfortable',
  haptics: true,
  reduceMotion: 'system',
  trueBlack: false,
};

function load(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

const darkMq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;
const motionMq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

class SettingsStore {
  current = $state<Settings>(load());
  #systemDark = $state(darkMq?.matches ?? true);
  #systemReduce = $state(motionMq?.matches ?? false);

  constructor() {
    darkMq?.addEventListener('change', (e) => {
      this.#systemDark = e.matches;
      this.apply();
    });
    motionMq?.addEventListener('change', (e) => {
      this.#systemReduce = e.matches;
      this.apply();
    });
    addEventListener('storage', (e) => {
      if (e.key === KEY) {
        this.current = load();
        this.apply();
      }
    });
  }

  /** Resolved theme ('light' | 'dark'). */
  get theme(): 'light' | 'dark' {
    const a = this.current.appearance;
    return a === 'system' ? (this.#systemDark ? 'dark' : 'light') : a;
  }

  get reducedMotion(): boolean {
    const r = this.current.reduceMotion;
    return r === 'on' || (r === 'system' && this.#systemReduce);
  }

  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.current[key] = value;
    try {
      localStorage.setItem(KEY, JSON.stringify($state.snapshot(this.current)));
    } catch {
      /* private mode */
    }
    this.apply(key === 'appearance' || key === 'trueBlack' || key === 'accent');
  }

  /** Write attributes on <html>. Theme switches suppress transitions for a frame. */
  apply(themeChange = false) {
    const d = document.documentElement;
    if (themeChange) d.setAttribute('data-theme-switching', '');
    const theme = this.theme;
    d.dataset.theme = theme;
    d.dataset.accent = this.current.accent;
    d.dataset.density = this.current.density;
    if (this.current.trueBlack) d.dataset.black = '';
    else delete d.dataset.black;
    if (this.reducedMotion) d.dataset.motion = 'reduce';
    else delete d.dataset.motion;
    const bg = theme === 'dark' ? (this.current.trueBlack ? '#000000' : '#0c0d0f') : '#f2f2f7';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', bg);
    d.style.backgroundColor = bg;
    if (themeChange) requestAnimationFrame(() => requestAnimationFrame(() => d.removeAttribute('data-theme-switching')));
  }
}

export const settings = new SettingsStore();
