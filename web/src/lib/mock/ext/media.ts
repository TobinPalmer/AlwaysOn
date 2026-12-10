// Mock extension for the media area: Media / Screen / Camera / Talkback / AirPods pages.
// Fake desktop + webcam frames are canvas-rendered (pages/media/mock) and streamed as JPEG over the
// same /stream/* WebSocket protocol as ao-desktop; the mic stream synthesises quiet room tone.

import type { SocketLike } from '$lib/core/transport';
import type { AudioState, ViewerState } from '$lib/types/desktop';
import type { AirPodsTopic, BluetoothDevice, BluetoothTopic } from '$lib/types/extras';
import { publish, sleep, fail, sse, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '../ext';
import { S, media as simMedia, audio as simAudio, mediaPos, mediaCmd } from '../sim';
import { artFor } from '../../../pages/media/mock/art';
import { MONITORS, SIZE, desk, renderDesktop } from '../../../pages/media/mock/desktop';
import { CAMERAS, renderCamera, toJpeg } from '../../../pages/media/mock/camera';

const ME = "Tobin's iPhone";

// ------------------------------------------------------------------------------------------ state

const M = {
  output: 'out-speakers',
  sessions: [
    { id: 'spotify', name: 'Spotify', app: 'Spotify.exe', pid: 14872, volume: 0.82, muted: false },
    { id: 'chrome', name: 'Google Chrome', app: 'chrome.exe', pid: 9120, volume: 0.6, muted: false },
    { id: 'discord', name: 'Discord', app: 'Discord.exe', pid: 22416, volume: 0.7, muted: true },
    { id: 'system', name: 'System sounds', app: 'system', pid: 0, volume: 0.45, muted: false },
  ],
  screen: new Set<object>(),
  input: new Set<object>(),
  camera: new Set<object>(),
  mic: new Set<object>(),
  talk: new Set<object>(),
  since: { screen: 0, camera: 0, mic: 0 } as Record<string, number>,
  visual: { kind: 'screen' as 'screen' | 'camera', index: 0 },
  bt: [
    { address: '7C:C1:80:3A:91:0E', name: 'AirPods Pro', connected: true, battery: 79, kind: 'le' },
    { address: 'D4:3B:04:8E:12:A7', name: 'MX Master 3S', connected: true, battery: 64, kind: 'le' },
    { address: 'DC:2C:26:11:4F:B0', name: 'Keychron K3 Pro', connected: true, battery: 41, kind: 'classic' },
    { address: '98:7A:14:C2:55:03', name: 'Xbox Wireless Controller', connected: false, battery: null, kind: 'le' },
    { address: '38:18:4C:6A:E2:91', name: 'WH-1000XM4', connected: false, battery: null, kind: 'classic' },
  ] as BluetoothDevice[],
  btUpdated: Date.now() - 42_000,
};

const pods = (): AirPodsTopic => {
  const on = M.bt[0].connected;
  if (!on) return { connected: false, name: 'AirPods Pro' };
  return {
    connected: true,
    name: 'AirPods Pro',
    left: { percent: 84, charging: false },
    right: { percent: 79, charging: false },
    case: { percent: 62, charging: true },
    min_percent: 79,
  };
};

const media = () => ({ ...simMedia(), artwork_url: artFor(S.track) });

const audio = (): AudioState & { sessions: typeof M.sessions } => {
  const a = simAudio();
  const podsOn = M.bt[0].connected;
  if (!podsOn && M.output === 'out-airpods') M.output = 'out-speakers';
  return {
    ...a,
    devices: a.devices.filter((d) => podsOn || d.id !== 'out-airpods').map((d) => ({ ...d, default: d.id === M.output })),
    sessions: M.sessions,
  };
};

const viewer = (kind: 'screen' | 'camera' | 'mic'): ViewerState => {
  const n = M[kind].size;
  const v: ViewerState = { active: n > 0, viewers: n ? [ME] : [], since_ms: n ? M.since[kind] : null };
  if (kind === 'screen') v.controllers = M.input.size ? [ME] : [];
  if (kind === 'mic') v.talkback = M.talk.size ? [ME] : [];
  return v;
};

const bluetooth = (): BluetoothTopic => ({ devices: M.bt, airpods: pods(), updated_ms: M.btUpdated });

function join(kind: 'screen' | 'camera' | 'mic' | 'input' | 'talk', s: object) {
  if (kind in M.since && !M[kind].size) M.since[kind] = Date.now();
  M[kind].add(s);
  publish(kind === 'input' ? 'screen' : kind === 'talk' ? 'mic' : kind);
}
function leave(kind: 'screen' | 'camera' | 'mic' | 'input' | 'talk', s: object) {
  if (!M[kind].delete(s)) return;
  publish(kind === 'input' ? 'screen' : kind === 'talk' ? 'mic' : kind);
}

desk.track = () => {
  const m = simMedia();
  return { index: S.track, title: m.title, artist: m.artist, pos: mediaPos(), dur: m.duration_s ?? 1, playing: m.playing };
};

// ------------------------------------------------------------------------------------------ frames

const scratch = () => document.createElement('canvas');

async function desktopJpeg(monitor: number, maxWidth = 1600, q = 0.75) {
  const c = scratch();
  renderDesktop(c, monitor, Date.now(), maxWidth);
  return { blob: await toJpeg(c, q), width: c.width, height: c.height, c };
}
async function cameraJpeg(dev: number, w = 960) {
  const c = scratch();
  renderCamera(c, dev, Date.now(), w);
  return { blob: await toJpeg(c, 0.8), width: c.width, height: c.height, c };
}

// ------------------------------------------------------------------------------------------ sockets

class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType = 'blob';
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  q: URLSearchParams;

  constructor(url: string, refuse = false) {
    this.q = new URL(url).searchParams;
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (refuse) {
        this.readyState = 3;
        this.onerror?.(new Event('error'));
        this.onclose?.(new CloseEvent('close', { code: 1006, reason: 'Someone else is talking' }));
        return;
      }
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      this.start();
    }, 160);
  }
  emit(data: string | Blob | ArrayBuffer) {
    if (this.readyState === 1) this.onmessage?.(new MessageEvent('message', { data }));
  }
  json(o: unknown) {
    this.emit(JSON.stringify(o));
  }
  send(raw: string | ArrayBuffer) {
    if (typeof raw !== 'string') return this.binary(raw);
    let m: Body;
    try {
      m = JSON.parse(raw);
    } catch {
      m = { type: raw };
    }
    if (m.type === 'ping') return this.json({ type: 'pong' });
    this.message(m);
  }
  close() {
    if (this.readyState === 3) return;
    const was = this.readyState;
    this.readyState = 3;
    if (was === 1) this.stop();
    setTimeout(() => this.onclose?.(new CloseEvent('close', { code: 1000 })), 0);
  }
  start() {}
  stop() {}
  message(_m: Body) {}
  binary(_b: ArrayBuffer) {}
}

class ScreenSocket extends FakeSocket {
  monitor = Number(this.q.get('monitor') ?? 0) || 0;
  fps = Math.min(8, Number(this.q.get('fps') ?? 6) || 6);
  maxWidth = Number(this.q.get('max_width') ?? 1600) || 1600;
  quality = Math.min(95, Number(this.q.get('quality') ?? 70) || 70) / 100;
  timer: ReturnType<typeof setInterval> | undefined;
  busy = false;
  c = scratch();

  announce() {
    const mon = MONITORS[this.monitor] ?? MONITORS[0];
    const [w, h] = SIZE[this.monitor] ?? SIZE[0];
    const k = Math.min(1, this.maxWidth / w);
    M.visual = { kind: 'screen', index: this.monitor };
    this.json({ type: 'monitor', monitor: mon, monitors: MONITORS });
    this.json({ type: 'info', width: Math.round(w * k), height: Math.round(h * k), monitor: mon });
  }
  loop() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.frame(), 1000 / this.fps);
  }
  async frame() {
    if (this.busy || this.readyState !== 1) return;
    this.busy = true;
    renderDesktop(this.c, this.monitor, Date.now(), this.maxWidth);
    const b = await toJpeg(this.c, this.quality);
    this.busy = false;
    if (b) this.emit(b);
  }
  start() {
    join('screen', this);
    this.announce();
    void this.frame();
    this.loop();
  }
  stop() {
    clearInterval(this.timer);
    leave('screen', this);
  }
  message(m: Body) {
    if (m.type !== 'config') return;
    if (typeof m.fps === 'number') this.fps = Math.max(1, Math.min(8, m.fps));
    if (typeof m.max_width === 'number') this.maxWidth = m.max_width;
    if (typeof m.quality === 'number') this.quality = Math.min(95, m.quality) / 100;
    if (typeof m.monitor === 'number' && m.monitor !== this.monitor && MONITORS[m.monitor]) this.monitor = m.monitor;
    this.announce();
    void this.frame();
    this.loop();
  }
}

function applyInput(m: Body) {
  const now = Date.now();
  if (typeof m.x === 'number' && typeof m.y === 'number') desk.cursor = { x: m.x, y: m.y, ts: now };
  if (m.type === 'click' && desk.cursor) desk.clicks.push({ x: desk.cursor.x, y: desk.cursor.y, ts: now, right: m.button === 'right' });
  if (m.type === 'move_rel' && typeof m.dx === 'number') {
    const c = desk.cursor ?? { x: 0.6, y: 0.42, ts: now };
    desk.cursor = { x: Math.max(0, Math.min(1, c.x + (m.dx as number) / 1600)), y: Math.max(0, Math.min(1, c.y + Number(m.dy ?? 0) / 900)), ts: now };
  }
  if (m.type === 'text') desk.typed += String(m.text ?? '');
}

class InputSocket extends FakeSocket {
  start() {
    join('input', this);
  }
  stop() {
    leave('input', this);
  }
  message(m: Body) {
    applyInput(m);
  }
}

class CameraSocket extends FakeSocket {
  dev = Math.max(0, Math.min(CAMERAS.length - 1, Number(this.q.get('device') ?? 0) || 0));
  timer: ReturnType<typeof setInterval> | undefined;
  busy = false;
  c = scratch();
  start() {
    join('camera', this);
    M.visual = { kind: 'camera', index: this.dev };
    this.json({ type: 'info', width: 960, height: 540, fps: 12, mode: 'mjpeg', device: CAMERAS[this.dev].name });
    const tick = async () => {
      if (this.busy || this.readyState !== 1) return;
      this.busy = true;
      renderCamera(this.c, this.dev);
      const b = await toJpeg(this.c, 0.8);
      this.busy = false;
      if (b) this.emit(b);
    };
    void tick();
    this.timer = setInterval(tick, 1000 / 10);
  }
  stop() {
    clearInterval(this.timer);
    leave('camera', this);
  }
}

/** Quiet living-room tone: brown noise floor + now and then a distant TV murmur. */
class MicSocket extends FakeSocket {
  timer: ReturnType<typeof setInterval> | undefined;
  brown = 0;
  lp = 0;
  t = 0;
  tvUntil = 0;
  tvNext = Date.now() + 2500;
  start() {
    join('mic', this);
    this.json({ type: 'info', format: 's16le', sample_rate: 16000, channels: 1, chunk_ms: 40, device: 'Microphone Array (Intel® Smart Sound)', device_rate: 48000 });
    this.timer = setInterval(() => this.chunk(), 40);
  }
  chunk() {
    const now = Date.now();
    if (now > this.tvNext && now > this.tvUntil) {
      this.tvUntil = now + 2500 + Math.random() * 4000;
      this.tvNext = this.tvUntil + 2000 + Math.random() * 5000;
    }
    const tv = now < this.tvUntil;
    const out = new Int16Array(640);
    for (let i = 0; i < 640; i++) {
      this.t += 1 / 16000;
      const white = Math.random() * 2 - 1;
      this.brown = (this.brown + 0.02 * white) / 1.02;
      let s = this.brown * 0.05 + white * 0.0012;
      if (tv) {
        // syllable-rate envelope over band-limited noise ≈ speech heard through a wall
        this.lp += 0.25 * (white - this.lp);
        const env = Math.max(0, Math.sin(this.t * Math.PI * 2 * 3.7) * Math.sin(this.t * Math.PI * 2 * 0.9 + 1));
        s += (white - this.lp) * 0.05 * env + Math.sin(this.t * Math.PI * 2 * 180) * 0.008 * env;
      }
      out[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    }
    this.emit(out.buffer);
  }
  stop() {
    clearInterval(this.timer);
    leave('mic', this);
  }
}

class TalkSocket extends FakeSocket {
  start() {
    join('talk', this);
    this.json({ type: 'info', format: 's16le', sample_rate: 16000, channels: 1, device: 'Speakers (Realtek(R) Audio)', device_rate: 48000 });
  }
  stop() {
    leave('talk', this);
  }
}

export const sockets: MockSocketFactory[] = [
  [/\/stream\/screen/, (u) => new ScreenSocket(u)],
  [/\/stream\/input/, (u) => new InputSocket(u)],
  [/\/stream\/camera/, (u) => new CameraSocket(u)],
  [/\/stream\/mic/, (u) => new MicSocket(u)],
  [/\/stream\/talk/, (u) => new TalkSocket(u, M.talk.size > 0)],
];

// ------------------------------------------------------------------------------------------ topics

export const topics = {
  media,
  audio,
  camera: () => viewer('camera'),
  mic: () => viewer('mic'),
  screen: () => viewer('screen'),
  airpods: pods,
  bluetooth,
};

export const caps = { media: true, audio: true, screen: true, screen_stream: true, input: true, camera: true, mic: true, talkback: true, airpods: true, bluetooth: true, bluetooth_connect: true };

// ------------------------------------------------------------------------------------------ REST

function setDevice(id: string) {
  if (!audio().devices.some((d) => d.id === id)) fail(404, 'No such output device');
  M.output = id;
  publish('audio');
  return { ok: true };
}

function setSession(b: Body) {
  const s = M.sessions.find((x) => x.id === b.id);
  if (!s) fail(404, 'That app is no longer playing audio');
  if (typeof b.volume === 'number') s!.volume = Math.max(0, Math.min(1, b.volume));
  if (typeof b.muted === 'boolean') s!.muted = b.muted;
  publish('audio');
  return { ok: true, session: s };
}

async function btConnect(b: Body, on: boolean) {
  const d = M.bt.find((x) => x.address === b.address);
  if (!d) fail(404, 'Device not found');
  await sleep(on ? 1600 : 700);
  if (on && d!.name.startsWith('WH-1000')) fail(504, "WH-1000XM4 didn't respond. Make sure it's on and nearby.", 'timeout');
  d!.connected = on;
  d!.battery = on ? (d!.name.startsWith('Xbox') ? 92 : d!.name.startsWith('AirPods') ? 79 : 70) : null;
  M.btUpdated = Date.now();
  publish('bluetooth');
  if (d!.name.startsWith('AirPods')) {
    publish('airpods');
    publish('audio');
  }
  return { ok: true, device: d };
}

export const routes: MockRoute[] = [
  ['GET', /^\/media$/, () => media()],
  ['GET', /^\/audio$/, () => audio()],
  ['POST', /^\/audio\/device$/, (b) => setDevice(String(b.id))],
  ['POST', /^\/audio\/session$/, (b) => setSession(b)],
  ['GET', /^\/screen\/monitors$/, () => ({ monitors: MONITORS })],
  ['GET', /^\/camera\/devices$/, () => ({ devices: CAMERAS })],
  ['POST', /^\/input$/, (b) => (applyInput(b), { ok: true })],
  ['POST', /^\/input\/text$/, (b) => (applyInput({ type: 'text', text: b.text }), { ok: true })],
  ['POST', /^\/input\/key$/, () => ({ ok: true })],
  ['POST', /^\/speak$/, async (b) => (await sleep(400 + String(b.text ?? '').length * 30), { ok: true })],
  [
    'POST',
    /^\/apps\/launch$/,
    (b) => {
      if (/spotify/i.test(String(b.name ?? b.id ?? ''))) setTimeout(() => (mediaCmd('play'), publish('media')), 900);
      return { ok: true };
    },
  ],
  ['GET', /^\/airpods$/, () => pods()],
  ['GET', /^\/bluetooth$/, () => bluetooth()],
  ['POST', /^\/bluetooth\/refresh$/, async () => (await sleep(1100), (M.btUpdated = Date.now()), publish('bluetooth'), bluetooth())],
  ['POST', /^\/bluetooth\/connect$/, (b) => btConnect(b, true)],
  ['POST', /^\/bluetooth\/disconnect$/, (b) => btConnect(b, false)],
];

// ------------------------------------------------------------------------------------------ raw (binary + SSE)

const jpeg = (b: Blob | null) => new Response(b, { headers: { 'content-type': 'image/jpeg' } });

const VISION = {
  room: `**Nobody's in view.** It's your living room at night — the floor lamp on the right is on and the window on the left is dark.

- A **ginger cat** is curled up asleep on the left end of the sofa, chin tucked in and tail wrapped round.
- The sofa, cushions and side table look undisturbed; there's a mug on the side table.
- The window is closed and nothing is moving.

Everything looks calm.`,
  roomCat: `Yes — the **ginger cat** is fast asleep on the sofa, curled into a loaf on the left cushion. Its eyes are closed and you can see its side rising and falling, so it's just napping. No food or water bowls are in frame, so I can't tell you about those.`,
  roomSafe: `It looks secure from here: the **window is closed**, the curtains are open, and nothing in the room seems out of place. I can't see the front door from this camera, so I can't confirm it's locked.`,
  desk: `**Your desk is empty** — the office chair is pushed in and nobody's sitting at it.

- The room is dim, lit by the cyan LED strip along the top of the wall and a cool glow from the monitors below.
- Bookshelves on both sides and the blue poster in the middle look the same as usual.
- Nothing is moving.`,
  screen0: `You're on your main monitor (**LG ULTRAGEAR**) with three windows open:

- **VS Code** — \`crates/ao-desktop/src/camera.rs\` in the AlwaysOn repo, on \`stream_camera\`. The terminal shows a clean release build (41 s) and the agent listening on port 8787.
- **Chrome** — GitHub pull requests for *tobin/AlwaysOn*: 2 open; **#128 "web: media, screen & camera pages"** is waiting for review.
- **Spotify** — playing *{track}* by {artist}.

No error dialogs or notifications are showing.`,
  screen0Sum: `**You're in the middle of shipping the camera/screen work for AlwaysOn.**

- Editing the camera streaming loop in \`camera.rs\` — the release build just succeeded and the agent is running.
- PR **#128** is open and needs a review; #127 (per-app volume) is still a draft.
- Music: *{track}* — {artist} on Spotify.

Next step looks like getting #128 reviewed.`,
  screen1: `Your second monitor (**Built-in Display**) shows:

- **Windows Terminal** tailing the \`ao-agent\` log — routine INFO/DEBUG lines (hub clients, system samples, AirPods battery, the miner at ~1.9 kH/s). No warnings or errors.
- A **Sticky Note**: "Ship media pages", "AirPods battery poll", "Renew domain (Fri)", "Call Mom, 7 pm".`,
  screen1Sum: `Background stuff on the laptop screen: the agent log looks healthy (no warnings), and your sticky note has four to-dos — the most time-sensitive is **renewing the domain on Friday**, plus **calling Mom at 7 pm**.`,
  errors: `I don't see any errors. VS Code's status bar shows **0 problems / 0 warnings**, the terminal's last build **finished successfully**, and there are no dialogs or toasts on screen.`,
};

function visionAnswer(b: Body): { text: string; actions: unknown[] } {
  const p = String(b.prompt ?? '').toLowerCase();
  const kind = b.source === 'camera' || b.source === 'screen' ? b.source : M.visual.kind;
  const idx = M.visual.index;
  const m = simMedia();
  const fill = (s: string) => s.replace('{track}', m.title).replace('{artist}', m.artist);
  if (kind === 'camera') {
    if (idx === 1) return { text: VISION.desk, actions: [] };
    if (/cat|pet|dog|animal/.test(p)) return { text: VISION.roomCat, actions: [] };
    if (/safe|window|door|lock|secure/.test(p)) return { text: VISION.roomSafe, actions: [] };
    return { text: VISION.room, actions: [] };
  }
  if (/error|wrong|problem|warning/.test(p)) return { text: VISION.errors, actions: [] };
  const sum = /summar|tl;?dr|what am i doing/.test(p);
  if (idx === 1) return { text: sum ? VISION.screen1Sum : VISION.screen1, actions: [] };
  const actions = m.playing
    ? [{ proposal_id: '', action: 'media.pause', title: 'Pause Spotify', args: {}, reason: 'Music is playing while you work', dangerous: false, status: 'proposed', source: 'vision', created_ms: Date.now() }]
    : [];
  return { text: fill(sum ? VISION.screen0Sum : VISION.screen0), actions: sum ? actions : [] };
}

export const raw: MockRaw[] = [
  ['GET', /^\/camera\/snapshot$/, async (_b, _i, _m, q) => jpeg((await cameraJpeg(Number(q.get('device') ?? 0) || 0, Number(q.get('w') ?? 960) || 960)).blob)],
  ['GET', /^\/screen\/shot$/, async (_b, _i, _m, q) => jpeg((await desktopJpeg(Number(q.get('monitor') ?? 0) || 0, Number(q.get('max_width') ?? 1600) || 1600)).blob)],
  [
    'POST',
    /^\/ai\/vision$/,
    (b, init) => {
      const { text, actions } = visionAnswer(b);
      return sse(async function* (sig) {
        yield ['meta', { request_id: 'v' + Date.now(), model: 'gemini-3-pro' }];
        await sleep(900, sig);
        const words = text.match(/\S+\s*/g) ?? [text];
        for (let i = 0; i < words.length; i += 2) {
          yield ['delta', { text: words.slice(i, i + 2).join('') }];
          await sleep(22 + Math.random() * 30, sig);
        }
        if (actions.length) yield ['actions', actions];
        yield ['done', { text, model: 'gemini-3-pro', latency_ms: 2400, warm: true }];
      }, init.signal);
    },
  ],
];

// ------------------------------------------------------------------------------------------ actions

export const actions: MockAction[] = [
  { id: 'media.play', title: 'Play media', args: null, dangerous: false, run: () => (mediaCmd('play'), publish('media')) },
  { id: 'audio.set_device', title: 'Set output device', args: { id: 'string' }, dangerous: false, run: (a) => setDevice(String(a.id)) },
  { id: 'audio.mic_mute', title: 'Mute microphone', args: { muted: 'bool?' }, dangerous: false, run: (a) => ((S.micMuted = typeof a.muted === 'boolean' ? a.muted : !S.micMuted), publish('audio'), { mic_muted: S.micMuted }) },
  {
    id: 'screen.screenshot',
    title: 'Take a screenshot',
    args: { monitor: 'int?', max_width: 'int?' },
    dangerous: false,
    run: async (a) => {
      const r = await desktopJpeg(Number(a.monitor ?? 0) || 0, Number(a.max_width ?? 1600) || 1600, 0.85);
      return { image: r.c.toDataURL('image/jpeg', 0.85), width: r.width, height: r.height };
    },
  },
  {
    id: 'camera.snapshot',
    title: 'Camera snapshot',
    args: { device: 'int?' },
    dangerous: false,
    run: async (a) => {
      const r = await cameraJpeg(Number(a.device ?? 0) || 0);
      return { image: r.c.toDataURL('image/jpeg', 0.85), width: r.width, height: r.height };
    },
  },
  { id: 'bluetooth.refresh', title: 'Refresh Bluetooth', args: null, dangerous: false, run: async () => (await sleep(900), (M.btUpdated = Date.now()), publish('bluetooth'), bluetooth()) },
];

// ------------------------------------------------------------------------------------------ /ai/ask

const ABOUT: Record<string, string> = {
  'Midnight City': `**"Midnight City"** is the lead single from M83's 2011 double album *Hurry Up, We're Dreaming* — a hazy, neon portrait of a city at night.

- The squealing hook everyone remembers is a heavily processed vocal, not a synth.
- It closes on a big saxophone solo that became the song's signature.

If you like it, try *"Wait"* or *"Outro"* from the same album.`,
  Nights: `**"Nights"** is from Frank Ocean's *Blonde* (2016). It's built around a beat switch exactly at the halfway point — the two halves are deliberately different songs about before and after.

Try *"Pink + White"* or *"Ivy"* next.`,
  Teardrop: `**"Teardrop"** is from Massive Attack's *Mezzanine* (1998), sung by Elizabeth Fraser of Cocteau Twins. The harpsichord-like riff and heartbeat kick make it one of trip-hop's defining tracks — and the *House* theme.`,
  Innerbloom: `**"Innerbloom"** is the nine-and-a-half-minute closer of RÜFÜS DU SOL's *Bloom* (2016). It builds very slowly — the drop lands around the five-minute mark — which is why it's a live-set favourite.`,
  Archangel: `**"Archangel"** is from Burial's *Untrue* (2007). The pitched, chopped vocal samples and crackly UK-garage rhythm are what made the album a landmark of late-night London electronic music.`,
};

export const ask = {
  media: () => {
    const m = simMedia();
    return ABOUT[m.title] ?? `You're listening to **${m.title}** by ${m.artist}, from *${m.album}*, in ${m.app}.`;
  },
};
