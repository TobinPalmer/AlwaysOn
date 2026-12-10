// Control tab (core polish) mock. Everything here is a BACKEND GAP the Control tab designs against
// (ext/control.ts already serves /perf, /perf/curves*, /power/*, so none of those are repeated):
//
//   GET  /perf/fan-boost          → {active, until_ms, minutes}
//   POST /perf/fan-boost          {minutes 1..60} → same   (agent applies the Full Speed curve to the
//                                  hardware only and restores the saved curve on expiry/mode change/reboot)
//   POST /perf/fan-boost/stop     → same (inactive)
//   GET  /desktop/dnd             → {enabled, until_ms|null}
//   POST /desktop/dnd             {enabled, minutes?} → same
//   GET  /display/night-light     → {enabled, strength 0..1}
//   POST /display/night-light     {enabled, strength?} → same
//   POST /stream/{camera|mic|screen}/stop → {ok, stopped: string[]}  (disconnects every viewer of that
//                                  stream and closes the device; the topic publishes inactive)
//   caps: dnd, night_light
//   ask['fans.control'|'perf.control']  "Why is the fan loud?" answered FROM body.data (the live snapshot
//                                  Control.svelte builds: temps, RPM, top processes, mode, boost, miner).
//
// NOT gaps (real agent API, served by other mocks — the Control tab uses these shapes as-is):
//   power.scheduled {action, at_ms, in_s, delay_s, scheduled_ms}  (crates/ao-system/src/power.rs;
//                                  POST /power/{op} {delay_s?} — pages/control/mock/power.ts)
//   GET /power/plans · POST /power/plan {id}  (Performance module's power plans — same mock)
//   POST /audio/session {id, volume?, muted?}  (Volume module's per-app sliders — ext/media.ts)
//   POST /audio/device {id}               (Volume module's output picker — ext/media.ts)
//   POST /display/night-light {enabled, strength}  (Brightness module's warmth slider — below)
//
// Demo hook (mock only): `#/control?demo=privacy` makes a second device appear to be watching the
// camera and listening to the mic, so the privacy sheet has something to show.
// `demo=sched` (any route) schedules a restart ~4½ min out through the control area's own
// POST /power/restart mock (pages/control/mock/power.ts) so the scheduled-power pill shows.
import type { MockRoute, Body } from '../ext';
import { fail, publish, sleep } from '../ext';
import type { ViewerState } from '$lib/types/desktop';
import { routes as powerRoutes } from '$pages/control/mock/power';

const C = {
  boost: { active: false, until_ms: null as number | null, minutes: null as number | null },
  dnd: { enabled: true, until_ms: null as number | null },
  night: { enabled: false, strength: 0.45 },
  demo: { camera: [] as string[], mic: [] as string[], screen: [] as string[] },
  since: { camera: 0, mic: 0, screen: 0 },
};
// DND on until 10 PM tonight (or +2 h if it's already late)
{
  const d = new Date();
  d.setHours(22, 0, 0, 0);
  C.dnd.until_ms = d.getTime() > Date.now() + 30 * 60e3 ? d.getTime() : Date.now() + 2 * 3600e3;
}

const boost = () => {
  if (C.boost.active && C.boost.until_ms && C.boost.until_ms <= Date.now()) C.boost = { active: false, until_ms: null, minutes: null };
  return { ...C.boost };
};

type Kind = 'camera' | 'mic' | 'screen';
const demoState = (k: Kind): ViewerState => {
  const v: ViewerState = { active: C.demo[k].length > 0, viewers: [...C.demo[k]], since_ms: C.demo[k].length ? C.since[k] : null };
  if (k === 'screen') v.controllers = [];
  if (k === 'mic') v.talkback = [];
  return v;
};

if (typeof location !== 'undefined' && /[?&]demo=privacy/.test(location.hash)) {
  C.demo.camera = ['Living Room iPad'];
  C.demo.mic = ['Living Room iPad', 'Pixel 8'];
  C.since.camera = Date.now() - 14 * 60e3;
  C.since.mic = Date.now() - 3 * 60e3;
  // keep re-publishing for a few seconds so it lands after the page subscribes
  let n = 0;
  const id = setInterval(() => {
    for (const k of ['camera', 'mic'] as Kind[]) if (C.demo[k].length) publish(k, demoState(k));
    if (++n > 8) clearInterval(id);
  }, 700);
}

if (typeof location !== 'undefined' && /[?&]demo=sched/.test(location.hash)) {
  // reuse the control area's scheduling mock (no duplicate /power routes here)
  setTimeout(() => {
    const path = '/power/restart';
    const r = powerRoutes.find(([m, re]) => m === 'POST' && re.test(path));
    if (r) void Promise.resolve(r[2]({ delay_s: 272 }, path.match(r[1])!, new URLSearchParams())).catch(() => {});
  }, 400);
}

// ------------------------------------------------------------------ "Why is the fan loud?"
interface Snap {
  perf_mode?: string | null;
  fan_boost?: boolean;
  custom_curve?: boolean;
  fans?: { name: string; rpm: number }[];
  cpu?: { usage_pct: number; temp_c: number | null } | null;
  gpu?: { name: string; usage_pct: number | null; temp_c: number | null; power_w: number | null } | null;
  top_cpu?: { name: string; cpu_pct: number }[];
  miner?: { state: string; hashrate: string | null } | null;
}

function fanAnswer(body: Body): string {
  const s = (body.data ?? {}) as Snap;
  const fans = s.fans ?? [];
  const max = fans.reduce((a, f) => Math.max(a, f.rpm), 0);
  const fanTxt = fans.length ? fans.map((f) => `${f.name} ${f.rpm.toLocaleString()} rpm`).join(', ') : 'no fan sensors';
  const gpuT = s.gpu?.temp_c ?? null;
  const cpuT = s.cpu?.temp_c ?? null;
  const top = (s.top_cpu ?? []).filter((p) => p.cpu_pct >= 3).slice(0, 3);
  const mining = s.miner?.state === 'mining';
  const causes: string[] = [];
  if (s.fan_boost) causes.push('**Fan Boost is on** — the fans are pinned to the Full Speed curve until it ends');
  if (s.perf_mode === 'turbo') causes.push('**Turbo mode** raises power limits and uses a steeper fan curve');
  if (mining) causes.push(`**the miner is running**${s.miner?.hashrate ? ` (${s.miner.hashrate})` : ''}, keeping the GPU${s.gpu?.usage_pct != null ? ` at ${Math.round(s.gpu.usage_pct)}%` : ''}${s.gpu?.power_w ? ` and ${Math.round(s.gpu.power_w)} W` : ''}`);
  if (gpuT != null && gpuT >= 70) causes.push(`the GPU is warm at **${Math.round(gpuT)}°C**`);
  if (cpuT != null && cpuT >= 75) causes.push(`the CPU is at **${Math.round(cpuT)}°C**`);
  if (top.length && (s.cpu?.usage_pct ?? 0) >= 25) causes.push(`${top.map((p) => `${p.name} (${p.cpu_pct}%)`).join(', ')} ${top.length === 1 ? 'is' : 'are'} using the CPU`);
  const loud = max >= 2400 || !!s.fan_boost;
  const lead = loud
    ? `Your fans are working hard — ${fanTxt}.`
    : `Your fans are fairly quiet right now — ${fanTxt}.`;
  const why = causes.length
    ? ` That's because ${causes.length === 1 ? causes[0] : causes.slice(0, -1).join('; ') + '; and ' + causes.at(-1)}.`
    : ` Temperatures are normal (CPU ${cpuT ?? '—'}°C, GPU ${gpuT ?? '—'}°C), so nothing is pushing them.`;
  const tips: string[] = [];
  if (s.fan_boost) tips.push('End Fan Boost from the Fans tile if you only needed a quick cool-down');
  if (s.perf_mode && s.perf_mode !== 'silent') tips.push('Switch to **Silent** — it caps power and uses a gentler fan curve (about 400 rpm lower)');
  if (mining) tips.push('Pause the miner while you need quiet; the GPU fan will settle within a minute');
  if (s.custom_curve) tips.push('Your custom fan curve is active — open Performance to flatten its middle points');
  const tail = tips.length ? `\n\n${tips.map((t) => `- ${t}`).join('\n')}` : '';
  return `${lead}${why}${tail}`;
}

export const ask: Record<string, (body: Body) => string> = {
  'fans.control': fanAnswer,
  'perf.control': fanAnswer,
};

export const caps = { dnd: true, night_light: true };

export const routes: MockRoute[] = [
  ['GET', /^\/perf\/fan-boost$/, () => boost()],
  [
    'POST',
    /^\/perf\/fan-boost$/,
    async (b) => {
      const minutes = Math.round(Number(b.minutes ?? 15));
      if (!(minutes >= 1 && minutes <= 60)) fail(400, 'minutes must be 1–60');
      await sleep(350);
      C.boost = { active: true, until_ms: Date.now() + minutes * 60e3, minutes };
      return boost();
    },
  ],
  [
    'POST',
    /^\/perf\/fan-boost\/stop$/,
    async () => {
      await sleep(250);
      C.boost = { active: false, until_ms: null, minutes: null };
      return boost();
    },
  ],
  ['GET', /^\/desktop\/dnd$/, () => ({ ...C.dnd })],
  [
    'POST',
    /^\/desktop\/dnd$/,
    async (b) => {
      await sleep(220);
      const enabled = !!b.enabled;
      const minutes = Number(b.minutes ?? 0);
      C.dnd = { enabled, until_ms: enabled && minutes > 0 ? Date.now() + minutes * 60e3 : null };
      return { ...C.dnd };
    },
  ],
  ['GET', /^\/display\/night-light$/, () => ({ ...C.night })],
  [
    'POST',
    /^\/display\/night-light$/,
    async (b) => {
      await sleep(220);
      C.night = { enabled: !!b.enabled, strength: typeof b.strength === 'number' ? Math.max(0, Math.min(1, b.strength)) : C.night.strength };
      return { ...C.night };
    },
  ],
  [
    'POST',
    /^\/stream\/(camera|mic|screen)\/stop$/,
    async (_b, m) => {
      const k = m[1] as Kind;
      await sleep(400);
      const stopped = [...C.demo[k]];
      C.demo[k] = [];
      // demo viewers go away; real (this phone's) streams are owned by ext/media.ts → publish its value
      publish(k, stopped.length ? demoState(k) : undefined);
      return { ok: true, stopped };
    },
  ],
];
