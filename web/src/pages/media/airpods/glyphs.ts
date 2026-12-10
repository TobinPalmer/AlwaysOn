// Page-local noise-control glyphs the shared icon set doesn't have yet (wanted in lib/ui/icons.ts:
// 'person-bust', 'noise-cancellation', 'transparency', 'adaptive-audio').
// One visual system on the 24-grid, round caps/joins, stroke = currentColor, a listener
// (head + shoulders) in every mode — told apart at a glance like iOS:
//   Off          just the listener
//   Transparency open, stroked arcs radiating outward on both sides (sound flows in)
//   Adaptive     the listener with a filled sparkle (it tunes itself)
//   Noise Cancel the listener held between two solid, filled crescents (sound walled off)

export interface GlyphPart {
  d: string;
  fill?: boolean;
}

// a slightly smaller listener, so the arcs / crescents fit around it
const HEAD = 'M9.5 9a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0z';
const SHOULDERS = 'M8.6 19.6v-.3a3.4 3.4 0 0 1 6.8 0v.3';
// open sound arcs: inner + outer on each side, bulging away from the listener
const ARCS_L = 'M6.2 8.6a6 6 0 0 0 0 6.8M3.8 6.4a9 9 0 0 0 0 11.2';
const ARCS_R = 'M17.8 8.6a6 6 0 0 1 0 6.8M20.2 6.4a9 9 0 0 1 0 11.2';
// solid crescents (filled + stroked, so they read heavy even at 20 px)
const CRESCENT_L = 'M6.4 4.6a9 9 0 0 0 0 13.8a14 14 0 0 1 0 -13.8z';
const CRESCENT_R = 'M17.6 4.6a9 9 0 0 1 0 13.8a14 14 0 0 0 0 -13.8z';
// four-point sparkle, top right
const SPARKLE = 'M18.6 1.9q.55 2.95 3.5 3.5q-2.95 .55 -3.5 3.5q-.55 -2.95 -3.5 -3.5q2.95 -.55 3.5 -3.5z';

export const NOISE_GLYPHS = {
  /** Off: just you, centred */
  off: [{ d: 'M8.8 7.6a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z' }, { d: 'M7.2 20v-.7a4.8 4.8 0 0 1 9.6 0v.7' }],
  /** Transparency: open arcs, sound flows in from both sides */
  transparency: [{ d: HEAD }, { d: SHOULDERS }, { d: ARCS_L }, { d: ARCS_R }],
  /** Adaptive: you (a touch left), with a sparkle */
  adaptive: [{ d: 'M7.6 8.4a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z' }, { d: 'M6 20v-.7a4.8 4.8 0 0 1 9.6 0v.7' }, { d: SPARKLE, fill: true }],
  /** Noise Cancellation: solid crescents wall the sound off */
  anc: [{ d: HEAD }, { d: SHOULDERS }, { d: CRESCENT_L, fill: true }, { d: CRESCENT_R, fill: true }],
} satisfies Record<string, GlyphPart[]>;

export type NoiseGlyphName = keyof typeof NOISE_GLYPHS;
