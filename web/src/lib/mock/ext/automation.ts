// Mock for the automation area: automations (+ templates, runs), shortcuts (+ order, runs) and the
// AI automation drafter. Mirrors crates/ao-extras (automations.rs, shortcuts.rs) and ao-ai's
// POST /ai/automation closely enough that the pages behave the same against the real agent.

import type { Body, MockAction, MockRaw, MockRoute } from '$lib/mock/ext';
import { fail, publish, sleep } from '$lib/mock/ext';
import { HttpError as ScHttpError, sse as scSse } from '$lib/mock/ext'; // shortcuts section
import type { ActionStep, Automation, AutomationsTopic, RunResult, Shortcut, ShortcutsTopic, StepResult } from '$lib/types/extras';
import type { AiAutomationResponse, AutomationDraft } from '$lib/types/ai';
import { sse } from '$lib/mock/ext'; // page section
import type { Weekday } from '$lib/types/extras';

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.now();

// matches the `dangerous` flags of the mock registry (base mock + the actions below)
const DANGEROUS = new Set(['power.shutdown', 'power.restart', 'power.logout', 'process.kill', 'process.kill_by_name', 'packages.upgrade_all', 'windows.close', 'files.delete', 'shell.run', 'perf.set_gpu_mode']);

const ok = (steps: ActionStep[], ts: number, reason: string, ms = 640): RunResult => ({
  ok: true,
  ts,
  duration_ms: ms,
  reason,
  steps: steps.map((s) => ({ action: s.action, ok: true, result: { ok: true } })),
});

// ---------------------------------------------------------------- automations

function auto(p: Partial<Automation> & Pick<Automation, 'id' | 'name' | 'trigger' | 'actions'>): Automation {
  return {
    description: undefined,
    enabled: true,
    conditions: [],
    cooldown_s: 60,
    allow_dangerous: false,
    notify: false,
    created_ms: T0 - 30 * DAY,
    updated_ms: T0 - 6 * DAY,
    last_run_ms: null,
    last_result: null,
    run_count: 0,
    ...p,
  };
}

const gameSteps: ActionStep[] = [{ action: 'miner.pause' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }];
const nightSteps: ActionStep[] = [{ action: 'perf.set_mode', args: { mode: 'silent' } }, { action: 'display.set_brightness', args: { value: 0.35 } }];
const updSteps: ActionStep[] = [{ action: 'alert.send', args: { title: 'Updates installed', body: 'Everything on the PC is up to date.', level: 'success' } }];
const battSteps: ActionStep[] = [
  { action: 'alert.send', args: { title: 'Battery low', body: 'The PC battery is at 15% or less.', level: 'warning' } },
  { action: 'perf.set_mode', args: { mode: 'silent' } },
];
const hotSteps: ActionStep[] = [
  { action: 'perf.set_mode', args: { mode: 'silent' } },
  { action: 'alert.send', args: { title: 'GPU is running hot', body: 'Switched to Silent to cool it down.', level: 'warning' } },
];
const obsSteps: ActionStep[] = [{ action: 'miner.stop' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }];
const morningSteps: ActionStep[] = [{ action: 'packages.check' }];
const vpnSteps: ActionStep[] = [{ action: 'vpn.connect' }];
const dimSteps: ActionStep[] = [{ action: 'display.set_brightness', args: { value: 0.4 } }];
const dropSteps: ActionStep[] = [{ action: 'miner.restart' }, { action: 'alert.send', args: { title: 'Miner restarted', body: 'The hashrate dropped, so the miner was restarted.', level: 'info' } }];
const at = (daysAgo: number, h: number, m = 0) => {
  const d = new Date(T0);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(h, m, 2, 0);
  return d.getTime();
};
const lastNight = (() => {
  const t = at(0, 23);
  return t > T0 ? at(1, 23) : t;
})();
const lastMorning = (() => {
  const t = at(0, 8, 30);
  return t > T0 ? at(1, 8, 30) : t;
})();
const HOT_ERR = 'Armoury Crate service is not responding';
const hotFail = (ts: number, temp: number): RunResult => ({
  ok: false,
  ts,
  duration_ms: 3120,
  reason: `system.gpu.0.temp_c = ${temp} > 85 for 60s`,
  steps: [
    { action: 'perf.set_mode', ok: false, error: HOT_ERR },
    { action: 'alert.send', ok: true, result: { ok: true } },
  ],
});
const dropFail = (ts: number): RunResult => ({
  ok: false,
  ts,
  duration_ms: 30_040,
  reason: 'miner.coins.0.hashrate_drop = true == true for 300s',
  steps: [{ action: 'miner.restart', ok: false, error: 'miner.restart timed out after 30s: the miner process didn’t exit' }],
});

type AutomationX = Automation & { icon?: string; color?: string; match?: 'all' | 'any' };

let automations: AutomationX[] = [
  auto({
    id: 'a-game',
    name: 'Pause mining when I game',
    description: 'Frees the GPU as soon as Steam opens.',
    trigger: { type: 'metric', path: 'windows', op: 'contains', value: 'steam', for_s: 0 },
    actions: gameSteps,
    cooldown_s: 300,
    template: 'pause-mining-gaming',
    last_run_ms: T0 - 2 * HOUR - 14 * MIN,
    last_result: ok(gameSteps, T0 - 2 * HOUR - 14 * MIN, 'windows = Steam contains steam', 812),
    run_count: 14,
  }),
  auto({
    id: 'a-night',
    name: 'Quiet fans at night',
    trigger: { type: 'schedule', time: '23:00', weekdays: [] },
    actions: nightSteps,
    template: 'quiet-night',
    last_run_ms: lastNight,
    last_result: ok(nightSteps, lastNight, 'schedule (23:00)', 430),
    run_count: 41,
  }),
  auto({
    id: 'a-updates',
    name: 'Tell me when updates finish',
    trigger: { type: 'event', topic: 'alert', source: 'packages', contains: 'finished' },
    actions: updSteps,
    cooldown_s: 600,
    template: 'updates-finished',
    last_run_ms: T0 - DAY - 3 * HOUR,
    last_result: ok(updSteps, T0 - DAY - 3 * HOUR, 'alert event: winget: 4 upgrades finished', 210),
    run_count: 6,
  }),
  {
    ...auto({
      id: 'a-hot',
      name: 'Cool down a hot GPU',
      trigger: { type: 'metric', path: 'system.gpu.0.temp_c', op: '>', value: 85, for_s: 60 },
      actions: hotSteps,
      cooldown_s: 900,
      last_run_ms: T0 - 5 * HOUR - 40 * MIN,
      last_result: hotFail(T0 - 5 * HOUR - 40 * MIN, 87),
      run_count: 3,
    }),
    icon: 'thermometer',
    color: 'red',
  },
  auto({
    id: 'a-batt',
    name: 'Alert at 15% battery',
    trigger: { type: 'metric', path: 'system.battery.percent', op: '<=', value: 15, for_s: 0 },
    conditions: [{ type: 'power', on: 'battery' }],
    actions: battSteps,
    cooldown_s: 1800,
    template: 'low-battery',
    last_run_ms: T0 - 3 * DAY - 7 * HOUR,
    last_result: ok(battSteps, T0 - 3 * DAY - 7 * HOUR, 'system.battery.percent = 15 <= 15', 380),
    run_count: 2,
  }),
  auto({
    id: 'a-obs',
    name: 'Turbo while streaming',
    trigger: { type: 'metric', path: 'windows', op: 'contains', value: 'obs', for_s: 0 },
    actions: obsSteps,
    cooldown_s: 300,
    template: 'stream-turbo',
    last_run_ms: T0 - 2 * DAY - 4 * HOUR,
    last_result: ok(obsSteps, T0 - 2 * DAY - 4 * HOUR, 'windows = OBS 30.1 contains obs', 905),
    run_count: 5,
  }),
  auto({
    id: 'a-morning',
    name: 'Check for updates each morning',
    trigger: { type: 'schedule', time: '08:30', weekdays: [] },
    actions: morningSteps,
    template: 'check-updates-morning',
    last_run_ms: lastMorning,
    last_result: ok(morningSteps, lastMorning, 'schedule (08:30)', 4120),
    run_count: 22,
  }),
  auto({
    id: 'a-drop',
    name: 'Restart a stalled miner',
    trigger: { type: 'metric', path: 'miner.coins.0.hashrate_drop', op: '==', value: true, for_s: 300 },
    actions: dropSteps,
    cooldown_s: 1800,
    template: 'miner-restart-drop',
    last_run_ms: T0 - DAY - 9 * HOUR,
    last_result: dropFail(T0 - DAY - 9 * HOUR),
    run_count: 4,
  }),
  auto({
    id: 'a-vpn',
    name: 'VPN on other Wi-Fi',
    trigger: { type: 'metric', path: 'network.ssid', op: '!=', value: 'Home', for_s: 30 },
    conditions: [{ type: 'metric', path: 'vpn.connected', op: '==', value: false }],
    actions: vpnSteps,
    cooldown_s: 600,
    template: 'vpn-away',
    last_run_ms: T0 - 6 * DAY - 2 * HOUR,
    last_result: ok(vpnSteps, T0 - 6 * DAY - 2 * HOUR, 'network.ssid = Blue Bottle Guest != Home for 30s', 1840),
    run_count: 3,
  }),
  auto({
    id: 'a-dim',
    name: 'Dim the screen on battery',
    trigger: { type: 'power', on: 'battery' },
    actions: dimSteps,
    cooldown_s: 30,
    template: 'dim-on-battery',
    last_run_ms: T0 - 3 * DAY - 7 * HOUR - 20 * MIN,
    last_result: ok(dimSteps, T0 - 3 * DAY - 7 * HOUR - 20 * MIN, 'switched to battery', 140),
    run_count: 9,
  }),
  auto({
    id: 'a-idle',
    name: 'Mine while I’m away',
    trigger: { type: 'metric', path: 'system.idle_s', op: '>=', value: 600, for_s: 0 },
    conditions: [{ type: 'power', on: 'plugged' }],
    actions: [{ action: 'miner.resume' }],
    template: 'mine-when-idle',
    enabled: false,
  }),
  auto({
    id: 'a-lock',
    name: 'Lock PC at 1am',
    description: 'Locks the computer every night at 1:00.',
    trigger: { type: 'schedule', time: '01:00', weekdays: ['sun', 'mon', 'tue', 'wed', 'thu'] },
    actions: [{ action: 'power.lock' }],
    allow_dangerous: true,
    enabled: false,
    template: 'lock-1am',
  }),
];

// ---- run history (GET /automations/{id}/runs): newest first, max 50, seeded from each automation's cadence
const runs = new Map<string, RunResult[]>();
function seedRuns() {
  const add = (id: string, list: RunResult[]) => runs.set(id, list.sort((a, b) => b.ts - a.ts).slice(0, 50));
  add('a-hot', [hotFail(T0 - 5 * HOUR - 40 * MIN, 87), ok(hotSteps, T0 - 2 * DAY - 6 * HOUR, 'system.gpu.0.temp_c = 86 > 85 for 60s', 980), ok(hotSteps, T0 - 4 * DAY - 3 * HOUR, 'system.gpu.0.temp_c = 88 > 85 for 60s', 1040)]);
  add('a-night', Array.from({ length: 14 }, (_, i) => ok(nightSteps, lastNight - i * DAY, 'schedule (23:00)', 380 + ((i * 37) % 120))));
  add('a-morning', Array.from({ length: 12 }, (_, i) => ok(morningSteps, lastMorning - i * DAY, 'schedule (08:30)', 3600 + ((i * 211) % 1400))));
  add('a-game', [0, 1, 1, 2, 3, 4, 6, 8].map((d, i) => ok(gameSteps, T0 - d * DAY - (2 + i * 3) * HOUR - 14 * MIN, i % 3 === 1 ? 'process event: steam.exe started' : 'windows = Steam contains steam', 760 + i * 20)));
  add('a-updates', [
    ok(updSteps, T0 - DAY - 3 * HOUR, 'alert event: winget: 4 upgrades finished', 210),
    ok(updSteps, T0 - 5 * DAY - 2 * HOUR, 'alert event: winget: 2 upgrades finished', 190),
    ok(updSteps, T0 - 9 * DAY - 7 * HOUR, 'alert event: apt: 11 upgrades finished', 230),
  ]);
  add('a-batt', [ok(battSteps, T0 - 3 * DAY - 7 * HOUR, 'system.battery.percent = 15 <= 15', 380), ok(battSteps, T0 - 11 * DAY - 2 * HOUR, 'system.battery.percent = 14 <= 15', 410)]);
  add('a-obs', [ok(obsSteps, T0 - 2 * DAY - 4 * HOUR, 'windows = OBS 30.1 contains obs', 905), ok(obsSteps, T0 - 5 * DAY - 5 * HOUR, 'run manually', 870)]);
  add('a-drop', [dropFail(T0 - DAY - 9 * HOUR), ok(dropSteps, T0 - 4 * DAY - 11 * HOUR, 'miner.coins.0.hashrate_drop = true == true for 300s', 8200), ok(dropSteps, T0 - 8 * DAY, 'run manually', 7900)]);
  add('a-vpn', [ok(vpnSteps, T0 - 6 * DAY - 2 * HOUR, 'network.ssid = Blue Bottle Guest != Home for 30s', 1840)]);
  add('a-dim', Array.from({ length: 6 }, (_, i) => ok(dimSteps, T0 - 3 * DAY - 7 * HOUR - 20 * MIN - i * 2 * DAY, 'switched to battery', 140)));
}
seedRuns();
const pushRun = (id: string, r: RunResult) => runs.set(id, [r, ...(runs.get(id) ?? [])].slice(0, 50));

const automationsTopic = (): AutomationsTopic => ({ automations: structuredClone(automations), updated_ms: Date.now() });
const changedA = () => publish('automations', automationsTopic());

const TEMPLATES: Automation[] = [
  auto({ id: '', name: 'Alert at 15% battery', description: 'Sends an alert when the battery drops to 15% while unplugged.', enabled: false, template: 'low-battery', trigger: { type: 'metric', path: 'system.battery.percent', op: '<=', value: 15, for_s: 0 }, conditions: [{ type: 'power', on: 'battery' }], actions: [battSteps[0]], cooldown_s: 1800, created_ms: 0, updated_ms: 0 }),
  auto({ id: '', name: 'Pause mining when on battery', description: 'Stops the miner as soon as the laptop is unplugged.', enabled: false, template: 'pause-mining-on-battery', trigger: { type: 'power', on: 'battery' }, actions: [{ action: 'miner.stop', args: {} }], cooldown_s: 30, created_ms: 0, updated_ms: 0 }),
  auto({ id: '', name: 'Silent mode on battery', description: 'Switches to the silent performance profile when the laptop is unplugged.', enabled: false, template: 'silent-on-battery', trigger: { type: 'power', on: 'battery' }, actions: [{ action: 'perf.set_mode', args: { mode: 'silent' } }], cooldown_s: 30, created_ms: 0, updated_ms: 0 }),
  auto({ id: '', name: 'Notify me when GPU > 85°C', description: 'Sends an alert when the GPU stays above 85 °C for a minute.', enabled: false, template: 'gpu-hot', trigger: { type: 'metric', path: 'system.gpu.0.temp_c', op: '>', value: 85, for_s: 60 }, actions: [{ action: 'alert.send', args: { title: 'GPU is running hot', body: 'GPU temperature has been above 85 °C for a minute.', level: 'warning' } }], cooldown_s: 900, created_ms: 0, updated_ms: 0 }),
  auto({ id: '', name: 'Lock PC at 1am', description: 'Locks the computer every night at 1:00.', enabled: false, template: 'lock-1am', trigger: { type: 'schedule', time: '01:00', weekdays: [] }, actions: [{ action: 'power.lock', args: {} }], allow_dangerous: true, created_ms: 0, updated_ms: 0 }),
  auto({ id: '', name: 'Upgrade packages Sunday 3am', description: 'Runs every package manager upgrade (winget, apt, cargo, npm…) on Sunday at 3:00.', enabled: false, template: 'upgrade-sunday', trigger: { type: 'schedule', cron: '0 3 * * sun' }, actions: [{ action: 'packages.upgrade_all', args: {} }], cooldown_s: 3600, allow_dangerous: true, created_ms: 0, updated_ms: 0 }),
];

let seq = 1;
const uid = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

function validateSteps(steps: unknown, allowDangerous: boolean, what: string) {
  if (!Array.isArray(steps) || steps.length === 0) fail(400, 'at least one action is required');
  for (const s of steps as ActionStep[]) {
    if (!s?.action) fail(400, 'every step needs an action');
    if (what === 'shortcut' && s.action === 'shortcut.run' && !String(s.args?.id ?? '').trim()) fail(400, 'Choose which shortcut to run');
    if (what === 'automation' && DANGEROUS.has(s.action) && !allowDangerous) fail(400, `${s.action} is dangerous: set allow_dangerous to use it in an automation`);
  }
}

function normalizeTrigger(b: Body): Automation['trigger'] {
  const t = (b.trigger ?? { type: 'manual' }) as Automation['trigger'];
  if (t.type === 'schedule' && !t.cron && !/^\d{1,2}:\d{2}$/.test(t.time ?? '')) fail(400, 'schedule needs a time (HH:MM) or cron');
  if (t.type === 'metric' && !t.path) fail(400, 'metric trigger needs a path');
  if (t.type === 'event' && !String(t.topic ?? '').trim()) fail(400, 'event topic is required');
  return t;
}

function createAutomation(b: Body): AutomationX {
  const name = String(b.name ?? '').trim();
  if (!name) fail(400, 'name is required');
  const a = auto({
    id: uid('a-'),
    name,
    description: (b.description as string) || undefined,
    enabled: b.enabled !== false,
    trigger: normalizeTrigger(b),
    conditions: (b.conditions as Automation['conditions']) ?? [],
    actions: (b.actions as ActionStep[]) ?? [],
    cooldown_s: Number(b.cooldown_s ?? 60),
    allow_dangerous: !!b.allow_dangerous,
    notify: !!b.notify,
    template: (b.template as string) || undefined,
    created_ms: Date.now(),
    updated_ms: Date.now(),
  }) as AutomationX;
  if (typeof b.icon === 'string') a.icon = b.icon;
  if (typeof b.color === 'string') a.color = b.color;
  if (b.match === 'any' || b.match === 'all') a.match = b.match;
  validateSteps(a.actions, a.allow_dangerous, 'automation');
  automations = [...automations, a];
  changedA();
  return a;
}

const findA = (id: string) => automations.find((a) => a.id === id) ?? fail(404, `automation ${id}`);

async function simulateSteps(steps: ActionStep[], failOn?: string, on?: (i: number, phase: 'start' | 'step', r?: StepResult) => void, signal?: AbortSignal | null): Promise<StepResult[]> {
  const out: StepResult[] = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] as ActionStep & { disabled?: boolean };
    if (s.disabled) continue;
    if (signal?.aborted) break;
    on?.(i, 'start');
    await sleep(320 + Math.random() * 420 + Math.min(s.delay_s ?? 0, 3) * 1000);
    const r: StepResult = s.action === failOn ? { action: s.action, ok: false, error: HOT_ERR } : { action: s.action, ok: true, result: { ok: true } };
    out.push(r);
    on?.(i, 'step', r);
    if (!r.ok && !s.continue_on_error) break;
  }
  return out;
}

/** a-hot keeps failing on perf.set_mode until it's been fixed (the step continues on error, or a fallback runs first). */
function failingStep(a: Automation): string | undefined {
  if (a.id !== 'a-hot') return undefined;
  const i = a.actions.findIndex((s) => s.action === 'perf.set_mode');
  if (i < 0) return undefined;
  const fixed = a.actions.slice(0, i).some((s) => s.action === 'apps.launch');
  return fixed ? undefined : 'perf.set_mode';
}

async function runAutomation(id: string, on?: (i: number, phase: 'start' | 'step', r?: StepResult) => void, signal?: AbortSignal | null): Promise<RunResult> {
  const a = findA(id);
  const t = Date.now();
  const steps = await simulateSteps(a.actions, failingStep(a), on, signal);
  const res: RunResult = { ok: steps.every((s) => s.ok), ts: t, duration_ms: Date.now() - t, reason: 'run manually', steps };
  automations = automations.map((x) => (x.id === id ? { ...x, last_run_ms: t, last_result: res, run_count: x.run_count + 1 } : x));
  pushRun(id, res);
  changedA();
  return res;
}

// ---------------------------------------------------------------- shortcuts

function sc(id: string, name: string, icon: string, color: string, actions: ActionStep[], order: number, lastAgo: number | null = null, dangerous = false, failAt = -1): Shortcut {
  const last = lastAgo == null ? null : T0 - lastAgo;
  let res = last ? ok(actions, last, 'manual', 520 + actions.length * 180) : null;
  if (res && failAt >= 0) {
    const steps = res.steps.slice(0, failAt + 1);
    steps[failAt] = { action: actions[failAt].action, ok: false, error: 'NiceHash isn’t responding. Is it still installed?' };
    res = { ...res, ok: false, steps };
  }
  return { id, name, icon, color, actions, order, created_ms: T0 - 20 * DAY, updated_ms: T0 - 4 * DAY, last_run_ms: last, last_result: res, dangerous };
}

// Lucide icon names as the agent stores them; every tile gets its own glyph (tileIcon maps them).
let shortcuts: Shortcut[] = [
  sc('movie', 'Movie night', 'popcorn', '#c9343f', [{ action: 'audio.set_volume', args: { value: 0.4 } }, { action: 'display.set_brightness', args: { value: 0.3 } }, { action: 'perf.set_mode', args: { mode: 'silent' } }], 0, DAY + 2 * HOUR),
  sc('gaming', 'Game time', 'gamepad-2', '#1a7f45', [{ action: 'miner.stop' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }, { action: 'audio.set_volume', args: { value: 0.7 } }], 1, 2 * HOUR + 14 * MIN),
  sc('work', 'Work mode', 'briefcase', '#1c66d9', [{ action: 'perf.set_mode', args: { mode: 'balanced' } }, { action: 'desktop.open_url', args: { url: 'https://calendar.notion.so' } }, { action: 'audio.set_volume', args: { value: 0.25 } }], 2, 9 * HOUR),
  sc('morning', 'Good morning', 'coffee', '#bf4c10', [{ action: 'display.set_brightness', args: { value: 0.8 } }, { action: 'perf.set_mode', args: { mode: 'balanced' } }, { action: 'media.play' }], 3, DAY + 14 * HOUR),
  sc('focus', 'Deep focus', 'headphones', '#0a7a85', [{ action: 'audio.mute', args: { muted: true } }, { action: 'power.keep_awake', args: { enabled: true, minutes: 90 } }], 4, 3 * DAY),
  sc('leaving', 'Leaving', 'door-open', '#d99413', [{ action: 'media.pause' }, { action: 'power.lock' }], 5, 2 * DAY + 5 * HOUR),
  sc('bedtime', 'Bedtime', 'bed-double', '#c2366f', [{ action: 'shortcut.run', args: { id: 'mining' } }, { action: 'display.set_brightness', args: { value: 0.1 } }, { action: 'audio.set_volume', args: { value: 0.15 } }], 6, null),
  sc('mining', 'Mine overnight', 'pickaxe', '#5e6573', [{ action: 'miner.start' }, { action: 'perf.set_mode', args: { mode: 'silent' } }], 7, 5 * HOUR + 40 * MIN, false, 0),
  sc('done', 'Done for today', 'sunset', '#1c66d9', [{ action: 'media.pause' }, { action: 'miner.stop', delay_s: 2 }, { action: 'power.shutdown' }], 8, 20 * HOUR, true),
];

const shortcutsTopic = (): ShortcutsTopic => ({ shortcuts: structuredClone([...shortcuts].sort((a, b) => a.order - b.order)), updated_ms: Date.now() });
const changedS = () => publish('shortcuts', shortcutsTopic());
const findS = (id: string) => shortcuts.find((s) => s.id === id) ?? fail(404, `shortcut ${id}`);
const isDanger = (steps: ActionStep[]) => steps.some((s) => DANGEROUS.has(s.action));
/** Protected if any step is, including inside the shortcuts it runs. */
const deepDanger = (steps: ActionStep[], seen = new Set<string>()): boolean =>
  isDanger(steps) ||
  steps.some((s) => {
    const t = s.action === 'shortcut.run' ? shortcuts.find((x) => x.id === s.args?.id) : undefined;
    if (!t || seen.has(t.id)) return false;
    seen.add(t.id);
    return deepDanger(t.actions, seen);
  });

function upsertShortcut(b: Body, cur?: Shortcut): Shortcut {
  const name = String(b.name ?? cur?.name ?? '').trim();
  if (!name) fail(400, 'name is required');
  const actions = (b.actions as ActionStep[]) ?? cur?.actions ?? [];
  validateSteps(actions, true, 'shortcut');
  const id = cur?.id ?? uid('s-');
  shortcutLoop(id, name, actions);
  const s: Shortcut = {
    id,
    name,
    icon: String(b.icon ?? cur?.icon ?? 'zap'),
    color: String(b.color ?? cur?.color ?? '#6366f1'),
    actions,
    order: Number(b.order ?? cur?.order ?? shortcuts.length),
    created_ms: cur?.created_ms ?? Date.now(),
    updated_ms: Date.now(),
    last_run_ms: cur?.last_run_ms ?? null,
    last_result: cur?.last_result ?? null,
    dangerous: deepDanger(actions),
  };
  shortcuts = cur ? shortcuts.map((x) => (x.id === s.id ? s : x)) : [...shortcuts, s];
  changedS();
  return s;
}

/** Shortcuts may run other shortcuts, but never in a loop: 400 "That would make a loop: A → B → A". */
function shortcutLoop(id: string, name: string, actions: ActionStep[]) {
  const stepsOf = (sid: string) => (sid === id ? actions : (shortcuts.find((x) => x.id === sid)?.actions ?? []));
  const nameOf = (sid: string) => (sid === id ? name : (shortcuts.find((x) => x.id === sid)?.name ?? sid));
  for (const a of actions) {
    if (a.action !== 'shortcut.run') continue;
    const t = String(a.args?.id ?? '');
    if (t !== id && !shortcuts.some((x) => x.id === t)) fail(400, `The shortcut “${t}” doesn’t exist any more`);
  }
  const walk = (sid: string, path: string[]): string[] | null => {
    for (const a of stepsOf(sid)) {
      if (a.action !== 'shortcut.run') continue;
      const t = String(a.args?.id ?? '');
      if (t === id) return [...path, t];
      if (path.includes(t)) continue;
      const hit = walk(t, [...path, t]);
      if (hit) return hit;
    }
    return null;
  };
  const loop = walk(id, [id]);
  if (loop) fail(400, `That would make a loop: ${loop.map(nameOf).join(' → ')}`);
}

// ---------------------------------------------------------------- AI drafting (keyword mock of ao-ai)

type DraftEx = AutomationDraft & { trigger: AutomationDraft['trigger'] & Record<string, unknown> };

function draftFor(text: string): { d: DraftEx; explanation: string; warnings: string[] } {
  const t = text.toLowerCase();
  const warnings: string[] = [];
  const has = (re: RegExp) => re.test(t);
  if (has(/\b(game|gaming|steam|play)\b/))
    return {
      d: { name: 'Pause mining while gaming', enabled: false, trigger: { kind: 'topic', topic: 'windows', condition: { path: '', op: 'contains', value: 'steam', for_s: 0 } }, actions: [{ action: 'miner.pause' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }], cooldown_s: 300 },
      explanation: 'Watches the open windows for **Steam**. When it appears, mining pauses so the GPU is free and the laptop switches to **Turbo**. Change the app name if you launch games another way.',
      warnings,
    };
  if (has(/\b(update|updates|upgrade|packages)\b/))
    return {
      d: { name: 'Tell me when updates finish', enabled: false, trigger: { kind: 'event', topic: 'alert', source: 'packages', contains: 'finished' }, actions: [{ action: 'alert.send', args: { title: 'Updates finished', body: 'All package upgrades are done.', level: 'success' } }], cooldown_s: 300, notify: false },
      explanation: 'Listens for the package manager’s **finished** alert and sends a notification to your phone.',
      warnings,
    };
  if (has(/\b(movie|film|watch|netflix|cinema)\b/))
    return {
      d: { name: 'Movie night', enabled: false, trigger: { kind: 'schedule', cron: '0 20 * * fri' }, actions: [{ action: 'display.set_brightness', args: { value: 0.3 } }, { action: 'audio.set_volume', args: { value: 0.55 } }, { action: 'perf.set_mode', args: { mode: 'silent' } }], cooldown_s: 60 },
      explanation: 'Dims the screen, sets a comfortable volume and quiets the fans.',
      warnings,
    };
  if (has(/\b(night|sleep|bed|quiet|fan|fans|silent)\b/))
    return {
      d: { name: 'Quiet fans at night', enabled: false, trigger: { kind: 'schedule', cron: '30 22 * * *' }, actions: [{ action: 'perf.set_mode', args: { mode: 'silent' } }, { action: 'audio.set_volume', args: { value: 0.2 } }], cooldown_s: 60 },
      explanation: 'Every night at **10:30 PM** the PC switches to **Silent** (lower fan speeds) and turns the volume down.',
      warnings,
    };
  if (has(/\b(battery|unplug|charge|charging)\b/))
    return {
      d: { name: 'Save battery when low', enabled: false, trigger: { kind: 'topic', topic: 'system', condition: { path: 'battery.percent', op: '<=', value: 20, for_s: 0 } }, conditions: [], actions: [{ action: 'perf.set_mode', args: { mode: 'silent' } }, { action: 'miner.stop' }, { action: 'alert.send', args: { title: 'Battery at 20%', body: 'Switched to Silent and stopped the miner.', level: 'warning' } }], cooldown_s: 1800 },
      explanation: 'When the battery reaches **20%** it switches to Silent, stops the miner and lets you know.',
      warnings,
    };
  if (has(/\b(hot|temp|temperature|gpu|overheat)\b/))
    return {
      d: { name: 'Cool down when the GPU is hot', enabled: false, trigger: { kind: 'topic', topic: 'system', condition: { path: 'gpu.0.temp_c', op: '>', value: 83, for_s: 120 } }, actions: [{ action: 'perf.set_mode', args: { mode: 'silent' } }, { action: 'alert.send', args: { title: 'GPU is hot', body: 'Switched to Silent mode.', level: 'warning' } }], cooldown_s: 900 },
      explanation: 'If the GPU stays above **83 °C** for two minutes, the PC drops to Silent and alerts you.',
      warnings,
    };
  if (has(/\b(leav|away|lock|out)\w*/)) {
    warnings.push('It locks the PC right away, so anything unsaved stays open behind the lock screen.');
    return {
      d: { name: 'Leaving the desk', enabled: false, trigger: { kind: 'schedule', cron: '0 18 * * 1-5' }, actions: [{ action: 'media.pause' }, { action: 'power.lock' }], cooldown_s: 60 },
      explanation: 'Pauses whatever is playing and locks the PC.',
      warnings,
    };
  }
  if (has(/\b(work|focus|meeting|morning)\b/))
    return {
      d: { name: 'Start the work day', enabled: false, trigger: { kind: 'schedule', cron: '0 9 * * 1-5' }, actions: [{ action: 'perf.set_mode', args: { mode: 'balanced' } }, { action: 'desktop.open_url', args: { url: 'https://calendar.notion.so' } }, { action: 'audio.set_volume', args: { value: 0.3 } }], cooldown_s: 60 },
      explanation: 'Weekdays at **9:00 AM**: Balanced mode, your calendar opens and the volume goes down.',
      warnings,
    };
  warnings.push('I wasn’t sure what should trigger this, so it runs on a schedule. Adjust it below.');
  return {
    d: { name: text.trim().replace(/^./, (c) => c.toUpperCase()).slice(0, 40) || 'New automation', enabled: false, trigger: { kind: 'schedule', cron: '0 9 * * *' }, actions: [{ action: 'alert.send', args: { title: 'Reminder', body: text.trim().slice(0, 120), level: 'info' } }], cooldown_s: 60 },
    explanation: 'Sends you a reminder every morning at **9:00 AM**.',
    warnings,
  };
}

// ================================================================ SECTION: shortcuts (shortcuts worker)
// shortcut-only mock code lives here: routes, SSE run stream, /ai/shortcut, suggestions.

// ---- running: real per-step progress (SSE when asked via ?stream=1 / Accept, JSON otherwise)

/** Steps the mock really applies (through the base mock's /actions) so live topics change and Undo is real. */
const SC_REAL = /^(audio\.(set_volume|mute)|display\.set_brightness|perf\.set_mode|miner\.(start|stop|pause|resume)|media\.(play|pause))$/;

async function scStep(s: ActionStep, depth: number, signal?: AbortSignal | null): Promise<StepResult> {
  await sleep(380 + Math.random() * 420 + (s.delay_s ?? 0) * 1000, signal);
  if (s.action === 'shortcut.run') {
    const t = shortcuts.find((x) => x.id === s.args?.id);
    if (!t) return { action: s.action, ok: false, error: 'That shortcut doesn’t exist any more' };
    if (depth > 4) return { action: s.action, ok: false, error: 'Shortcuts are nested too deeply' };
    const inner: StepResult[] = [];
    for (const a of t.actions) {
      const r = await scStep(a, depth + 1, signal);
      inner.push(r);
      if (!r.ok && !a.continue_on_error) break;
    }
    const bad = inner.find((r) => !r.ok);
    return { action: s.action, ok: !bad, result: { shortcut: t.name, steps: inner.length }, error: bad ? `${t.name}: ${bad.error ?? 'failed'}` : undefined };
  }
  if (SC_REAL.test(s.action)) {
    try {
      const { api } = await import('$lib/core/api');
      const r = await api.post<{ result?: unknown }>(`/actions/${encodeURIComponent(s.action)}`, s.args ?? {});
      return { action: s.action, ok: true, result: r?.result ?? { ok: true } };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== 'not_found' && code !== 'unsupported') return { action: s.action, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { action: s.action, ok: true, result: { ok: true } };
}

function scFinish(s: Shortcut, t: number, steps: StepResult[]): RunResult {
  const res: RunResult = { ok: steps.length === s.actions.length && steps.every((x) => x.ok), ts: t, duration_ms: Date.now() - t, reason: 'manual', steps };
  shortcuts = shortcuts.map((x) => (x.id === s.id ? { ...x, last_run_ms: t, last_result: res } : x));
  scRuns.set(s.id, [res, ...(scRuns.get(s.id) ?? [])].slice(0, 50));
  changedS();
  return res;
}

const scJson = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

// ---- POST /ai/shortcut: keyword drafter (mirrors ao-ai's response shape), distinct icons

type ScTheme = { re: RegExp; name: string; icons: string[]; color: string };
const SC_THEMES: ScTheme[] = [
  { re: /\b(movie|film|netflix|cinema|watch)/, name: 'Movie night', icons: ['popcorn', 'tv', 'projector'], color: '#c9343f' },
  { re: /\b(game|gaming|play time|steam)/, name: 'Game time', icons: ['gamepad-2', 'joystick'], color: '#1a7f45' },
  { re: /\b(meeting|call|zoom|teams)/, name: 'Meeting', icons: ['webcam', 'mic-2'], color: '#1c66d9' },
  { re: /\b(work|office)/, name: 'Work mode', icons: ['briefcase', 'laptop'], color: '#1c66d9' },
  { re: /\b(focus|study|concentrat|deep work)/, name: 'Focus time', icons: ['target', 'headset'], color: '#0a7a85' },
  { re: /\b(bed|sleep|night|wind down)/, name: 'Bedtime', icons: ['bed-double', 'moon-star'], color: '#c2366f' },
  { re: /\b(morning|wake|breakfast)/, name: 'Good morning', icons: ['coffee', 'sunrise'], color: '#bf4c10' },
  { re: /\b(leav|away|heading out|going out)/, name: 'Heading out', icons: ['door-open', 'map-pin'], color: '#d99413' },
  { re: /\b(music|party|dj)/, name: 'Music time', icons: ['music', 'audio-lines'], color: '#c2366f' },
  { re: /\b(mine|mining|miner overnight)/, name: 'Mine overnight', icons: ['pickaxe', 'coins'], color: '#5e6573' },
  { re: /\b(cool|fan|quiet down|silent)/, name: 'Quiet & cool', icons: ['snowflake', 'fan'], color: '#0a7a85' },
];

function scStepsFrom(text: string): ActionStep[] {
  const t = text.toLowerCase();
  const out: ActionStep[] = [];
  const add = (a: ActionStep) => out.some((x) => x.action === a.action) || out.push(a);
  const n = (re: RegExp) => {
    const m = t.match(re);
    return m ? Math.min(100, Number(m[1])) / 100 : null;
  };
  if (/\b(stop|pause|kill|turn off)\b[^.,]*\bmin(er|ing)\b|\bmin(er|ing)\b[^.,]*\b(off|stop)/.test(t)) add({ action: 'miner.stop' });
  else if (/\b(start|resume)\b[^.,]*\bmin(er|ing)|\bmine overnight/.test(t)) add({ action: 'miner.start' });
  const vol = n(/volume[^0-9.,]*(\d{1,3})\s*%?/) ?? n(/(\d{1,3})\s*%\s*volume/);
  if (vol != null) add({ action: 'audio.set_volume', args: { value: vol } });
  else if (/\bunmute\b/.test(t)) add({ action: 'audio.mute', args: { muted: false } });
  else if (/\b(mute|silence the (pc|sound))\b/.test(t) && !/\bmic/.test(t)) add({ action: 'audio.mute', args: { muted: true } });
  if (/\bmic(rophone)?\b[^.,]*\b(mute|off)|\bmute\b[^.,]*\bmic/.test(t)) add({ action: 'audio.mic_mute', args: { muted: true } });
  const bri = n(/bright(ness)?[^0-9.,]*(?:\d{1,3}\D+)?(\d{1,3})\s*%/) ?? n(/(?:dim|screen)[^0-9.,]*(\d{1,3})\s*%/);
  if (bri != null) add({ action: 'display.set_brightness', args: { value: bri } });
  else if (/\bdim\b|\bdarker\b/.test(t)) add({ action: 'display.set_brightness', args: { value: 0.3 } });
  else if (/\bbright(en|er)\b/.test(t)) add({ action: 'display.set_brightness', args: { value: 0.8 } });
  if (/\bturbo\b|\bmax(imum)? performance\b|\bgam(e|ing)\b/.test(t)) add({ action: 'perf.set_mode', args: { mode: 'turbo' } });
  else if (/\bsilent\b|\bquiet\b|\bfans? (down|quiet)/.test(t)) add({ action: 'perf.set_mode', args: { mode: 'silent' } });
  else if (/\bbalanced\b/.test(t)) add({ action: 'perf.set_mode', args: { mode: 'balanced' } });
  if (/\bpause\b[^.,]*\b(music|media|spotify|video|playback)|\bstop (the )?music/.test(t)) add({ action: 'media.pause' });
  else if (/\bplay\b[^.,]*\b(music|playlist|spotify)|\bput on music/.test(t)) add({ action: 'media.play' });
  const url = t.match(/\b(https?:\/\/\S+|[a-z0-9-]+\.(?:com|org|net|io|so|tv|app)\S*)/);
  if (url) add({ action: 'desktop.open_url', args: { url: url[1].startsWith('http') ? url[1] : `https://${url[1]}` } });
  if (/\bkeep (it |the pc )?awake\b|\bdon.?t (let it )?sleep\b/.test(t)) add({ action: 'power.keep_awake', args: { enabled: true, minutes: 60 } });
  if (/\block\b/.test(t)) add({ action: 'power.lock' });
  if (/\bshut ?down\b|\bturn off the pc\b|\bpower off\b/.test(t)) add({ action: 'power.shutdown' });
  else if (/\b(go to |put it to )sleep\b|\bsleep the pc\b/.test(t)) add({ action: 'power.sleep' });
  return out;
}

const scPhrase = (a: ActionStep): string => {
  const v = (x: unknown) => `${Math.round(Number(x ?? 0) * 100)}%`;
  switch (a.action) {
    case 'audio.set_volume': return `sets the volume to ${v(a.args?.value)}`;
    case 'audio.mute': return a.args?.muted === false ? 'unmutes the sound' : 'mutes the sound';
    case 'audio.mic_mute': return 'mutes the mic';
    case 'display.set_brightness': return `sets the screen to ${v(a.args?.value)}`;
    case 'perf.set_mode': return `switches to ${String(a.args?.mode ?? 'silent').replace(/^./, (c) => c.toUpperCase())}`;
    case 'miner.stop': return 'stops the miner';
    case 'miner.start': return 'starts the miner';
    case 'media.pause': return 'pauses playback';
    case 'media.play': return 'starts playback';
    case 'desktop.open_url': return `opens ${String(a.args?.url ?? '').replace(/^https?:\/\//, '')}`;
    case 'power.keep_awake': return 'keeps the PC awake';
    case 'power.lock': return 'locks the PC';
    case 'power.shutdown': return 'shuts the PC down';
    case 'power.sleep': return 'puts the PC to sleep';
    default: return a.action;
  }
};
const scList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Name/icon for a set of actions when the words don't name a theme. */
function scThemeFromSteps(steps: ActionStep[]): Omit<ScTheme, 're'> {
  const has = (id: string, f?: (a: ActionStep) => boolean) => steps.some((s) => s.action === id && (!f || f(s)));
  const low = (s: ActionStep) => Number(s.args?.value ?? 1) < 0.5;
  if (has('miner.stop') && has('perf.set_mode', (s) => s.args?.mode === 'turbo')) return SC_THEMES[1];
  if (has('display.set_brightness', low) && has('audio.set_volume')) return SC_THEMES[0];
  if (has('perf.set_mode', (s) => s.args?.mode === 'silent') && has('display.set_brightness', low)) return SC_THEMES[5];
  if (has('miner.start')) return SC_THEMES[9];
  if (has('power.lock') || has('power.shutdown')) return { name: has('power.shutdown') ? 'Done for today' : 'Heading out', icons: has('power.shutdown') ? ['sunset', 'power-off'] : ['door-open', 'lock'], color: '#d99413' };
  if (has('audio.mute') || has('audio.mic_mute')) return { name: 'Quiet please', icons: ['volume-x', 'mic-2'], color: '#0a7a85' };
  if (has('media.play') || has('media.pause')) return SC_THEMES[8];
  if (has('display.set_brightness')) return { name: steps.length > 1 ? 'Screen & sound' : 'Dim the screen', icons: ['sun-dim', 'monitor'], color: '#bf4c10' };
  if (has('audio.set_volume')) return { name: 'Set the volume', icons: ['volume-2', 'speaker'], color: '#1c66d9' };
  if (has('perf.set_mode')) return { name: 'Performance', icons: ['gauge', 'fan'], color: '#1a7f45' };
  return { name: 'My shortcut', icons: ['zap', 'sparkles'], color: '#1c66d9' };
}

/** First icon (as our glyph) no other shortcut already uses, so tiles stay tellable apart. */
const SC_GLYPH: Record<string, string> = { popcorn: 'film', tv: 'film', projector: 'film', 'gamepad-2': 'gamepad', joystick: 'gamepad', 'bed-double': 'bed', 'moon-star': 'moon', 'door-open': 'door', target: 'focus', headset: 'headphones', 'mic-2': 'mic', webcam: 'video', 'map-pin': 'location', coins: 'coin', 'volume-x': 'volume-mute', 'volume-2': 'volume', speaker: 'volume', 'sun-dim': 'sun', monitor: 'screen', zap: 'bolt', sparkles: 'sparkle', 'power-off': 'power', 'audio-lines': 'waveform' };
const scPickIcon = (icons: string[], skip?: string) => {
  const used = new Set(shortcuts.filter((s) => s.id !== skip).map((s) => SC_GLYPH[s.icon] ?? s.icon));
  return icons.find((i) => !used.has(SC_GLYPH[i] ?? i)) ?? icons[0];
};

const shortcutRoutes: MockRoute[] = [
  // GET /shortcuts/{id}/runs?limit= → { runs } newest first. NOT in docs/API.md (backend gap): the app falls back to
  // this session's runs + last_result when the agent answers 404.
  [
    'GET',
    /^\/shortcuts\/([^/]+)\/runs$/,
    (_b, m, q) => {
      const s = findS(decodeURIComponent(m[1]));
      const n = Math.min(50, Math.max(1, Number(q.get('limit') ?? 10) || 10));
      return { runs: structuredClone((scRuns.get(s.id) ?? (s.last_result ? [s.last_result] : [])).slice(0, n)) };
    },
  ],
  [
    'POST',
    /^\/ai\/shortcut$/,
    async (b) => {
      const text = String(b.text ?? '').trim();
      const given = Array.isArray(b.actions) ? (b.actions as ActionStep[]) : null;
      if (!text && !given?.length) fail(400, 'text is required');
      const started = Date.now();
      await sleep(900 + Math.random() * 600);
      const steps = given?.length ? given : scStepsFrom(text);
      const lower = text.toLowerCase();
      const theme = (!given?.length || /\b(movie|game|bed|morning|focus|work|meeting|leav)/.test(lower) ? SC_THEMES.find((x) => x.re.test(lower)) : undefined) ?? scThemeFromSteps(steps);
      const icon = scPickIcon(theme.icons, typeof b.id === 'string' ? b.id : undefined);
      const taken = new Set(shortcuts.filter((s) => s.id !== b.id).map((s) => s.name.toLowerCase()));
      const name = taken.has(theme.name.toLowerCase()) ? `${theme.name} 2` : theme.name;
      const warnings: string[] = [];
      if (!steps.length) warnings.push('I couldn’t match that to anything the PC can do. Try “dim the screen, set volume 30% and pause music”.');
      if (steps.some((s) => DANGEROUS.has(s.action))) warnings.push('Includes a protected action, so you’ll hold to confirm each time.');
      return {
        shortcut: { name, icon, color: theme.color, actions: steps, dangerous: isDanger(steps) },
        explanation: steps.length ? `“${name}” ${scList(steps.filter((s) => s.action !== 'shortcut.run').map(scPhrase))}.` : 'Nothing to add yet.',
        warnings,
        proposal: null,
        model: 'gemini-3-flash',
        latency_ms: Date.now() - started,
      };
    },
  ],
];

const shortcutRaw: MockRaw[] = [
  [
    'POST',
    /^\/shortcuts\/([^/]+)\/run$/,
    (b, init, m, q) => {
      try {
        const s = findS(decodeURIComponent(m[1]));
        if (s.dangerous && !b.confirm) fail(400, `“${s.name}” contains protected actions — confirm to run it`, 'confirm_required');
        const accept = new Headers(init.headers).get('accept') ?? '';
        const t = Date.now();
        if (q.get('stream') === '1' || accept.includes('text/event-stream')) {
          return scSse(async function* (sig) {
            const out: StepResult[] = [];
            for (let i = 0; i < s.actions.length; i++) {
              const a = s.actions[i];
              yield ['start', { index: i, action: a.action, total: s.actions.length }];
              const r = await scStep(a, 0, sig);
              out.push(r);
              yield ['step', { index: i, ...r }];
              if (!r.ok && !a.continue_on_error) break;
            }
            yield ['done', scFinish(s, t, out)];
          }, init.signal);
        }
        return (async () => {
          const out: StepResult[] = [];
          for (const a of s.actions) {
            const r = await scStep(a, 0, init.signal);
            out.push(r);
            if (!r.ok && !a.continue_on_error) break;
          }
          return scJson(200, scFinish(s, t, out));
        })();
      } catch (e) {
        if (e instanceof ScHttpError) return scJson(e.status, { error: e.error, code: e.code });
        throw e;
      }
    },
  ],
];
// ---- demo data for the Shortcuts page: a long-running tile (Live Activity banner, ?run=stream) and an ask-at-run
// step (Deep focus asks how long to stay awake each time). Added here so the base seed list stays untouched.
shortcuts = [
  ...shortcuts.map((s) => (s.id === 'focus' ? { ...s, actions: s.actions.map((a) => (a.action === 'power.keep_awake' ? ({ ...a, ask: ['minutes'] } as ActionStep) : a)) } : s)),
  sc('stream', 'Go live', 'video', '#c9343f', [{ action: 'miner.stop' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }, { action: 'desktop.open_url', args: { url: 'https://studio.youtube.com' }, delay_s: 3 }, { action: 'audio.mic_mute', args: { muted: false } }, { action: 'audio.set_volume', args: { value: 0.5 }, delay_s: 2 }], 9, 4 * DAY),
];
// demo pins (device-local in the real app) so the Pinned row has something to show on first run
try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem('ao.shortcuts.pinned') == null) localStorage.setItem('ao.shortcuts.pinned', JSON.stringify(['movie', 'gaming', 'leaving']));
} catch {
  /* storage blocked */
}
// ---- shortcut run history (mock-only GET /shortcuts/{id}/runs): the last result plus a few older manual runs
const scRuns = new Map<string, RunResult[]>();
for (const s of shortcuts) {
  if (!s.last_result || !s.last_run_ms) continue;
  const older = s.id === 'mining' ? [1, 2, 3, 5, 6] : s.id === 'movie' ? [2, 6, 7, 9, 13] : s.id === 'gaming' ? [1, 3] : [3];
  const past = older.map((d) => ok(s.actions, s.last_run_ms! - d * DAY - ((d * 37) % 90) * MIN, 'manual', 520 + s.actions.length * 180 + ((d * 53) % 200)));
  // Mine overnight also failed two nights ago (NiceHash again), so its history shows a pattern
  if (s.id === 'mining') past[1] = { ...past[1], ok: false, steps: [{ action: s.actions[0].action, ok: false, error: 'NiceHash isn’t responding. Is it still installed?' }] };
  scRuns.set(s.id, [s.last_result, ...past]);
}

/** POST /ai/ask topic `shortcuts.patterns`: Gemini's routines, one compact JSON object per line (streamed word by word). */
const SC_PATTERNS = [
  { title: 'Wind down', summary: 'Most weeknights around 11 PM you switch to Silent, turn the volume down to 20% and stop the miner.', count: 9, span_days: 14, when: 'weeknights at 11 PM', steps: ['Switch to Silent mode', 'Set the volume to 20%', 'Stop the miner'], icon: 'moon-star', color: '#c2366f' },
  { title: 'Meeting ready', summary: 'Before your 10 AM calls you pause the music, unmute the mic and switch to Balanced.', count: 7, span_days: 14, when: 'weekdays at 10 AM', steps: ['Pause the music', 'Unmute the mic', 'Switch to Balanced mode'], icon: 'webcam', color: '#1c66d9' },
  { title: 'Back to mining', summary: 'When Steam closes you start the miner again and switch back to Silent.', count: 6, span_days: 12, when: 'when Steam closes', steps: ['Start the miner', 'Switch to Silent mode'], icon: 'pickaxe', color: '#5e6573' },
  { title: 'Morning catch-up', summary: 'Weekday mornings around 8 AM you open calendar.notion.so, set the volume to 30% and check for updates.', count: 8, span_days: 14, when: 'weekdays at 8 AM', steps: ['Open calendar.notion.so', 'Set the volume to 30%', 'Check for updates'], icon: 'coffee', color: '#bf4c10' },
];
const shortcutAsk: Record<string, (b: Body) => string> = {
  'shortcuts.patterns': () => SC_PATTERNS.map((p) => JSON.stringify(p)).join('\n'),
};
const shortcutActions: MockAction[] = [];

// ---- scedit block (shortcut editor worker): /ai/ask topic 'shortcut.suggest' for "Suggest Actions"
// data: { name, actions: string[], candidates: {action, args, title, why}[] } → one sentence built from the candidates.
shortcutAsk['shortcut.suggest'] = (b) => {
  const d = (b.data ?? {}) as { name?: string; candidates?: { why?: string }[] };
  const name = String(d.name ?? 'This shortcut').trim() || 'This shortcut';
  const why = (d.candidates ?? []).map((c) => c.why).filter((w): w is string => !!w);
  if (!why.length) return `“${name}” already covers the usual steps. Nothing obvious is missing.`;
  return `${name} usually also ${scList(why)}. Tap one to add it.`;
};
// ---- end scedit block

// ================================================================ SECTION: editor (automation editor worker)
// editor-only mock code lives here: pickers (apps, devices, events), test runs, trigger estimates.

// ---- editor shell (AutomationEditor): trigger estimates + AI check / name / diagnose texts

/** 7 days of 5-min samples for a metric path, with the hot evenings that match a-hot's run history. */
function shellSeries(path: string, days: number): { ts: number; v: number }[] {
  const step = 5 * MIN;
  const end = Date.now();
  const n = Math.round((days * DAY) / step);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // [centre (ms ago), peak] gaming sessions; the 3 hottest line up with a-hot's runs
  const spikes: [number, number][] = [
    [5 * HOUR + 40 * MIN, 87.4],
    [2 * DAY + 6 * HOUR, 86.2],
    [4 * DAY + 3 * HOUR, 88.1],
    [1 * DAY + 4 * HOUR, 83.6],
    [3 * DAY + 5 * HOUR, 82.9],
    [5 * DAY + 2 * HOUR, 84.4],
    [6 * DAY + 4 * HOUR, 81.7],
  ];
  const out: { ts: number; v: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const ts = end - (n - i) * step;
    const ago = end - ts;
    const h = new Date(ts).getHours() + new Date(ts).getMinutes() / 60;
    let gpu = 63 + 3 * Math.sin(((h - 9) / 24) * Math.PI * 2) + rnd() * 2.2;
    for (const [c, peak] of spikes) {
      const d = Math.abs(ago - c);
      if (d < 50 * MIN) gpu = Math.max(gpu, peak - (d / (50 * MIN)) ** 2 * (peak - 70) + (rnd() - 0.5) * 0.6);
    }
    let v = gpu;
    if (/cpu\.temp_c$/.test(path)) v = gpu - 6 + rnd() * 3;
    else if (/gpu\.\d+\.usage$/.test(path)) v = Math.min(100, (gpu - 55) * 3.1);
    else if (/cpu\.usage$/.test(path)) v = Math.min(100, 8 + (gpu - 60) * 2.2 + rnd() * 6);
    else if (/battery\.percent$/.test(path)) {
      // mostly plugged in; one unplugged afternoon three days ago that ran it down to 13%
      const off = ago - (3 * DAY + 7 * HOUR);
      v = off < 0 && off > -4 * HOUR ? Math.max(13, 100 + (off / HOUR) * 22) : 80;
    }
    out.push({ ts, v: Math.round(v * 10) / 10 });
  }
  return out;
}

const shellCmp = (a: number, op: string, b: number) => (op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : op === '<=' ? a <= b : op === '==' ? a === b : op === '!=' ? a !== b : false);

const shellRoutes: MockRoute[] = [
  [
    // backend gap: the agent has no estimate endpoint yet (it would replay its persisted metric history)
    'POST',
    /^\/automations\/estimate$/,
    async (b) => {
      const t = (b.trigger ?? {}) as { type?: string; path?: string; op?: string; value?: unknown; for_s?: number };
      if (t.type !== 'metric' || typeof t.value !== 'number' || !t.path) fail(400, 'only numeric metric triggers can be estimated');
      await sleep(380);
      const days = Math.min(7, Number(b.days ?? 7));
      const pts = shellSeries(t.path!, days);
      const cd = Number(b.cooldown_s ?? 0) * 1000;
      const forMs = Number(t.for_s ?? 0) * 1000;
      const fires: number[] = [];
      let since: number | null = null;
      let fired = false;
      let last = -Infinity;
      for (const p of pts) {
        if (shellCmp(p.v, t.op ?? '>', t.value as number)) {
          since ??= p.ts;
          if (!fired && p.ts - since + 5 * MIN >= forMs) {
            fired = true;
            if (p.ts - last >= cd) fires.push((last = p.ts));
          }
        } else {
          since = null;
          fired = false;
        }
      }
      const up = !String(t.op).startsWith('<');
      const peak = pts.reduce((m, p) => (up ? Math.max(m, p.v) : Math.min(m, p.v)), up ? -Infinity : Infinity);
      const unit = /temp_c$/.test(t.path!) ? '°C' : '%';
      return { window_ms: days * DAY, fires, peak, unit };
    },
  ],
];

const shellData = (b: Body) => (b.data ?? {}) as { name?: string; trigger?: { type?: string; path?: string; value?: unknown; time?: string }; actions?: ActionStep[]; error?: string; failed_step?: string; suggestion?: string };
const shellModeOf = (steps: ActionStep[] = []) => steps.find((s) => s.action === 'perf.set_mode')?.args?.mode as string | undefined;

const shellAsk: Record<string, (b: Body) => string> = {
  'automation.diagnose': (b) => {
    const d = shellData(b);
    const err = d.error ?? '';
    if (/armou?ry crate/i.test(err))
      return `**Armoury Crate’s service stopped answering**, so “${d.name ?? 'this automation'}” couldn’t switch the performance mode and stopped there. The alert after it never sent.\n\nThis usually happens right after the PC wakes from sleep, while the ArmouryCrate service is still starting. **Starting Armoury Crate first** and waiting a few seconds fixes it most of the time. A **retry after 10 s** covers the rest, and **Keep going if it fails** makes sure you still get the alert.`;
    return `The step **${d.failed_step ?? 'that failed'}** returned “${err || 'an error'}”, so the automation stopped there.\n\nTry it again with **Run Now**. If it keeps failing, let the remaining steps **keep going if it fails** so the rest still runs.`;
  },
  'automation.check': (b) => {
    const d = shellData(b);
    const mode = shellModeOf(d.actions);
    const hot = /temp_c/.test(d.trigger?.path ?? '') || /cool|hot|temp/i.test(d.name ?? '');
    if (hot && mode === 'silent')
      return `Mostly, but **Silent mode works against the goal**. It lowers fan speed, so the GPU sheds heat more slowly. In the last week it stayed above 85°C for 20 to 40 minutes after each switch.\n\n**Balanced** keeps the fans up, and **pausing the miner** removes most of the heat at the source. The alert step is a good idea either way.`;
    if (mode === 'turbo' && /night|quiet|sleep/i.test(d.name ?? '')) return `Turbo spins the fans up, which works against a quiet night. **Silent** is the usual choice here.`;
    return `Looks good. The steps match what “${d.name ?? 'this automation'}” says it does, and nothing here conflicts with your other automations.`;
  },
  'automation.name': (b) => {
    const d = shellData(b);
    const t = d.trigger ?? {};
    const mode = shellModeOf(d.actions);
    if (/temp_c/.test(t.path ?? '')) return mode === 'silent' ? 'Quiet down when the GPU runs hot' : 'Cool down a hot GPU';
    if (t.type === 'schedule') {
      const h = Number(String(t.time ?? '').split(':')[0]);
      if (h >= 20 || h < 4) return mode === 'silent' ? 'Quiet nights' : 'Wind down at night';
      if (h < 11) return 'Morning routine';
    }
    if (/windows/.test(t.path ?? '') && /steam|game/i.test(String(t.value))) return 'Game mode';
    if (/battery/.test(t.path ?? '')) return 'Save battery when low';
    return d.suggestion || 'My automation';
  },
};

// backend gap: phone-side triggers. The agent would mint a per-device token and accept
// POST /hooks/phone/{token} {source:'location'|'battery'|'focus', event} → hub event topic `phone`.
const editorRoutes: MockRoute[] = [
  ...shellRoutes,
  ['GET', /^\/automations\/hooks\/phone$/, async () => (await sleep(220), { url: 'https://gaming-pc.local:8443/api/hooks/phone/tok_7Qm2xV9pLa' })],
];
const editorRaw: MockRaw[] = [];
const edMode = (m?: string) => (m ? m[0].toUpperCase() + m.slice(1) : '');
const editorAsk: Record<string, (b: Body) => string> = {
  ...shellAsk,
  'automation.explain': (b) => {
    const d = shellData(b) as ReturnType<typeof shellData> & { cooldown_s?: number; trigger?: { op?: string; for_s?: number } };
    const t = d.trigger ?? {};
    const mode = shellModeOf(d.actions);
    const when = /temp_c/.test(t.path ?? '')
      ? `whenever the ${/gpu/.test(t.path ?? '') ? 'GPU' : 'CPU'} goes above **${t.value} °C**${t.for_s ? ` for ${Math.round(t.for_s / 60) || 1} min` : ''}`
      : t.type === 'schedule'
        ? `every day at **${t.time ?? 'the set time'}**`
        : /battery/.test(t.path ?? '')
          ? `when the battery drops to **${t.value}%**`
          : 'when its trigger matches';
    const steps = (d.actions ?? []).map((s) => (s.action === 'perf.set_mode' ? `switches to **${edMode(String(s.args?.mode))}** mode` : s.action === 'alert.send' ? 'sends you an **alert**' : s.action === 'miner.pause' ? '**pauses mining**' : `runs **${s.action}**`));
    const cd = Number(d.cooldown_s ?? 0);
    return `“${d.name || 'This automation'}” runs ${when}. It ${steps.join(', then ') || 'does nothing yet'}.\n\n${cd ? `After it runs, it waits **${cd >= 3600 ? `${cd / 3600} hr` : `${Math.round(cd / 60)} min`}** before it can run again.` : 'It can run again as soon as the trigger matches again.'}${mode === 'silent' && /temp_c/.test(t.path ?? '') ? ' Note that Silent lowers fan speed, which can keep a hot GPU hot for longer.' : ''}`;
  },
  'automation.optimize': (b) => {
    const d = shellData(b) as ReturnType<typeof shellData> & { cooldown_s?: number; trigger?: { for_s?: number }; local_suggestions?: string[] };
    const t = d.trigger ?? {};
    const tips: string[] = [];
    if (/temp_c/.test(t.path ?? '')) {
      if (!t.for_s || t.for_s < 60) tips.push('GPU temperature jumps for a few seconds whenever a game loads a scene. **Waiting 2 minutes** above the limit ignores those spikes, so it only fires when the card is really hot.');
      if (Number(d.cooldown_s ?? 0) < 900) tips.push('A **15-minute cooldown** gives the fans time to bring it down before it can switch modes again.');
    }
    if (/battery/.test(t.path ?? '') && Number(d.cooldown_s ?? 0) < 1800) tips.push('The battery level hovers around the limit, so a **30-minute cooldown** stops repeat runs.');
    if ((d.actions ?? []).at(-1)?.action === 'alert.send') tips.push('Letting the earlier steps **keep going if they fail** makes sure the alert still arrives.');
    return tips.length ? tips.join('\n\n') : `“${d.name || 'This automation'}” already looks solid. The trigger isn’t noisy and the steps don’t depend on each other.`;
  },
};
const editorActions: MockAction[] = [];

// ================================================================ SECTION: page (automations page / composer / run detail)

const pgJson = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const wantsStream = (init: RequestInit, q: URLSearchParams) => q.get('stream') === '1' || (new Headers(init.headers).get('accept') ?? '').includes('text/event-stream');

type InputLike = Omit<AutomationX, 'id' | 'created_ms' | 'updated_ms' | 'last_run_ms' | 'last_result' | 'run_count'>;
type Ctx = { automations?: { name: string; trigger?: Automation['trigger']; actions?: ActionStep[] }[]; apps?: string[]; temps?: Record<string, number>; miner?: string };
const WEEKDAYS5: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri'];

/** "only on weekdays", "also notify me", "at 10pm", "use turbo instead"… edits a draft in place (ao-ai's `base`). */
function refineDraft(base: InputLike, text: string): { a: InputLike; explanation: string; warnings: string[] } {
  const t = text.toLowerCase();
  const a = structuredClone(base) as InputLike;
  const did: string[] = [];
  const warnings: string[] = [];
  const at = t.match(/\b(?:at|after|from)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  const hhmm = at ? `${String(((Number(at[1]) % 12) + (at[3] === 'pm' || (!at[3] && Number(at[1]) < 7) ? 12 : 0)) % 24).padStart(2, '0')}:${at[2] ?? '00'}` : null;
  const days: Weekday[] | null = /week ?days|work ?days|mon(day)?\s*(to|-|–)\s*fri/.test(t) ? WEEKDAYS5 : /week ?ends?/.test(t) ? ['sat', 'sun'] : /every ?day|daily/.test(t) ? [] : null;
  if (a.trigger.type === 'schedule') {
    if (hhmm) (a.trigger.time = hhmm), delete a.trigger.cron, did.push(`runs at **${hhmm}**`);
    if (days) {
      const s = a.trigger.cron ? cronSimple(a.trigger.cron) : null;
      if (s) (a.trigger.time = s), delete a.trigger.cron;
      a.trigger.weekdays = days;
      did.push(days.length ? `only on **${days.length === 5 ? 'weekdays' : 'weekends'}**` : '**every day**');
    }
  } else if (days || hhmm) {
    const from = hhmm ?? '00:00';
    a.conditions = [...a.conditions.filter((c) => c.type !== 'time'), { type: 'time', from, to: hhmm ? '06:00' : '23:59', weekdays: days ?? [] }];
    did.push(days?.length ? `only on **${days.length === 5 ? 'weekdays' : 'weekends'}**` : `only after **${from}**`);
  }
  const mode = t.match(/\b(turbo|silent|balanced|performance)\b/)?.[1];
  if (mode) {
    const m = mode === 'performance' ? 'turbo' : mode;
    const i = a.actions.findIndex((s) => s.action === 'perf.set_mode');
    if (i >= 0) a.actions[i] = { ...a.actions[i], args: { mode: m } };
    else a.actions.push({ action: 'perf.set_mode', args: { mode: m } });
    did.push(`switches to **${m[0].toUpperCase()}${m.slice(1)}**`);
  }
  if (/\b(notify|tell me|alert|let me know|ping)\b/.test(t) && !a.actions.some((s) => s.action === 'alert.send')) {
    a.actions.push({ action: 'alert.send', args: { title: a.name, body: 'This automation just ran.', level: 'info' } });
    did.push('**notifies you**');
  }
  if (/\b(stop|pause)\b.*\bmin(er|ing)\b/.test(t) && !a.actions.some((s) => s.action.startsWith('miner.'))) a.actions.unshift({ action: 'miner.pause' }), did.push('**pauses mining** first');
  if (/\bplugged|charger|on ac|on power\b/.test(t)) (a.conditions = [...a.conditions.filter((c) => c.type !== 'power'), { type: 'power', on: 'plugged' }]), did.push('only when **plugged in**');
  if (/\bon battery|unplugged\b/.test(t)) (a.conditions = [...a.conditions.filter((c) => c.type !== 'power'), { type: 'power', on: 'battery' }]), did.push('only **on battery**');
  const cool = t.match(/once an? (hour|day)|at most (?:once )?every (\d+) ?(min|hour)/);
  if (cool) (a.cooldown_s = cool[1] === 'day' ? 86400 : cool[1] === 'hour' ? 3600 : Number(cool[2]) * (cool[3] === 'hour' ? 3600 : 60)), did.push(`runs at most **${cool[1] ? `once an ${cool[1]}`.replace('an day', 'a day') : `every ${cool[2]} ${cool[3]}`}**`);
  const temp = t.match(/(\d{2,3})\s*°?\s*c?\b/);
  if (temp && a.trigger.type === 'metric' && /temp_c$/.test(a.trigger.path)) (a.trigger.value = Number(temp[1])), did.push(`fires above **${temp[1]} °C**`);
  if (/\b(rename|call it)\b/.test(t)) {
    const n = text.replace(/.*\b(rename( it)?( to)?|call it)\s*/i, '').trim();
    if (n) (a.name = n.replace(/^["“]|["”]$/g, '')), did.push(`is called **${a.name}**`);
  }
  if (!did.length) warnings.push('I couldn’t tell what to change. Try “only on weekdays”, “also notify me” or “at 10 PM”.');
  return { a, explanation: did.length ? `Updated: it now ${did.join(', ')}.` : 'No changes.', warnings };
}

function cronSimple(cron: string): string | null {
  const [m, h] = cron.trim().split(/\s+/);
  return /^\d+$/.test(m ?? '') && /^\d+$/.test(h ?? '') ? `${h.padStart(2, '0')}:${m.padStart(2, '0')}` : null;
}

/** Duplicate / conflict notes from the grounding `context` (what the real agent gets from the PWA). */
function groundingNotes(d: DraftEx, ctx: Ctx | undefined): { warnings: string[]; note: string } {
  const warnings: string[] = [];
  let note = '';
  const sig = (tr: unknown) => {
    const x = (tr ?? {}) as Record<string, unknown>;
    const c = (x.condition ?? {}) as Record<string, unknown>;
    return [x.topic ?? x.path ?? x.type, c.path, c.value ?? x.value, x.cron ?? x.time].map((v) => String(v ?? '')).join('|').toLowerCase();
  };
  const want = String((d.trigger.condition as { value?: unknown } | undefined)?.value ?? '').toLowerCase();
  for (const o of ctx?.automations ?? []) {
    const tr = (o.trigger ?? {}) as Record<string, unknown>;
    const same = sig(d.trigger) === sig(tr) || (want && String(tr.value ?? '').toLowerCase() === want);
    if (same) warnings.push(`This overlaps with “${o.name}”, which already reacts to the same thing.`);
    const mode = d.actions.find((s) => s.action === 'perf.set_mode')?.args?.mode;
    const theirs = o.actions?.find((s) => s.action === 'perf.set_mode')?.args?.mode;
    if (!same && mode && theirs && mode !== theirs && d.trigger.kind === 'schedule' && tr.type === 'schedule') warnings.push(`This may fight “${o.name}”, which sets ${String(theirs)} mode on a schedule too.`);
  }
  if (want && ctx?.apps?.length) {
    const hit = ctx.apps.find((x) => x.toLowerCase().includes(want));
    if (hit) note = ` I matched it to **${hit}**, which is installed on your PC.`;
  }
  if (d.trigger.kind === 'topic' && /temp_c/.test(String(d.trigger.condition?.path)) && ctx?.temps?.gpu) note += ` Your GPU is at **${Math.round(ctx.temps.gpu)} °C** right now.`;
  return { warnings, note };
}

// Mock-only run fields (backend gap): per-step `ms` and `trigger_context` parsed from `reason`.
function enrichRun(r: RunResult) {
  const m = /^(\S+) = (\S+) (?:>=|<=|>|<|==|!=|contains) (\S+)(?: for (\d+)s)?/.exec(r.reason ?? '');
  const n = (v: string) => (Number.isFinite(Number(v)) ? Number(v) : v);
  const trigger_context = m && Number.isFinite(Number(m[2])) ? { path: m[1], value: n(m[2]), threshold: n(m[3]), held_s: m[4] ? Number(m[4]) + (Math.floor(r.ts / 1000) % 17) : undefined } : null;
  const w = r.steps.map((s, i) => (s.ok ? 1 + (((r.ts / 1000 + i * 7) | 0) % 5) / 4 : 6));
  const total = w.reduce((a, b) => a + b, 0) || 1;
  let left = r.duration_ms;
  const steps = r.steps.map((s, i) => {
    const ms = i === r.steps.length - 1 ? Math.max(1, left) : Math.max(1, Math.round((r.duration_ms * w[i]) / total));
    left -= ms;
    return { ...s, ms };
  });
  return { ...structuredClone(r), steps, trigger_context };
}

// ---- global pause (backend gap: GET/PUT/DELETE /automations/pause)
const pauseState: { until_ms: number | null; while: 'gaming' | null; since_ms: number | null; indefinite: boolean } = { until_ms: null, while: null, since_ms: null, indefinite: false };
const pauseView = () => {
  if (pauseState.until_ms && pauseState.until_ms <= Date.now()) Object.assign(pauseState, { until_ms: null, while: null, since_ms: null, indefinite: false });
  return { paused: !!(pauseState.until_ms || pauseState.while || pauseState.indefinite), ...pauseState };
};

// ---- suggestions from usage patterns (backend gap: GET /automations/suggestions, POST …/{id}/dismiss)
const sugDismissed = new Set<string>();
const SUGGESTIONS = [
  {
    id: 'sg-movie',
    title: 'Movie night Fridays & Saturdays',
    why: 'You run “Movie night” around 8 PM on Fridays and Saturdays.',
    evidence: { count: 9, days: 14, label: 'seen 9× in 2 weeks' },
    icon: 'film',
    color: 'orange',
    input: { name: 'Movie night Fridays & Saturdays', trigger: { type: 'schedule', time: '20:00', weekdays: ['fri', 'sat'] }, actions: [{ action: 'shortcut.run', args: { id: 'movie' } }] },
  },
  {
    id: 'sg-zoom',
    title: 'Pause mining during calls',
    why: 'You stop the miner by hand when Zoom opens.',
    evidence: { count: 6, days: 14, label: 'seen 6× in 2 weeks' },
    icon: 'pause',
    color: 'blue',
    input: { name: 'Pause mining during calls', trigger: { type: 'metric', path: 'windows', op: 'contains', value: 'zoom', for_s: 0 }, actions: [{ action: 'miner.pause' }] },
  },
  {
    id: 'sg-morning',
    title: 'Good morning on weekdays',
    why: 'You run “Good morning” at about 8:15 on weekdays.',
    evidence: { count: 8, days: 14, label: 'seen 8× in 2 weeks' },
    icon: 'sun',
    color: 'amber',
    input: { name: 'Good morning on weekdays', trigger: { type: 'schedule', time: '08:15', weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] }, actions: [{ action: 'shortcut.run', args: { id: 'morning' } }] },
  },
];

const pageRoutes: MockRoute[] = [
  [
    'GET',
    /^\/automations\/([^/]+)\/runs$/,
    (_b, m, q) => {
      const a = findA(decodeURIComponent(m[1]));
      const n = Math.min(50, Math.max(1, Number(q.get('limit') ?? 50) || 50));
      return { runs: (runs.get(a.id) ?? []).slice(0, n).map(enrichRun) };
    },
  ],
  ['GET', /^\/automations\/pause$/, () => pauseView()],
  [
    'PUT',
    /^\/automations\/pause$/,
    (b) => {
      const until = Number(b.until_ms) || null;
      const wh = b.while === 'gaming' ? 'gaming' : null;
      const indefinite = b.indefinite === true;
      if (!until && !wh && !indefinite) fail(400, 'until_ms, while or indefinite is required');
      Object.assign(pauseState, { until_ms: until, while: wh, indefinite: !until && !wh && indefinite, since_ms: Date.now() });
      return pauseView();
    },
  ],
  [
    'DELETE',
    /^\/automations\/pause$/,
    () => {
      Object.assign(pauseState, { until_ms: null, while: null, since_ms: null, indefinite: false });
      return pauseView();
    },
  ],
  [
    'GET',
    /^\/automations\/suggestions$/,
    () => ({ suggestions: structuredClone(SUGGESTIONS.filter((s) => !sugDismissed.has(s.id) && !automations.some((a) => a.name.toLowerCase() === s.title.toLowerCase()))) }),
  ],
  [
    'POST',
    /^\/automations\/suggestions\/([^/]+)\/dismiss$/,
    (_b, m) => {
      sugDismissed.add(decodeURIComponent(m[1]));
      return { ok: true };
    },
  ],
];

const pageRaw: MockRaw[] = [
  [
    'POST',
    /^\/automations\/([^/]+)\/run$/,
    (_b, init, m, q) => {
      const id = decodeURIComponent(m[1]);
      const a = automations.find((x) => x.id === id);
      if (!a) return pgJson(404, { error: `automation ${id}`, code: 'not_found' });
      if (!wantsStream(init, q)) {
        void runAutomation(id);
        return pgJson(200, { ok: true, started: true });
      }
      return sse(async function* () {
        const queue: [string, unknown][] = [];
        let wake: (() => void) | null = null;
        let final: RunResult | null = null;
        // the run itself isn't tied to the client: closing the page doesn't cancel it (same as the agent)
        void runAutomation(id, (i, phase, r) => {
          queue.push(phase === 'start' ? ['start', { index: i, action: a.actions[i].action, total: a.actions.length }] : ['step', { index: i, ...r }]);
          wake?.();
        }).then((res) => {
          final = res;
          wake?.();
        });
        for (;;) {
          while (queue.length) yield queue.shift()!;
          if (final) break;
          await new Promise<void>((r) => (wake = r));
          wake = null;
        }
        yield ['done', final];
      }, init.signal);
    },
  ],
  [
    'POST',
    /^\/ai\/automation$/,
    async (b, init, _m, q) => {
      const text = String(b.text ?? '').trim();
      if (!text) return pgJson(400, { error: 'text is required', code: 'bad_request' });
      const started = Date.now();
      const ctx = b.context as Ctx | undefined;
      let automation: Record<string, unknown>;
      let explanation: string;
      let warnings: string[];
      if (b.base && typeof b.base === 'object') {
        const r = refineDraft(b.base as InputLike, text);
        automation = r.a as unknown as Record<string, unknown>;
        explanation = r.explanation;
        warnings = r.warnings;
      } else {
        const r = draftFor(text);
        const g = groundingNotes(r.d, ctx);
        automation = r.d as unknown as Record<string, unknown>;
        explanation = r.explanation + g.note;
        warnings = [...r.warnings, ...g.warnings];
      }
      const done: AiAutomationResponse = { automation: automation as unknown as AutomationDraft, explanation, warnings, proposal: null, model: 'gemini-3-pro', latency_ms: 0 };
      if (!wantsStream(init, q)) {
        await sleep(b.base ? 700 : 1500 + Math.random() * 700, init.signal).catch(() => {});
        return pgJson(200, { ...done, latency_ms: Date.now() - started });
      }
      return sse(async function* (sig) {
        yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3-pro' }];
        await sleep(b.base ? 260 : 520, sig);
        if (!b.base) {
          yield ['draft', { stage: 'trigger', automation: { name: automation.name, trigger: automation.trigger } }];
          await sleep(420, sig);
          yield ['draft', { stage: 'conditions', automation: { name: automation.name, trigger: automation.trigger, conditions: automation.conditions ?? [] } }];
          await sleep(300, sig);
          const acts = (automation.actions as ActionStep[]) ?? [];
          for (let i = 1; i <= acts.length; i++) {
            yield ['draft', { stage: 'steps', automation: { ...automation, actions: acts.slice(0, i) } }];
            await sleep(260, sig);
          }
        }
        const words = explanation.match(/\S+\s*/g) ?? [explanation];
        for (let i = 0; i < words.length; i += 2) {
          yield ['delta', { text: words.slice(i, i + 2).join('') }];
          await sleep(22 + Math.random() * 30, sig);
        }
        yield ['done', { ...done, latency_ms: Date.now() - started }];
      }, init.signal);
    },
  ],
];

const pageAsk: Record<string, (b: Body) => string> = {
  'automation.diagnose': (b) => {
    const d = (b.data ?? {}) as { error?: string; step?: string; failed_step?: string; automation?: string; name?: string };
    const err = String(d.error ?? '');
    if (/armoury|armory/i.test(err))
      return 'The **Armoury Crate** service on your PC wasn’t running when this fired, so the performance-mode change had nothing to talk to. It usually stops after a Windows update or when the laptop wakes from sleep.\n\nThe simplest fix is to **start Armoury Crate first** and give it a few seconds, or fall back to a Windows power plan if it still isn’t there.';
    if (/timed? ?out/i.test(err))
      return 'The step **took longer than 30 seconds** and was stopped. The miner process didn’t exit in time, which happens when the GPU driver is busy.\n\nTry again after a short wait, or let the automation **keep going if this step fails** so the alert still reaches you.';
    if (/protected|dangerous|confirm/i.test(err)) return 'This step is **protected**, so the PC won’t run it from an automation unless you allow protected actions for this automation.';
    return `The step **${d.failed_step ?? d.step ?? 'that failed'}** returned an error: “${err || 'unknown error'}”. Running it once by hand usually shows whether it’s a one-off. If it keeps happening, let the automation keep going when this step fails.`;
  },
};

// ================================================================ SECTION: composer (AI composer worker)
// POST /ai/automation and /ai/shortcut as the "Describe it" composer uses them: SSE when `?stream=1` (draft stages,
// explanation deltas, done), plus fields the real agent doesn't return yet (backend gap): `uncertain` slots the AI
// had to guess (with answer patches) and `conflicts` with the user's existing items from the grounding `context`.
// Pace: localStorage['ao.mock.draftPace'] multiplies the stream delays (e.g. 6 for a mid-stream screenshot).

type CxTrigger = Record<string, unknown> & { type: string };
type CxInput = { name: string; trigger: CxTrigger; conditions: Record<string, unknown>[]; actions: ActionStep[]; cooldown_s: number; enabled: boolean };
type CxOption = { label: string; token?: string; patch?: Record<string, unknown>; explanation?: string; conflicts?: CxConflict[] };
type CxSlot = { path: string; question: string; token?: string; options: CxOption[] };
type CxConflict = { id: string; name: string; kind: 'duplicate' | 'conflict'; message: string; changes?: string[]; update?: Record<string, unknown> };
type CxItem = { id?: string; name: string; trigger?: Record<string, unknown>; actions?: ActionStep[] };

const cxPace = () => {
  try {
    return Math.max(0.2, Number(localStorage.getItem('ao.mock.draftPace')) || 1);
  } catch {
    return 1;
  }
};
const cxHm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m || 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};
const cxCap = (s: string) => s[0].toUpperCase() + s.slice(1);
const cxPhrase = (a: ActionStep): string => {
  if (a.action === 'miner.pause') return 'pauses mining';
  if (a.action === 'miner.resume') return 'resumes mining';
  if (a.action === 'alert.send') return 'alerts you';
  if (a.action === 'packages.check') return 'checks for updates';
  return scPhrase(a);
};
const at24 = (time: string) => ({ type: 'schedule', time, weekdays: [] as Weekday[] });
const appTrig = (value: string) => ({ type: 'metric', path: 'windows', op: 'contains', value, for_s: 0 });
const perf = (mode: string): ActionStep => ({ action: 'perf.set_mode', args: { mode } });

/** Keyword drafts in the agent's typed shape, with the slots it had to guess. */
function cxDraft(text: string): { d: CxInput; slots: CxSlot[]; explanation: string; warnings: string[] } | null {
  const t = text.toLowerCase();
  const base = { enabled: false, conditions: [] as Record<string, unknown>[], cooldown_s: 60 };
  if (/\bsteam\b/.test(t)) {
    const acts = [{ action: 'miner.pause' }, perf('turbo')];
    return {
      d: { ...base, name: 'Pause mining when Steam opens', trigger: appTrig('steam'), actions: acts, cooldown_s: 300 },
      slots: [
        {
          path: 'actions.1.args.mode',
          question: 'Which performance mode while you play?',
          token: 'Turbo',
          options: ['turbo', 'balanced', 'silent'].map((m) => ({ label: cxCap(m), patch: { actions: [{ action: 'miner.pause' }, perf(m)] } })),
        },
      ],
      explanation: 'Watches for **Steam** to open. Mining pauses so the GPU is free, and the PC switches to **Turbo** while you play.',
      warnings: [],
    };
  }
  if (/\b(game|gaming|games|play)\b/.test(t)) {
    const acts = [{ action: 'miner.pause' }, perf('turbo')];
    return {
      d: { ...base, name: 'Pause mining while gaming', trigger: appTrig('steam'), actions: acts, cooldown_s: 300 },
      slots: [
        {
          path: 'trigger.app',
          question: 'Which app counts as gaming?',
          token: 'Steam',
          options: [
            { label: 'Steam', token: 'Steam', patch: { trigger: appTrig('steam') }, explanation: 'I took **Steam** opening to mean you’re gaming. Mining pauses so the GPU is free and the PC switches to **Turbo**.' },
            { label: 'Any game', token: 'a game', patch: { trigger: { type: 'metric', path: 'miner.rules.hold_reason', op: 'contains', value: 'is running', for_s: 0 }, name: 'Pause mining during games' }, explanation: 'Whenever **any game** from your game list starts, mining pauses so the GPU is free and the PC switches to **Turbo**.' },
            { label: 'Epic Games', token: 'Epic Games', patch: { trigger: appTrig('epicgameslauncher') }, explanation: 'When the **Epic Games** launcher opens, mining pauses so the GPU is free and the PC switches to **Turbo**.' },
          ],
        },
      ],
      explanation: 'I took **Steam** opening to mean you’re gaming. Mining pauses so the GPU is free and the PC switches to **Turbo**.',
      warnings: [],
    };
  }
  if (/\b(night|sleep|bed|quiet|fans?|silent)\b/.test(t)) {
    const opts = ['22:00', '22:30', '23:00', '00:00'].map((h) => ({ label: h === '00:00' ? 'Midnight' : cxHm(h).replace(':00', ''), token: cxHm(h), patch: { trigger: at24(h) } }));
    return {
      d: { ...base, name: 'Quiet fans at bedtime', trigger: at24('22:30'), actions: [perf('silent'), { action: 'audio.set_volume', args: { value: 0.2 } }] },
      slots: [{ path: 'trigger', question: 'What time do you usually go to bed?', token: cxHm('22:30'), options: opts }],
      explanation: `Every night at **${cxHm('22:30')}** the PC switches to **Silent** (lower fan speeds) and turns the volume down to 20%.`,
      warnings: [],
    };
  }
  if (/\b(battery|unplug|charge|charging)\b/.test(t)) {
    const trig = (v: number) => ({ type: 'metric', path: 'system.battery.percent', op: '<=', value: v, for_s: 0 });
    return {
      d: { ...base, name: 'Save battery when low', trigger: trig(20), actions: [perf('silent'), { action: 'miner.stop' }], cooldown_s: 1800 },
      slots: [{ path: 'trigger', question: 'How low is low?', token: '20%', options: [10, 15, 20, 30].map((v) => ({ label: `${v}%`, token: `${v}%`, patch: { trigger: trig(v) } })) }],
      explanation: 'When the battery drops to **20%** the PC switches to Silent and stops the miner.',
      warnings: [],
    };
  }
  if (/\b(hot|temp|temperature|overheat|cool)\b/.test(t)) {
    const trig = (v: number) => ({ type: 'metric', path: 'system.gpu.0.temp_c', op: '>', value: v, for_s: 120 });
    return {
      d: { ...base, name: 'Cool down when the GPU is hot', trigger: trig(83), actions: [perf('silent'), { action: 'alert.send', args: { title: 'GPU is hot', body: 'Switched to Silent mode.', level: 'warning' } }], cooldown_s: 900 },
      slots: [{ path: 'trigger', question: 'How hot is too hot?', token: '83°C', options: [78, 83, 88].map((v) => ({ label: `${v} °C`, token: `${v}°C`, patch: { trigger: trig(v) } })) }],
      explanation: 'If the GPU stays above **83 °C** for two minutes, the PC drops to Silent and alerts you.',
      warnings: [],
    };
  }
  if (/\b(leav|away|step out|desk)\w*/.test(t)) {
    const idle = (min: number) => ({ type: 'metric', path: 'system.idle_s', op: '>=', value: min * 60, for_s: 0 });
    return {
      d: { ...base, name: 'Lock when I step away', trigger: idle(10), actions: [{ action: 'media.pause' }, { action: 'power.lock' }] },
      slots: [{ path: 'trigger', question: 'How long before it counts as away?', token: '10 min', options: [5, 10, 30].map((v) => ({ label: `${v} min idle`, token: `${v} min`, patch: { trigger: idle(v) } })) }],
      explanation: 'After **10 minutes** without keyboard or mouse input, playback pauses and the PC locks.',
      warnings: ['Anything unsaved stays open behind the lock screen.'],
    };
  }
  return null;
}

/** "already switches to Silent at 11:00 PM" */
function cxDoes(o: CxItem): string {
  const tr = (o.trigger ?? {}) as Record<string, unknown>;
  const acts = (o.actions ?? []).map(cxPhrase);
  const what = scList(acts.slice(0, 2));
  if (tr.type === 'schedule' && typeof tr.time === 'string') return `${what} at ${cxHm(tr.time)}`;
  if (tr.type === 'metric' && tr.path === 'windows') return `${what} when ${cxCap(String(tr.value))} opens`;
  if (tr.type === 'metric' && tr.path === 'system.battery.percent') return `${what} at ${tr.value}% battery`;
  if (tr.type === 'metric' && /temp_c$/.test(String(tr.path))) return `${what} above ${tr.value} °C`;
  return what;
}

/** Duplicates and clashes with the user's automations, with a "change that one instead" version when it differs. */
function cxConflicts(d: CxInput, ctx: CxItem[]): CxConflict[] {
  const out: CxConflict[] = [];
  const mins = (time: unknown) => (typeof time === 'string' ? Number(time.split(':')[0]) * 60 + Number(time.split(':')[1] ?? 0) : NaN);
  const near = (a: number, b: number) => Math.min(Math.abs(a - b), 1440 - Math.abs(a - b)) <= 120;
  const modeOf = (xs: ActionStep[] | undefined) => xs?.find((s) => s.action === 'perf.set_mode')?.args?.mode;
  for (const o of ctx) {
    if (!o.id) continue;
    const tr = (o.trigger ?? {}) as Record<string, unknown>;
    const a = d.trigger;
    const same =
      a.type === tr.type &&
      (a.type === 'schedule'
        ? near(mins(a.time), mins(tr.time))
        : a.type === 'metric'
          ? a.path === tr.path && (a.path !== 'windows' || String(a.value).toLowerCase() === String(tr.value).toLowerCase())
          : JSON.stringify(a) === JSON.stringify(tr));
    const theirs = o.actions ?? [];
    if (same) {
      const changes: string[] = [];
      const upd = structuredClone(automations.find((x) => x.id === o.id));
      const timeDiff = a.type === 'schedule' && a.time !== tr.time;
      if (timeDiff) changes.push(`Start at **${cxHm(String(a.time))}** instead of ${cxHm(String(tr.time))}`);
      const extra = d.actions.filter((s) => !theirs.some((x) => x.action === s.action));
      for (const s of extra) changes.push(`Also ${cxPhrase(s)}`);
      const mode = modeOf(d.actions);
      if (mode && modeOf(theirs) && mode !== modeOf(theirs)) changes.push(`Switch to **${cxCap(String(mode))}** instead of ${cxCap(String(modeOf(theirs)))}`);
      let update: Record<string, unknown> | undefined;
      if (upd && changes.length) {
        const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...rest } = upd;
        const acts = theirs.map((x) => (x.action === 'perf.set_mode' && mode ? perf(String(mode)) : x));
        update = { ...rest, trigger: timeDiff ? a : rest.trigger, actions: [...acts, ...extra] };
      }
      out.push({
        id: o.id,
        name: o.name,
        kind: 'duplicate',
        message: `**${o.name}** already ${cxDoes(o)}.${changes.length ? ' You could change that one instead of adding another:' : ' This one wouldn’t add anything new.'}`,
        changes: changes.length ? changes : undefined,
        update,
      });
      continue;
    }
    const mine = modeOf(d.actions);
    const other = modeOf(theirs);
    if (mine && other && mine !== other && a.type === 'schedule' && tr.type === 'schedule' && Math.abs(mins(a.time) - mins(tr.time)) <= 240)
      out.push({ id: o.id, name: o.name, kind: 'conflict', message: `**${o.name}** ${cxDoes(o)}, which would undo **${cxCap(String(mine))}** from this one.` });
  }
  return out.slice(0, 2);
}

/** Same keyword drafter as SECTION: shortcuts, without its built-in delay (the stream paces itself). */
function cxShortcut(text: string) {
  const steps = scStepsFrom(text);
  const lower = text.toLowerCase();
  const theme = SC_THEMES.find((x) => x.re.test(lower)) ?? scThemeFromSteps(steps);
  const icon = scPickIcon(theme.icons);
  const taken = new Set(shortcuts.map((s) => s.name.toLowerCase()));
  const name = taken.has(theme.name.toLowerCase()) ? `${theme.name} 2` : theme.name;
  const warnings: string[] = [];
  if (!steps.length) warnings.push('I couldn’t match that to anything the PC can do. Try “dim the screen, set volume 30% and pause music”.');
  if (steps.some((s) => DANGEROUS.has(s.action))) warnings.push('Includes a protected action, so you’ll hold to confirm each time.');
  const slots: CxSlot[] = [];
  const withArg = (i: number, args: Record<string, unknown>) => ({ actions: steps.map((s, j) => (j === i ? { ...s, args: { ...s.args, ...args } } : s)) });
  const bi = steps.findIndex((s) => s.action === 'display.set_brightness');
  if (bi >= 0 && !/bright(ness)?[^.,]*\d|(dim|screen)[^.,]*\d/.test(lower)) {
    const cur = Math.round(Number(steps[bi].args?.value) * 100);
    slots.push({ path: `actions.${bi}.args.value`, question: 'How bright should the screen be?', token: `${cur}%`, options: [10, 30, 50, 80].map((v) => ({ label: `${v}%`, token: `${v}%`, patch: withArg(bi, { value: v / 100 }) })) });
  }
  const pi = steps.findIndex((s) => s.action === 'perf.set_mode');
  if (pi >= 0 && !/\b(turbo|silent|balanced|quiet|performance)\b/.test(lower)) {
    const cur = String(steps[pi].args?.mode);
    slots.push({ path: `actions.${pi}.args.mode`, question: 'Which performance mode?', token: cxCap(cur), options: ['turbo', 'balanced', 'silent'].map((m) => ({ label: cxCap(m), token: cxCap(m), patch: withArg(pi, { mode: m }) })) });
  }
  return { shortcut: { name, icon, color: theme.color, actions: steps, dangerous: isDanger(steps) }, slots, warnings, explanation: steps.length ? `“${name}” ${scList(steps.filter((s) => s.action !== 'shortcut.run').map(scPhrase))}.` : 'Nothing to add yet.' };
}

/** Shortcuts that already do most of the same steps. */
function cxShortcutConflicts(steps: ActionStep[], ctx: CxItem[]): CxConflict[] {
  if (steps.length < 2) return [];
  const out: CxConflict[] = [];
  for (const o of ctx) {
    if (!o.id) continue;
    const theirs = o.actions ?? [];
    const shared = steps.filter((s) => theirs.some((x) => x.action === s.action));
    if (shared.length < 2 || shared.length < Math.ceil((steps.length * 2) / 3)) continue;
    const extra = steps.filter((s) => !theirs.some((x) => x.action === s.action));
    const changed = steps.filter((s) => theirs.some((x) => x.action === s.action && JSON.stringify(x.args ?? {}) !== JSON.stringify(s.args ?? {})));
    const changes = [...changed.map((s) => cxCap(scPhrase(s)).replace(/^Sets/, 'Set').replace(/^Switches/, 'Switch')), ...extra.map((s) => `Also ${scPhrase(s)}`)];
    const actions = [...theirs.map((x) => changed.find((s) => s.action === x.action) ?? x), ...extra];
    out.push({
      id: o.id,
      name: o.name,
      kind: 'duplicate',
      message: `**${o.name}** already ${scList(shared.map(scPhrase))}.${changes.length ? ' You could change that one instead:' : ''}`,
      changes: changes.length ? changes : undefined,
      update: changes.length ? { name: o.name, enabled: true, trigger: { type: 'manual' }, conditions: [], actions, cooldown_s: 0, allow_dangerous: false, notify: false } : undefined,
    });
  }
  return out.slice(0, 1);
}

const composerRaw: MockRaw[] = [
  [
    'POST',
    /^\/ai\/automation$/,
    async (b, init, _m, q) => {
      const text = String(b.text ?? '').trim();
      if (!text) return pgJson(400, { error: 'text is required', code: 'bad_request' });
      const started = Date.now();
      const ctx = b.context as (Ctx & { automations?: CxItem[] }) | undefined;
      const answers = Array.isArray(b.answers) ? (b.answers as { answer?: string }[]) : [];
      let automation: Record<string, unknown>;
      let explanation: string;
      let warnings: string[];
      let uncertain: CxSlot[] = [];
      let conflicts: CxConflict[] = [];
      const refine = b.base && typeof b.base === 'object';
      if (refine) {
        const r = refineDraft(b.base as InputLike, answers.length ? answers.map((a) => String(a.answer ?? '')).join(', ') : text);
        automation = r.a as unknown as Record<string, unknown>;
        explanation = r.explanation;
        warnings = r.warnings;
      } else {
        const x = cxDraft(text);
        if (x) {
          automation = x.d as unknown as Record<string, unknown>;
          explanation = x.explanation;
          warnings = x.warnings;
          uncertain = x.slots;
          conflicts = cxConflicts(x.d, ctx?.automations ?? []);
          // each patchable answer carries the conflicts it would have, so a local patch keeps the callout honest
          uncertain = uncertain.map((s) => ({ ...s, options: s.options.map((o) => (o.patch ? { ...o, conflicts: cxConflicts({ ...x.d, ...o.patch } as CxInput, ctx?.automations ?? []) } : o)) }));
        } else {
          const r = draftFor(text);
          const g = groundingNotes(r.d, ctx);
          automation = r.d as unknown as Record<string, unknown>;
          explanation = r.explanation + g.note;
          warnings = [...r.warnings, ...g.warnings];
          if (r.d.trigger.kind === 'schedule' && /reminder|wasn’t sure/i.test(r.explanation + r.warnings.join(' ')))
            uncertain = [{ path: 'trigger', question: 'When should it run?', token: cxHm('09:00'), options: ['08:00', '09:00', '18:00', '21:00'].map((h) => ({ label: cxHm(h), token: cxHm(h), patch: { trigger: at24(h) } })) }];
        }
      }
      const done = { automation, explanation, warnings, uncertain, conflicts, proposal: null, model: 'gemini-3-pro', latency_ms: 0 };
      if (!wantsStream(init, q)) {
        await sleep(refine ? 700 : 1500 + Math.random() * 700, init.signal).catch(() => {});
        return pgJson(200, { ...done, latency_ms: Date.now() - started });
      }
      const k = cxPace();
      return sse(async function* (sig) {
        yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3-pro', feature: 'automation' }];
        await sleep((refine ? 260 : 480) * k, sig);
        if (!refine) {
          yield ['draft', { stage: 'name', automation: { name: automation.name } }];
          await sleep(300 * k, sig);
          yield ['draft', { stage: 'trigger', automation: { name: automation.name, trigger: automation.trigger } }];
          await sleep(420 * k, sig);
          yield ['draft', { stage: 'conditions', automation: { name: automation.name, trigger: automation.trigger, conditions: automation.conditions ?? [] } }];
          await sleep(300 * k, sig);
          const acts = (automation.actions as ActionStep[]) ?? [];
          for (let i = 1; i <= acts.length; i++) {
            yield ['draft', { stage: 'steps', automation: { ...automation, actions: acts.slice(0, i) } }];
            await sleep(280 * k, sig);
          }
        }
        const words = explanation.match(/\S+\s*/g) ?? [explanation];
        for (let i = 0; i < words.length; i += 2) {
          yield ['delta', { text: words.slice(i, i + 2).join('') }];
          await sleep((22 + Math.random() * 30) * k, sig);
        }
        yield ['done', { ...done, latency_ms: Date.now() - started }];
      }, init.signal);
    },
  ],
  [
    'POST',
    /^\/ai\/shortcut$/,
    async (b, init, m, q) => {
      const text = String(b.text ?? '').trim();
      // "name these steps" (editor, with `actions`) and plain JSON callers keep SECTION: shortcuts' drafter
      if (Array.isArray(b.actions) && b.actions.length && !wantsStream(init, q)) {
        try {
          return pgJson(200, await shortcutRoutes.find((x) => x[1].source === /^\/ai\/shortcut$/.source)![2](b, m, q));
        } catch (e) {
          return e instanceof ScHttpError ? pgJson(e.status, { error: e.error, code: e.code }) : pgJson(500, { error: String(e), code: 'internal' });
        }
      }
      if (!text) return pgJson(400, { error: 'text is required', code: 'bad_request' });
      const started = Date.now();
      const r = cxShortcut(text);
      const ctx = ((b.context as { shortcuts?: CxItem[] } | undefined)?.shortcuts ?? []).filter((s) => s.id !== b.id);
      const done = { shortcut: r.shortcut, explanation: r.explanation, warnings: r.warnings, uncertain: r.slots, conflicts: cxShortcutConflicts(r.shortcut.actions, ctx), proposal: null, model: 'gemini-3-flash', latency_ms: 0 };
      if (!wantsStream(init, q)) {
        await sleep(900 + Math.random() * 600, init.signal).catch(() => {});
        return pgJson(200, { ...done, latency_ms: Date.now() - started });
      }
      const k = cxPace();
      return sse(async function* (sig) {
        yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3-flash', feature: 'shortcut' }];
        await sleep(420 * k, sig);
        const { actions, ...head } = r.shortcut;
        yield ['draft', { stage: 'name', shortcut: { ...head, actions: [] } }];
        await sleep(320 * k, sig);
        for (let i = 1; i <= actions.length; i++) {
          yield ['draft', { stage: 'steps', shortcut: { ...head, actions: actions.slice(0, i) } }];
          await sleep(260 * k, sig);
        }
        const words = r.explanation.match(/\S+\s*/g) ?? [r.explanation];
        for (let i = 0; i < words.length; i += 2) {
          yield ['delta', { text: words.slice(i, i + 2).join('') }];
          await sleep((22 + Math.random() * 30) * k, sig);
        }
        yield ['done', { ...done, latency_ms: Date.now() - started }];
      }, init.signal);
    },
  ],
];

// ================================================================ exports (keep this block stable; add to your section's arrays)

export const raw: MockRaw[] = [...composerRaw, ...shortcutRaw, ...editorRaw, ...pageRaw];
export const ask: Record<string, (b: Body) => string> = { ...shortcutAsk, ...editorAsk, ...pageAsk };

const coreRoutes: MockRoute[] = [
  ['GET', /^\/automations$/, () => automationsTopic()],
  ['GET', /^\/automations\/templates$/, () => ({ templates: structuredClone(TEMPLATES) })],
  ['POST', /^\/automations$/, (b) => createAutomation(b)],
  ['GET', /^\/automations\/([^/]+)$/, (_b, m) => findA(m[1])],
  [
    'PUT',
    /^\/automations\/([^/]+)$/,
    (b, m) => {
      const cur = findA(m[1]);
      const next: Automation = { ...cur, ...(b as Partial<Automation>), id: cur.id, created_ms: cur.created_ms, last_run_ms: cur.last_run_ms, last_result: cur.last_result, run_count: cur.run_count, updated_ms: Date.now() };
      if (!next.name.trim()) fail(400, 'name is required');
      if ('trigger' in b) next.trigger = normalizeTrigger(b);
      validateSteps(next.actions, next.allow_dangerous, 'automation');
      automations = automations.map((a) => (a.id === cur.id ? next : a));
      changedA();
      return next;
    },
  ],
  [
    'DELETE',
    /^\/automations\/([^/]+)$/,
    (_b, m) => {
      findA(m[1]);
      automations = automations.filter((a) => a.id !== m[1]);
      changedA();
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/automations\/([^/]+)\/run$/,
    (_b, m) => {
      findA(m[1]);
      void runAutomation(m[1]);
      return { ok: true, started: true };
    },
  ],

  ['GET', /^\/shortcuts$/, () => shortcutsTopic()],
  ['POST', /^\/shortcuts$/, (b) => upsertShortcut(b)],
  [
    'PUT',
    /^\/shortcuts\/order$/,
    (b) => {
      const ids = (b.ids as string[]) ?? fail(400, 'ids required');
      shortcuts = shortcuts.map((s) => ({ ...s, order: ids.indexOf(s.id) < 0 ? 999 : ids.indexOf(s.id) }));
      changedS();
      return shortcutsTopic();
    },
  ],
  ['GET', /^\/shortcuts\/([^/]+)$/, (_b, m) => findS(m[1])],
  ['PUT', /^\/shortcuts\/([^/]+)$/, (b, m) => upsertShortcut(b, findS(m[1]))],
  [
    'DELETE',
    /^\/shortcuts\/([^/]+)$/,
    (_b, m) => {
      findS(m[1]);
      shortcuts = shortcuts.filter((s) => s.id !== m[1]);
      changedS();
      return { ok: true };
    },
  ],
  // POST /shortcuts/:id/run lives in SECTION: shortcuts (shortcutRaw) so it can stream per-step progress.

  [
    'POST',
    /^\/ai\/automation$/,
    async (b) => {
      const text = String(b.text ?? '').trim();
      if (!text) fail(400, 'text is required');
      const started = Date.now();
      await sleep(1500 + Math.random() * 700);
      const { d, explanation, warnings } = draftFor(text);
      const res: AiAutomationResponse = { automation: d, explanation, warnings, proposal: null, model: 'gemini-3-pro', latency_ms: Date.now() - started };
      return res;
    },
  ],
];

export const routes: MockRoute[] = [...shortcutRoutes, ...editorRoutes, ...pageRoutes, ...coreRoutes];

export const topics = { automations: automationsTopic, shortcuts: shortcutsTopic };
export const cadence = { automations: 0, shortcuts: 0 };

const okRun = () => ({ ok: true });
const coreActions: MockAction[] = [
  { id: 'alert.send', title: 'Send an alert to your devices', args: { title: 'string', body: 'string?', level: 'info|success|warning|error' }, dangerous: false, run: okRun },
  { id: 'desktop.notify', title: 'Show a notification on the PC', args: { title: 'string', body: 'string' }, dangerous: false, run: okRun },
  { id: 'desktop.speak', title: 'Speak text on the PC', args: { text: 'string', rate: 'number?' }, dangerous: false, run: okRun },
  { id: 'desktop.open_url', title: 'Open a URL on the PC', args: { url: 'string' }, dangerous: false, run: okRun },
  { id: 'apps.launch', title: 'Launch an app on the computer', args: { id: 'AppID (optional)', name: 'app name, fuzzy' }, dangerous: false, run: okRun },
  { id: 'miner.pause', title: 'Pause mining', args: null, dangerous: false, run: okRun },
  { id: 'miner.resume', title: 'Resume mining', args: null, dangerous: false, run: okRun },
  { id: 'audio.mic_mute', title: 'Mute the microphone', args: { muted: 'bool?' }, dangerous: false, run: okRun },
  { id: 'media.play', title: 'Play media', args: null, dangerous: false, run: okRun },
  { id: 'clipboard.set', title: 'Set the PC clipboard', args: { text: 'string' }, dangerous: false, run: okRun },
  { id: 'screen.screenshot', title: 'Take a screenshot', args: null, dangerous: false, run: okRun },
  { id: 'process.kill_by_name', title: 'Kill every process with this name (e.g. chrome.exe)', args: { name: 'string', force: 'bool (optional)' }, dangerous: true, run: okRun },
  {
    id: 'automation.run',
    title: 'Run an automation now',
    args: { id: 'string' },
    dangerous: false,
    run: (a: Body) => (findA(String(a.id)), void runAutomation(String(a.id)), { ok: true, started: true }),
  },
  {
    id: 'automation.set_enabled',
    title: 'Enable or disable an automation',
    args: { id: 'string', enabled: 'bool' },
    dangerous: false,
    run: (a: Body) => {
      const cur = findA(String(a.id));
      automations = automations.map((x) => (x.id === cur.id ? { ...x, enabled: !!a.enabled, updated_ms: Date.now() } : x));
      changedA();
      return { ok: true, enabled: !!a.enabled };
    },
  },
  { id: 'automations.create', title: 'Create an automation', args: { name: 'string', trigger: 'object', actions: 'array' }, dangerous: false, run: (a: Body) => ({ ok: true, automation: createAutomation({ ...a, enabled: false }), warnings: [] }) },
  { id: 'shortcut.run', title: 'Run a shortcut', args: { id: 'string', confirm: 'bool?' }, dangerous: false, run: okRun },
];

export const actions: MockAction[] = [...coreActions, ...shortcutActions, ...editorActions];
