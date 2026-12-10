// Control tab tile catalogue: ids, sizes (in grid cells), capability gates and the default layout.
// The user's arrangement lives in settings.controls {order, hidden}; unknown ids are dropped and
// tiles added in later versions are appended so nobody loses a new control.
import type { IconName } from '$lib/ui/icons';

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
