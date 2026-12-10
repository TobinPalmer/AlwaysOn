// Mock for the control "extras": Display (per-monitor brightness / refresh / HDR, panel power saver,
// Advanced Optimus; the MUX itself stays on /perf/gpu-mode), keyboard lighting (Aura modes,
// colour, level, speed) and Slash lid lighting, plus the streamed AI "optimize for battery" and
// "describe a look" answers. Reference PC: ROG Zephyrus G16 (GU605, 2024) — 16″ 2560×1600 240 Hz
// OLED (G-SYNC, DisplayHDR True Black 500), single-zone white-to-RGB backlight, Slash LED lid strip,
// plus an LG UltraGear 27GP850 on HDMI.
//
// Backend gaps mocked here (see the extras report): GET /display `monitors[]` + `advanced_optimus`,
// `monitor` on POST /display/brightness (DDC/CI), POST /display/refresh, /display/hdr,
// /display/auto-refresh, /display/advanced-optimus, GET/POST /lighting, POST /lighting/lid,
// topics `display` (superset) and `lighting`, caps display_modes / hdr / gpu_mux / lighting /
// lid_lighting.
import { fail, publish, sleep, type Body, type MockAction, type MockRoute } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import type { AuraLevel, AuraMode, AuraSpeed, DisplayConfig, DisplayMonitor, LightingState } from '$pages/control/extras/types';

const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);
const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

// ============================================================================ display

const external: DisplayMonitor = {
  id: 'DISPLAY2',
  name: 'LG UltraGear 27GP850',
  internal: false,
  primary: false,
  width: 2560,
  height: 1440,
  size_in: 27,
  panel: 'IPS',
  brightness: 0.6,
  brightness_via: 'ddc',
  hz: 165,
  modes: [60, 120, 144, 165],
  vrr: 'G-SYNC Compatible',
  hdr_supported: true,
  hdr: false,
  auto_hz: null,
};
const internal = {
  id: 'DISPLAY1',
  name: 'Built-in Display',
  hz: 240,
  hdr: false,
  auto_hz: true as boolean,
};
const optimus = { supported: true, enabled: false };

function monitors(): DisplayMonitor[] {
  return [
    {
      id: internal.id,
      name: internal.name,
      internal: true,
      primary: true,
      width: 2560,
      height: 1600,
      size_in: 16,
      panel: 'OLED',
      brightness: r2(S.brightness),
      brightness_via: 'wmi',
      hz: internal.hz,
      modes: [60, 165, 240],
      vrr: 'G-SYNC',
      hdr_supported: true,
      hdr: internal.hdr,
      auto_hz: internal.auto_hz,
    },
    { ...external },
  ];
}
const display = (): DisplayConfig => ({ brightness: r2(S.brightness), monitors: monitors(), advanced_optimus: { ...optimus } });

function monitorArg(b: Body): DisplayMonitor {
  const id = b.monitor == null ? internal.id : String(b.monitor);
  const m = monitors().find((x) => x.id === id);
  if (!m) fail(404, `no monitor ${id}`);
  return m!;
}
function changedDisplay() {
  later(() => publish('display'));
}

// ============================================================================ lighting

const SLASH_ANIMATIONS = [
  ['static', 'Static'], ['bounce', 'Bounce'], ['slash', 'Slash'], ['loading', 'Loading'], ['bitstream', 'Bit Stream'],
  ['transmission', 'Transmission'], ['flow', 'Flow'], ['flux', 'Flux'], ['phantom', 'Phantom'], ['spectrum', 'Spectrum'],
  ['hazard', 'Hazard'], ['interfacing', 'Interfacing'], ['ramp', 'Ramp'], ['gameover', 'Game Over'], ['start', 'Start'], ['buzzer', 'Buzzer'],
].map(([id, label]) => ({ id, label }));

const L: LightingState = {
  supported: true,
  zones: 1,
  mode: 'static',
  modes: ['static', 'breathing', 'cycle', 'rainbow', 'strobe', 'off'],
  color: '#ff7a1a',
  brightness: 2,
  speed: 'medium',
  battery_off: true,
  lid: { kind: 'slash', enabled: true, animation: 'flow', animations: SLASH_ANIMATIONS, brightness: 2, battery_off: true },
};
const lighting = (): LightingState => ({ ...L, modes: [...L.modes], lid: L.lid ? { ...L.lid } : null });

const MODES: AuraMode[] = ['static', 'breathing', 'cycle', 'rainbow', 'strobe', 'off'];
const SPEEDS: AuraSpeed[] = ['slow', 'medium', 'fast'];
function setLighting(b: Body): LightingState {
  if (b.mode != null) {
    const m = String(b.mode) as AuraMode;
    if (!MODES.includes(m)) fail(400, `unknown mode ${m}`);
    L.mode = m;
  }
  if (b.color != null) {
    const c = String(b.color).toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(c)) fail(400, 'color must be #rrggbb');
    L.color = c;
  }
  if (b.brightness != null) {
    const n = Number(b.brightness);
    if (![0, 1, 2, 3].includes(n)) fail(400, 'brightness must be 0–3');
    L.brightness = n as AuraLevel;
  }
  if (b.speed != null) {
    const s = String(b.speed) as AuraSpeed;
    if (!SPEEDS.includes(s)) fail(400, `unknown speed ${s}`);
    L.speed = s;
  }
  if (b.battery_off != null) L.battery_off = !!b.battery_off;
  later(() => publish('lighting'));
  return lighting();
}
function setLid(b: Body): LightingState {
  if (!L.lid) fail(501, 'no lid lighting on this PC');
  const lid = L.lid!;
  if (b.enabled != null) lid.enabled = !!b.enabled;
  if (b.animation != null) {
    const a = String(b.animation);
    if (!lid.animations.some((x) => x.id === a)) fail(400, `unknown animation ${a}`);
    lid.animation = a;
  }
  if (b.brightness != null) {
    const n = Number(b.brightness);
    if (![1, 2, 3].includes(n)) fail(400, 'brightness must be 1–3');
    lid.brightness = n as 1 | 2 | 3;
  }
  if (b.battery_off != null) lid.battery_off = !!b.battery_off;
  later(() => publish('lighting'));
  return lighting();
}

// ============================================================================ wiring

export const caps = { display_modes: true, hdr: true, gpu_mux: true, lighting: true, lid_lighting: true };
export const topics = { display, lighting };
export const cadence = { lighting: 0 };

export const routes: MockRoute[] = [
  ['GET', /^\/display$/, async () => (await sleep(180), display())],
  [
    'POST',
    /^\/display\/brightness$/,
    async (b) => {
      const m = monitorArg(b);
      if (m.brightness == null) fail(501, `${m.name} can't be dimmed from here`);
      const v = r2(clamp01(Number(b.value)));
      if (!Number.isFinite(v)) fail(400, 'value must be 0..1');
      if (m.internal) S.brightness = v;
      else {
        await sleep(90); // DDC/CI is slow
        external.brightness = v;
      }
      changedDisplay();
      return { ok: true, brightness: v, monitor: m.id };
    },
  ],
  [
    'POST',
    /^\/display\/refresh$/,
    async (b) => {
      const m = monitorArg(b);
      const hz = Number(b.hz);
      if (!m.modes.includes(hz)) fail(400, `${m.name} doesn't support ${hz} Hz at this resolution`);
      await sleep(650); // mode set: the panel blanks for a moment
      if (m.internal) internal.hz = hz;
      else external.hz = hz;
      changedDisplay();
      return display();
    },
  ],
  [
    'POST',
    /^\/display\/hdr$/,
    async (b) => {
      const m = monitorArg(b);
      if (!m.hdr_supported) fail(501, `${m.name} doesn't support HDR`);
      await sleep(900);
      if (m.internal) internal.hdr = !!b.on;
      else external.hdr = !!b.on;
      changedDisplay();
      return display();
    },
  ],
  [
    'POST',
    /^\/display\/auto-refresh$/,
    async (b) => {
      const m = monitorArg(b);
      if (m.auto_hz == null) fail(501, `${m.name} has no panel power saver`);
      await sleep(200);
      internal.auto_hz = !!b.enabled;
      changedDisplay();
      return display();
    },
  ],
  [
    'POST',
    /^\/display\/advanced-optimus$/,
    async (b) => {
      await sleep(400);
      optimus.enabled = !!b.enabled;
      changedDisplay();
      return display();
    },
  ],
  ['GET', /^\/lighting$/, async () => (await sleep(160), lighting())],
  ['POST', /^\/lighting$/, async (b) => (await sleep(120), setLighting(b))],
  ['POST', /^\/lighting\/lid$/, async (b) => (await sleep(140), setLid(b))],
];

export const actions: MockAction[] = [
  { id: 'display.set_refresh', title: 'Set refresh rate', args: { monitor: 'string?', hz: 'number' }, dangerous: false, run: (a) => ((internal.hz = Number(a.hz)), changedDisplay(), display()) },
  { id: 'display.set_hdr', title: 'Turn HDR on or off', args: { monitor: 'string?', on: 'bool' }, dangerous: false, run: (a) => ((internal.hdr = !!a.on), changedDisplay(), display()) },
  { id: 'lighting.set', title: 'Set keyboard lighting', args: { mode: 'string?', color: 'string?', brightness: 'number?', speed: 'string?' }, dangerous: false, run: (a) => setLighting(a) },
];

// ============================================================================ AI

const hz = (n: number) => `${n} Hz`;
const pct = (n: number) => `${Math.round(n * 100)}%`;

function optimizeAnswer(b: Body): string {
  const goal = String((b.data as { goal?: string } | undefined)?.goal ?? 'battery');
  const ms = monitors();
  const panel = ms[0];
  const changes: unknown[] = [];
  const bullets: string[] = [];
  if (goal === 'performance') {
    if (panel.hz < 240) {
      changes.push({ kind: 'refresh', monitor: panel.id, hz: 240 });
      bullets.push(`- **Built-in display → 240 Hz.** The OLED's full refresh rate, with G-SYNC smoothing out frame drops.`);
    }
    if (external.hz < 165) {
      changes.push({ kind: 'refresh', monitor: external.id, hz: 165 });
      bullets.push(`- **UltraGear → 165 Hz.** It's running below its native rate.`);
    }
    if (S.gpuMode !== 'ultimate') {
      changes.push({ kind: 'mux', mode: 'ultimate' });
      bullets.push(`- **Graphics → dGPU direct.** The RTX 4070 drives the panel itself — about 5–10% more frames in games. Needs a restart.`);
    }
    const text = `For gaming, three things matter here.\n\n${bullets.join('\n') || '- Everything is already set for the fastest frames.'}\n\nYou're plugged in, so battery life isn't a concern.`;
    return changes.length ? `${text}\n\n\`\`\`json\n${JSON.stringify({ changes })}\n\`\`\`` : text;
  }
  if ((panel.brightness ?? 0) > 0.55) {
    const v = 0.5;
    changes.push({ kind: 'brightness', monitor: panel.id, value: v });
    bullets.push(`- **Brightness ${pct(panel.brightness ?? 0)} → ${pct(v)}.** The OLED is the biggest single draw after the GPU; this saves about 2.5 W.`);
  }
  if (panel.hz > 60) {
    changes.push({ kind: 'refresh', monitor: panel.id, hz: 60 });
    bullets.push(`- **Refresh ${hz(panel.hz)} → 60 Hz.** Fine for documents and video, and worth roughly 1.5 W.`);
  }
  if (panel.hdr) {
    changes.push({ kind: 'hdr', monitor: panel.id, on: false });
    bullets.push(`- **HDR off.** HDR keeps the panel near peak brightness in highlights.`);
  }
  if (panel.auto_hz === false) {
    changes.push({ kind: 'auto_hz', monitor: panel.id, enabled: true });
    bullets.push(`- **Turn on “60 Hz on battery”** so this happens on its own next time.`);
  }
  if (S.gpuMode === 'ultimate') {
    changes.push({ kind: 'mux', mode: 'standard' });
    bullets.push(`- **Graphics → Hybrid.** In dGPU-direct mode the RTX 4070 can never sleep — that alone costs 8–10 W. Needs a restart.`);
  }
  if (!changes.length) return `Your displays are already set up for battery life: ${pct(panel.brightness ?? 0)} brightness, ${hz(panel.hz)}, HDR off and the dGPU free to sleep.\n\nNothing to change.`;
  const saved = changes.length >= 3 ? 'about **1 h 40 min**' : 'around **40 minutes**';
  return `Here's what I'd change to stretch the battery — ${saved} more on a typical work day.\n\n${bullets.join('\n')}\n\nThe external monitor runs on its own power, so I left it alone.\n\n\`\`\`json\n${JSON.stringify({ changes })}\n\`\`\``;
}

function explainDisplay(): string {
  const ms = monitors();
  const p = ms[0];
  return `Your built-in **16″ OLED** is at ${pct(p.brightness ?? 0)} and ${hz(p.hz)}${p.hdr ? ' with HDR on' : ''}. ${p.auto_hz ? 'It drops to 60 Hz on its own when you unplug.' : 'It stays at this rate on battery too.'}\n\nThe **LG UltraGear** is at ${hz(external.hz)} over HDMI; its brightness goes over DDC/CI, so changes take a moment to land.\n\nGraphics is in **${S.gpuMode === 'ultimate' ? 'dGPU direct' : 'Hybrid'}** mode${S.gpuMode === 'ultimate' ? ' — best for games, but the RTX 4070 stays awake and drains the battery quickly.' : ' — the Intel graphics drive the panel and the RTX 4070 wakes only for games.'}`;
}

const LOOKS: { re: RegExp; look: { mode: AuraMode; color: string; brightness: AuraLevel; speed: AuraSpeed; name: string }; why: string }[] = [
  { re: /night|late|dark|sleep|bed|dim/i, look: { mode: 'static', color: '#ff8a3d', brightness: 1, speed: 'slow', name: 'Late night' }, why: 'A low, warm amber is easy on the eyes in a dark room and won’t light up the walls.' },
  { re: /focus|work|calm|study|read/i, look: { mode: 'static', color: '#f4f1ea', brightness: 2, speed: 'slow', name: 'Focus' }, why: 'Steady warm white reads the legends clearly without colour pulling your attention.' },
  { re: /ocean|sea|water|chill|relax|blue/i, look: { mode: 'breathing', color: '#2fb8e8', brightness: 2, speed: 'slow', name: 'Tide' }, why: 'A slow breathing cyan feels like water — calm, but alive.' },
  { re: /game|gaming|fps|party|rgb|wild|fun|stream/i, look: { mode: 'rainbow', color: '#ff3b30', brightness: 3, speed: 'medium', name: 'Game on' }, why: 'A full rainbow wave at high brightness — the classic ROG look. Medium speed stays lively without being frantic.' },
  { re: /fire|lava|warm|sunset|red/i, look: { mode: 'breathing', color: '#ff4a1c', brightness: 3, speed: 'medium', name: 'Ember' }, why: 'A deep red-orange that breathes like coals. Bright enough to stand out on stage or stream.' },
  { re: /forest|nature|green|matrix/i, look: { mode: 'static', color: '#34c759', brightness: 2, speed: 'slow', name: 'Forest' }, why: 'A clean green that matches the Slash lid’s glow without fighting it.' },
];

function designAnswer(b: Body): string {
  const goal = String((b.data as { goal?: string } | undefined)?.goal ?? b.question ?? '');
  const hit = LOOKS.find((l) => l.re.test(goal)) ?? { look: { mode: 'breathing' as AuraMode, color: '#5ac8fa', brightness: 2 as AuraLevel, speed: 'slow' as AuraSpeed, name: 'Soft glow' }, why: 'Nothing too loud: a soft sky blue that breathes slowly, at medium brightness.' };
  return `**${hit.look.name}.** ${hit.why}\n\n\`\`\`json\n${JSON.stringify(hit.look)}\n\`\`\``;
}

function explainLighting(): string {
  const l = L;
  const lid = l.lid;
  return `The keyboard is on **${l.mode === 'off' ? 'Off' : l.mode}**${l.mode === 'static' || l.mode === 'breathing' || l.mode === 'strobe' ? ` in ${l.color}` : ''} at ${['off', 'low', 'medium', 'high'][l.brightness]} brightness. It's a single-zone backlight, so effects apply to the whole deck at once.\n\n${lid ? `The **Slash** strip on the lid is ${lid.enabled ? `playing “${lid.animations.find((a) => a.id === lid.animation)?.label}”` : 'off'}.` : ''}${l.battery_off ? ' Both go dark on battery to save power.' : ''}`;
}

export const ask = {
  display: () => explainDisplay(),
  'display.optimize': optimizeAnswer,
  lighting: () => explainLighting(),
  'lighting.design': designAnswer,
};
