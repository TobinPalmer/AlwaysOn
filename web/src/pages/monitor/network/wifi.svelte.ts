// Wi-Fi networks state shared by the Network page, Diagnose and the Wi-Fi sheet.
// Data (docs/API.md "Wi-Fi"): GET /network/wifi (501 = no Wi-Fi adapter, 404 = older agent →
// `gone`), POST /network/wifi/connect {ssid, password?} → {ok, ssid, changed},
// POST /network/wifi/enabled {on} → {ok, enabled}, POST /network/wifi/prefs {prefer_ethernet}.

import { api, ApiError } from '$lib/core/api';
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
  /** null = no Ethernet adapter / not offered on this OS → hide the row */
  prefer_ethernet: boolean | null;
  interface?: string | null;
  current: { ssid: string; bssid?: string | null; signal_pct: number; band: string | null; channel?: number | null; link_mbps?: number | null; secure?: boolean; auth?: string | null } | null;
  networks: WifiNetwork[];
  scanned_ms?: number | null;
  /** the scan itself failed (radio busy, service stopped); `networks` may be stale or empty */
  scan_error?: string | null;
}

export interface WifiConnectResult {
  ok: boolean;
  ssid: string;
  /** false = the PC was already on this network */
  changed: boolean;
}

/** `gone`: no Wi-Fi control here. `noAdapter` (501) = the PC has no Wi-Fi radio; otherwise (404) the
 *  agent predates the endpoint and needs an update. */
export const wifi = $state<{ data: WifiState | null; gone: boolean; noAdapter: boolean; err: string | null; loading: boolean }>({
  data: null,
  gone: false,
  noAdapter: false,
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
      if (isUnsupported(e)) {
        wifi.gone = true;
        wifi.noAdapter = e instanceof ApiError && e.status === 501;
      }
      else wifi.err = errText(e, "Couldn't scan for networks");
    } finally {
      wifi.loading = false;
      inflight = null;
    }
  })();
  return inflight;
}

/** one short status line for the "Wi-Fi networks" button, before anyone taps it */
export function wifiSummary(): string | null {
  if (wifi.gone) return wifi.noAdapter ? 'No Wi-Fi adapter' : 'Update the agent to switch';
  const d = wifi.data;
  if (!d) return wifi.err ? "Couldn't scan" : wifi.loading ? 'Scanning\u2026' : null;
  if (!d.enabled) return 'Wi-Fi is off';
  const rest = d.networks.filter((x) => !x.current && x.ssid !== d.current?.ssid);
  const known = rest.filter((x) => x.known).length;
  if (!rest.length) return d.scan_error ? "Couldn't scan nearby" : 'No other networks nearby';
  return known ? `${known} saved \u00b7 ${rest.length} nearby` : `${rest.length} nearby`;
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
