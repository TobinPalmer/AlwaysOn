// Wi-Fi networks state shared by the Network page, Diagnose and the Wi-Fi sheet.
// Data: GET /network/wifi (not in docs/API.md yet — 404/501 hides the feature),
// POST /network/wifi/connect {ssid, password?}, POST /network/wifi/enabled {on},
// POST /network/wifi/prefs {prefer_ethernet}.

import { api } from '$lib/core/api';
import { errText, isUnsupported } from './net';

export interface WifiNetwork {
  ssid: string;
  signal_pct: number;
  secure: boolean;
  /** a saved profile exists on the PC (joins without a password) */
  known: boolean;
  band: string | null;
  auth?: string | null;
  current?: boolean;
}

export interface WifiState {
  enabled: boolean;
  prefer_ethernet?: boolean | null;
  interface?: string | null;
  current: { ssid: string; bssid?: string | null; signal_pct: number; band: string | null; channel?: number | null; link_mbps?: number | null; secure?: boolean; auth?: string | null } | null;
  networks: WifiNetwork[];
  scanned_ms?: number | null;
}

export const wifi = $state<{ data: WifiState | null; gone: boolean; err: string | null; loading: boolean }>({
  data: null,
  gone: false,
  err: null,
  loading: false,
});

let inflight: Promise<void> | null = null;
export function loadWifi(): Promise<void> {
  if (wifi.gone) return Promise.resolve();
  if (inflight) return inflight;
  wifi.loading = true;
  inflight = (async () => {
    try {
      wifi.data = await api.get<WifiState>('/network/wifi', { timeoutMs: 12000 });
      wifi.err = null;
    } catch (e) {
      if (isUnsupported(e)) wifi.gone = true;
      else wifi.err = errText(e, "Couldn't scan for networks");
    } finally {
      wifi.loading = false;
      inflight = null;
    }
  })();
  return inflight;
}

/** 0–4 bars, like the menu bar glyph */
export const barsOf = (pct: number | null | undefined) => (pct == null ? 0 : pct >= 75 ? 4 : pct >= 50 ? 3 : pct >= 30 ? 2 : pct > 0 ? 1 : 0);

const bandRank = (b: string | null | undefined) => (b?.startsWith('6') ? 3 : b?.startsWith('5') ? 2 : 1);

/**
 * A saved network that would likely be better than the current one: noticeably stronger, or a
 * faster band with a usable signal. Used by Diagnose to suggest switching.
 */
export function betterKnown(s: WifiState | null): WifiNetwork | null {
  if (!s?.current) return null;
  const cur = s.current;
  const cands = s.networks.filter((n) => n.known && !n.current && n.ssid !== cur.ssid && !/iphone|android|pixel|hotspot/i.test(n.ssid));
  const score = (n: { signal_pct: number; band: string | null }) => Math.min(n.signal_pct, 80) + bandRank(n.band) * 12;
  const best = cands.filter((n) => n.signal_pct >= 50).sort((a, b) => score(b) - score(a))[0];
  return best && score(best) >= score(cur) + 8 ? best : null;
}
