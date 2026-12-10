// Local glyphs for sounds the shared icon set has no symbol for (24×24, same stroke conventions as
// lib/ui/icons.ts: stroke = currentColor, round caps/joins; solid parts carry fill explicitly).
// Wanted upstream as shared icons: pawprint, washer, glass-broken, stroller, smoke-detector.

import type { SoundKind } from './types';

const F = 'fill="currentColor" stroke="none"';

/** play.rectangle — "watch that moment" (one glyph whether or not a clip was recorded) */
export const PLAY_RECT = '<rect x="2.75" y="4.75" width="18.5" height="14.5" rx="3.2"/><path d="M10 9.35v5.3a.5.5 0 0 0 .76.43l4.3-2.65a.5.5 0 0 0 0-.86l-4.3-2.65a.5.5 0 0 0-.76.43z" fill="currentColor" stroke-width="1.4"/>';

export const SOUND_GLYPHS: Partial<Record<SoundKind, string>> = {
  // pawprint.fill — four toes over a heart-ish pad
  dog:
    `<ellipse cx="5.4" cy="10.6" rx="1.9" ry="2.45" transform="rotate(-22 5.4 10.6)" ${F}/>` +
    `<ellipse cx="9.2" cy="5.9" rx="2" ry="2.6" transform="rotate(-8 9.2 5.9)" ${F}/>` +
    `<ellipse cx="14.8" cy="5.9" rx="2" ry="2.6" transform="rotate(8 14.8 5.9)" ${F}/>` +
    `<ellipse cx="18.6" cy="10.6" rx="1.9" ry="2.45" transform="rotate(22 18.6 10.6)" ${F}/>` +
    `<path d="M12 11.3c-2.7 0-5.7 3.5-5.7 6.1 0 1.7 1.3 2.7 2.9 2.7 1.1 0 1.9-.55 2.8-.55s1.7.55 2.8.55c1.6 0 2.9-1 2.9-2.7 0-2.6-3-6.1-5.7-6.1z" ${F}/>`,
  // washing machine: drum with water, control strip
  appliance:
    '<rect x="4" y="2.75" width="16" height="18.5" rx="2.6"/><path d="M4 7.25h16"/>' +
    `<circle cx="7.1" cy="5" r=".9" ${F}/><circle cx="9.9" cy="5" r=".9" ${F}/>` +
    '<circle cx="12" cy="14.2" r="4.4"/><path d="M8.9 14.9c1-.85 2.1-.85 3.1 0s2.1.85 3.1 0"/>',
  // a window pane cracked from an impact point
  glass: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.2"/><path d="M13 10.5 9.6 3.6M13 10.5l7.4-2.7M13 10.5l1.6 3.1 2.6 6.8M13 10.5l-3 2.4-6.4 2.3M10 12.9l.6 7.5"/>',
  // pram: hood, bassinet, handle, wheels
  baby:
    '<path d="M11 3.75A7.25 7.25 0 0 0 3.75 11H11z"/><path d="M3.75 11c0 3.1 2.6 5.25 5.75 5.25h2.25c3.15 0 5.75-2.15 5.75-5.25zM17.5 11l1.1-4.75h2"/>' +
    '<circle cx="7.25" cy="19.5" r="1.6"/><circle cx="14.25" cy="19.5" r="1.6"/>',
  // ceiling smoke detector sounding off
  alarm: '<path d="M3.5 4h17"/><path d="M5.5 4v1.6c0 1.9 2.9 3.4 6.5 3.4s6.5-1.5 6.5-3.4V4"/><path d="M8.6 13a5 5 0 0 0 6.8 0M6.2 16.2a8.6 8.6 0 0 0 11.6 0M3.9 19.3a12 12 0 0 0 16.2 0"/>',
};
