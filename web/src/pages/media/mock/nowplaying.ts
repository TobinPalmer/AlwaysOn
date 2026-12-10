// Mock "library" features for the Now Playing page (wired into lib/mock/ext/media.ts):
// Spotify library browse / search / play, shuffle / repeat / like, the Up Next queue (stable ids, remove / reorder / play next · later),
// recently played, sleep timer, synced lyrics (+ AI translation / meaning), per-app output routing,
// per-device volume memory, output auto-switch rules, and the Now Playing assistant's answers +
// proposals. None of these exist on the agent yet — see the backend-gap list in the page report.
// Track state itself lives in lib/mock/sim.ts (read here; transport goes through mediaCmd).
//
// Lyrics below are original placeholder lines written for the demo, not the real songs' lyrics.

import type { Body, MockAction, MockRaw, MockRoute } from '$lib/mock/ext';
import * as X from '$lib/mock/ext';
import { fail, publish, sleep } from '$lib/mock/ext';
import { S, mediaCmd } from '$lib/mock/sim';
import { transport } from '$lib/core/transport';
import type { Proposal } from '$lib/types/ai';
import type { AutoSwitch, SwitchRule, LibList, LibListDetail, LibSearch, LibTrack, Library, Lyrics, Queue, QueueItem, Recent, RepeatMode, Session } from '../nowplaying/types';
import { artFor } from './art';

/** Mirror of sim.ts TRACKS (same order). */
const TRACKS = [
  { title: 'Midnight City', artist: 'M83', album: "Hurry Up, We're Dreaming", duration_s: 243 },
  { title: 'Nights', artist: 'Frank Ocean', album: 'Blonde', duration_s: 307 },
  { title: 'Teardrop', artist: 'Massive Attack', album: 'Mezzanine', duration_s: 330 },
  { title: 'Innerbloom', artist: 'RÜFÜS DU SOL', album: 'Bloom', duration_s: 578 },
  { title: 'Archangel', artist: 'Burial', album: 'Untrue', duration_s: 238 },
];
const SHUFFLED = [3, 1, 4, 0, 2];
const MIN = 60_000;

const NP = {
  shuffle: false,
  repeat: 'off' as RepeatMode,
  liked: new Set(['Nights', 'Teardrop']),
  /** Up Next, materialised so remove / reorder stick; re-synced when the song changes */
  list: null as QueueItem[] | null,
  /** the sim track the list was built against */
  at: -1,
  seq: 1,
  history: [] as (QueueItem & { played_ms: number; app: string })[],
  sleepEnds: null as number | null,
  sleepTimer: 0 as ReturnType<typeof setTimeout> | 0,
  /** per-app output routing: session id → device id */
  routes: {} as Record<string, string>,
  /** per-output remembered volume + EQ */
  prefs: {
    remember: true,
    devices: {
      'out-speakers': { volume: 0.42, eq: 'flat' },
      'out-airpods': { volume: 0.3, eq: 'bass' },
      'out-monitor': { volume: 0.65, eq: 'voice' },
    } as Record<string, { volume: number; eq: string }>,
  },
  auto: {
    rules: [
      { id: 'out-airpods', name: 'AirPods Pro', enabled: true },
      { id: 'bt-wh1000', name: 'WH-1000XM4', enabled: false },
      // a custom rule (extension: the agent only learns per-device 'connect' rules today)
      { id: 'out-airpods:call', name: 'AirPods Pro', enabled: true, trigger: 'call', device_id: 'out-airpods', app: null },
    ],
    ask: false,
  } as AutoSwitch,
};

// ------------------------------------------------------------------------------------------ covers

/** Simple generated cover for tracks outside the sim (queue suggestions, assistant picks). */
function cover(seed: string): string {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  if (h >= 250 && h <= 320) h = (h + 90) % 360; // no purple
  const b = (h + 40) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 55% 52%)"/><stop offset="1" stop-color="hsl(${b} 50% 18%)"/></linearGradient></defs><rect width="120" height="120" fill="url(#g)"/><circle cx="${30 + (h % 60)}" cy="${40 + (b % 40)}" r="${18 + (h % 14)}" fill="hsl(${h} 80% 85% / .28)"/><rect x="0" y="${84 + (h % 12)}" width="120" height="40" fill="hsl(${b} 45% 10% / .45)"/></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}
const item = (title: string, artist: string, album: string, duration_s: number): QueueItem => ({ title, artist, album, duration_s, artwork_url: cover(title + artist) });

const AUTOPLAY: QueueItem[] = [
  item('Wait', 'M83', "Hurry Up, We're Dreaming", 343),
  item('Intro', 'The xx', 'xx', 128),
  item('Kids', 'MGMT', 'Oracular Spectacular', 302),
  item('Strobe', 'deadmau5', 'For Lack of a Better Name', 637),
  item('Sunset Lover', 'Petit Biscuit', 'Presence', 237),
];

const SIMILAR: Record<string, QueueItem[]> = {
  'Midnight City': [item('Wait', 'M83', "Hurry Up, We're Dreaming", 343), item('Kids', 'MGMT', 'Oracular Spectacular', 302), item('Sunset Lover', 'Petit Biscuit', 'Presence', 237)],
  Nights: [item('Pink + White', 'Frank Ocean', 'Blonde', 184), item('Redbone', 'Childish Gambino', 'Awaken, My Love!', 327), item('Thinkin Bout You', 'Frank Ocean', 'channel ORANGE', 201)],
  Teardrop: [item('Glory Box', 'Portishead', 'Dummy', 305), item('Angel', 'Massive Attack', 'Mezzanine', 379), item('Roads', 'Portishead', 'Dummy', 305)],
  Innerbloom: [item('Strobe', 'deadmau5', 'For Lack of a Better Name', 637), item('Cirrus', 'Bonobo', 'The North Borders', 352), item('Sun Models', 'ODESZA', 'In Return', 218)],
  Archangel: [item('Kong', 'Bonobo', 'Black Sands', 236), item('Night', 'Zomby', 'Where Were U in 92?', 245), item('Ghost Hardware', 'Burial', 'Untrue', 293)],
};

const MOODS: { re: RegExp; name: string; items: QueueItem[] }[] = [
  { re: /focus|work|study|concentrat/, name: 'Deep Focus', items: [item('Cirrus', 'Bonobo', 'The North Borders', 352), item('Intro', 'The xx', 'xx', 128), item('An Ending (Ascent)', 'Brian Eno', 'Apollo', 266), item('Sun Models', 'ODESZA', 'In Return', 218), item('Avril 14th', 'Aphex Twin', 'Drukqs', 125)] },
  { re: /workout|gym|run|energy|hype/, name: 'Run It Up', items: [item('Kids', 'MGMT', 'Oracular Spectacular', 302), item('Strobe', 'deadmau5', 'For Lack of a Better Name', 637), item('Midnight City', 'M83', "Hurry Up, We're Dreaming", 243), item('Sun Models', 'ODESZA', 'In Return', 218), item('Wait', 'M83', "Hurry Up, We're Dreaming", 343)] },
  { re: /morning|wake|coffee|sunny/, name: 'Slow Morning', items: [item('Sunset Lover', 'Petit Biscuit', 'Presence', 237), item('Pink + White', 'Frank Ocean', 'Blonde', 184), item('Kong', 'Bonobo', 'Black Sands', 236), item('Intro', 'The xx', 'xx', 128), item('Cirrus', 'Bonobo', 'The North Borders', 352)] },
  { re: /.*/, name: 'Late Night Drive', items: [item('Wait', 'M83', "Hurry Up, We're Dreaming", 343), item('Ghost Hardware', 'Burial', 'Untrue', 293), item('Angel', 'Massive Attack', 'Mezzanine', 379), item('Intro', 'The xx', 'xx', 128), item('Night', 'Zomby', 'Where Were U in 92?', 245)] },
];

// ------------------------------------------------------------------------------------------ lyrics

const L = (rows: [number, string][]): Lyrics => ({ synced: true, lines: rows.map(([t_s, text]) => ({ t_s, text })) });
const LYRICS: Record<number, Lyrics> = {
  0: L([
    [0, ''],
    [14, 'Neon on the overpass'],
    [20, 'Headlights folding into rain'],
    [27, 'We drive until the signals fade'],
    [34, 'And every window knows our name'],
    [48, ''],
    [62, 'Waiting for the city to wake'],
    [69, 'Counting towers in the haze'],
    [76, 'Your hand out in the open air'],
    [83, 'The skyline humming like a wave'],
    [96, ''],
    [128, 'Run, the night is ours to keep'],
    [135, 'Run, before the morning breaks'],
    [142, 'All the lights are burning low'],
    [150, "And I'm still wide awake"],
    [165, ''],
    [190, 'Run, the night is ours to keep'],
    [197, 'Run, before the morning breaks'],
    [205, ''],
  ]),
  1: L([
    [0, ''],
    [11, 'Porch light flickers on at nine'],
    [18, 'Your jacket on the passenger side'],
    [25, "We said we'd only stay an hour"],
    [32, 'Then lost the hour, lost the night'],
    [45, ''],
    [58, 'Every summer ends the same'],
    [65, 'Somebody leaves, somebody stays'],
    [72, 'I kept the tapes, I kept the keys'],
    [79, 'I never learned to let it fade'],
    [96, ''],
    [153, 'Different city, different rain'],
    [161, 'Same old number on the screen'],
    [169, 'I let it ring a little longer'],
    [177, 'Just to hear what silence means'],
    [195, ''],
    [240, 'Porch light flickers on at nine'],
    [248, 'I still leave it on for you'],
    [258, ''],
  ]),
  2: L([
    [0, ''],
    [62, 'Soft as a lantern in the hall'],
    [70, 'Slow as the tide against the wall'],
    [78, 'Hold me like water holds the light'],
    [86, 'Breathe, and the room turns into night'],
    [100, ''],
    [140, 'Heartbeat under winter glass'],
    [148, 'Every shadow letting go'],
    [156, 'Fragile, the thread between us'],
    [164, 'Fragile, and nobody knows'],
    [180, ''],
    [230, 'Hold me like water holds the light'],
    [238, 'Breathe, and the room turns into night'],
    [250, ''],
  ]),
};

// ------------------------------------------------------------------------------------------ state → API

/** Extra MediaState fields (extension): spread into the `media` topic. */
export function extras() {
  const t = TRACKS[S.track];
  if (NP.sleepEnds && NP.sleepEnds <= Date.now()) NP.sleepEnds = null;
  const base = { shuffle: NP.shuffle, repeat: NP.repeat, liked: !!t && NP.liked.has(t.title), has_lyrics: !!LYRICS[S.track], sleep_ends_ms: NP.sleepEnds };
  const o = override();
  if (!o) return base;
  // a song picked from the library that isn't one of the sim's tracks
  const d = o.duration_s ?? 0;
  return { ...base, title: o.title, artist: o.artist, album: o.album ?? '', duration_s: d, position_s: Math.round(Math.min(ovPos(), d)), artwork_url: o.artwork_url ?? null, liked: NP.liked.has(o.title), has_lyrics: false };
}

/** Sessions with their output routing (extension field `output`). */
export function routed<T extends { id: string }>(sessions: T[]): (T & { output: string | null })[] {
  return sessions.map((s) => ({ ...s, output: NP.routes[s.id] ?? null }));
}

const order = () => (NP.shuffle ? SHUFFLED : TRACKS.map((_, i) => i));
/** Sim track indices that play after the current one. */
function upcoming(): number[] {
  const o = order();
  const at = o.indexOf(S.track);
  return Array.from({ length: o.length - 1 }, (_, k) => o[(at + 1 + k) % o.length]);
}
const simItem = (i: number): QueueItem => ({ id: `t-${i}`, ...TRACKS[i], artwork_url: artFor(i) });
const simIndex = (x: QueueItem) => (x.id?.startsWith('t-') ? Number(x.id.slice(2)) : -1);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Keep the materialised list in step with the sim: drop the song that's now playing, append the
 *  one that just finished (the playlist loops), remember it in Recently Played. */
function sync(): QueueItem[] {
  if (!NP.list) {
    NP.list = upcoming().map(simItem);
    NP.at = S.track;
  }
  if (NP.at !== S.track) {
    const prev = NP.at;
    if (prev >= 0) {
      NP.history.unshift({ ...simItem(prev), played_ms: Date.now(), app: 'Spotify' });
      NP.history = NP.history.filter((h, i, a) => a.findIndex((y) => y.id === h.id) === i).slice(0, 12);
    }
    NP.list = NP.list.filter((x) => x.id !== `t-${S.track}`);
    if (prev >= 0 && !NP.list.some((x) => x.id === `t-${prev}`)) NP.list.push(simItem(prev));
    NP.at = S.track;
  }
  return NP.list;
}

function queue(): Queue {
  return {
    context: NP.shuffle ? 'Late Night Drive · Shuffled' : 'Late Night Drive',
    items: sync().map((x) => ({ ...x })),
    autoplay: AUTOPLAY.map((x) => ({ ...x, id: `a-${slug(x.title)}` })),
  };
}

function jump(i: number) {
  OV = null;
  S.track = i;
  S.posBase = 0;
  S.posTs = Date.now();
  S.playing = true;
  sync();
  publish('media');
}

const find = (id: unknown) => {
  const list = sync();
  const k = list.findIndex((x) => x.id === String(id));
  if (k < 0) fail(404, 'That song is no longer in Up Next');
  return k;
};

/** Add new songs (or move existing ones) to the front ("next") or the end ("last") of Up Next. */
function addToQueue(b: Body) {
  const list = sync();
  const position = b.position === 'last' ? 'last' : 'next';
  // existing queue / autoplay item by id
  if (b.id) {
    const id = String(b.id);
    const k = list.findIndex((x) => x.id === id);
    let it: QueueItem | undefined;
    if (k >= 0) [it] = list.splice(k, 1);
    else {
      const a = AUTOPLAY.find((x) => `a-${slug(x.title)}` === id) ?? NP.history.find((x) => x.id === id);
      if (!a) fail(404, 'That song is no longer available');
      it = { ...a!, id: `q-${NP.seq++}`, added: true };
    }
    if (position === 'next') list.unshift(it!);
    else list.push(it!);
    return { ok: true, added: 1, queue: queue() };
  }
  const raw = Array.isArray(b.items) ? (b.items as Body[]) : b.title ? [b] : [];
  if (!raw.length) fail(400, 'Nothing to add');
  const items = raw.map((x) => ({ ...item(String(x.title), String(x.artist ?? ''), String(x.album ?? ''), Number(x.duration_s ?? 210)), id: `q-${NP.seq++}`, added: true }));
  if (position === 'next') {
    // after anything you already queued, before the playlist (Apple Music's "Play Next" keeps order)
    const at = b.position === 'next' ? 0 : list.filter((x) => x.added).length;
    list.splice(at, 0, ...items);
  } else list.push(...items);
  return { ok: true, added: items.length, queue: queue() };
}

function setSleep(minutes: unknown) {
  clearTimeout(NP.sleepTimer);
  const m = Number(minutes);
  if (!minutes || !(m > 0)) {
    NP.sleepEnds = null;
  } else {
    NP.sleepEnds = Date.now() + Math.min(m, 600) * MIN;
    NP.sleepTimer = setTimeout(() => {
      NP.sleepEnds = null;
      mediaCmd('pause');
      publish('media');
    }, Math.min(m, 600) * MIN);
  }
  publish('media');
  return { ok: true, sleep_ends_ms: NP.sleepEnds };
}

function setOutput(b: Body) {
  const id = String(b.id ?? '');
  if (!id) fail(400, 'id is required');
  if (b.device_id) NP.routes[id] = String(b.device_id);
  else delete NP.routes[id];
  publish('audio');
  return { ok: true, id, output: NP.routes[id] ?? null };
}

function recent(): Recent {
  sync();
  const seed: Recent['items'] = [
    { ...item('Wait', 'M83', "Hurry Up, We're Dreaming", 343), id: 'h-wait', played_ms: Date.now() - 52 * MIN, app: 'Spotify' },
    { ...item('Glory Box', 'Portishead', 'Dummy', 305), id: 'h-glory-box', played_ms: Date.now() - 3 * 60 * MIN, app: 'Spotify' },
    { ...item('Cirrus', 'Bonobo', 'The North Borders', 352), id: 'h-cirrus', played_ms: Date.now() - 26 * 60 * MIN, app: 'Spotify' },
  ];
  for (const s of seed) if (!NP.history.some((h) => h.id === s.id)) NP.history.push(s as (typeof NP.history)[number]);
  return { items: NP.history.slice(0, 8) };
}

// ------------------------------------------------------------------------------------------ library
// Spotify library browse / search / play (extension — no agent endpoint yet):
//   GET  /media/library?source=spotify        → Library (liked + playlists + saved albums)
//   GET  /media/library/list?uri=…            → LibListDetail (playlist / album / liked / artist + tracks)
//   GET  /media/library/search?q=…&source=…   → LibSearch
//   POST /media/play {uri?, context_uri?, shuffle?}  (no uri = plain resume, as today)

type Row = [title: string, artist: string, album: string, duration_s: number, explicit?: boolean];
const ROWS: Row[] = [
  ...TRACKS.map((t): Row => [t.title, t.artist, t.album, t.duration_s]),
  ['Intro', 'M83', "Hurry Up, We're Dreaming", 322], ['Wait', 'M83', "Hurry Up, We're Dreaming", 343], ['Reunion', 'M83', "Hurry Up, We're Dreaming", 395], ['Steve McQueen', 'M83', "Hurry Up, We're Dreaming", 229], ['Outro', 'M83', "Hurry Up, We're Dreaming", 247],
  ['Nikes', 'Frank Ocean', 'Blonde', 314, true], ['Ivy', 'Frank Ocean', 'Blonde', 249, true], ['Pink + White', 'Frank Ocean', 'Blonde', 184], ['Self Control', 'Frank Ocean', 'Blonde', 249], ['White Ferrari', 'Frank Ocean', 'Blonde', 248, true], ['Godspeed', 'Frank Ocean', 'Blonde', 177],
  ['Angel', 'Massive Attack', 'Mezzanine', 379], ['Risingson', 'Massive Attack', 'Mezzanine', 298], ['Inertia Creeps', 'Massive Attack', 'Mezzanine', 356], ['Dissolved Girl', 'Massive Attack', 'Mezzanine', 366],
  ['Near Dark', 'Burial', 'Untrue', 236], ['Ghost Hardware', 'Burial', 'Untrue', 293], ['Untrue', 'Burial', 'Untrue', 365], ['Shell of Light', 'Burial', 'Untrue', 280],
  ['You Were Right', 'RÜFÜS DU SOL', 'Bloom', 238], ['Like an Animal', 'RÜFÜS DU SOL', 'Bloom', 291], ['Brighter', 'RÜFÜS DU SOL', 'Bloom', 262],
  ['Kids', 'MGMT', 'Oracular Spectacular', 302], ['Time to Pretend', 'MGMT', 'Oracular Spectacular', 261], ['Electric Feel', 'MGMT', 'Oracular Spectacular', 229],
  ['Intro', 'The xx', 'xx', 128], ['Crystalised', 'The xx', 'xx', 202], ['Islands', 'The xx', 'xx', 161],
  ['Strobe', 'deadmau5', 'For Lack of a Better Name', 637], ['Sunset Lover', 'Petit Biscuit', 'Presence', 237],
  ['Redbone', 'Childish Gambino', 'Awaken, My Love!', 327], ['Thinkin Bout You', 'Frank Ocean', 'channel ORANGE', 201], ['Pyramids', 'Frank Ocean', 'channel ORANGE', 593, true],
  ['Glory Box', 'Portishead', 'Dummy', 305], ['Roads', 'Portishead', 'Dummy', 305], ['Sour Times', 'Portishead', 'Dummy', 251],
  ['Cirrus', 'Bonobo', 'The North Borders', 352], ['Kong', 'Bonobo', 'Black Sands', 236], ['Kiara', 'Bonobo', 'Black Sands', 229],
  ['Sun Models', 'ODESZA', 'In Return', 218], ['Say My Name', 'ODESZA', 'In Return', 263],
  ['Night', 'Zomby', 'Where Were U in 92?', 245], ['An Ending (Ascent)', 'Brian Eno', 'Apollo', 266], ['Avril 14th', 'Aphex Twin', 'Drukqs', 125],
  ['Snowman', 'WYS', 'Snowman', 154], ['Coffee', 'beabadoobee', 'Patched Up', 210], ['Affection', 'Jinsang', 'Life', 132], ['Sunday Morning', 'Philanthrope', 'Sunday', 141], ['Daydream', 'Tomppabeats', 'Harbor', 128],
];
const albumArt = (album: string, artist: string) => {
  const i = TRACKS.findIndex((t) => t.album === album);
  return i >= 0 ? artFor(i) : cover(album + artist);
};
const CAT: LibTrack[] = ROWS.map(([title, artist, album, duration_s, explicit]) => ({ uri: `spotify:track:${slug(`${artist}-${title}`)}`, title, artist, album, duration_s, explicit: !!explicit, artwork_url: albumArt(album, artist) }));
const tr = (title: string, artist?: string) => CAT.find((t) => t.title === title && (!artist || t.artist === artist))!;
const trs = (rows: [string, string?][]) => rows.map(([t, a]) => tr(t, a)).filter(Boolean);

type ListDef = LibList & { items: () => LibTrack[] };
const pl = (id: string, name: string, owner: string, description: string, items: () => LibTrack[], made_for_you = false): ListDef => ({ uri: `spotify:playlist:${id}`, kind: 'playlist', name, owner, description, count: 0, artwork_url: cover(name + id), made_for_you, items });
const PLAYLISTS: ListDef[] = [
  pl('late-night-drive', 'Late Night Drive', 'Tobin', 'Neon, rain and empty motorways.', () => [...TRACKS.map((t) => tr(t.title, t.artist)), ...trs([['Wait'], ['Ghost Hardware'], ['Angel'], ['Intro', 'The xx'], ['Night']])]),
  pl('discover-weekly', 'Discover Weekly', 'Spotify', 'Your weekly mixtape of fresh music. Enjoy new discoveries and deep cuts chosen just for you.', () => trs([['Cirrus'], ['Kiara'], ['Sour Times'], ['Say My Name'], ['Crystalised'], ['Risingson'], ['Brighter'], ['Pyramids']]), true),
  pl('daily-mix-1', 'Daily Mix 1', 'Spotify', 'Frank Ocean, Burial, Massive Attack and more', () => trs([['Nights'], ['Near Dark'], ['Angel'], ['Self Control'], ['Untrue'], ['Dissolved Girl'], ['Godspeed']]), true),
  pl('release-radar', 'Release Radar', 'Spotify', 'Catch all the latest music from artists you follow.', () => trs([['Say My Name'], ['Like an Animal'], ['Islands'], ['Electric Feel'], ['Kong']]), true),
  pl('deep-focus', 'Deep Focus', 'Spotify', 'Keep calm and focus with ambient and post-rock music.', () => MOODS[0].items.map((x) => tr(x.title, x.artist))),
  pl('run-it-up', 'Run It Up', 'Tobin', 'Tempo up, phone down.', () => MOODS[1].items.map((x) => tr(x.title, x.artist))),
  pl('slow-morning', 'Slow Morning', 'Tobin', 'Coffee first.', () => MOODS[2].items.map((x) => tr(x.title, x.artist))),
  pl('lofi-beats', 'Lo-fi Beats', 'Spotify', 'Beats to relax, study and work to.', () => LOFI.items.map((x) => tr(x.title, x.artist))),
];
const al = (name: string, artist: string, year: number): ListDef => ({ uri: `spotify:album:${slug(name)}`, kind: 'album', name, owner: artist, count: 0, year, artwork_url: albumArt(name, artist), items: () => CAT.filter((t) => t.album === name && t.artist === artist) });
const ALBUMS: ListDef[] = [al("Hurry Up, We're Dreaming", 'M83', 2011), al('Blonde', 'Frank Ocean', 2016), al('Mezzanine', 'Massive Attack', 1998), al('Untrue', 'Burial', 2007), al('Bloom', 'RÜFÜS DU SOL', 2016), al('Dummy', 'Portishead', 1994)];
const LIKED_EXTRA: [string, string?][] = [['Pink + White'], ['Glory Box'], ['Cirrus'], ['Kids'], ['White Ferrari'], ['Angel'], ['Sunset Lover'], ['Redbone'], ['Crystalised'], ['Strobe']];
/** The rest of the 1,2xx liked songs live in pages the mock doesn't serve. */
const LIKED_OFFSCREEN = 1272;
const liked = (): ListDef => {
  const items = [...[...NP.liked].reverse().map((t) => CAT.find((c) => c.title === t)), ...trs(LIKED_EXTRA)].filter((t, i, a): t is LibTrack => !!t && a.findIndex((y) => y?.uri === t.uri) === i);
  return { uri: 'spotify:collection:tracks', kind: 'liked', name: 'Liked Songs', owner: 'Tobin', count: LIKED_OFFSCREEN + items.length, artwork_url: null, items: () => items };
};
const ARTISTS = [...new Set(CAT.map((t) => t.artist))].map((name) => ({ uri: `spotify:artist:${slug(name)}`, name, artwork_url: cover(name + '*'), followers: 40_000 + ([...name].reduce((h, c) => (h * 33 + c.charCodeAt(0)) % 9_000_000, 7)) }));
const artistList = (a: (typeof ARTISTS)[number]): ListDef => ({ uri: a.uri, kind: 'artist', name: a.name, owner: `${a.followers.toLocaleString('en-US')} followers`, description: null, count: 0, artwork_url: a.artwork_url, items: () => CAT.filter((t) => t.artist === a.name) });

const head = ({ items, ...l }: ListDef): LibList => ({ ...l, count: l.kind === 'liked' ? l.count : items().length });
function lookup(uri: string): ListDef | null {
  if (uri === 'spotify:collection:tracks') return liked();
  const a = ARTISTS.find((x) => x.uri === uri);
  return PLAYLISTS.find((x) => x.uri === uri) ?? ALBUMS.find((x) => x.uri === uri) ?? (a ? artistList(a) : null);
}

function library(): Library {
  return { source: 'spotify', account: { name: 'Tobin', product: 'premium' }, liked: head(liked()), playlists: PLAYLISTS.map(head), albums: ALBUMS.map(head) };
}
function detail(uri: string): LibListDetail {
  const l = lookup(uri);
  if (!l) fail(404, 'That playlist is no longer in your library');
  const items = l!.items();
  return { ...head(l!), items, duration_s: items.reduce((s, t) => s + (t.duration_s ?? 0), 0) };
}
function search(raw: string): LibSearch {
  const q = raw.trim().toLowerCase();
  if (!q) fail(400, 'q is required');
  const has = (...s: (string | null | undefined)[]) => s.some((x) => x?.toLowerCase().includes(q));
  const tracks = CAT.filter((t) => has(t.title, t.artist, t.album)).slice(0, 8);
  const playlists = PLAYLISTS.filter((p) => has(p.name, p.description)).map(head);
  const albums = ALBUMS.filter((a) => has(a.name, a.owner)).map(head);
  const artists = ARTISTS.filter((a) => has(a.name));
  const top = artists.find((a) => a.name.toLowerCase() === q) ? null : (tracks.find((t) => t.title.toLowerCase().startsWith(q)) ?? playlists[0] ?? null);
  return { q: raw, top, tracks, playlists, albums, artists };
}

/** A library song that isn't one of the sim's five tracks plays as an override on top of the sim. */
let OV: (LibTrack & { track: number; context: string | null }) | null = null;
const ovPos = () => (S.playing ? S.posBase + (Date.now() - S.posTs) / 1000 : S.posBase);
function override() {
  if (OV && OV.track !== S.track) OV = null;
  if (OV && ovPos() >= (OV.duration_s ?? 0)) {
    // finished — carry on with the playlist (no publish here: we're inside a topic read)
    OV = null;
    S.track = upcoming()[0];
    S.posBase = 0;
    S.posTs = Date.now();
  }
  return OV;
}

function playUri(b: Body) {
  const uri = b.uri ? String(b.uri) : '';
  const ctxUri = b.context_uri ? String(b.context_uri) : '';
  if (!uri && !ctxUri) {
    mediaCmd('play');
    publish('media');
    return { ok: true };
  }
  const ctx = ctxUri ? lookup(ctxUri) : uri.startsWith('spotify:track:') ? null : lookup(uri);
  if ((ctxUri || !uri.startsWith('spotify:track:')) && !ctx) fail(404, 'That playlist is no longer in your library');
  const pool = ctx?.items() ?? [];
  let t = uri.startsWith('spotify:track:') ? (CAT.find((x) => x.uri === uri) ?? null) : null;
  if (!t) t = b.shuffle ? pool[Math.floor(Math.random() * pool.length)] : pool[0];
  if (!t) fail(404, uri.startsWith('spotify:track:') ? 'Spotify couldn’t find that song' : 'Nothing to play in that playlist');
  if (b.shuffle !== undefined) NP.shuffle = !!b.shuffle;
  const i = TRACKS.findIndex((x) => x.title === t!.title && x.artist === t!.artist);
  if (i >= 0) {
    OV = null;
    jump(i);
  } else {
    OV = { ...t!, track: S.track, context: ctx?.name ?? null };
    S.posBase = 0;
    S.posTs = Date.now();
    S.playing = true;
    publish('media');
  }
  return { ok: true, playing: { title: t!.title, artist: t!.artist, uri: t!.uri }, context: ctx?.name ?? null };
}

const libRoutes: MockRoute[] = [
  ['GET', /^\/media\/library$/, async () => (await sleep(320), library())],
  ['GET', /^\/media\/library\/list$/, async (_b, _m, u) => (await sleep(240), detail(String(u.get('uri') ?? '')))],
  ['GET', /^\/media\/library\/search$/, async (_b, _m, u) => (await sleep(280), search(String(u.get('q') ?? '')))],
  ['POST', /^\/media\/play$/, (b) => playUri(b)],
];

export const npRoutes: MockRoute[] = [
  ...libRoutes,
  ['GET', /^\/media\/queue$/, async () => (await sleep(220), queue())],
  [
    'POST',
    /^\/media\/queue\/play$/,
    (b) => {
      const list = sync();
      const k = b.id != null ? find(b.id) : Number(b.index);
      if (!(k >= 0 && k < list.length)) fail(404, 'That song is no longer in Up Next');
      const it = list[k];
      const i = simIndex(it);
      if (i < 0) {
        // queued extras aren't in the sim — move it to the top of Up Next instead
        list.splice(k, 1);
        list.unshift(it);
        return { ok: true, queue: queue() };
      }
      // everything before it is skipped (Apple Music behaviour) — skipped playlist songs loop to the end
      const skipped = list.splice(0, k + 1).filter((x) => simIndex(x) >= 0 && x.id !== it.id);
      list.push(...skipped);
      jump(i);
      return { ok: true, queue: queue() };
    },
  ],
  ['POST', /^\/media\/queue\/remove$/, (b) => (sync().splice(find(b.id), 1), { ok: true, queue: queue() })],
  [
    'POST',
    /^\/media\/queue\/move$/,
    (b) => {
      const list = sync();
      const [it] = list.splice(find(b.id), 1);
      const to = Math.max(0, Math.min(list.length, Number(b.to) || 0));
      list.splice(to, 0, it);
      return { ok: true, queue: queue() };
    },
  ],
  ['POST', /^\/media\/queue\/clear$/, () => ((NP.list = sync().filter((x) => !x.added)), { ok: true, queue: queue() })],
  ['POST', /^\/media\/queue$/, (b) => addToQueue(b)],
  ['GET', /^\/media\/recent$/, async () => (await sleep(160), recent())],
  ['POST', /^\/media\/sleep$/, (b) => setSleep(b.minutes)],
  ['POST', /^\/audio\/session\/output$/, (b) => setOutput(b)],
  ['GET', /^\/audio\/device-prefs$/, () => NP.prefs],
  [
    'PUT',
    /^\/audio\/device-prefs$/,
    (b) => {
      if (typeof b.remember === 'boolean') NP.prefs.remember = b.remember;
      if (b.id && typeof b.eq === 'string') NP.prefs.devices[String(b.id)] = { volume: NP.prefs.devices[String(b.id)]?.volume ?? 0.5, eq: b.eq };
      return NP.prefs;
    },
  ],
  [
    'GET',
    /^\/media\/lyrics$/,
    async () => {
      await sleep(260);
      return (!override() && LYRICS[S.track]) || fail(404, 'No lyrics for this song');
    },
  ],
  [
    'POST',
    /^\/media\/shuffle$/,
    (b) => {
      NP.shuffle = b.on === undefined ? !NP.shuffle : !!b.on;
      // re-deal the playlist part of Up Next in the new order; keep what you queued on top
      const added = sync().filter((x) => x.added);
      NP.list = [...added, ...upcoming().map(simItem)];
      publish('media');
      return { ok: true, shuffle: NP.shuffle };
    },
  ],
  [
    'POST',
    /^\/media\/repeat$/,
    (b) => {
      const mode = String(b.mode ?? '');
      if (!['off', 'all', 'one'].includes(mode)) fail(400, 'mode must be off, all or one');
      NP.repeat = mode as RepeatMode;
      publish('media');
      return { ok: true, repeat: NP.repeat };
    },
  ],
  [
    'POST',
    /^\/media\/like$/,
    (b) => {
      const t = override() ?? TRACKS[S.track];
      if (b.liked) NP.liked.add(t.title);
      else NP.liked.delete(t.title);
      publish('media');
      return { ok: true, liked: NP.liked.has(t.title) };
    },
  ],
  // "next" plays the first playlist song in Up Next (so reordering matters)
  [
    'POST',
    /^\/media\/next$/,
    () => {
      const list = sync();
      const k = list.findIndex((x) => simIndex(x) >= 0);
      if (k < 0) {
        jump(upcoming()[0]);
        return { ok: true };
      }
      const [it] = list.splice(k, 1);
      jump(simIndex(it));
      return { ok: true };
    },
  ],
  ['GET', /^\/audio\/auto-switch$/, () => NP.auto],
  [
    'PUT',
    /^\/audio\/auto-switch$/,
    (b) => {
      if (Array.isArray(b.rules)) {
        const inc = b.rules as SwitchRule[];
        // the agent's learned per-device rules: only `enabled` changes (unlisted = off, like Rust)
        const learned = NP.auto.rules.filter((r) => !r.device_id).map((r) => ({ ...r, enabled: !!inc.find((x) => x.id === r.id)?.enabled }));
        // custom rules (extension): the list replaces them, so this adds and deletes
        const custom = inc
          .filter((x) => !!x.device_id)
          .map((x): SwitchRule => {
            const trigger = x.trigger ?? 'connect';
            if (!['connect', 'call', 'app'].includes(trigger)) fail(400, 'trigger must be connect, call or app');
            if (trigger === 'app' && !x.app) fail(400, 'Pick the app for this rule');
            return { id: String(x.id), name: String(x.name), enabled: !!x.enabled, trigger, device_id: String(x.device_id), app: trigger === 'app' ? String(x.app) : null };
          });
        NP.auto.rules = [...learned, ...custom.filter((r, i, a) => a.findIndex((y) => y.id === r.id) === i)];
      }
      if (typeof b.ask === 'boolean') NP.auto.ask = b.ask;
      return NP.auto;
    },
  ],
];

function playSearch(a: Body) {
  const q = String(a.query ?? '').trim();
  if (!q) fail(400, 'query is required');
  const hit = TRACKS.findIndex((t) => q.toLowerCase().includes(t.title.toLowerCase()));
  if (hit >= 0) {
    jump(hit);
    return { ok: true, playing: TRACKS[hit].title };
  }
  const mood = pickMood(q);
  addToQueue({ items: mood.items, position: 'next' });
  return { ok: true, queued: mood.name, app: a.app ?? 'Spotify' };
}

export const npActions: MockAction[] = [
  { id: 'media.queue_add', title: 'Add to Up Next', args: { items: 'array', position: 'string?' }, dangerous: false, run: (a) => addToQueue(a) },
  {
    id: 'media.shuffle',
    title: 'Shuffle',
    args: { on: 'bool?' },
    dangerous: false,
    run: (a) => ((NP.shuffle = a.on === undefined ? !NP.shuffle : !!a.on), (NP.list = [...sync().filter((x) => x.added), ...upcoming().map(simItem)]), publish('media'), { shuffle: NP.shuffle }),
  },
  { id: 'media.sleep_timer', title: 'Sleep timer', args: { minutes: 'int?' }, dangerous: false, run: (a) => setSleep(a.minutes) },
  { id: 'media.play_search', title: 'Play music', args: { query: 'string', app: 'string?' }, dangerous: false, run: (a) => playSearch(a) },
  { id: 'media.play_uri', title: 'Play from library', args: { uri: 'string?', context_uri: 'string?', shuffle: 'bool?' }, dangerous: false, run: (a) => playUri(a) },
  {
    id: 'audio.auto_switch',
    title: 'Auto-switch output',
    args: { id: 'string', enabled: 'bool' },
    dangerous: false,
    run: (a) => {
      const r = NP.auto.rules.find((x) => x.id === a.id);
      if (!r) fail(404, 'No such auto-switch rule');
      r!.enabled = a.enabled !== false;
      return NP.auto;
    },
  },
  { id: 'audio.route_app', title: 'Route app audio', args: { id: 'string', device_id: 'string?' }, dangerous: false, run: (a) => setOutput(a) },
];

// ------------------------------------------------------------------------------------------ assistant

/** A proposal as the model would return it (the server adds proposal_id / status / source). */
export interface AssistProposal {
  action: string;
  title: string;
  args: Record<string, unknown>;
  reason: string;
  dangerous: boolean;
}

/** What the page sends as `context.data` for topic `media.assist` (all optional). */
interface AssistData {
  sessions?: Session[];
  master?: { volume: number; muted: boolean } | null;
  output?: string | null;
  devices?: { id: string; name: string; default: boolean }[];
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const list = (xs: QueueItem[]) => xs.map((x) => `- *${x.title}* — ${x.artist}`).join('\n');
const bare = (xs: QueueItem[]) => xs.map(({ title, artist, album, duration_s }) => ({ title, artist, album, duration_s }));
const pickMood = (q: string) => MOODS.find((m) => m.re.test(q.toLowerCase()))!;
const LOFI = { name: 'Lo-fi Beats', items: [item('Snowman', 'WYS', 'Snowman', 154), item('Coffee', 'beabadoobee', 'Patched Up', 210), item('Affection', 'Jinsang', 'Life', 132), item('Sunday Morning', 'Philanthrope', 'Sunday', 141), item('Daydream', 'Tomppabeats', 'Harbor', 128)] };

/**
 * Answer for `/ai/ask` topic `media.assist`: Markdown text plus the proposals the model would
 * attach. Returns null for questions it doesn't special-case (falls back to "about this song").
 */
export function assist(b: Body, fallback: Session[] = []): { text: string; actions: AssistProposal[] } | null {
  const q = String(b.question ?? '').toLowerCase();
  const t = TRACKS[S.track];
  const d = ((b.data ?? {}) as AssistData) || {};
  const sessions = d.sessions?.length ? d.sessions : fallback;
  const by = (s: Session) => q.includes(s.name.toLowerCase().split(' ')[0]) || q.includes(s.id);

  // "Play lo-fi on Spotify" / "play Teardrop"
  const play = q.match(/^\s*(?:play|put on|start)\s+(.+?)(?:\s+on\s+(spotify|youtube|apple music|tidal))?\s*[.!]?$/);
  if (play && !/like this|similar|more like/.test(q)) {
    const query = play[1].replace(/^some\s+/, '');
    const app = play[2] ? play[2].replace(/\b\w/g, (c) => c.toUpperCase()) : 'Spotify';
    const hit = TRACKS.find((x) => query.includes(x.title.toLowerCase()));
    if (hit) return { text: `Playing **${hit.title}** by ${hit.artist} in ${app}.`, actions: [{ action: 'media.play_search', title: `Play “${hit.title}”`, args: { query: hit.title, app }, reason: `In ${app} on your PC.`, dangerous: false }] };
    const mood = /lo-?fi|chill|beats/.test(query) ? LOFI : pickMood(query);
    return {
      text: `Found **${mood.name}** in ${app} — it'll start right after this song so nothing cuts off:\n\n${list(mood.items)}`,
      actions: [{ action: 'media.play_search', title: `Play “${mood.name}” on ${app}`, args: { query, app }, reason: `${mood.items.length} songs, starting after “${t.title}”.`, dangerous: false }],
    };
  }

  if (/like this|similar|more like|sounds like/.test(q)) {
    const items = SIMILAR[t.title] ?? AUTOPLAY.slice(0, 3);
    return {
      text: `Three picks with the same feel as **${t.title}** — I'll slot them in right after this song:\n\n${list(items)}`,
      actions: [{ action: 'media.queue_add', title: `Queue ${items.length} similar songs`, args: { items: bare(items), position: 'next' }, reason: `Play right after “${t.title}”.`, dangerous: false }],
    };
  }

  if (/playlist|mix for|songs for/.test(q)) {
    const mood = pickMood(q);
    return {
      text: `Here's **${mood.name}** — five songs that flow into each other:\n\n${list(mood.items)}\n\nI'll add them to the end of Up Next so nothing interrupts what's playing.`,
      actions: [{ action: 'media.queue_add', title: `Queue “${mood.name}”`, args: { items: bare(mood.items), position: 'last' }, reason: `${mood.items.length} songs after your queue.`, dangerous: false }],
    };
  }

  if (/sleep|timer|fall asleep|stop (the )?music in|stop playing in/.test(q)) {
    const n = Number(q.match(/(\d+)\s*(?:min|m\b)/)?.[1] ?? q.match(/(\d+)\s*(?:hour|h\b)/)?.[1] ?? 0) * (/hour|\dh\b/.test(q) ? 60 : 1) || (/end of (the )?(song|track)/.test(q) ? Math.ceil((t.duration_s - ((Date.now() - S.posTs) / 1000 + S.posBase)) / 60) : 30);
    return {
      text: `I'll fade out and pause playback in **${n} minutes** (around ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(Date.now() + n * MIN)}). You'll see the countdown under the player — tap it to cancel.`,
      actions: [{ action: 'media.sleep_timer', title: `Sleep timer · ${n} min`, args: { minutes: n }, reason: 'Pauses whatever is playing, then stops.', dangerous: false }],
    };
  }

  if (/no sound|can'?t hear|cannot hear|silent|fix (the |my )?(sound|audio)|not hearing|no audio/.test(q)) {
    const acts: AssistProposal[] = [];
    const notes: string[] = [];
    const music = sessions.find((s) => /spotify|music/i.test(`${s.name} ${s.app}`));
    if (d.master?.muted) {
      acts.push({ action: 'audio.mute', title: 'Unmute the PC', args: {}, reason: 'Master volume is muted.', dangerous: false });
      notes.push('Your **PC is muted** — that silences everything.');
    } else if (d.master && d.master.volume < 0.08) {
      acts.push({ action: 'audio.set_volume', title: 'Master volume → 40%', args: { value: 0.4 }, reason: `It's at ${pct(d.master.volume)}.`, dangerous: false });
      notes.push(`Master volume is only **${pct(d.master.volume)}**.`);
    }
    if (music && (music.muted || music.volume < 0.08)) {
      acts.push({ action: 'audio.set_app_volume', title: `Unmute ${music.name}`, args: { id: music.id, volume: Math.max(music.volume, 0.7), muted: false }, reason: music.muted ? 'Muted in the mixer.' : `Mixer level ${pct(music.volume)}.`, dangerous: false });
      notes.push(`**${music.name}** is ${music.muted ? 'muted in the mixer' : `at ${pct(music.volume)} in the mixer`}.`);
    }
    const out = d.devices?.find((x) => x.default);
    const spk = d.devices?.find((x) => /speaker/i.test(x.name) && !x.default);
    if (out && /hdmi|monitor|display|ultragear/i.test(out.name) && spk) {
      acts.push({ action: 'audio.set_device', title: `Switch to ${spk.name.replace(/\s*\(.*\)$/, '')}`, args: { id: spk.id }, reason: `Sound is going to ${out.name.replace(/\s*\(.*\)$/, '')}, which may have its speakers off.`, dangerous: false });
      notes.push(`Sound is going to **${out.name.replace(/\s*\(.*\)$/, '')}** — monitor speakers are often turned off.`);
    }
    if (!acts.length && spk) {
      acts.push({ action: 'audio.set_device', title: `Try ${spk.name.replace(/\s*\(.*\)$/, '')}`, args: { id: spk.id }, reason: `Switches away from ${out?.name.replace(/\s*\(.*\)$/, '') ?? 'the current output'}.`, dangerous: false });
    }
    return {
      text: notes.length
        ? `Found ${notes.length === 1 ? 'the problem' : `${notes.length} things`}:\n\n${notes.map((n) => `- ${n}`).join('\n')}\n\nTap to fix — each change can be undone from the mixer.`
        : `Everything looks right on the PC side: master at **${pct(d.master?.volume ?? 0.4)}**, ${music ? `${music.name} at ${pct(music.volume)}` : 'apps unmuted'}, playing through **${d.output ?? 'the default output'}**. If you still hear nothing, the speakers themselves may be off — or try another output.`,
      actions: acts,
    };
  }

  if (/auto.?switch|switch (to|over).*(airpods|headphones)|(airpods|headphones).*(connect|switch)/.test(q)) {
    const rule = NP.auto.rules.find((r) => (/headphone|sony|wh/.test(q) ? r.id === 'bt-wh1000' : r.id === 'out-airpods'))!;
    return {
      text: rule.enabled
        ? `Auto-switch to **${rule.name}** is already on — sound moves to them as soon as they connect, and back to your speakers when they disconnect.`
        : `Turning on auto-switch for **${rule.name}**: when they connect, the PC's output moves to them; when they disconnect it returns to your speakers.`,
      actions: rule.enabled ? [] : [{ action: 'audio.auto_switch', title: `Auto-switch to ${rule.name}`, args: { id: rule.id, enabled: true }, reason: 'Only when they connect; you can turn it off in Output.', dangerous: false }],
    };
  }

  if (/pause|stop/.test(q) && /call|meeting|zoom|teams|discord/.test(q)) {
    return {
      text: `I can set that up as an automation: when a call window opens (Zoom, Teams, Discord or Meet), **pause Spotify**. Resume it yourself when you hang up — or ask me to add "resume when the call ends".`,
      actions: [
        {
          action: 'automations.create',
          title: 'Pause music during calls',
          args: { name: 'Pause music during calls', trigger: { kind: 'topic', topic: 'windows', condition: { path: '', op: 'contains', value: 'call', for_s: 0 } }, actions: [{ action: 'media.pause' }] },
          reason: 'Created turned off — review it in Automations first.',
          dangerous: false,
        },
      ],
    };
  }

  // "Discord to 40% and Spotify to AirPods": one proposal per clause, resolved against the mixer
  {
    const DEV: [RegExp, RegExp][] = [
      [/airpods/, /airpods/i],
      [/speakers?/, /speaker/i],
      [/monitor|display|tv|hdmi|ultragear/, /hdmi|monitor|display|ultragear|lg/i],
    ];
    const acts: AssistProposal[] = [];
    for (const c of q.split(/\s*(?:,|;|\band\b|\bthen\b)\s*/)) {
      const s = sessions.find((x) => c.includes(x.name.toLowerCase().split(' ')[0]));
      if (!s) continue;
      const v = c.match(/(\d{1,3})\s*%/);
      if (v) {
        const vol = Math.min(100, Number(v[1])) / 100;
        acts.push({ action: 'audio.set_app_volume', title: `${s.name} → ${pct(vol)}`, args: { id: s.id, volume: vol, muted: false }, reason: s.muted ? 'Unmutes it too.' : `Now at ${pct(s.volume)}.`, dangerous: false });
        continue;
      }
      const hit = DEV.find(([re]) => re.test(c));
      const dv = hit && d.devices?.find((x) => hit[1].test(x.name));
      if (dv) acts.push({ action: 'audio.route_app', title: `${s.name} → ${dv.name.replace(/\s*\(.*\)$/, '')}`, args: { id: s.id, device_id: dv.id }, reason: 'Only this app moves; everything else stays put.', dangerous: false });
    }
    if (acts.length) return { text: `Here's what I'll change — ${acts.length === 1 ? 'one tap' : 'tap each'} to apply:`, actions: acts };
  }

  if (/except|everything but|all but|turn down|quieter|lower/.test(q)) {
    const keep = sessions.find(by) ?? sessions.find((s) => /discord/i.test(s.name)) ?? sessions[0];
    if (!keep) return null;
    const down = sessions.filter((s) => s.id !== keep.id && !s.muted && s.volume > 0.2);
    const actions: AssistProposal[] = [
      ...(keep.muted || keep.volume < 1 ? [{ action: 'audio.set_app_volume', title: `${keep.name} → 100%`, args: { id: keep.id, volume: 1, muted: false }, reason: keep.muted ? 'Unmutes it too.' : 'So it stays clearly audible.', dangerous: false }] : []),
      ...down.map((s) => ({ action: 'audio.set_app_volume', title: `${s.name} → 20%`, args: { id: s.id, volume: 0.2 }, reason: `Now at ${pct(s.volume)}.`, dangerous: false })),
    ];
    return {
      text: `Keeping **${keep.name}** up and turning the rest down to 20%:\n\n${down.map((s) => `- ${s.name}: ${pct(s.volume)} → 20%`).join('\n') || '- Everything else is already quiet.'}`,
      actions,
    };
  }

  const mute = sessions.find(by);
  if (mute && /\bmute\b|silence/.test(q)) {
    return {
      text: `Muting **${mute.name}** — its level stays at ${pct(mute.volume)} so unmuting brings it straight back.`,
      actions: [{ action: 'audio.set_app_volume', title: `Mute ${mute.name}`, args: { id: mute.id, muted: true }, reason: 'Only this app; master volume is unchanged.', dangerous: false }],
    };
  }
  return null;
}

// ------------------------------------------------------------------------------------------ lyrics AI

/** Spanish renderings of the placeholder lyrics, keyed by line. */
const ES: Record<string, string> = {
  'Neon on the overpass': 'Neón sobre el paso elevado',
  'Headlights folding into rain': 'Faros que se pliegan en la lluvia',
  'We drive until the signals fade': 'Conducimos hasta que se apagan las señales',
  'And every window knows our name': 'Y cada ventana sabe nuestro nombre',
  'Waiting for the city to wake': 'Esperando a que despierte la ciudad',
  'Counting towers in the haze': 'Contando torres en la bruma',
  'Your hand out in the open air': 'Tu mano fuera, al aire libre',
  'The skyline humming like a wave': 'El horizonte zumbando como una ola',
  'Run, the night is ours to keep': 'Corre, la noche es nuestra',
  'Run, before the morning breaks': 'Corre, antes de que amanezca',
  'All the lights are burning low': 'Todas las luces arden bajas',
  "And I'm still wide awake": 'Y sigo bien despierto',
  'Porch light flickers on at nine': 'La luz del porche se enciende a las nueve',
  'Your jacket on the passenger side': 'Tu chaqueta en el asiento del copiloto',
  "We said we'd only stay an hour": 'Dijimos que solo una hora',
  'Then lost the hour, lost the night': 'Y perdimos la hora, perdimos la noche',
  'Every summer ends the same': 'Cada verano termina igual',
  'Somebody leaves, somebody stays': 'Alguien se va, alguien se queda',
  'I kept the tapes, I kept the keys': 'Guardé las cintas, guardé las llaves',
  'I never learned to let it fade': 'Nunca aprendí a dejarlo ir',
  'Different city, different rain': 'Otra ciudad, otra lluvia',
  'Same old number on the screen': 'El mismo número en la pantalla',
  'I let it ring a little longer': 'Lo dejo sonar un poco más',
  'Just to hear what silence means': 'Solo para oír lo que significa el silencio',
  'I still leave it on for you': 'Todavía la dejo encendida por ti',
  'Soft as a lantern in the hall': 'Suave como un farol en el pasillo',
  'Slow as the tide against the wall': 'Lenta como la marea contra el muro',
  'Hold me like water holds the light': 'Abrázame como el agua guarda la luz',
  'Breathe, and the room turns into night': 'Respira, y la habitación se vuelve noche',
  'Heartbeat under winter glass': 'Latido bajo un cristal de invierno',
  'Every shadow letting go': 'Cada sombra soltándose',
  'Fragile, the thread between us': 'Frágil, el hilo entre nosotros',
  'Fragile, and nobody knows': 'Frágil, y nadie lo sabe',
};

const MEANING: Record<string, string> = {
  'Midnight City': `It's a song about **being young and restless in a city at night** — driving with no destination, the lights and the motion standing in for freedom.

- *"Every window knows our name"* — the city feels like it's watching, and on your side.
- The chorus (*"Run, the night is ours to keep"*) is a race against morning: the feeling only lasts while it's dark.
- The music says the same thing: a hook that sounds like a siren, then a sax solo that bursts out like the sun coming up.`,
  Nights: `A song about **a relationship you can't quite let go of**, told in two halves.

- The first half is the summer it happened — *"we said we'd only stay an hour"*, losing track of time.
- The beat switch in the middle is the "after": a different city, the same number on the screen.
- The porch light left on is the central image — still waiting, years later, without admitting it.`,
  Teardrop: `It's about **how fragile closeness is** — love described as something you have to hold very gently.

- *"Hold me like water holds the light"* — tender, but water can't actually keep light; it passes through.
- The heartbeat imagery (it's literally the kick drum) makes it feel intimate and physical.
- *"Fragile, and nobody knows"* — the bond is real but private, and could break quietly.`,
};

const DEFAULT_MEANING = (title: string, artist: string) =>
  `There aren't lyrics for **${title}** available here, but here's the gist: ${artist}'s music is mostly about **mood and atmosphere** rather than a literal story — the build, the textures and the repetition carry the feeling. Ask me about the album or what to play next.`;

/** Per-line notes for `media.lyrics.annotate` ("n|note", n = 1-based index into data.lines). */
const NOTES: Record<string, string> = {
  'Neon on the overpass': 'Sets the scene: the city at night, seen from a moving car.',
  'And every window knows our name': 'The city feels like it\'s watching — and on your side.',
  'Waiting for the city to wake': 'The flip side of the night: the morning is what ends it.',
  'Run, the night is ours to keep': 'The chorus is a race against morning; the feeling only lasts while it\'s dark.',
  "And I'm still wide awake": 'Restless rather than tired — youth as not wanting the night to end.',
  'Porch light flickers on at nine': 'The central image: a light left on for someone who isn\'t coming.',
  "We said we'd only stay an hour": 'Losing track of time — the summer the relationship happened.',
  'Somebody leaves, somebody stays': 'The whole story in four words: one moved on, one didn\'t.',
  'Different city, different rain': 'After the beat switch: years later, somewhere else, same feeling.',
  'I still leave it on for you': 'Brings back the porch light — still waiting, without admitting it.',
  'Hold me like water holds the light': 'Tender, but water can\'t keep light; it passes straight through.',
  'Heartbeat under winter glass': 'The heartbeat is literally the kick drum — intimacy you can hear.',
  'Fragile, and nobody knows': 'The bond is real but private, and could break quietly.',
};
const lineNote = (line: string, title: string) =>
  NOTES[line] ? `${NOTES[line]} In context, it's one of the lines that carries the mood of “${title}”.` : `“${line}” is mostly imagery — it builds the atmosphere of “${title}” more than it tells part of a story.`;

function lyricsAnswer(topic: string, b: Body): string {
  const t = TRACKS[S.track];
  const lines = (LYRICS[S.track]?.lines ?? []).filter((l) => l.text);
  if (topic === 'media.lyrics.translate') {
    if (!lines.length) return 'There are no lyrics to translate for this song.';
    return lines.map((l) => ES[l.text] ?? l.text).join('\n');
  }
  if (topic === 'media.lyrics.annotate') {
    const seen = new Set<string>();
    return lines
      .map((l, i) => (NOTES[l.text] && !seen.has(l.text) && seen.add(l.text) ? `${i + 1}|${NOTES[l.text]}` : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (topic === 'media.lyrics.line') {
    const d = (b.data ?? {}) as { line?: string };
    return lineNote(String(d.line ?? ''), t.title);
  }
  return MEANING[t.title] ?? DEFAULT_MEANING(t.title, t.artist);
}

// ------------------------------------------------------------------------------------------ /ai/ask (raw, with proposals)

const prop = (p: AssistProposal): Proposal => X.registerProposal({ proposal_id: '', ...p, status: 'proposed', source: 'ask', created_ms: Date.now() });

function stream(text: string, actions: Proposal[], init: RequestInit, topic: string, delay = 650): Response {
  return X.sse(async function* (sig) {
    yield ['meta', { request_id: 'np' + Date.now(), model: 'gemini-3-flash', feature: 'ask', topic }];
    await X.sleep(delay, sig);
    // keep newlines intact (translations are one line per lyric)
    const words = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < words.length; i += 3) {
      yield ['delta', { text: words.slice(i, i + 3).join('') }];
      await X.sleep(18 + Math.random() * 26, sig);
    }
    if (actions.length) yield ['actions', actions];
    yield ['done', { text, model: 'gemini-3-flash', latency_ms: 1500, warm: true, actions }];
  }, init.signal);
}

/** Matches POST /ai/ask except while we re-dispatch a non-media topic to the next handler. */
let bypass = false;
class AskRe extends RegExp {
  [Symbol.match](s: string): RegExpMatchArray | null {
    return bypass ? null : super[Symbol.match](s);
  }
}
function forward(init: RequestInit): Promise<Response> {
  bypass = true; // the mock's raw loop runs synchronously, so the flag only covers this call
  try {
    return transport().fetch('/api/v1/ai/ask', init);
  } finally {
    bypass = false;
  }
}

function askRoute(b: Body, init: RequestInit): Response | Promise<Response> {
  const topic = String(b.topic ?? '');
  if (topic.startsWith('media.lyrics')) return stream(lyricsAnswer(topic, b), [], init, topic, topic.endsWith('translate') ? 900 : 650);
  if (topic === 'media.assist') {
    const r = assist(b);
    if (r) return stream(r.text, r.actions.map(prop), init, topic);
  }
  return forward(init);
}

export const npRaw: MockRaw[] = [['POST', new AskRe('^/ai/ask$'), (b, init) => askRoute(b, init)]];
