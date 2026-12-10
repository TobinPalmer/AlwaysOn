// Page-local glyphs the shared icon set doesn't have yet (wanted in lib/ui/icons.ts):
// shuffle, repeat, repeat-1, heart, heart-fill, queue, lyrics. Same 24-grid, round caps/joins,
// stroke = currentColor; `fill: true` parts are solid.

export interface GlyphPart {
  d: string;
  fill?: boolean;
  /** heavier stroke (dots) */
  wide?: boolean;
}

const HEART = 'M12 20.2s-7.6-4.5-9.2-9.4C1.8 7.4 4 4.4 7.3 4.4c2 0 3.6 1.1 4.7 2.8 1.1-1.7 2.7-2.8 4.7-2.8 3.3 0 5.5 3 4.5 6.4-1.6 4.9-9.2 9.4-9.2 9.4z';
const REPEAT = [
  { d: 'M17 2.8l3 3-3 3' },
  { d: 'M4 11.2v-.6a4.8 4.8 0 0 1 4.8-4.8H20' },
  { d: 'M7 21.2l-3-3 3-3' },
  { d: 'M20 12.8v.6a4.8 4.8 0 0 1-4.8 4.8H4' },
];

export const GLYPHS = {
  shuffle: [
    { d: 'M3 17.5h2.6c1.7 0 2.9-.7 3.9-2.1l4.9-6.8c1-1.4 2.2-2.1 3.9-2.1H21' },
    { d: 'M18 3.5l3 3-3 3' },
    { d: 'M3 6.5h2.6c1.7 0 2.9.7 3.9 2.1l.5.7' },
    { d: 'M14 14.7l.4.7c1 1.4 2.2 2.1 3.9 2.1H21' },
    { d: 'M18 14.5l3 3-3 3' },
  ],
  repeat: REPEAT,
  'repeat-1': [...REPEAT, { d: 'M11 10.4l1.4-1v5.2' }],
  heart: [{ d: HEART }],
  'heart-fill': [{ d: HEART, fill: true }],
  queue: [
    { d: 'M9 6h11M9 12h11M9 18h11' },
    { d: 'M4.5 6h.01M4.5 12h.01M4.5 18h.01', wide: true },
  ],
  lyrics: [
    { d: 'M5.5 4h13A2.5 2.5 0 0 1 21 6.5v8a2.5 2.5 0 0 1-2.5 2.5H12l-4.6 3.6V17H5.5A2.5 2.5 0 0 1 3 14.5v-8A2.5 2.5 0 0 1 5.5 4z' },
    { d: 'M8.3 8.4h2.4v2.2c0 1.3-.6 2.1-1.8 2.5M13.3 8.4h2.4v2.2c0 1.3-.6 2.1-1.8 2.5' },
  ],
} satisfies Record<string, GlyphPart[]>;

export type GlyphName = keyof typeof GLYPHS;
