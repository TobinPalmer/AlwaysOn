// Session: pairing state + agent info/caps (GET /api/v1/info).
//
//   session.state        'booting' | 'paired' | 'unpaired'
//   session.info         Info | null (cached across launches for instant paint)
//   caps.has('miner')    true when the PC reports the capability
//   caps.known           false until /info has been seen at least once

import type { Info, PairConfirmResponse } from '$lib/types/core';
import { api, ApiError, getToken, onUnauthorized, setToken } from './api';
import { hub } from './live.svelte';
import { settings } from './settings.svelte';

const INFO_KEY = 'ao.info';

function cachedInfo(): Info | null {
  try {
    return JSON.parse(localStorage.getItem(INFO_KEY) || 'null');
  } catch {
    return null;
  }
}

class Session {
  state = $state<'booting' | 'paired' | 'unpaired'>('booting');
  info = $state<Info | null>(cachedInfo());
  error = $state<string | null>(null);

  constructor() {
    onUnauthorized(() => {
      if (this.state === 'paired') this.#unpair();
    });
  }

  async boot() {
    try {
      await this.refresh();
      this.state = 'paired';
      await this.#launchPrefs();
      hub.start();
    } catch (e) {
      const err = e as ApiError;
      if (err.unauthorized) {
        this.state = 'unpaired';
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
      await import('$pages/core/settings/lock.svelte')
        .then((m) => m.armLock())
        .catch(() => {
          /* lock module failed to load: leave the app usable */
        });
    }
  }

  async refresh() {
    const info = await api.get<Info>('/info', { retries: 1, timeoutMs: 6000 });
    this.info = info;
    this.error = null;
    try {
      localStorage.setItem(INFO_KEY, JSON.stringify(info));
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
    hub.stop();
    localStorage.removeItem(INFO_KEY);
    localStorage.removeItem('ao.live-cache');
    this.info = null;
    this.state = 'unpaired';
  }
}

export const session = new Session();

export const caps = {
  has(name: string): boolean {
    return !!session.info?.caps?.[name];
  },
  get known(): boolean {
    return !!session.info;
  },
  get all(): Record<string, boolean> {
    return session.info?.caps ?? {};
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
