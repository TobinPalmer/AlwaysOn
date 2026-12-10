// Now Playing: client-side shapes for the parts of the media/audio API the page uses.
// Fields marked "extension" aren't in the agent yet (see the backend-gap notes in the report).

import type { AudioSession, AudioState, MediaState } from '$lib/types/desktop';

export type RepeatMode = 'off' | 'all' | 'one';

/** `media` topic + optional library extensions (extension: shuffle/repeat/liked/has_lyrics). */
export type NowPlaying = MediaState & {
  shuffle?: boolean;
  repeat?: RepeatMode;
  liked?: boolean;
  has_lyrics?: boolean;
  /** extension: when the sleep timer pauses playback (epoch ms), null/absent = off */
  sleep_ends_ms?: number | null;
};

/** Per-app audio session (`audio.sessions`, POST /audio/session). */
export type Session = AudioSession & {
  /** extension: output device id this app is routed to (null/absent = system default) */
  output?: string | null;
};

export type Audio = AudioState;

/** GET /media/queue (extension) */
export interface QueueItem {
  /** stable id for remove / move (extension) */
  id?: string;
  /** queued by you (or the assistant) rather than coming from the playlist */
  added?: boolean;
  title: string;
  artist: string;
  album?: string;
  duration_s?: number;
  artwork_url?: string | null;
}
export interface Queue {
  /** "Playing from …" (playlist / album name) */
  context?: string | null;
  items: QueueItem[];
  /** suggestions that play once the queue runs out */
  autoplay?: QueueItem[];
}

/** GET /media/recent (extension): recently played, newest first */
export interface Recent {
  items: (QueueItem & { played_ms?: number; app?: string })[];
}

/** GET /media/lyrics (extension); 404 when the track has none */
export interface Lyrics {
  synced: boolean;
  lines: { t_s: number; text: string }[];
}

/** What makes an auto-switch rule fire. The agent today only has 'connect' (one rule per output,
 *  id = device id); 'call' / 'app' rules are an extension (mocked; see the backend-gap notes). */
export type SwitchTrigger = 'connect' | 'call' | 'app';
export interface SwitchRule {
  /** device id for the agent's per-device 'connect' rules; `${device_id}:${trigger}[:app]` for custom ones */
  id: string;
  /** output device name */
  name: string;
  enabled: boolean;
  /** absent = 'connect' */
  trigger?: SwitchTrigger;
  /** output device id (absent = `id`, the agent's per-device rules) */
  device_id?: string;
  /** trigger 'app': the app whose sound moves the output (session name, e.g. "Discord") */
  app?: string | null;
}

/** GET/PUT /audio/auto-switch (extension) */
export interface AutoSwitch {
  rules: SwitchRule[];
  /** ask on the phone instead of switching silently */
  ask: boolean;
}

// ---------------------------------------------------------------- library (extension)
// GET /media/library?source=spotify · GET /media/library/list?uri= · GET /media/library/search?q=
// POST /media/play {uri, context_uri?, shuffle?}

export interface LibTrack {
  uri: string;
  title: string;
  artist: string;
  album?: string;
  duration_s?: number;
  artwork_url?: string | null;
  explicit?: boolean;
}
export interface LibList {
  uri: string;
  kind: 'playlist' | 'album' | 'liked' | 'artist';
  name: string;
  /** "Spotify", "Tobin", or the album artist */
  owner?: string;
  description?: string | null;
  count: number;
  artwork_url?: string | null;
  /** albums */
  year?: number;
  /** "Made For You" mixes */
  made_for_you?: boolean;
}
export interface LibListDetail extends LibList {
  duration_s?: number;
  items: LibTrack[];
}
export interface Library {
  source: string;
  account?: { name: string; product?: string } | null;
  liked: LibList;
  playlists: LibList[];
  albums: LibList[];
}
export interface LibSearch {
  q: string;
  top?: LibTrack | LibList | null;
  tracks: LibTrack[];
  playlists: LibList[];
  albums: LibList[];
  artists: { uri: string; name: string; artwork_url?: string | null; followers?: number }[];
}
