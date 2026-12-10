// Demo-only camera motion events, alerts and AI watch rules (backend gap — see pages/media/camera/types.ts).
// Thumbnails are rendered by the same canvas webcam renderer as the live view, re-staged for each event
// (daylight or lamp-lit, the cat on the windowsill, someone walking through, the robot vacuum…).

import type { Body, MockRaw, MockRoute } from '$lib/mock/ext';
import { fail, publish, sleep } from '$lib/mock/ext';
import { timeOfDay } from '$lib/core/format';
import type { CameraAlerts, CameraArming, CameraEvent, EventKind, Recordings, RecordingSpan, WatchRule, WatchSchedule, WatchTest } from '../camera/types';
import { renderCamera, toJpeg, type Scene } from './camera';

interface MockEvent extends CameraEvent {
  scene: Scene;
  /** longer description for the AI vision mock */
  detail: string;
}

const MIN = 60_000;
const T0 = Date.now();

const dayAt = (ts: number) => {
  const h = new Date(ts).getHours();
  return h >= 8 && h < 17;
};

type Seed = [minAgo: number, device: number, kind: EventKind, dur: number, label: string, where: string | undefined, summary: string, scene: Scene, detail: string];

const SEEDS: Seed[] = [
  [6, 0, 'pet', 38, 'Cat', 'on the sofa', 'The cat hopped onto the sofa and curled up on the left cushion.', { cat: 'sofa' }, 'the **ginger cat** jumped up onto the sofa from the rug, turned around twice and curled up on the left cushion. It has been there since and looks settled.'],
  [27, 0, 'person', 14, 'Person', 'heading to the kitchen', 'Someone in a dark hoodie walked past the sofa toward the kitchen.', { person: 0.62, cat: 'sofa' }, 'one person walked through — an adult in a **dark hoodie and jeans**, coming from the hallway on the left and heading past the sofa toward the kitchen. They were in view for about 14 seconds and didn’t stop or touch anything. The cat stayed asleep on the sofa. I can’t tell who it was from this angle.'],
  [49, 0, 'motion', 9, 'Robot vacuum', undefined, 'The robot vacuum crossed the rug and went back to its dock. No people or pets.', { vacuum: 0.45, cat: 'sill' }, 'the **robot vacuum** rolled across the rug from left to right and headed back to its dock by the plant. Nobody was in the room; the cat watched it from the windowsill.'],
  [83, 0, 'pet', 72, 'Cat', 'on the windowsill', 'The cat sat on the windowsill watching the street for about a minute.', { cat: 'sill' }, 'the **cat** sat on the windowsill looking out at the street for a little over a minute, tail flicking, then lay down.'],
  [128, 0, 'motion', 6, 'Lamp', undefined, 'The floor lamp switched on — a lighting change, nobody in view.', { lamp: true, cat: 'none' }, 'the **floor lamp** switched on (it’s on a smart plug schedule). The change in light triggered motion detection; nobody was in the room.'],
  [176, 0, 'person', 125, 'Person', 'on the sofa', 'A person walked in, sat on the sofa for about two minutes, then left.', { person: 0.42, cat: 'none' }, 'a **person** walked in from the hallway, sat on the right end of the sofa for about two minutes looking at their phone, then left the way they came.'],
  [241, 0, 'pet', 22, 'Cat', 'on the rug', 'The cat walked across the rug toward the hallway.', { cat: 'floor' }, 'the **cat** padded across the rug and sat for a moment before heading into the hallway.'],
  [318, 0, 'person', 11, 'Person', undefined, 'Someone opened the curtains and walked out.', { person: 0.2, cat: 'none' }, 'someone **opened the curtains** by the window and walked out of view to the left.'],
  [60 * 20, 0, 'motion', 8, 'Robot vacuum', undefined, 'The robot vacuum finished its run and docked.', { vacuum: 0.7, cat: 'sofa' }, 'the **robot vacuum** finished cleaning and docked by the plant.'],
  [60 * 22, 0, 'pet', 41, 'Cat', 'on the sofa', 'The cat napped on the sofa, then stretched and jumped down.', { cat: 'sofa' }, 'the **cat** woke from a nap on the sofa, stretched and jumped down onto the rug.'],
  [60 * 25, 0, 'person', 19, 'Person', undefined, 'Someone switched off the lamp and left the room.', { person: 0.8, cat: 'none' }, 'a **person** walked to the floor lamp, switched it off and left the room.'],
  [60 * 27.5, 0, 'motion', 5, 'Headlights', undefined, 'Headlights swept across the wall from the street outside.', { cat: 'sofa' }, '**car headlights** from the street swept across the wall. Nothing in the room moved.'],
  [15, 1, 'motion', 7, 'Screen', undefined, 'The monitors woke up and lit the room. Nobody in view.', { glow: 1 }, 'the **monitors woke up**, which brightened the room. Nobody was at the desk.'],
  [71, 1, 'person', 742, 'Person', 'at the desk', 'Someone sat at the desk for about 12 minutes, mostly looking at the screen.', { person: 0.5, glow: 1 }, 'someone **sat at the desk for about 12 minutes**, mostly looking at the screen and typing, then pushed the chair in and left.'],
  [204, 1, 'motion', 12, 'Lights', undefined, 'The LED strip dimmed. No one at the desk.', { glow: 0.4 }, 'the **LED strip dimmed** on its schedule. No one was at the desk.'],
  [60 * 21, 1, 'person', 1460, 'Person', 'at the desk', 'Someone worked at the desk for about 24 minutes.', { person: 0.5, glow: 1 }, 'someone **worked at the desk for about 24 minutes**.'],
];

let seq = 0;
function make(ts: number, device: number, kind: EventKind, dur: number, label: string, where: string | undefined, summary: string, scene: Scene, detail: string): MockEvent {
  const id = `ev${(++seq).toString(36)}${(ts % 1e5).toString(36)}`;
  const day = dayAt(ts);
  return {
    id,
    ts,
    device,
    kind,
    duration_s: dur,
    summary,
    label,
    where,
    thumb_url: `/camera/events/${id}/thumb`,
    scene: { day, ...scene, lamp: scene.lamp ?? !day },
    detail,
  };
}

const EVENTS: MockEvent[] = SEEDS.map(([ago, dev, kind, dur, label, where, summary, scene, detail]) =>
  make(T0 - ago * MIN - ((ago * 7919) % 50) * 1000, dev, kind, dur, label, where, summary, scene, detail),
);

const alerts: CameraAlerts = { person: true, pet: false, motion: false };
const rules: WatchRule[] = [
  {
    id: 'w1',
    prompt: 'Let me know if the cat leaves the sofa',
    summary: 'The cat gets off the sofa',
    created_ms: T0 - 2 * 86_400_000,
    last_match_ms: EVENTS.find((e) => e.label === 'Cat' && e.where === 'on the rug')?.ts ?? null,
    schedule: { mode: 'always' },
  },
  {
    id: 'w2',
    prompt: 'Tell me when someone enters the room',
    summary: 'Someone enters the room',
    created_ms: T0 - 5 * 86_400_000,
    last_match_ms: EVENTS.find((e) => e.kind === 'person')?.ts ?? null,
    schedule: { mode: 'away' },
  },
];

const pub = (e: MockEvent): CameraEvent => {
  const { scene: _s, detail: _d, ...rest } = e;
  return rest;
};

// ---------------------------------------------------------------- live: something happens while you watch

let liveTimer: ReturnType<typeof setTimeout> | undefined;
let lastLive = 0;
/** called by the mock camera socket when a viewer connects / leaves */
export function cameraEventsOnOpen(dev: number) {
  clearTimeout(liveTimer);
  if (dev !== 0 || Date.now() - lastLive < 3 * MIN) return;
  liveTimer = setTimeout(() => {
    lastLive = Date.now();
    const e = make(Date.now() - 11_000, 0, 'pet', 11, 'Cat', 'on the sofa', 'The cat stretched, turned around and settled back down on the sofa.', { cat: 'sofa', day: false, lamp: true }, 'the **cat** stretched, turned around once and settled back down on the left cushion of the sofa.');
    EVENTS.unshift(e);
    publish('camera.events', { event: pub(e) });
  }, 24_000);
}
export function cameraEventsOnClose() {
  clearTimeout(liveTimer);
}

// ---------------------------------------------------------------- AI vision answers that know about events

const findAt = (p: string, kind?: EventKind) => EVENTS.find((e) => (!kind || e.kind === kind) && p.includes(timeOfDay(e.ts).toLowerCase()));

export function cameraVision(prompt: string, dev: number): string | null {
  const p = prompt.toLowerCase();
  const evs = EVENTS.filter((e) => e.device === dev);
  if (/walked by|walk by|who (was|came|walked)|who .* at \d/.test(p)) {
    const e = findAt(p, 'person') ?? evs.find((x) => x.kind === 'person');
    if (!e) return `I don’t see anyone in today’s clips from this camera — the last few events were motion and pets only.`;
    return `At **${timeOfDay(e.ts)}** ${e.detail}\n\nRight now nobody is in view.`;
  }
  if (/still (on|in|at)/.test(p) && /cat|pet/.test(p)) {
    if (dev === 1) return `The cat isn’t in this camera’s view — this is the desk camera. Switch to the Logitech BRIO to see the living room.`;
    return `Yes — the **cat is still on the sofa**, curled up on the left cushion with its tail wrapped round. Its eyes are closed and its side is rising and falling slowly, so it’s fast asleep. It hasn’t moved since it settled there.`;
  }
  if (/what happened|this clip|this event|summari[sz]e (today|the day)/.test(p)) {
    const e = findAt(p);
    if (e) return `At **${timeOfDay(e.ts)}** ${e.detail}`;
    if (/today|the day/.test(p)) {
      const today = evs.filter((x) => new Date(x.ts).toDateString() === new Date().toDateString());
      const n = (k: EventKind) => today.filter((x) => x.kind === k).length;
      return `**${today.length} events today**: ${n('person')} with people, ${n('pet')} with the cat, ${n('motion')} other motion.\n\n- Most recent: ${today[0]?.summary ?? '—'}\n- Nothing unusual — every person event was someone walking through or sitting briefly.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- recordings: 24 h of continuous footage (scrubber + clip playback)

const HOUR = 60 * MIN;
/** the PC slept for a few hours overnight, so there's a gap in the footage */
const GAP = { start_ms: T0 - 14.3 * HOUR, end_ms: T0 - 11.1 * HOUR };
const segmentsFor = (from: number, to: number): RecordingSpan[] =>
  [
    { start_ms: T0 - 24 * HOUR, end_ms: GAP.start_ms },
    { start_ms: GAP.end_ms, end_ms: Math.max(Date.now(), T0) },
  ]
    .map((s) => ({ start_ms: Math.max(s.start_ms, from), end_ms: Math.min(s.end_ms, to) }))
    .filter((s) => s.end_ms > s.start_ms);
const recorded = (ts: number) => ts >= T0 - 24 * HOUR && ts <= Date.now() + 1000 && !(ts > GAP.start_ms && ts < GAP.end_ms);

const clamp = (v: number, lo = 0.06, hi = 0.94) => Math.max(lo, Math.min(hi, v));

/** re-stage an event's scene at progress p (0..1) through its clip, so playback moves */
function sceneAt(e: MockEvent, p: number): Scene {
  const s: Scene = { ...e.scene };
  const sits = e.where === 'on the sofa' || e.where === 'at the desk';
  if (s.person != null && e.device === 0) s.person = sits ? clamp(0.08 + Math.min(1, p * 3) * (s.person - 0.08)) : clamp(s.person - 0.4 + p * 0.8, 0.02, 0.98);
  if (s.vacuum != null) s.vacuum = clamp(s.vacuum - 0.35 + p * 0.7);
  if (e.label === 'Lamp') s.lamp = p > 0.35;
  if (e.label === 'Screen') s.glow = p < 0.3 ? 0.15 : 1;
  if (e.label === 'Lights') s.glow = 1 - 0.6 * p;
  if (e.label === 'Cat' && e.where === 'on the sofa' && /hopped onto/.test(e.summary)) s.cat = p < 0.22 ? 'floor' : 'sofa';
  if (e.label === 'Cat' && e.where === 'on the rug') s.cat = p < 0.6 ? 'floor' : 'none';
  return s;
}

/** what the room looked like at any recorded moment: inside an event → that clip, else a calm frame */
function sceneAtTs(dev: number, ts: number): Scene | null {
  if (!recorded(ts)) return null;
  const e = EVENTS.find((x) => x.device === dev && ts >= x.ts && ts <= x.ts + x.duration_s * 1000);
  if (e) return sceneAt(e, (ts - e.ts) / (e.duration_s * 1000));
  const day = dayAt(ts);
  if (dev === 1) return { day, glow: day ? 0.55 : 1 };
  const prev = EVENTS.filter((x) => x.device === dev && x.ts <= ts && x.scene.cat).sort((a, b) => b.ts - a.ts)[0];
  return { day, lamp: !day, cat: prev?.scene.cat ?? 'sofa' };
}

async function frameJpeg(dev: number, ts: number, w: number, scene: Scene) {
  const c = document.createElement('canvas');
  renderCamera(c, dev, ts, w, scene);
  return new Response(await toJpeg(c, 0.78), { headers: { 'content-type': 'image/jpeg' } });
}
const notFound = (error: string) => new Response(JSON.stringify({ error, code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });

// ---------------------------------------------------------------- AI watch: schedule + "test on the last hour"

const SPOT: Record<string, string> = { sill: 'on the windowsill', floor: 'on the rug', none: 'out of view', sofa: 'on the sofa' };

function testRule(r: WatchRule, minutes: number): WatchTest {
  const p = `${r.prompt} ${r.summary}`.toLowerCase();
  const since = Date.now() - minutes * MIN;
  const pool = EVENTS.filter((e) => e.device === 0 && e.ts >= since);
  const hit = (e: MockEvent): string | null => {
    if (/cat|pet/.test(p)) {
      if (/leave|off|gets off|left/.test(p) && /sofa/.test(p)) {
        const spot = e.scene.cat ?? 'sofa';
        return spot !== 'sofa' ? `The cat was ${SPOT[spot]}, not on the sofa` : null;
      }
      return e.kind === 'pet' ? e.summary : null;
    }
    if (/window|curtain/.test(p)) return /curtain|window/i.test(e.summary) ? e.summary : null;
    if (/lamp|light/.test(p)) return e.label === 'Lamp' || e.label === 'Lights' ? e.summary : null;
    if (/someone|person|people|anyone|enter|sits?|walks?/.test(p)) return e.kind === 'person' ? e.summary : null;
    return e.kind === 'motion' ? e.summary : null;
  };
  const matches = pool.flatMap((e) => {
    const why = hit(e);
    return why ? [{ event_id: e.id, ts: e.ts, why }] : [];
  });
  return { checked: pool.length, matches };
}

const hhmm = (s: string | undefined, d: number) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : d;
};
function inHours(from?: string, to?: string) {
  const d = new Date();
  const now = d.getHours() * 60 + d.getMinutes();
  const a = hhmm(from, 22 * 60);
  const b = hhmm(to, 7 * 60);
  return a <= b ? now >= a && now < b : now >= a || now < b;
}
/** Away Mode: the demo PC is in use right now, so "when I'm away" isn't armed */
const arming: CameraArming = { mode: 'always', from: '22:00', to: '07:00', armed_now: true };
const armedNow = () => (arming.mode === 'always' ? true : arming.mode === 'away' ? false : inHours(arming.from, arming.to));

// ---------------------------------------------------------------- REST

function normalise(prompt: string) {
  const s = prompt
    .trim()
    .replace(/[.?!]+$/, '')
    .replace(/^(please\s+)?(tell me|let me know|notify me|alert me|ping me)\s+(when|if|whenever)\s+/i, '')
    .replace(/^(when|if|whenever)\s+/i, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function addRule(b: Body) {
  const prompt = String(b.prompt ?? '').trim();
  if (prompt.length < 4) fail(400, 'Describe what to watch for');
  await sleep(1100);
  const r: WatchRule = { id: 'w' + Date.now().toString(36), prompt, summary: normalise(prompt), created_ms: Date.now(), last_match_ms: null, schedule: { mode: 'always' } };
  rules.push(r);
  return { rule: r };
}

export const cameraRoutes: MockRoute[] = [
  [
    'GET',
    /^\/camera\/events$/,
    async (_b, _m, q) => {
      await sleep(350);
      const dev = Number(q.get('device') ?? 0) || 0;
      const limit = Number(q.get('limit') ?? 50) || 50;
      return { events: EVENTS.filter((e) => e.device === dev).slice(0, limit).map(pub) };
    },
  ],
  ['GET', /^\/camera\/alerts$/, () => ({ ...alerts })],
  [
    'PUT',
    /^\/camera\/alerts$/,
    async (b) => {
      await sleep(250);
      for (const k of ['person', 'pet', 'motion'] as const) if (typeof b[k] === 'boolean') alerts[k] = b[k] as boolean;
      return { ...alerts };
    },
  ],
  ['GET', /^\/camera\/watch$/, () => ({ rules })],
  [
    'PUT',
    /^\/camera\/watch\/([\w-]+)$/,
    async (b, m) => {
      const r = rules.find((x) => x.id === m[1]);
      if (!r) fail(404, 'That watch was removed');
      await sleep(220);
      const s = b.schedule as WatchSchedule | undefined;
      if (s && ['always', 'away', 'custom'].includes(s.mode)) r!.schedule = s.mode === 'custom' ? { mode: 'custom', from: s.from ?? '22:00', to: s.to ?? '07:00' } : { mode: s.mode };
      return { rule: r };
    },
  ],
  [
    'POST',
    /^\/camera\/watch\/([\w-]+)\/test$/,
    async (b, m) => {
      const r = rules.find((x) => x.id === m[1]);
      if (!r) fail(404, 'That watch was removed');
      await sleep(1400);
      return testRule(r!, Number(b.minutes ?? 60) || 60);
    },
  ],
  [
    'DELETE',
    /^\/camera\/events\/([\w-]+)$/,
    (_b, m) => {
      const i = EVENTS.findIndex((e) => e.id === m[1]);
      if (i < 0) fail(404, 'That clip was already deleted');
      EVENTS.splice(i, 1);
      return { ok: true };
    },
  ],
  [
    'GET',
    /^\/camera\/recordings$/,
    async (_b, _m, q) => {
      await sleep(200);
      const to = Number(q.get('to')) || Date.now();
      const from = Number(q.get('from')) || to - 24 * HOUR;
      return { device: Number(q.get('device') ?? 0) || 0, segments: segmentsFor(from, to), retention_h: 24 } satisfies Recordings;
    },
  ],
  ['GET', /^\/camera\/arming$/, () => ({ ...arming, armed_now: armedNow() })],
  [
    'PUT',
    /^\/camera\/arming$/,
    async (b) => {
      await sleep(220);
      if (b.mode === 'always' || b.mode === 'away' || b.mode === 'custom') arming.mode = b.mode;
      if (typeof b.from === 'string') arming.from = b.from;
      if (typeof b.to === 'string') arming.to = b.to;
      return { ...arming, armed_now: armedNow() };
    },
  ],
  ['POST', /^\/camera\/watch$/, (b) => addRule(b)],
  [
    'DELETE',
    /^\/camera\/watch\/([\w-]+)$/,
    (_b, m) => {
      const i = rules.findIndex((r) => r.id === m[1]);
      if (i < 0) fail(404, 'That watch was already removed');
      rules.splice(i, 1);
      return { ok: true };
    },
  ],
];

export const cameraRaw: MockRaw[] = [
  [
    'GET',
    /^\/camera\/events\/([\w-]+)\/thumb$/,
    async (_b, _i, m, q) => {
      const e = EVENTS.find((x) => x.id === m[1]);
      if (!e) return new Response(JSON.stringify({ error: 'Event not found', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      const c = document.createElement('canvas');
      renderCamera(c, e.device, e.ts, Number(q.get('w') ?? 960) || 960, e.scene);
      return new Response(await toJpeg(c, 0.8), { headers: { 'content-type': 'image/jpeg' } });
    },
  ],
  [
    'GET',
    /^\/camera\/recordings\/frame$/,
    async (_b, _i, _m, q) => {
      const dev = Number(q.get('device') ?? 0) || 0;
      const ts = Number(q.get('ts')) || Date.now();
      const s = sceneAtTs(dev, ts);
      if (!s) return notFound('Nothing was recorded then');
      await sleep(60 + Math.random() * 90);
      return frameJpeg(dev, ts, Number(q.get('w') ?? 640) || 640, s);
    },
  ],
];
