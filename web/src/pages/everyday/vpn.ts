// VPN page helpers: Tailscale shapes (no shared type yet — the agent has no Tailscale endpoint), labels.
import type { IconName } from '$lib/ui/icons';

export interface TsPeer {
  id: string;
  name: string;
  dns: string;
  os: string;
  ip: string;
  online: boolean;
  last_seen_ms: number;
  /** DERP region when relayed, null when direct */
  relay: string | null;
  exit_node_option: boolean;
  is_exit_node: boolean;
  rx_bytes: number;
  tx_bytes: number;
}

export interface TailscaleStatus {
  installed: boolean;
  backend_state: 'Running' | 'Stopped' | 'NeedsLogin' | 'Starting' | string;
  tailnet: string;
  user: string;
  magic_dns: boolean;
  self: { name: string; os: string; ip: string; dns: string };
  exit_node_id: string | null;
  peers: TsPeer[];
}

export const PROTOCOL: Record<string, string> = { wireguard: 'WireGuard', ikev2: 'IKEv2', openvpn: 'OpenVPN' };

export function osIcon(os: string): IconName {
  const o = os.toLowerCase();
  if (o === 'ios' || o === 'android') return 'phone';
  if (o === 'macos' || o === 'windows') return 'laptop';
  return 'server';
}

export function osLabel(os: string) {
  const o = os.toLowerCase();
  return ({ ios: 'iOS', android: 'Android', macos: 'macOS', windows: 'Windows', linux: 'Linux' } as Record<string, string>)[o] ?? os;
}

/** "2h 14m" / "38m" / "45s" for a live connected-for counter */
export function since(ms: number, now: number) {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

/** regional-indicator flag isn't allowed (no emoji), so a country code falls back to a text badge */
export const flagSrc = (b64: string | null | undefined) => (b64 ? `data:image/png;base64,${b64}` : null);
