// Media Session API bridge: mirrors the PC's now-playing track into the phone's lock screen /
// notification shade and routes the hardware & lock-screen buttons back to the PC.
// Browsers only surface these controls while this page itself is producing audio (e.g. the
// PC audio stream from Screen / Talkback is playing); otherwise setting them is a harmless no-op.

import type { NowPlaying } from './types';

export interface SessionHandlers {
  toggle: () => void;
  previous: () => void;
  next: () => void;
  seek?: (position_s: number) => void;
}

const supported = () => typeof navigator !== 'undefined' && 'mediaSession' in navigator;

/** Push metadata for the current track. Returns false when unsupported. */
export function setMetadata(m: NowPlaying | null, art: string | null): boolean {
  if (!supported()) return false;
  const ms = navigator.mediaSession;
  try {
    if (!m?.active || !m.title) {
      ms.metadata = null;
      ms.playbackState = 'none';
      return true;
    }
    ms.metadata = new MediaMetadata({
      title: m.title,
      artist: m.artist ?? '',
      album: m.album ?? '',
      artwork: art ? [{ src: art, sizes: '512x512' }] : [],
    });
    ms.playbackState = m.playing ? 'playing' : 'paused';
  } catch {
    /* some WebViews throw on artwork URLs they can't fetch — controls still work without it */
  }
  return true;
}

/** Keep the lock-screen scrubber in sync (call when position / rate changes, not every tick). */
export function setPosition(duration: number | null, position: number | null) {
  if (!supported() || !navigator.mediaSession.setPositionState) return;
  try {
    if (!duration || position == null) navigator.mediaSession.setPositionState();
    else navigator.mediaSession.setPositionState({ duration, position: Math.min(Math.max(0, position), duration), playbackRate: 1 });
  } catch {
    /* invalid state while a track is switching — ignore */
  }
}

/** Wire the action handlers; returns a cleanup that removes them and clears the metadata. */
export function bindHandlers(h: SessionHandlers): () => void {
  if (!supported()) return () => {};
  const ms = navigator.mediaSession;
  const pairs: [MediaSessionAction, MediaSessionActionHandler | null][] = [
    ['play', () => h.toggle()],
    ['pause', () => h.toggle()],
    ['previoustrack', () => h.previous()],
    ['nexttrack', () => h.next()],
    ['seekto', h.seek ? (d) => d.seekTime != null && h.seek?.(d.seekTime) : null],
  ];
  for (const [a, fn] of pairs) {
    try {
      ms.setActionHandler(a, fn);
    } catch {
      /* action not supported by this browser */
    }
  }
  return () => {
    for (const [a] of pairs) {
      try {
        ms.setActionHandler(a, null);
      } catch {
        /* ignore */
      }
    }
    try {
      ms.metadata = null;
      ms.playbackState = 'none';
    } catch {
      /* ignore */
    }
  };
}
