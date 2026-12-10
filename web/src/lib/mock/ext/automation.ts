// Mock for the automation area: automations (+ templates, runs), shortcuts (+ order, runs) and the
// AI automation drafter. Mirrors crates/ao-extras (automations.rs, shortcuts.rs) and ao-ai's
// POST /ai/automation closely enough that the pages behave the same against the real agent.

import type { Body, MockAction, MockRoute } from '$lib/mock/ext';
import { fail, publish, sleep } from '$lib/mock/ext';
import type { ActionStep, Automation, AutomationsTopic, RunResult, Shortcut, ShortcutsTopic, StepResult } from '$lib/types/extras';
import type { AiAutomationResponse, AutomationDraft } from '$lib/types/ai';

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
const lastNight = (() => {
  const d = new Date(T0);
  d.setHours(23, 0, 2, 0);
  if (d.getTime() > T0) d.setDate(d.getDate() - 1);
  return d.getTime();
})();

let automations: Automation[] = [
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
    name: 'Notify me when updates finish',
    trigger: { type: 'event', topic: 'alert', source: 'packages', contains: 'finished' },
    actions: updSteps,
    cooldown_s: 600,
    template: 'updates-finished',
    last_run_ms: T0 - DAY - 3 * HOUR,
    last_result: ok(updSteps, T0 - DAY - 3 * HOUR, 'alert event: winget: upgrade finished', 210),
    run_count: 6,
  }),
  auto({
    id: 'a-hot',
    name: 'Cool down a hot GPU',
    trigger: { type: 'metric', path: 'system.gpu.0.temp_c', op: '>', value: 85, for_s: 60 },
    actions: hotSteps,
    cooldown_s: 900,
    last_run_ms: T0 - 5 * HOUR - 40 * MIN,
    last_result: {
      ok: false,
      ts: T0 - 5 * HOUR - 40 * MIN,
      duration_ms: 3120,
      reason: 'system.gpu.0.temp_c = 87 > 85 for 60s',
      steps: [
        { action: 'perf.set_mode', ok: false, error: 'Armoury Crate service is not responding' },
        { action: 'alert.send', ok: true, result: { ok: true } },
      ],
    },
    run_count: 3,
  }),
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
    id: 'a-idle',
    name: 'Mine while I’m away',
    trigger: { type: 'metric', path: 'system.idle_s', op: '>=', value: 600, for_s: 0 },
    conditions: [{ type: 'power', on: 'plugged' }],
    actions: [{ action: 'miner.resume' }],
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
    if (what === 'shortcut' && s.action === 'shortcut.run') fail(400, 'shortcuts cannot run other shortcuts');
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

function createAutomation(b: Body): Automation {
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
  });
  validateSteps(a.actions, a.allow_dangerous, 'automation');
  automations = [...automations, a];
  changedA();
  return a;
}

const findA = (id: string) => automations.find((a) => a.id === id) ?? fail(404, `automation ${id}`);

async function simulateSteps(steps: ActionStep[], failOn?: string): Promise<StepResult[]> {
  const out: StepResult[] = [];
  for (const s of steps) {
    await sleep(260 + Math.random() * 380 + (s.delay_s ?? 0) * 1000);
    if (s.action === failOn) {
      out.push({ action: s.action, ok: false, error: 'Armoury Crate service is not responding' });
      if (!s.continue_on_error) break;
    } else out.push({ action: s.action, ok: true, result: { ok: true } });
  }
  return out;
}

async function runAutomation(id: string) {
  const a = findA(id);
  const t = Date.now();
  const steps = await simulateSteps(a.actions);
  const res: RunResult = { ok: steps.every((s) => s.ok), ts: t, duration_ms: Date.now() - t, reason: 'run manually', steps };
  automations = automations.map((x) => (x.id === id ? { ...x, last_run_ms: t, last_result: res, run_count: x.run_count + 1 } : x));
  changedA();
}

// ---------------------------------------------------------------- shortcuts

function sc(id: string, name: string, icon: string, color: string, actions: ActionStep[], order: number, lastAgo: number | null = null, dangerous = false): Shortcut {
  const last = lastAgo == null ? null : T0 - lastAgo;
  return { id, name, icon, color, actions, order, created_ms: T0 - 20 * DAY, updated_ms: T0 - 4 * DAY, last_run_ms: last, last_result: last ? ok(actions, last, 'manual', 520 + actions.length * 180) : null, dangerous };
}

let shortcuts: Shortcut[] = [
  sc('movie', 'Movie night', 'clapperboard', '#e0444f', [{ action: 'audio.set_volume', args: { value: 0.4 } }, { action: 'display.set_brightness', args: { value: 0.3 } }, { action: 'perf.set_mode', args: { mode: 'silent' } }], 0, DAY + 2 * HOUR),
  sc('gaming', 'Game time', 'gamepad-2', '#2c9f5e', [{ action: 'miner.stop' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }], 1, 2 * HOUR + 14 * MIN),
  sc('work', 'Work mode', 'briefcase', '#2f7cf6', [{ action: 'perf.set_mode', args: { mode: 'balanced' } }, { action: 'desktop.open_url', args: { url: 'https://calendar.notion.so' } }, { action: 'audio.set_volume', args: { value: 0.25 } }], 2, 9 * HOUR),
  sc('leaving', 'Leaving', 'door-open', '#d99413', [{ action: 'media.pause' }, { action: 'power.lock' }], 3, 3 * DAY),
  sc('focus', 'Deep focus', 'focus', '#0e9aa7', [{ action: 'audio.mute', args: { muted: true } }, { action: 'power.keep_awake', args: { enabled: true, minutes: 90 } }], 4, null),
  sc('done', 'Done for today', 'moon', '#6b7280', [{ action: 'media.pause' }, { action: 'miner.stop', delay_s: 2 }, { action: 'power.shutdown' }], 5, 20 * HOUR, true),
];

const shortcutsTopic = (): ShortcutsTopic => ({ shortcuts: structuredClone([...shortcuts].sort((a, b) => a.order - b.order)), updated_ms: Date.now() });
const changedS = () => publish('shortcuts', shortcutsTopic());
const findS = (id: string) => shortcuts.find((s) => s.id === id) ?? fail(404, `shortcut ${id}`);
const isDanger = (steps: ActionStep[]) => steps.some((s) => DANGEROUS.has(s.action));

function upsertShortcut(b: Body, cur?: Shortcut): Shortcut {
  const name = String(b.name ?? cur?.name ?? '').trim();
  if (!name) fail(400, 'name is required');
  const actions = (b.actions as ActionStep[]) ?? cur?.actions ?? [];
  validateSteps(actions, true, 'shortcut');
  const s: Shortcut = {
    id: cur?.id ?? uid('s-'),
    name,
    icon: String(b.icon ?? cur?.icon ?? 'zap'),
    color: String(b.color ?? cur?.color ?? '#6366f1'),
    actions,
    order: Number(b.order ?? cur?.order ?? shortcuts.length),
    created_ms: cur?.created_ms ?? Date.now(),
    updated_ms: Date.now(),
    last_run_ms: cur?.last_run_ms ?? null,
    last_result: cur?.last_result ?? null,
    dangerous: isDanger(actions),
  };
  shortcuts = cur ? shortcuts.map((x) => (x.id === s.id ? s : x)) : [...shortcuts, s];
  changedS();
  return s;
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

// ---------------------------------------------------------------- exports

export const routes: MockRoute[] = [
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
  [
    'POST',
    /^\/shortcuts\/([^/]+)\/run$/,
    async (b, m) => {
      const s = findS(m[1]);
      if (s.dangerous && !b.confirm) fail(400, `“${s.name}” contains protected actions — confirm to run it`, 'confirm_required');
      const t = Date.now();
      const steps = await simulateSteps(s.actions);
      const res: RunResult = { ok: steps.every((x) => x.ok), ts: t, duration_ms: Date.now() - t, reason: 'manual', steps };
      shortcuts = shortcuts.map((x) => (x.id === s.id ? { ...x, last_run_ms: t, last_result: res } : x));
      changedS();
      return res;
    },
  ],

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

export const topics = { automations: automationsTopic, shortcuts: shortcutsTopic };
export const cadence = { automations: 0, shortcuts: 0 };

const okRun = () => ({ ok: true });
export const actions: MockAction[] = [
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
