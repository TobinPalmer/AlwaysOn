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

import type { Body, MockRoute } from '$lib/mock/ext';
import type { Proposal } from '$lib/types/ai';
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

// ------------------------------------------------------------------ routes

export const topics = { 'perf.charge_once': () => onceState() };
// re-evaluated every few seconds so an unplug or the 12 h timer reverts on its own
export const cadence = { 'perf.charge_once': 5000 };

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
};

/** Proposals for /ai/ask by topic prefix (merged by lib/mock/ext/monitor.ts; consumed once ext.ts/index.ts support it). */
export const askActions: Record<string, (body: Body) => Proposal[]> = {
  'battery.care': () =>
    S.chargeLimit > 60
      ? [
          X.registerProposal({
            proposal_id: '',
            action: 'perf.set_charge_limit',
            title: 'Use 60%',
            args: { limit: 60 },
            reason: 'Keeps the cells at a low-stress level while the PC is docked.',
            dangerous: false,
            status: 'proposed',
            source: 'ask',
            created_ms: Date.now(),
          } as Proposal),
        ]
      : [],
};
