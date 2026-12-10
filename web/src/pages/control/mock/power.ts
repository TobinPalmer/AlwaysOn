// Mock for Power: scheduling (with original delay for progress), keep-awake, Windows power plans,
// and the wake/uptime info the agent doesn't report yet (backend gaps: `power.wake`,
// POST /power/wake-timer, `require_idle_s` / `wake_at_ms` on delayed ops).
import type { PowerOp, PowerPlans } from '$lib/types/system';
import { fail, publish, type Body, type MockAction, type MockRoute } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';
import type { PowerX, WakeInfo, RebootInfo, MemTrend, KeepUntil, WolTest } from '$pages/control/power';

const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);
const changed = () => later(() => publish('power', power()));

// ---------------------------------------------------------------- schedule extras
let schedExtra: { delay_s: number; scheduled_ms: number; require_idle_s: number | null; wake_at_ms: number | null } | null = null;
let awakeDisplay = false;

// ---------------------------------------------------------------- wake (gap)
const at = (h: number, m: number, dayOffset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
// last woke this morning at 6:58 from the AlwaysOn wake timer (or yesterday if it's before that)
const wokeAt = at(6, 58, new Date().getHours() * 60 + new Date().getMinutes() < 6 * 60 + 58 ? -1 : 0);
let wakeTimer: WakeInfo['timer'] = null;
function wake(): WakeInfo {
  return {
    last_wake: { ts: wokeAt, source: 'wake_timer', detail: 'AlwaysOn wake timer' },
    last_sleep_ms: wokeAt - (8 * 3600 + 21 * 60) * 1000,
    wol: { supported: true, armed: true, iface: 'Ethernet (Realtek 2.5GbE)', mac: '3C:7C:3F:A1:5E:09', from_off: true, relay: 'Pi-hole (raspberrypi.lan)' },
    timers_allowed: true,
    timer: wakeTimer && wakeTimer.at_ms > Date.now() ? wakeTimer : null,
    others: [{ at_ms: at(3, 0, 1), label: 'Windows Update · Automatic maintenance' }],
  };
}

// ---------------------------------------------------------------- restart signals (gaps: power.reboot, power.mem_trend)
const reboot: RebootInfo = {
  pending: true,
  reasons: ['windows_update', 'cbs'],
  since_ms: Date.now() - (2 * 86400 + 5 * 3600) * 1000,
  updates: ['2026-12 Cumulative Update for Windows 11 (KB5048685)', 'Security Intelligence Update for Defender (KB2267602)', 'NVIDIA – Display – 566.36'],
};
const memTrend = (): MemTrend => ({
  pct_per_day: 4.1,
  since_ms: Date.now() - 3 * 86400e3,
  now_pct: 71,
  top: [{ name: 'chrome.exe', grew_mb: 2380 }, { name: 'Discord.exe', grew_mb: 910 }],
});

// ---------------------------------------------------------------- keep awake until (gap: `until` on POST /power/keep-awake)
let awakeUntil: KeepUntil | null = null;

function power(): PowerX {
  const base = sim.power();
  if (S.scheduled && S.scheduled.at_ms <= Date.now()) {
    S.scheduled = null;
    schedExtra = null;
  }
  return {
    ...base,
    scheduled:
      S.scheduled && schedExtra
        ? { ...S.scheduled, in_s: Math.max(0, Math.round((S.scheduled.at_ms - Date.now()) / 1000)), delay_s: schedExtra.delay_s, scheduled_ms: schedExtra.scheduled_ms, require_idle_s: schedExtra.require_idle_s, wake_at_ms: schedExtra.wake_at_ms }
        : null,
    keep_awake: { ...base.keep_awake, display: S.keepAwake && awakeDisplay, until: S.keepAwake ? awakeUntil : null },
    wake: wake(),
    reboot,
    mem_trend: memTrend(),
  };
}

function powerOp(op: PowerOp, b: Body) {
  const delay = Math.round(Number(b.delay_s ?? 0));
  if (delay > 0) {
    if (delay > 7 * 86400) fail(400, 'delay_s must be at most 7 days');
    S.scheduled = { action: op, at_ms: Date.now() + delay * 1000, in_s: delay };
    const wakeAt = (op === 'sleep' || op === 'hibernate') && b.wake_at_ms ? Number(b.wake_at_ms) : null;
    schedExtra = { delay_s: delay, scheduled_ms: Date.now(), require_idle_s: b.require_idle_s ? Number(b.require_idle_s) : null, wake_at_ms: wakeAt };
    if (wakeAt) wakeTimer = { at_ms: wakeAt, label: 'AlwaysOn wake timer' };
    changed();
    return { ...power(), ok: true };
  }
  if ((op === 'sleep' || op === 'hibernate') && b.wake_at_ms) wakeTimer = { at_ms: Number(b.wake_at_ms), label: 'AlwaysOn wake timer' };
  return { ok: true, action: op, scheduled: false };
}

// ---------------------------------------------------------------- power plans (real: GET /power/plans, POST /power/plan)
const PLANS = [
  { id: '381b4222-f694-41f0-9685-ff5bb260df2e', name: 'Balanced' },
  { id: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', name: 'High performance' },
  { id: 'e9a42b02-d5df-448d-aa00-03f14749eb61', name: 'Ultimate Performance' },
  { id: 'a1841308-3541-4fab-bc81-f71556f20b4a', name: 'Power saver' },
];
let activePlan = PLANS[0].id;
const plans = (): PowerPlans => ({ plans: PLANS.map((p) => ({ ...p, active: p.id === activePlan })), active: activePlan });
function setPlan(b: Body) {
  const q = String(b.id ?? '').toLowerCase();
  const p = PLANS.find((x) => x.id === q || x.name.toLowerCase() === q) ?? fail(404, `no power plan "${b.id}"`);
  activePlan = p.id;
  return plans();
}

function setWakeTimer(b: Body) {
  const t = b.at_ms == null ? null : Number(b.at_ms);
  if (t != null && (t < Date.now() + 60e3 || t > Date.now() + 7 * 86400e3)) fail(400, 'Pick a wake time between 1 minute and 7 days from now');
  wakeTimer = t ? { at_ms: t, label: 'AlwaysOn wake timer' } : null;
  changed();
  return power();
}

export const topics = { power };
export const caps = { power_plans: true, power_wake: true };

// long-running jobs on the PC (gap: GET /power/jobs — process + window-title heuristics)
const jobsT0 = Date.now();
function jobs() {
  const t = (Date.now() - jobsT0) / 1000;
  const frame = Math.min(1199, 812 + Math.floor(t / 9));
  const got = Math.min(111.8, 38.2 + t * 0.012);
  return {
    jobs: [
      { id: 'proc:blender', kind: 'render', app: 'blender.exe', title: 'Blender render', detail: `Frame ${frame.toLocaleString()} of 1,200 · about ${Math.round(((1200 - frame) * 9) / 60)} min left`, progress: frame / 1200, eta_s: (1200 - frame) * 9 },
      { id: 'proc:steam', kind: 'download', app: 'steam.exe', title: 'Steam download', detail: `Baldur’s Gate 3 · ${got.toFixed(1)} of 112 GB`, progress: got / 112, eta_s: Math.round((112 - got) / 0.012) },
    ],
  };
}
// gap: POST /power/wol/test — checks the setup, sends a real magic packet (via the relay) and listens for it
async function wolTest(): Promise<WolTest> {
  await new Promise((r) => setTimeout(r, 1600));
  const w = wake().wol;
  const checks: WolTest['checks'] = [
    { id: 'nic', label: 'Adapter listens for magic packets', ok: true, detail: `${w.iface} · “Wake on Magic Packet” is on` },
    { id: 'armed', label: 'Windows lets it wake the PC', ok: true, detail: 'Armed in Device Manager (powercfg /devicequery wake_armed)' },
    { id: 'fast_startup', label: 'Fast Startup', ok: null, detail: 'On — some boards ignore magic packets after Shut Down with it on. Turn it off if waking from off fails.' },
    { id: 'from_off', label: 'Wakes from Shut Down', ok: true, detail: 'BIOS “Power On by PCI-E” reported on (S5 wake supported)' },
    { id: 'relay', label: 'Relay reachable', ok: true, detail: `${w.relay} answered in 12 ms` },
    { id: 'packet', label: 'Test packet arrived', ok: true, detail: 'Sent from the relay to 3C:7C:3F:A1:5E:09, received on UDP 9 in 38 ms' },
  ];
  return { ok: true, checks, packet: { sent_via: w.relay ?? 'this phone', received: true, ms: 38 }, ts: Date.now() };
}

export const routes: MockRoute[] = [
  ['POST', /^\/power\/wol\/test$/, () => wolTest()],
  ['GET', /^\/power$/, () => power()],
  ['GET', /^\/power\/plans$/, () => plans()],
  ['POST', /^\/power\/plan$/, (b) => setPlan(b)],
  ['GET', /^\/power\/wake$/, () => wake()],
  ['GET', /^\/power\/jobs$/, () => jobs()],
  ['POST', /^\/power\/wake-timer$/, (b) => setWakeTimer(b)],
  ['POST', /^\/power\/(lock|sleep|hibernate|display_off|restart|shutdown|logout)$/, (b, m) => powerOp(m[1] as PowerOp, b)],
  ['POST', /^\/power\/cancel$/, () => ((S.scheduled = null), (schedExtra = null), changed(), power())],
  ['POST', /^\/power\/keep-awake$/, (b) => {
    S.keepAwake = !!b.enabled;
    S.keepAwakeSince = S.keepAwake ? Date.now() : null;
    S.keepAwakeUntil = S.keepAwake && b.minutes ? Date.now() + Number(b.minutes) * 60e3 : null;
    awakeDisplay = S.keepAwake && !!b.display;
    const u = b.until as KeepUntil | null | undefined;
    awakeUntil = S.keepAwake && u && (u.kind === 'process' || u.kind === 'job') ? u : null;
    if (awakeUntil) S.keepAwakeUntil = null;
    changed();
    return power();
  }],
];

export const actions: MockAction[] = [
  { id: 'power.set_plan', title: 'Switch Windows power plan', args: { id: 'string' }, dangerous: false, run: (a) => setPlan(a) },
  { id: 'power.wake_timer', title: 'Set a wake timer', args: { at_ms: 'number|null' }, dangerous: false, run: (a) => setWakeTimer(a) },
] as MockAction[];

// ---------------------------------------------------------------- AI (explain the restart suggestion / power state)
export const ask = {
  power: (b: Body) => {
    const d = (b.data ?? {}) as { uptime_s?: number; updates?: number; winupdates?: number; idle_s?: number; signals?: { id: string; applies: boolean; title: string }[] };
    const days = Math.floor((d.uptime_s ?? 0) / 86400);
    const on = (d.signals ?? []).filter((s) => s.applies).map((s) => s.id);
    return [
      on.includes('reboot')
        ? `**Why restart now:** Windows has had a restart pending for two days — the cumulative update and the NVIDIA driver are staged but only finish installing on a restart. Until then Windows Update may restart on its own schedule.`
        : `**Why restart now:** the PC has been up ${days} days.`,
      '',
      on.includes('memory') ? `**Memory:** usage has crept up about 4% a day since boot, mostly Chrome and Discord. A restart clears it; closing those two apps would too.` : `**Memory:** steady — no sign of a leak.`,
      '',
      `**Why 4:00 AM:** you haven’t used the PC between 1 and 7 AM on any night this week, and mining is the only load then. AlwaysOn waits until you’ve been idle 15 minutes, so a late session is never interrupted — it retries every 15 minutes instead.`,
      '',
      `**What happens:** apps close, Windows installs the update (about 4 minutes), and AlwaysOn reconnects and resumes mining on its own. Your ${d.updates ?? 0} other updates (winget, npm, apt) don’t need a restart.`,
    ].join('\n');
  },
};
