// Composer helpers: example chips, uncertain-slot answers, plain-English summaries.

import type { ActionSpec } from '$lib/types/core';
import type { AutomationInput } from '$lib/types/extras';
import { isDangerous, stepTitle } from './catalog';
import { conditionText, triggerText } from './triggers';
import type { ComposerMode, Look, SlotOption, UncertainSlot } from './composer-stream';

// ---------------------------------------------------------------- example chips

/** At least 12 per mode so 3 chips can always be filled after hiding ones the user already has. */
export const EXAMPLE_POOL: Record<ComposerMode, string[]> = {
  automation: [
    'Pause mining when I open Steam',
    'Quiet the fans after 11 PM',
    'Tell me when updates finish',
    'Save battery below 20%',
    'Cool down if the GPU runs hot',
    'Lock the PC when I leave',
    'Mine while I’m away from the desk',
    'Turbo when I start streaming',
    'Dim the screen when unplugged',
    'Alert me if the miner stops',
    'Start my work day at 9 on weekdays',
    'Turn on the VPN on public Wi-Fi',
    'Resume mining when I close my game',
    'Movie mode every Friday at 8 PM',
  ],
  shortcut: [
    'Movie night',
    'Start my work day',
    'Gaming mode',
    'Leaving the desk',
    'Focus time',
    'Bedtime',
    'Meeting mode',
    'Music on, volume 40%',
    'Mine overnight',
    'Quiet and cool',
    'Good morning',
    'Lock up and pause music',
    'Dim the screen to 30%',
    'Mute everything',
  ],
};

export interface Chip {
  label: string;
  prompt: string;
  /** came from a pattern suggestion ("You often …") */
  suggested: boolean;
  /** full suggestion sentence, for the accessible label */
  detail?: string;
}

const STOP = new Set(['the', 'and', 'when', 'mode', 'after', 'below', 'runs', 'tell', 'start', 'with', 'for', 'night', 'day', 'my', 'turn']);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );

/** An example duplicates an existing item when most of its meaningful words appear in that item's name. */
export function isDupe(ex: string, existing: string[]): boolean {
  const a = words(ex);
  return existing.some((n) => {
    if (n.trim().toLowerCase() === ex.trim().toLowerCase()) return true;
    const b = [...words(n)];
    if (!a.size || !b.length) return false;
    let hit = 0;
    for (const w of a) if (b.some((x) => x.startsWith(w.slice(0, 4)))) hit++;
    return hit / a.size >= 0.5;
  });
}

/** "You often set volume 40% and stop the miner around 9 PM. Make a shortcut?" → "Volume 40% and stop the miner" */
export function suggestionLabel(s: { text: string; prompt: string }): string {
  const p = s.prompt
    .replace(/^set the volume to/i, 'Volume')
    .replace(/^switch to (\w+) mode/i, (_m, w: string) => `${w[0].toUpperCase()}${w.slice(1)} mode`)
    .replace(/set brightness to/i, 'brightness')
    .replace(/set the brightness to/i, 'brightness')
    .trim();
  return p.length > 44 ? `${p.slice(0, 42).trimEnd()}…` : p;
}

/** Exactly 3 chips (when the pool allows): pattern suggestions first, then examples that don't duplicate an
 *  existing item, rotated daily so the row doesn't feel static. Falls back to duplicates rather than show fewer. */
export function pickChips(mode: ComposerMode, suggestions: { text: string; prompt: string }[], existing: string[], n = 3, day = Math.floor(Date.now() / 864e5)): Chip[] {
  const out: Chip[] = [];
  const seen = new Set<string>();
  const push = (c: Chip) => {
    const k = c.prompt.toLowerCase();
    if (seen.has(k) || out.length >= n) return;
    seen.add(k);
    out.push(c);
  };
  for (const s of suggestions) push({ label: suggestionLabel(s), prompt: s.prompt, suggested: true, detail: s.text });
  const pool = EXAMPLE_POOL[mode];
  const off = day % pool.length;
  const rotated = [...pool.slice(off), ...pool.slice(0, off)];
  for (const ex of rotated) if (!isDupe(ex, existing)) push({ label: ex, prompt: ex, suggested: false });
  for (const ex of rotated) push({ label: ex, prompt: ex, suggested: false });
  return out;
}

// ---------------------------------------------------------------- uncertain slots

export type Clause = { part: 'name' | 'when' | 'if' | 'do'; index: number };

/** Which clause row a slot belongs to. */
export function clauseOf(path: string): Clause {
  const [head, i] = path.split('.');
  if (head === 'trigger') return { part: 'when', index: 0 };
  if (head === 'conditions') return { part: 'if', index: Number(i) || 0 };
  if (head === 'actions' || head === 'steps') return { part: 'do', index: Number(i) || 0 };
  return { part: 'name', index: 0 };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function setPath(root: Record<string, unknown>, path: string, value: unknown): boolean {
  const keys = path.split('.');
  let cur: unknown = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    const next = Array.isArray(cur) ? cur[Number(k)] : isObj(cur) ? cur[k] : undefined;
    if (!isObj(next) && !Array.isArray(next)) return false;
    cur = next;
  }
  const last = keys[keys.length - 1];
  if (Array.isArray(cur)) {
    const i = Number(last);
    if (!(i in cur)) return false;
    cur[i] = value;
    return true;
  }
  if (!isObj(cur) || !(last in cur)) return false;
  cur[last] = value;
  return true;
}

/** The option currently in effect: the one the user picked, else the one matching the AI's guess. */
export const isPicked = (s: UncertainSlot, o: SlotOption) =>
  s.answer ? s.answer === o.label : !!s.token && (o.token ?? o.label).toLowerCase() === s.token.toLowerCase();

/** Apply an answer to a draft. Returns the patched copy, or null when only the AI can apply it (re-draft). */
export function applyAnswer(draft: AutomationInput, look: Look, slot: UncertainSlot, opt: SlotOption): { draft: AutomationInput; look: Look } | null {
  const d = structuredClone(draft);
  let l = { ...look };
  if (opt.patch) {
    const { look: pl, ...rest } = structuredClone(opt.patch);
    Object.assign(d, rest);
    if (pl) l = { ...l, ...pl };
    return { draft: d, look: l };
  }
  const value = opt.value ?? opt.label;
  // `trigger.app`: "which app?" for an app-opens trigger
  if (slot.path === 'trigger.app' && d.trigger.type === 'metric' && d.trigger.path === 'windows') {
    d.trigger = { ...d.trigger, value: String(value).toLowerCase() };
    return { draft: d, look: l };
  }
  if (setPath(d as unknown as Record<string, unknown>, slot.path, value)) return { draft: d, look: l };
  return null;
}

// ---------------------------------------------------------------- summaries

const lower = (s: string) => (s && !/^[A-Z]{2}/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
/** step titles read as verbs in a sentence: "Turbo mode" → "switch to Turbo mode" */
const verb = (s: string) => (/^(Turbo|Silent|Balanced|Performance) mode$/.test(s) ? `switch to ${s}` : lower(s));
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** "When Steam opens, if the miner is running: pause mining and switch to Turbo." */
export function sentence(mode: ComposerMode, d: AutomationInput, specs: ActionSpec[]): string {
  const steps = list(d.actions.map((s) => verb(stepTitle(s, specs))));
  if (mode === 'shortcut' || d.trigger.type === 'manual') return steps ? `${steps[0].toUpperCase()}${steps.slice(1)}.` : '';
  const when = triggerText(d.trigger);
  const ifs = d.conditions?.length ? `, only if ${list(d.conditions.map((c) => lower(conditionText(c))))}` : '';
  return `${when}${ifs}: ${steps}.`;
}

export const protectedSteps = (d: AutomationInput | null, specs: ActionSpec[]) => (d ? d.actions.filter((s) => isDangerous(s.action, specs)) : []);
