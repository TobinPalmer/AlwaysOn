// Mock "library" features for the Now Playing page (wired into lib/mock/ext/media.ts):
// shuffle / repeat / like, the Up Next queue, synced lyrics, output auto-switch rules, and the
// Now Playing assistant's answers + proposals. None of these exist on the agent yet — see the
// backend-gap list in the page report. Track state itself lives in lib/mock/sim.ts (read-only here).
//
// Lyrics below are original placeholder lines written for the demo, not the real songs' lyrics.

import type { Body, MockAction, MockRoute } from '$lib/mock/ext';
import { fail, publish, sleep } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import type { AutoSwitch, Lyrics, Queue, QueueItem, RepeatMode, Session } from '../nowplaying/types';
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

const NP = {
  shuffle: false,
  repeat: 'off' as RepeatMode,
  liked: new Set(['Nights', 'Teardrop']),
  /** "Playing Next" — tracks the user (or the assistant) queued */
  added: [] as QueueItem[],
  auto: {
    rules: [
      { id: 'out-airpods', name: 'AirPods Pro', enabled: true },
      { id: 'bt-wh1000', name: 'WH-1000XM4', enabled: false },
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
  return { shuffle: NP.shuffle, repeat: NP.repeat, liked: !!t && NP.liked.has(t.title), has_lyrics: !!LYRICS[S.track] };
}

const order = () => (NP.shuffle ? SHUFFLED : TRACKS.map((_, i) => i));
/** Sim track indices that play after the current one. */
function upcoming(): number[] {
  const o = order();
  const at = o.indexOf(S.track);
  return Array.from({ length: o.length - 1 }, (_, k) => o[(at + 1 + k) % o.length]);
}
const simItem = (i: number): QueueItem => ({ ...TRACKS[i], artwork_url: artFor(i) });

function queue(): Queue {
  return {
    context: NP.shuffle ? 'Late Night Drive · Shuffled' : 'Late Night Drive',
    items: [...NP.added, ...upcoming().map(simItem)],
    autoplay: AUTOPLAY,
  };
}

function jump(i: number) {
  S.track = i;
  S.posBase = 0;
  S.posTs = Date.now();
  S.playing = true;
  publish('media');
}

function addToQueue(b: Body) {
  const raw = Array.isArray(b.items) ? (b.items as Body[]) : b.title ? [b] : [];
  if (!raw.length) fail(400, 'Nothing to add');
  const items = raw.map((x) => item(String(x.title), String(x.artist ?? ''), String(x.album ?? ''), Number(x.duration_s ?? 210)));
  NP.added.push(...items);
  return { ok: true, added: items.length, queue: queue() };
}

export const npRoutes: MockRoute[] = [
  ['GET', /^\/media\/queue$/, async () => (await sleep(220), queue())],
  [
    'POST',
    /^\/media\/queue\/play$/,
    (b) => {
      const k = Number(b.index);
      const q = queue();
      if (!(k >= 0 && k < q.items.length)) fail(404, 'That song is no longer in the queue');
      if (k < NP.added.length) {
        // queued extras aren't in the sim — move it to the top of Playing Next instead
        const [x] = NP.added.splice(k, 1);
        NP.added.unshift(x);
        return { ok: true, queue: queue() };
      }
      jump(upcoming()[k - NP.added.length]);
      return { ok: true, queue: queue() };
    },
  ],
  ['POST', /^\/media\/queue\/clear$/, () => ((NP.added = []), { ok: true, queue: queue() })],
  ['POST', /^\/media\/queue$/, (b) => addToQueue(b)],
  [
    'GET',
    /^\/media\/lyrics$/,
    async () => {
      await sleep(260);
      return LYRICS[S.track] ?? fail(404, 'No lyrics for this song');
    },
  ],
  ['POST', /^\/media\/shuffle$/, (b) => ((NP.shuffle = b.on === undefined ? !NP.shuffle : !!b.on), publish('media'), { ok: true, shuffle: NP.shuffle })],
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
      const t = TRACKS[S.track];
      if (b.liked) NP.liked.add(t.title);
      else NP.liked.delete(t.title);
      publish('media');
      return { ok: true, liked: NP.liked.has(t.title) };
    },
  ],
  // shuffle changes what "next" means
  [
    'POST',
    /^\/media\/next$/,
    () => {
      jump(upcoming()[0]);
      return { ok: true };
    },
  ],
  ['GET', /^\/audio\/auto-switch$/, () => NP.auto],
  [
    'PUT',
    /^\/audio\/auto-switch$/,
    (b) => {
      if (Array.isArray(b.rules)) NP.auto.rules = NP.auto.rules.map((r) => ({ ...r, enabled: !!(b.rules as AutoSwitch['rules']).find((x) => x.id === r.id)?.enabled }));
      if (typeof b.ask === 'boolean') NP.auto.ask = b.ask;
      return NP.auto;
    },
  ],
];

export const npActions: MockAction[] = [
  { id: 'media.queue_add', title: 'Add to Up Next', args: { items: 'array' }, dangerous: false, run: (a) => addToQueue(a) },
  { id: 'media.shuffle', title: 'Shuffle', args: { on: 'bool?' }, dangerous: false, run: (a) => ((NP.shuffle = a.on === undefined ? !NP.shuffle : !!a.on), publish('media'), { shuffle: NP.shuffle }) },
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

const pct = (v: number) => `${Math.round(v * 100)}%`;
const list = (xs: QueueItem[]) => xs.map((x) => `- *${x.title}* — ${x.artist}`).join('\n');

/**
 * Answer for `/ai/ask` topic `media.assist`: Markdown text plus the proposals the model would
 * attach. Returns null for questions it doesn't special-case (media.ts falls back to "about").
 * Exported so the shared /ai/ask mock can return `actions` once MockExt.ask supports them.
 */
export function assist(b: Body, sessions: Session[]): { text: string; actions: AssistProposal[] } | null {
  const q = String(b.question ?? '').toLowerCase();
  const t = TRACKS[S.track];
  const by = (s: Session) => q.includes(s.name.toLowerCase().split(' ')[0]) || q.includes(s.id);

  if (/like this|similar|more like|sounds like/.test(q)) {
    const items = SIMILAR[t.title] ?? AUTOPLAY.slice(0, 3);
    return {
      text: `Three picks with the same feel as **${t.title}** — I'll slot them in right after this song:\n\n${list(items)}`,
      actions: [{ action: 'media.queue_add', title: `Queue ${items.length} similar songs`, args: { items: items.map(({ title, artist, album, duration_s }) => ({ title, artist, album, duration_s })) }, reason: `Plays after “${t.title}”.`, dangerous: false }],
    };
  }

  if (/playlist|mix for|songs for/.test(q)) {
    const mood = MOODS.find((m) => m.re.test(q))!;
    return {
      text: `Here's **${mood.name}** — five songs that flow into each other:\n\n${list(mood.items)}\n\nI'll add them to Up Next so nothing interrupts what's playing.`,
      actions: [{ action: 'media.queue_add', title: `Queue “${mood.name}”`, args: { items: mood.items.map(({ title, artist, album, duration_s }) => ({ title, artist, album, duration_s })) }, reason: `${mood.items.length} songs after the current one.`, dangerous: false }],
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

  if (/except|everything but|all but|turn down|quieter|lower/.test(q)) {
    const keep = sessions.find(by) ?? sessions.find((s) => s.id === 'discord') ?? sessions[0];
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
