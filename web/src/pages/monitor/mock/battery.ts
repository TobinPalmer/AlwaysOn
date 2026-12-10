// Mock: battery — charge-limit REST route, "charge to 100% once" (travel mode), battery health
// history, and the battery AI answers (+ the "Use 60%" proposal for the care insight).
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).
//
// Proposed backend (not in the real agent yet — see the page's report):
//   GET    /perf/charge-limit/once            → ChargeOnce
//   POST   /perf/charge-limit/once {hours=12} → PerfState & { charge_once: ChargeOnce }
//   DELETE /perf/charge-limit/once            → PerfState & { charge_once: ChargeOnce }   (revert now)
//   topic  perf.charge_once                    → ChargeOnce (published on change)
//   GET    /battery/health-history            → { points:[{ts, full_wh, design_wh, cycles}], last_calibrated_ms, report_ms, stats, pack:{chemistry, serial} }
//   topic  battery.adapter                     → Adapter | null (2 s; null when unplugged). Ideally `system.battery.adapter`.
//   GET    /battery/apps                       → BatteryApps (energy share per app over the last / current on-battery session)
//
// Scenario switches for screenshots (hash query, e.g. #/battery?adapter=pd):
//   adapter=pd   a 100 W USB-C PD charger instead of the 240 W ASUS barrel adapter
//   batt=held    battery already at the charge limit (charge on hold)
//   batt=off     unplugged, on battery
//   apps=none    no on-battery session yet

import type { Body, MockRoute } from '$lib/mock/ext';
import { S, perf } from '$lib/mock/sim';
import * as X from '$lib/mock/ext';
import { addTimeline } from './timeline';

// ------------------------------------------------------------------ charge to 100% once

interface Once {
  active: boolean;
  previous: number | null;
  until_ms: number | null;
  started_ms: number | null;
  revert: 'unplug_or_time';
}
const once: Once = { active: false, previous: null, until_ms: null, started_ms: null, revert: 'unplug_or_time' };
/** Has the PC been plugged in since travel mode started? (unplug only counts after a charge) */
let seenPlugged = true;

function clearOnce(reason: string | null) {
  const prev = once.previous;
  once.active = false;
  once.previous = null;
  once.until_ms = null;
  once.started_ms = null;
  if (reason && prev != null) {
    S.chargeLimit = prev;
    if (S.battery > prev && S.plugged) S.battery = prev;
    addTimeline('perf', 'info', `Charge limit back to ${prev}%`, reason);
    X.publish('perf');
    X.publish('system');
  }
  X.publish('perf.charge_once');
}

/** Current state, applying the automatic revert (unplugged after charging, or time's up). */
function onceState(): Once {
  if (once.active) {
    if (S.chargeLimit !== 100) clearOnce(null); // limit changed elsewhere: travel mode is over
    else if (once.until_ms != null && Date.now() >= once.until_ms) clearOnce('“Charge to 100% once” ended after 12 hours');
    else if (!S.plugged && seenPlugged) clearOnce('Unplugged after charging to 100% once');
    else if (S.plugged) seenPlugged = true;
  }
  return { ...once };
}

const perfX = () => ({ ...perf(), charge_once: onceState() });

// ------------------------------------------------------------------ health history

const DAY = 86400e3;
function healthHistory() {
  const now = Date.now();
  const months = 17;
  const design = 90;
  const fullNow = 84.6;
  const cyclesNow = 87;
  const points = [];
  for (let i = months; i >= 0; i--) {
    const k = (months - i) / months; // 0 → 1
    // fast early fade, then slower; small wobble from calibration drift
    const wear = (design - fullNow) * (0.35 * k + 0.65 * Math.sqrt(k));
    const wobble = i > 0 ? Math.sin(i * 1.7) * 0.25 : 0;
    points.push({
      ts: i === 0 ? now : now - i * 30.4 * DAY,
      full_wh: Math.round((design - wear + wobble) * 10) / 10,
      design_wh: design,
      cycles: Math.round(cyclesNow * (0.15 * k + 0.85 * k ** 1.15)),
    });
  }
  return {
    points,
    last_calibrated_ms: now - 41 * DAY,
    report_ms: now - 6 * DAY,
    stats: { window_days: 30, docked_pct: 91, time_at_full_pct: 3, avg_temp_c: 33, peak_temp_c: 41 },
    pack: { chemistry: 'LIon', serial: '0B2C-4417-A3' },
  };
}

// ------------------------------------------------------------------ scenarios (hash query)

const hashQ = () => new URLSearchParams((typeof location !== 'undefined' ? location.hash : '').split('?')[1] ?? '');
let scenarioApplied = false;
function scenario() {
  if (scenarioApplied) return;
  scenarioApplied = true;
  const q = hashQ();
  if (q.get('batt') === 'held') S.battery = S.chargeLimit;
  if (q.get('batt') === 'off') {
    S.plugged = false;
    S.battery = 64;
  }
}
// after every module has evaluated (sim is part of the mock's import cycle)
queueMicrotask(() => {
  try {
    scenario();
  } catch {
    /* mock not active */
  }
});

// ------------------------------------------------------------------ adapter

interface Adapter {
  watts: number;
  name: string;
  kind: 'barrel' | 'usb-c-pd';
  /** what the adapter is supplying right now (W), capped at `watts` */
  drawing_w: number;
  /** what the PC would pull with an unlimited supply (W) */
  demand_w: number;
}

function adapter(): Adapter | null {
  scenario();
  if (!S.plugged) return null;
  const pd = hashQ().get('adapter') === 'pd';
  const charging = S.battery < S.chargeLimit - 0.5;
  // screen, board, RAM and SSD + CPU package + GPU + charging current
  const t = Date.now() / 1000;
  const demand = 21 + S.cpu * 0.9 + (S.minerOn ? 68 : 9) + (charging ? 34 : 0) + Math.sin(t / 7) * 1.5;
  const watts = pd ? 100 : 240;
  return {
    watts,
    name: pd ? 'USB-C charger' : 'ASUS',
    kind: pd ? 'usb-c-pd' : 'barrel',
    drawing_w: Math.round(Math.min(watts, demand) * 10) / 10,
    demand_w: Math.round(demand * 10) / 10,
  };
}

// ------------------------------------------------------------------ apps on battery

interface AppDrain {
  exe: string;
  name: string;
  share_pct: number;
  wh: number;
  /** minutes in the foreground during the session */
  fg_min: number;
}

/** The latest on-battery stretch: matches the system history mock (unplugged 19:15–20:36 each evening). */
function lastSession() {
  const now = new Date();
  const at = (d: Date, h: number, m: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();
  let from = at(now, 19, 15);
  let to = at(now, 20, 36);
  if (now.getTime() < to) {
    const y = new Date(now.getTime() - DAY);
    from = at(y, 19, 15);
    to = at(y, 20, 36);
  }
  return { from, to };
}

const APPS: Omit<AppDrain, 'wh'>[] = [
  { exe: 'chrome.exe', name: 'Google Chrome', share_pct: 31, fg_min: 46 },
  { exe: 'Discord.exe', name: 'Discord', share_pct: 17, fg_min: 22 },
  { exe: 'Code.exe', name: 'Visual Studio Code', share_pct: 14, fg_min: 13 },
  { exe: 'dwm.exe', name: 'Desktop Window Manager', share_pct: 9, fg_min: 0 },
  { exe: 'Spotify.exe', name: 'Spotify', share_pct: 7, fg_min: 2 },
  { exe: 'alwayson-agent.exe', name: 'AlwaysOn', share_pct: 2, fg_min: 0 },
];

function batteryApps() {
  scenario();
  if (hashQ().get('apps') === 'none') return { session: null, apps: [] };
  const live = !S.plugged;
  const s = live ? { from: Date.now() - 38 * 60e3, to: Date.now() } : lastSession();
  const startPct = live ? Math.min(100, Math.round(S.battery) + 15) : 80;
  const endPct = live ? Math.round(S.battery) : 40;
  const drainedPct = startPct - endPct;
  const wh = Math.round(((84.6 * drainedPct) / 100) * 10) / 10;
  const listed = APPS.reduce((a, x) => a + x.share_pct, 0);
  const apps: AppDrain[] = APPS.map((a) => ({ ...a, wh: Math.round(((wh * a.share_pct) / 100) * 10) / 10 }));
  return {
    session: {
      from_ms: s.from,
      to_ms: s.to,
      live,
      start_pct: startPct,
      end_pct: endPct,
      drained_wh: wh,
      avg_w: Math.round((wh / ((s.to - s.from) / 3600e3)) * 10) / 10,
    },
    apps,
    /** screen, Wi-Fi and the OS when no app was responsible */
    other_pct: 100 - listed,
  };
}

// ------------------------------------------------------------------ routes

export const topics = { 'perf.charge_once': () => onceState(), 'battery.adapter': () => adapter() };
// re-evaluated every few seconds so an unplug or the 12 h timer reverts on its own
export const cadence = { 'perf.charge_once': 5000, 'battery.adapter': 2000 };

export const routes: MockRoute[] = [
  [
    'POST',
    /^\/perf\/charge-limit$/,
    (b) => {
      const limit = Number(b.limit);
      if (!Number.isFinite(limit) || limit < 20 || limit > 100) X.fail(400, 'limit must be 20–100');
      if (once.active) clearOnce(null);
      S.chargeLimit = Math.round(limit);
      if (S.battery > S.chargeLimit) S.battery = S.chargeLimit;
      X.publish('perf');
      X.publish('system');
      addTimeline('perf', 'info', `Charge limit set to ${S.chargeLimit}%`, 'ASUS battery care');
      return perfX();
    },
  ],
  ['GET', /^\/perf\/charge-limit\/once$/, () => onceState()],
  [
    'POST',
    /^\/perf\/charge-limit\/once$/,
    (b) => {
      const hours = b.hours == null ? 12 : Number(b.hours);
      if (!Number.isFinite(hours) || hours < 1 || hours > 48) X.fail(400, 'hours must be 1–48');
      if (!once.active) once.previous = S.chargeLimit;
      once.active = true;
      once.started_ms = Date.now();
      once.until_ms = Date.now() + hours * 3600e3;
      seenPlugged = S.plugged;
      S.chargeLimit = 100;
      addTimeline('perf', 'info', 'Charging to 100% once', `Back to ${once.previous}% after unplugging or in ${hours} h`);
      X.publish('perf');
      X.publish('system');
      X.publish('perf.charge_once');
      return perfX();
    },
  ],
  [
    'DELETE',
    /^\/perf\/charge-limit\/once$/,
    () => {
      if (once.active) clearOnce('“Charge to 100% once” cancelled');
      return perfX();
    },
  ],
  ['GET', /^\/battery\/health-history$/, () => healthHistory()],
  ['GET', /^\/battery\/adapter$/, () => adapter()],
  ['GET', /^\/battery\/apps$/, () => batteryApps()],
];

// ------------------------------------------------------------------ AI

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export const ask: Record<string, (body: Body) => string> = {
  battery: () =>
    `Battery health is **94%** after 87 cycles — excellent for a laptop this age. It's holding at **${S.chargeLimit}%** because of the charge limit${S.chargeLimit <= 80 ? ", which is the single best thing you can do for longevity while you're mostly plugged in" : ''}.\n\n${S.chargeLimit > 80 ? 'If you rarely travel, set the limit back to **80%**.' : 'Switch to **100%** the night before a trip, then back again.'}`,
  'battery.care': (body) => {
    const d = (body.data ?? {}) as Record<string, unknown>;
    const health = num(d.health_pct, 94);
    const cycles = num(d.cycles, 87);
    const wear = num(d.wear_pct_per_month, 0.35);
    const years = num(d.years_to_80, 3.5);
    const gain = num(d.years_gain_at_60, 1);
    const atFull = num(d.time_at_full_pct, 3);
    const tempC = num(d.avg_temp_c, 33);
    const limit = num(d.charge_limit, S.chargeLimit);
    const yrs = (y: number) => (y >= 10 ? 'well over 10 years' : `~${y.toFixed(1).replace(/\.0$/, '')} years`);
    const first = `At **${wear.toFixed(2)}% wear a month** (${Math.round(health)}% after ${cycles} cycles) you'll reach 80% health in **${yrs(years)}**.`;
    const second =
      limit > 60
        ? ` Keeping **60%** while docked would add **~${gain.toFixed(1).replace(/\.0$/, '')} year${gain >= 1.5 ? 's' : ''}** — it's on AC most of the time, so you'd barely notice.`
        : ' The 60% limit is already the gentlest setting for a PC that stays on the desk.';
    const third = `\n\nTime at 100% is low (${atFull}%) and it averages **${Math.round(tempC)}°C**, ${tempC >= 40 ? 'which is warm — heat ages cells faster than cycles do.' : 'which is comfortable for the cells.'}`;
    return first + second + third;
  },
  'battery.apps': (body) => {
    const d = (body.data ?? {}) as { apps?: { name: string; share_pct: number; fg_min?: number | null }[]; other_pct?: number };
    const apps = d.apps ?? [];
    const top = apps[0];
    const bg = apps.find((a) => a.fg_min === 0 && a.share_pct >= 5);
    if (!top) return 'There is no on-battery session to look at yet.';
    return `**${top.name}** used the most battery (${Math.round(top.share_pct)}%), mostly while it was on screen — video and many open tabs keep the GPU and Wi-Fi busy.${bg ? ` **${bg.name}** took ${Math.round(bg.share_pct)}% without being on screen; that's normal for Windows' compositor, but it grows with a high refresh rate.` : ''}\n\nOn battery, switching to **Silent** mode and closing Discord's overlay would add roughly 20 minutes.`;
  },
};
