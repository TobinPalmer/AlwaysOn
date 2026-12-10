// Mock data for the Send to PC page (merged by lib/mock/ext/everyday.ts).
//
// Real endpoints mirrored here: POST /notify, /speak, /find-pc, /open-url, GET /tts/voices,
// /clipboard/history (+ copy / clear), POST /files/upload (fallback if the Files mock lacks it).
// Backend gaps implemented here (see the page's report): /notify/history, /notify/scheduled,
// /notify/schedule, PATCH /notify/scheduled/{id}, /notify/phrases, `actions` on POST /notify with replies on topic `notify.reply`,
// `flash` on /find-pc.
import { EXT, publish, sleep, fail, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY } from './util';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const uid = () => Math.random().toString(36).slice(2, 10);
const ME = 'Tobin';

// ============================================================================= history (server-side recents)

interface Entry {
  id: string;
  mode: string;
  title?: string;
  text: string;
  rate?: number;
  voice?: string;
  actions?: string[];
  reply?: { text: string; at_ms: number; by?: string } | null;
  device?: string;
  dest?: string;
  size?: number;
  at_ms: number;
}

const t0 = now();
let hist: Entry[] = [
  {
    id: 'h-dinner',
    mode: 'notify',
    title: 'Dinner’s ready',
    text: 'Pasta’s on the table — come down while it’s hot!',
    actions: ['On my way', 'Give me 5'],
    reply: { text: 'On my way', at_ms: t0 - 2 * MIN, by: ME },
    device: 'iPhone',
    at_ms: t0 - 3 * MIN,
  },
  { id: 'h-yt', mode: 'link', text: 'https://www.youtube.com/watch?v=jfKfPfyJRdk', device: 'iPhone', at_ms: t0 - 52 * MIN },
  { id: 'h-wifi', mode: 'clip', text: 'Guest Wi-Fi: Larkspur-5G · password tidepool-marigold-42', device: 'iPad', at_ms: t0 - 3 * HOUR },
  { id: 'h-time', mode: 'speak', text: 'Time to go! Shoes on, we’re leaving in five minutes.', rate: 3, voice: 'Microsoft Aria', device: 'iPhone', at_ms: t0 - 5 * HOUR },
  { id: 'h-photo', mode: 'drop', text: 'IMG_4821.HEIC', dest: 'desktop', size: 3_412_000, device: 'iPhone', at_ms: t0 - DAY - 2 * HOUR },
  {
    id: 'h-call',
    mode: 'notify',
    title: 'Can you call me?',
    text: 'When you’re free — it’s about the weekend.',
    actions: ['Calling now', 'In 10 min'],
    reply: { text: 'In 10 min', at_ms: t0 - DAY - 5 * HOUR + 40e3, by: ME },
    device: 'iPhone',
    at_ms: t0 - DAY - 5 * HOUR,
  },
];

const MAX_HIST = 50;
function record(e: Partial<Entry> & { mode: string; text: string }): Entry {
  const entry: Entry = { ...e, id: e.id || uid(), at_ms: e.at_ms ?? now() } as Entry;
  const same = (x: Entry) => x.mode === entry.mode && x.text === entry.text && (x.title ?? '') === (entry.title ?? '') && !x.reply;
  hist = [entry, ...hist.filter((x) => x.id !== entry.id && !same(x))].slice(0, MAX_HIST);
  return entry;
}

/** A quick reply arrives a few seconds after a toast with buttons (someone at the PC taps one). */
function replyLater(id: string, actions: string[]) {
  const pick = actions[Math.floor(Math.random() * Math.min(2, actions.length))];
  setTimeout(() => {
    const reply = { text: pick, at_ms: now(), by: ME };
    hist = hist.map((e) => (e.id === id ? { ...e, reply } : e));
    publish('notify.reply', { id, reply: pick, at_ms: reply.at_ms, by: ME });
  }, 6500);
}

// ============================================================================= scheduled sends

interface Sched {
  id: string;
  at_ms: number;
  mode: string;
  title?: string;
  text: string;
  rate?: number;
  voice?: string;
  actions?: string[];
  vol?: number;
  repeat?: string;
  device?: string;
}
const tonight = (() => {
  const d = new Date();
  d.setHours(21, 0, 0, 0);
  if (d.getTime() < now() + 20 * MIN) d.setDate(d.getDate() + 1);
  return d.getTime();
})();
let scheduled: Sched[] = [{ id: 's-laundry', at_ms: tonight, mode: 'speak', text: 'Reminder: the laundry is done — move it to the dryer.', device: 'iPhone' }];

/** due items "run": they move into the history */
function runDue() {
  const due = scheduled.filter((s) => s.at_ms <= now());
  if (!due.length) return;
  scheduled = scheduled.filter((s) => s.at_ms > now());
  for (const s of due) if (s.mode !== 'attention') record({ mode: s.mode, title: s.title, text: s.text, rate: s.rate, voice: s.voice, actions: s.actions, device: s.device, at_ms: s.at_ms });
}

// ============================================================================= phrases

let phrases: Record<string, string[]> | null = null; // null = the phone's defaults

// ============================================================================= voices

const VOICES = {
  voices: [
    { name: 'Microsoft Aria', lang: 'en-US', gender: 'female' },
    { name: 'Microsoft Guy', lang: 'en-US', gender: 'male' },
    { name: 'Microsoft Jenny', lang: 'en-US', gender: 'female' },
    { name: 'Microsoft David Desktop', lang: 'en-US', gender: 'male' },
    { name: 'Microsoft Zira Desktop', lang: 'en-US', gender: 'female' },
    { name: 'Microsoft Sonia', lang: 'en-GB', gender: 'female' },
    { name: 'Microsoft Ryan', lang: 'en-GB', gender: 'male' },
    { name: 'Microsoft Natasha', lang: 'en-AU', gender: 'female' },
    { name: 'Microsoft Elvira', lang: 'es-ES', gender: 'female' },
    { name: 'Microsoft Denise', lang: 'fr-FR', gender: 'female' },
  ],
  default: 'Microsoft Aria',
};

// ============================================================================= PC clipboard history

interface Clip {
  id: string;
  ts: number;
  kind: 'text' | 'image';
  text?: string;
  chars?: number;
  width?: number;
  height?: number;
}
let clips: Clip[] = [
  { id: 'c1', ts: t0 - 4 * MIN, kind: 'text', text: 'https://github.com/tauri-apps/tauri/releases/tag/tauri-v2.9.1', chars: 62 },
  { id: 'c2', ts: t0 - 26 * MIN, kind: 'text', text: 'Order #A-7741-2093 · Samsung 990 EVO Plus 2TB · arriving Friday', chars: 64 },
  { id: 'c3', ts: t0 - 48 * MIN, kind: 'image', width: 2560, height: 1440 },
  {
    id: 'c4',
    ts: t0 - 2 * HOUR,
    kind: 'text',
    text: 'Hey — quick recap from today’s call: move the miner to night-only (11 pm – 7 am), make the Balanced fan curve quieter, and order the 2 TB SSD before Friday.',
    chars: 164,
  },
  { id: 'c5', ts: t0 - 6 * HOUR, kind: 'text', text: '1600 Amphitheatre Pkwy, Mountain View, CA 94043', chars: 47 },
];
const clipTopic = () => {
  const l = clips[0];
  return {
    changed_ms: l?.ts ?? 0,
    private: false,
    count: clips.length,
    latest: l ? { id: l.id, kind: l.kind, preview: l.text?.slice(0, 200) ?? null, chars: l.chars ?? null, width: l.width ?? null, height: l.height ?? null } : null,
  };
};
function addClip(c: Omit<Clip, 'id' | 'ts'>) {
  const same = (x: Clip) => c.kind === 'text' && x.kind === 'text' && x.text === c.text;
  clips = [{ ...c, id: uid(), ts: now() }, ...clips.filter((x) => !same(x))].slice(0, 25);
  publish('clipboard', clipTopic());
}

// ============================================================================= routes

const routes: MockRoute[] = [
  [
    'POST',
    /^\/notify$/,
    async (b) => {
      await sleep(250);
      if (!b.title && !b.body) fail(400, 'Add a title or message');
      const id = uid();
      const actions = Array.isArray(b.actions) ? (b.actions as unknown[]).map(String).filter(Boolean).slice(0, 5) : [];
      if (actions.length) replyLater(id, actions);
      return { ok: true, id };
    },
  ],
  ['POST', /^\/speak$/, async (b) => (await sleep(200), String(b.text ?? '').trim() ? { ok: true } : fail(400, 'Nothing to say'))],
  ['GET', /^\/tts\/voices$/, () => VOICES],
  [
    'POST',
    /^\/find-pc$/,
    async (b) => {
      await sleep(350);
      const restore = { volume: S.volume, muted: S.muted };
      S.volume = typeof b.volume === 'number' ? Math.max(0.1, Math.min(1, b.volume)) : 1;
      S.muted = false;
      publish('audio');
      return { ok: true, spoke: true, notified: true, flashed: b.flash !== false, restore };
    },
  ],
  [
    'POST',
    /^\/open-url$/,
    async (b) => {
      await sleep(250);
      const url = String(b.url ?? '');
      if (!/^(https?|mailto|tel|spotify|steam|discord|ms-settings|zoommtg|msteams|slack|obsidian):/i.test(url)) fail(400, 'That kind of link can’t be opened on your PC');
      return { ok: true };
    },
  ],

  // ---------------------------------------------------------------- history (gap)
  ['GET', /^\/notify\/history$/, () => (runDue(), { entries: hist, max: MAX_HIST })],
  ['POST', /^\/notify\/history$/, (b) => ({ entry: record(b as unknown as Entry) })],
  ['DELETE', /^\/notify\/history$/, () => ((hist = []), { ok: true })],
  ['DELETE', /^\/notify\/history\/([^/]+)$/, (_b, m) => ((hist = hist.filter((e) => e.id !== decodeURIComponent(m[1]))), { ok: true })],

  // ---------------------------------------------------------------- scheduled sends (gap)
  ['GET', /^\/notify\/scheduled$/, () => (runDue(), { scheduled })],
  [
    'POST',
    /^\/notify\/schedule$/,
    (b) => {
      const at = Number(b.at_ms);
      if (!Number.isFinite(at) || at < now() + 30e3) fail(400, 'Pick a time in the future');
      if (at > now() + 30 * DAY) fail(400, 'Schedules can be up to 30 days ahead');
      if (!String(b.text ?? b.title ?? '').trim()) fail(400, 'Nothing to send');
      const s = { ...(b as unknown as Sched), id: uid(), at_ms: at };
      scheduled = [...scheduled, s].sort((x, y) => x.at_ms - y.at_ms);
      return { scheduled: s };
    },
  ],
  ['DELETE', /^\/notify\/scheduled\/([^/]+)$/, (_b, m) => ((scheduled = scheduled.filter((s) => s.id !== decodeURIComponent(m[1]))), { ok: true })],
  // change time and/or text of a scheduled send (gap: PATCH /notify/scheduled/{id})
  [
    'PATCH',
    /^\/notify\/scheduled\/([^/]+)$/,
    async (b, m) => {
      await sleep(200);
      const id = decodeURIComponent(m[1]);
      const cur = scheduled.find((s) => s.id === id);
      if (!cur) return fail(404, 'That scheduled send already went out');
      const at = b.at_ms === undefined ? cur.at_ms : Number(b.at_ms);
      if (!Number.isFinite(at) || at < now() + 30e3) fail(400, 'Pick a time in the future');
      if (at > now() + 30 * DAY) fail(400, 'Schedules can be up to 30 days ahead');
      const next: Sched = { ...cur, ...(b as unknown as Partial<Sched>), id, at_ms: at };
      if (!String(next.text ?? next.title ?? '').trim()) fail(400, 'Nothing to send');
      scheduled = scheduled.map((s) => (s.id === id ? next : s)).sort((x, y) => x.at_ms - y.at_ms);
      return { scheduled: next };
    },
  ],

  // ---------------------------------------------------------------- phrases (gap)
  ['GET', /^\/notify\/phrases$/, () => phrases ?? {}],
  ['PUT', /^\/notify\/phrases$/, (b) => ((phrases = b as Record<string, string[]>), { ok: true })],

  // ---------------------------------------------------------------- PC clipboard history (real)
  ['GET', /^\/clipboard\/history$/, () => ({ entries: clips, max: 25 })],
  ['DELETE', /^\/clipboard\/history$/, () => ((clips = []), publish('clipboard', clipTopic()), { ok: true })],
  [
    'POST',
    /^\/clipboard\/history\/([^/]+)\/copy$/,
    (_b, m) => {
      const c = clips.find((x) => x.id === decodeURIComponent(m[1]));
      if (!c) return fail(404, 'That clip is gone');
      if (c.kind !== 'text') fail(400, 'Only text clips can be copied back');
      clips = [{ ...c, ts: now() }, ...clips.filter((x) => x.id !== c.id)];
      publish('clipboard', clipTopic());
      return { ok: true };
    },
  ],

  // ---------------------------------------------------------------- uploads (the Files mock wins if it has one)
  [
    'POST',
    /^\/files\/upload$/,
    async (_b, _m, q) => {
      await sleep(900);
      const dir = q.get('dir') || 'C:\\Users\\tobin\\Desktop';
      return { uploaded: [{ name: 'upload', path: `${dir}\\upload`, size: 0 }] };
    },
  ],
  [
    'GET',
    /^\/files\/roots$/,
    () => ({ quick: [{ id: 'desktop', name: 'Desktop', path: 'C:\\Users\\tobin\\Desktop', kind: 'folder', total: null, free: null }], drives: [], other: [], home: 'C:\\Users\\tobin', separator: '\\' }),
  ],
];

// POST /clipboard: note the clip in the PC history, then let whichever mock owns the clipboard set it.
const raw: MockRaw[] = [
  [
    'POST',
    /^\/clipboard$/,
    async (b, init) => {
      await sleep(150, init.signal);
      if (typeof b.text === 'string') addClip({ kind: 'text', text: b.text.slice(0, 4000), chars: b.text.length });
      else if (typeof b.image === 'string') addClip({ kind: 'image', width: Number(b.width) || 3024, height: Number(b.height) || 4032 });
      else return json({ error: 'Send text or an image', code: 'bad_request' }, 400);
      const owner = EXT.routes.find(([m, re]) => m === 'POST' && re.test('/clipboard'));
      try {
        const r = owner ? await owner[2](b, '/clipboard'.match(owner[1])!, new URLSearchParams()) : { ok: true };
        return json(r ?? { ok: true });
      } catch {
        return json({ ok: true });
      }
    },
  ],
];

// ============================================================================= AI (rewrite + draft from intent)

function draft(intent: string, mode: string): string {
  const raw = intent.trim().replace(/[.!?\s]*$/, '');
  const s = raw
    .replace(/^(please\s+)?(tell|let|ask|remind)\s+(them|him|her|the kids|everyone)\s+(know\s+)?(that\s+)?/i, '')
    .replace(/^to\s+/i, '');
  const mins = /\bin\s+(\d+)\s*(m|min|mins|minutes)?\b/i.exec(s)?.[1];
  const lower = s.toLowerCase();
  const speak = mode === 'speak' || mode === 'attention';
  if (/dinner|lunch|breakfast|food/.test(lower)) {
    const meal = /lunch/.test(lower) ? 'Lunch' : /breakfast/.test(lower) ? 'Breakfast' : 'Dinner';
    if (speak) return mins ? `Heads up! ${meal} will be ready in ${mins} minutes. Please start wrapping up.` : `${meal} is ready! Come on down while it’s hot.`;
    return mins ? `${meal} in ${mins}\n${meal} will be ready in ${mins} minutes — time to start wrapping up.` : `${meal}’s ready\nCome on down while it’s hot!`;
  }
  if (/leav|go(ing)? out|head(ing)? out/.test(lower)) {
    if (speak) return `We’re leaving${mins ? ` in ${mins} minutes` : ' soon'}. Shoes on and grab your things!`;
    return `Leaving${mins ? ` in ${mins} min` : ' soon'}\nWe’re heading out${mins ? ` in ${mins} minutes` : ' shortly'} — grab your things and meet me at the door.`;
  }
  if (/call|ring|phone/.test(lower)) return speak ? 'Can you give me a call when you get a second?' : 'Can you call me?\nGive me a ring when you get a second — nothing urgent.';
  if (/bed|sleep|lights/.test(lower)) return speak ? `Bedtime${mins ? ` in ${mins} minutes` : ''}! Time to finish up and log off.` : `Bedtime${mins ? ` in ${mins}` : ''}\nTime to save your game and start getting ready for bed.`;
  const sentence = s.replace(/^./, (c) => c.toUpperCase());
  return speak ? `Hey! ${sentence}.` : `${sentence.split(/\s+/).slice(0, 4).join(' ')}\n${sentence}. Thanks!`;
}

export const ext: MockExt = {
  routes,
  raw,
  caps: { notify_history: true, notify_schedule: true, notify_actions: true, clipboard_history: true },
  ask: {
    'notify.draft': (b) => {
      const d = b.data as { intent?: string; mode?: string } | null;
      return draft(d?.intent ?? 'dinner in 10', d?.mode ?? 'notify');
    },
    notify: (b) => {
      const d = b.data as { text?: string; mode?: string; style?: string } | null;
      const t = (d?.text ?? '').trim() || 'Dinner is ready';
      const bare = t.replace(/[.!?\s]*$/, '');
      if (d?.style === 'fix')
        return t
          .replace(/\bi\b/g, 'I')
          .replace(/\b(teh|hte)\b/gi, 'the')
          .replace(/\bdont\b/gi, 'don’t')
          .replace(/\bim\b/gi, 'I’m')
          .replace(/\bredy\b/gi, 'ready')
          .replace(/\bpls\b/gi, 'please')
          .replace(/\bur\b/gi, 'your')
          .replace(/\s+/g, ' ')
          .replace(/^./, (c) => c.toUpperCase())
          .replace(/([^.!?])$/, '$1.');
      if (d?.style === 'shorter') {
        const words = bare.split(/\s+/);
        return words.length > 6 ? words.slice(0, 6).join(' ').replace(/[,;:]$/, '') + '.' : `${bare}!`;
      }
      if (d?.mode === 'speak') return `Hey! Quick heads-up: ${bare}. Come take a look when you get a sec.`;
      return t.length < 40 ? `${t.replace(/[.!]*$/, '')} — come down when you can!` : t.replace(/\s+/g, ' ').replace(/^./, (c) => c.toUpperCase());
    },
  },
};
