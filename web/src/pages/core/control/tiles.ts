// Control tab tile catalogue: ids, sizes (in grid cells), capability gates and the default layout.
// The user's arrangement lives in settings.controls {order, hidden}; unknown ids are dropped and
// tiles added in later versions are appended so nobody loses a new control.
import type { IconName } from '$lib/ui/icons';
import { settings } from '$lib/core/settings.svelte.js';

export type TileId =
  | 'conn'
  | 'media'
  | 'perf'
  | 'miner'
  | 'brightness'
  | 'volume'
  | 'lock'
  | 'sleep'
  | 'display'
  | 'screen'
  | 'fans'
  | 'camera'
  | 'dnd'
  | 'night';

export interface TileDef {
  id: TileId;
  title: string;
  icon: IconName;
  /** columns × rows in the 4-column grid */
  w: 1 | 2 | 4;
  h: 1 | 2;
  cap?: string;
  /** one-line description in the "Add Controls" list */
  blurb: string;
}

export const TILES: TileDef[] = [
  { id: 'conn', title: 'Quick Toggles', icon: 'sliders', w: 2, h: 2, blurb: 'Keep awake, mic, sound and VPN' },
  { id: 'media', title: 'Now Playing', icon: 'music', w: 2, h: 2, cap: 'media', blurb: 'Playback on your PC' },
  { id: 'perf', title: 'Performance', icon: 'gauge', w: 2, h: 1, cap: 'perf', blurb: 'Silent, Balanced or Turbo' },
  { id: 'miner', title: 'Miner', icon: 'pickaxe', w: 2, h: 1, cap: 'miner', blurb: 'Start or stop mining' },
  { id: 'brightness', title: 'Brightness', icon: 'sun', w: 1, h: 2, cap: 'brightness', blurb: 'Laptop display' },
  { id: 'volume', title: 'Volume', icon: 'volume', w: 1, h: 2, cap: 'audio', blurb: 'System volume' },
  { id: 'lock', title: 'Lock', icon: 'lock', w: 1, h: 1, cap: 'power', blurb: 'Lock the PC instantly' },
  { id: 'sleep', title: 'Sleep', icon: 'sleep', w: 1, h: 1, cap: 'power', blurb: 'Hold to confirm, or schedule' },
  { id: 'display', title: 'Display Off', icon: 'display-off', w: 1, h: 1, cap: 'power', blurb: 'Turn the screen off' },
  { id: 'screen', title: 'Screen', icon: 'screen', w: 1, h: 1, cap: 'screen', blurb: 'View your screen live' },
  { id: 'fans', title: 'Fans', icon: 'fan', w: 2, h: 2, cap: 'fans', blurb: 'Live RPM and a cooling boost' },
  { id: 'camera', title: 'Camera', icon: 'camera', w: 2, h: 2, cap: 'camera', blurb: 'Snapshot from the webcam' },
  { id: 'dnd', title: 'Do Not Disturb', icon: 'bell-off', w: 2, h: 1, cap: 'dnd', blurb: 'Silence Windows notifications' },
  { id: 'night', title: 'Night Light', icon: 'sunset', w: 2, h: 1, cap: 'night_light', blurb: 'Warmer colours on the display' },
];

export const TILE: Record<TileId, TileDef> = Object.fromEntries(TILES.map((t) => [t.id, t])) as Record<TileId, TileDef>;
export const DEFAULT_ORDER: TileId[] = TILES.map((t) => t.id);
export const DEFAULT_HIDDEN: TileId[] = [];
export const isTile = (id: string): id is TileId => id in TILE;

/** Put the Control tab back to the default arrangement (all tiles shown, default order).
 *  Settings → "Reset Control Layout" calls this. */
export function resetControlLayout() {
  settings.set('controls', { order: [...DEFAULT_ORDER], hidden: [...DEFAULT_HIDDEN] });
}

// ------------------------------------------------------------------ quick controls (circle toggles)
// The one-tap controls that live inside Control's tiles (Quick Toggles, Performance, Miner, Lock, …),
// as a flat catalogue. Home's "Quick Controls" widget shows the user's pick of 4 (small) or 8 (medium)
// from this list; captions/icons come from ctl.svelte.ts → qcItem() so they match the Control tab.
export type QcId = 'awake' | 'mic' | 'sound' | 'vpn' | 'silent' | 'miner' | 'dnd' | 'night' | 'boost' | 'lock' | 'sleep' | 'display' | 'screen';

export interface QcDef {
  id: QcId;
  title: string;
  icon: IconName;
  cap?: string;
  /** the Control tile this control also lives in */
  tile: TileId;
  blurb: string;
}

export const QCS: QcDef[] = [
  { id: 'lock', title: 'Lock', icon: 'lock', cap: 'power', tile: 'lock', blurb: 'Lock the PC instantly' },
  { id: 'awake', title: 'Keep Awake', icon: 'coffee', cap: 'power', tile: 'conn', blurb: 'Stops the PC sleeping' },
  { id: 'sound', title: 'Sound', icon: 'volume', cap: 'audio', tile: 'conn', blurb: 'Mute the speakers' },
  { id: 'silent', title: 'Silent', icon: 'leaf', cap: 'perf', tile: 'perf', blurb: 'Quiet fans, less power' },
  { id: 'mic', title: 'Microphone', icon: 'mic', cap: 'audio', tile: 'conn', blurb: 'Mute the PC’s mic' },
  { id: 'vpn', title: 'VPN', icon: 'vpn', cap: 'vpn', tile: 'conn', blurb: 'Connect or disconnect' },
  { id: 'sleep', title: 'Sleep', icon: 'sleep', cap: 'power', tile: 'sleep', blurb: 'Now or on a timer' },
  { id: 'dnd', title: 'Do Not Disturb', icon: 'bell-off', cap: 'dnd', tile: 'dnd', blurb: 'Silence notifications' },
  { id: 'night', title: 'Night Light', icon: 'sunset', cap: 'night_light', tile: 'night', blurb: 'Warmer screen colours' },
  { id: 'miner', title: 'Miner', icon: 'pickaxe', cap: 'miner', tile: 'miner', blurb: 'Start or stop mining' },
  { id: 'boost', title: 'Fan Boost', icon: 'wind', cap: 'fans', tile: 'fans', blurb: 'Full fans for 15 min' },
  { id: 'display', title: 'Display Off', icon: 'display-off', cap: 'power', tile: 'display', blurb: 'Turn the screen off' },
  { id: 'screen', title: 'Screen', icon: 'screen', cap: 'screen', tile: 'screen', blurb: 'View your screen live' },
];
export const QC: Record<QcId, QcDef> = Object.fromEntries(QCS.map((q) => [q.id, q])) as Record<QcId, QcDef>;
export const isQc = (id: string): id is QcId => id in QC;
export type QcSize = 'small' | 'medium';
export const QC_COUNT: Record<QcSize, number> = { small: 4, medium: 8 };
export const QC_DEFAULT: Record<QcSize, QcId[]> = {
  small: ['lock', 'awake', 'sound', 'silent'],
  medium: ['lock', 'awake', 'sound', 'silent', 'mic', 'vpn', 'sleep', 'dnd'],
};
