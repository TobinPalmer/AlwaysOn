// Session: pairing state + agent info/caps (GET /api/v1/info).
//
//   session.state        'booting' | 'paired' | 'unpaired'
//   session.info         Info | null (cached across launches for instant paint)
//   caps.has('miner')    true when the PC reports the capability
//   caps.known           false until /info has been seen at least once

import type { Info, PairConfirmResponse } from '$lib/types/core';
import { api, ApiError, getTarget, getToken, onUnauthorized, setToken } from './api';
import { hub } from './live.svelte.js';
import { settings } from './settings.svelte.js';

const INFO_KEY = 'ao.info';

function cachedInfo(key = INFO_KEY): Info | null {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

class Session {
  state = $state<'booting' | 'paired' | 'unpaired'>('booting');
  info = $state<Info | null>(cachedInfo());
  error = $state<string | null>(null);
  /** localStorage key of the active computer's cached /info (`ao.info` = the serving agent). */
  #infoKey = INFO_KEY;
  /**
   * Multi-computer (lib/core/computers): called when the active computer rejects our token. Returns
   * true when another paired computer exists and the registry took over (Computers screen) — then
   * we stay 'paired' instead of dropping the whole app to the pairing screen.
   */
  #unpairHook: (() => boolean) | null = null;

  constructor() {
    onUnauthorized((e) => {
      // a background poll of another computer must never unpair the one on screen
      if (e.computer && e.computer !== getTarget()?.id) return;
      if (this.state === 'paired') this.#unpair();
    });
  }

  setUnpairHook(fn: () => boolean) {
    this.#unpairHook = fn;
  }

  /** Multi-computer switch: show the new computer's cached /info instantly (refresh() follows). */
  platform = $state<string>();
  switchInfo(key: string, platform?: string) {
    this.platform = platform;
    this.#infoKey = key;
    this.info = cachedInfo(key);
    this.error = null;
  }

  async boot() {
    try {
      await this.refresh();
      this.state = 'paired';
      void api.get('/ai/status?warm=0').catch(() => {});
      await this.#launchPrefs();
      hub.start();
    } catch (e) {
      const err = e as ApiError;
      if (err.unauthorized) {
        // the user picked another computer on the Computers screen while this boot was in flight
        const switched = !!err.computer && err.computer !== getTarget()?.id;
        if (switched || this.#unpairHook?.()) {
          this.state = 'paired';
          await this.#launchPrefs();
          hub.start();
        } else this.state = 'unpaired';
      } else if (getToken() || this.info) {
        // Offline but previously paired: show the last known state and keep trying.
        this.state = 'paired';
        this.error = err.message;
        await this.#launchPrefs();
        hub.start();
      } else {
        this.state = 'unpaired';
      }
    }
  }

  /**
   * Runs once a paired session starts, before the router reads the URL (App: boot → nav.start):
   * - Settings › Default Tab: a fresh launch at the start URL (#/home or no hash) opens the chosen
   *   tab instead. Reloads, back/forward and deep links are left alone.
   * - Settings › Face ID & Security: arm the app lock (lazy, so the lock code only loads when used).
   */
  async #launchPrefs() {
    try {
      const tab = settings.current.defaultTab;
      const navType = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
      const atStart = location.hash === '' || location.hash === '#/' || location.hash === '#/home';
      const capOk = tab === 'miner' ? caps.has('miner') : tab === 'assistant' ? caps.has('ai') : true;
      if (tab && tab !== 'home' && atStart && capOk && navType !== 'reload' && navType !== 'back_forward') {
        history.replaceState(history.state, '', `${location.pathname}${location.search}#/${tab}`);
      }
    } catch {
      /* never block boot */
    }
    if (settings.current.security?.lock && settings.current.security.credentialId) {
      // awaited so the overlay is up before the first page paints
      await import('$pages/core/settings/lock.svelte.js')
        .then((m) => m.armLock())
        .catch(() => {
          /* lock module failed to load: leave the app usable */
        });
    }
  }

  async refresh() {
    const key = this.#infoKey;
    const info = await api.get<Info>('/info', { retries: 1, timeoutMs: 6000 });
    if (key !== this.#infoKey) return info; // switched computers mid-flight
    this.info = info;
    this.error = null;
    try {
      localStorage.setItem(key, JSON.stringify(info));
    } catch {
      /* ignore */
    }
    return info;
  }

  /** Phone-initiated pairing: the PC shows a toast with a code. */
  async requestCode(device: string) {
    return api.post<{ request_id: string; expires_in: number }>('/pair/request', { device });
  }

  async confirm(code: string, device: string, requestId?: string) {
    const res = await api.post<PairConfirmResponse>('/pair/confirm', { code, device, request_id: requestId });
    setToken(res.token);
    await this.refresh().catch(() => {});
    this.state = 'paired';
    hub.start();
    return res;
  }

  async logout() {
    await api.post('/auth/logout').catch(() => {});
    this.#unpair();
  }

  #unpair() {
    setToken(null);
    if (this.#unpairHook?.()) return;
    hub.stop();
    localStorage.removeItem(this.#infoKey);
    localStorage.removeItem(this.#infoKey === INFO_KEY ? 'ao.live-cache' : this.#infoKey.replace(INFO_KEY, 'ao.live-cache'));
    this.info = null;
    this.state = 'unpaired';
  }
}

export const session = new Session();

export const caps = {
  get isMac(): boolean {
    return session.platform === 'macos' || session.info?.os === 'macos';
  },
  has(name: string): boolean {
    // The miner is deliberately unavailable on macOS. The agent already reports
    // this, but an older cached /info response can survive a computer switch and
    // briefly expose mining controls until the fresh response arrives.
    if ((name === 'miner' || name.startsWith('miner_')) && this.isMac) return false;
    return !!session.info?.caps?.[name];
  },
  allows(name?: string): boolean {
    if (!name) return true;
    if (name === 'miner') return this.has(name);
    return !this.known || this.has(name);
  },
  get known(): boolean {
    return !!session.info;
  },
  get all(): Record<string, boolean> {
    const all = { ...(session.info?.caps ?? {}) };
    if (this.isMac) {
      for (const name of Object.keys(all)) if (name === 'miner' || name.startsWith('miner_')) all[name] = false;
    }
    return all;
  },
};

/** A friendly device name for pairing ("iPhone", "Pixel 8"...). */
export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  const m = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(ua);
  if (m) return m[1].trim();
  if (/Android/.test(ua)) return 'Android phone';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  return 'Browser';
}
