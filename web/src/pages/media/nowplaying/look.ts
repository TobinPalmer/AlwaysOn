// Small presentation helpers shared by the Now Playing components.

import type { IconName } from '$lib/ui/icons';

/** Icon + tint for an app (mixer rows, the "Spotify" badge). */
export function appLook(s: { id?: string; name: string; app?: string }): { icon: IconName; tint: string } {
  const n = `${s.name} ${s.app ?? ''}`.toLowerCase();
  if (n.includes('spotify') || n.includes('music')) return { icon: 'music', tint: 'good' };
  if (/chrome|edge|firefox|brave|browser/.test(n)) return { icon: 'globe', tint: 'cool' };
  if (/discord|teams|zoom|slack/.test(n)) return { icon: 'headphones', tint: 'accent' };
  if (s.id === 'system' || n.includes('system')) return { icon: 'bell', tint: 'warn' };
  if (/game|steam/.test(n)) return { icon: 'gamepad', tint: 'bad' };
  return { icon: 'volume', tint: 'neutral' };
}

/** Output-device icon from its name. */
export function devIcon(name: string): IconName {
  const n = name.toLowerCase();
  if (n.includes('airpods')) return 'airpods';
  if (/head(phone|set)|wh-|buds|xm\d/.test(n)) return 'headphones';
  if (/hdmi|display|monitor|nvidia|ultragear|tv/.test(n)) return 'screen';
  return 'speaker';
}

/** m:ss */
export function mmss(s: number | null | undefined): string {
  const t = Math.max(0, Math.floor(s ?? 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
