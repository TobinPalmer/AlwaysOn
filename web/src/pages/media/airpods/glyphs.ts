// Page-local noise-control glyphs the shared icon set doesn't have yet (wanted in lib/ui/icons.ts:
// 'person-bust', 'noise-cancellation', 'transparency', 'adaptive-audio').
// One visual system on the 24-grid, round caps/joins, stroke = currentColor:
//   a listener (head + shoulders) on the right, outside sound (two waves) on the left, and a wall
//   between them that is solid (Noise Cancellation), porous/dashed (Transparency) or half and half
//   (Adaptive). Off is just the listener.

export interface GlyphPart {
  d: string;
  fill?: boolean;
}

// listener, offset right to leave room for the sound on the left
const HEAD = 'M11.8 7.6a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z';
const SHOULDERS = 'M10.2 20v-.7a4.8 4.8 0 0 1 9.6 0v.7';
// outside sound: two waves bulging away from the listener
const WAVES = 'M3.9 6.6a8 8 0 0 0 0 10.8M6.4 9.2a4.5 4.5 0 0 0 0 5.6';
const WALL_X = 8.6;
const wall = (y1: number, y2: number) => `M${WALL_X} ${y1}V${y2}`;
const DASHED = [wall(4.2, 5.6), wall(8.2, 9.6), wall(12.2, 13.6), wall(16.2, 17.6)].join('');

export const NOISE_GLYPHS = {
  /** Off: just you, centred */
  off: [{ d: 'M8.8 7.6a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z' }, { d: 'M7.2 20v-.7a4.8 4.8 0 0 1 9.6 0v.7' }],
  /** Transparency: sound passes through a porous wall */
  transparency: [{ d: HEAD }, { d: SHOULDERS }, { d: WAVES }, { d: DASHED }],
  /** Adaptive: the wall is half solid, half porous */
  adaptive: [{ d: HEAD }, { d: SHOULDERS }, { d: WAVES }, { d: wall(4.2, 11) }, { d: [wall(14.2, 15.6), wall(18.2, 19.6)].join('') }],
  /** Noise Cancellation: a solid wall blocks the sound */
  anc: [{ d: HEAD }, { d: SHOULDERS }, { d: WAVES }, { d: wall(4.2, 19.6) }],
} satisfies Record<string, GlyphPart[]>;

export type NoiseGlyphName = keyof typeof NOISE_GLYPHS;
