// How this phone reaches the PC — the "why" behind a slow input link, for the latency popover.
//
//   GET /devices         → this device's `last_network` (lan | tailscale | remote) and `last_ip`, as the
//                          agent classified the request it just served
//   GET /vpn/tailscale   → when on the tailnet: the matching peer's `relay` (DERP region) — relayed
//                          traffic is the usual cause of 150 ms+ round trips over Tailscale
//   POST /vpn/tailscale/ping {id} → nudges Tailscale to punch a direct path (stops early once direct)
//
// Falls back to classifying the address the PWA was opened on when /devices is unavailable.
import { api } from '$lib/core/api';
import type { TailscaleStatus } from '$lib/types/extras';

export type RouteKind = 'lan' | 'tailscale' | 'remote';

export interface RouteInfo {
  kind: RouteKind;
  /** this phone's address as the PC sees it */
  ip: string | null;
  /** DERP region when Tailscale is relaying this phone's traffic */
  relay: string | null;
  /** this phone as a tailnet peer (for the direct-path ping) */
  peerId: string | null;
  /** Tailscale on the PC: installed and running? (null = unknown / no cap) */
  tailscale: { installed: boolean; running: boolean } | null;
}

export interface PingResult {
  latency_ms: number | null;
  path: 'direct' | 'relay' | 'derp' | 'timeout' | (string & {});
  relay: string | null;
}

interface DeviceRow {
  current?: boolean;
  last_ip?: string | null;
  last_network?: RouteKind | null;
}

/** Classify the host the app was opened on (MagicDNS / CGNAT → tailnet, private ranges → LAN). */
export function hostKind(host = location.hostname): RouteKind {
  const h = host.toLowerCase();
  if (h.endsWith('.ts.net')) return 'tailscale';
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (v4) {
    const [a, b] = [+v4[1], +v4[2]];
    if (a === 100 && b >= 64 && b < 128) return 'tailscale';
    if (a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 169 && b === 254)) return 'lan';
    return 'remote';
  }
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || !h.includes('.')) return 'lan';
  return 'remote';
}

export async function probeRoute(canTailscale: boolean): Promise<RouteInfo> {
  const info: RouteInfo = { kind: hostKind(), ip: null, relay: null, peerId: null, tailscale: null };
  const [devs, ts] = await Promise.all([
    api.get<{ devices: DeviceRow[] }>('/devices').catch(() => null),
    canTailscale ? api.get<TailscaleStatus>('/vpn/tailscale').catch(() => null) : Promise.resolve(null),
  ]);
  const me = devs?.devices?.find((d) => d.current);
  if (me?.last_network) info.kind = me.last_network;
  info.ip = me?.last_ip ?? null;
  if (ts) {
    info.tailscale = { installed: ts.installed, running: ts.backend_state === 'Running' };
    if (info.kind === 'tailscale' && info.ip) {
      const peer = ts.peers?.find((p) => p.ip === info.ip);
      if (peer) {
        info.peerId = peer.id;
        info.relay = peer.relay;
      }
    }
  }
  return info;
}

export const tryDirect = (peerId: string) => api.post<PingResult>('/vpn/tailscale/ping', { id: peerId });
