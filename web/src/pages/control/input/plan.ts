// Step plans for the Input page's AI features.
//
//   Gemini command mode  "press win+shift+s" / "select all and copy" → Step[] (keys + text), previewed as
//                        key caps, sent only after the user confirms. POST /ai/ask (topic `input.command`).
//   Computer use         "pause the music" + a screenshot → Step[] with clicks at normalised (x, y),
//                        each previewed on the screenshot and confirmed one by one. POST /ai/vision.
//
// Both endpoints answer free text, so the prompt asks for one fenced ```json block that `parsePlan`
// extracts (tolerant of prose around it). `localPlan` handles the trivial "press …" / "type …" forms
// offline so the feature still works without AI.

import { ask } from '$lib/core/ai';
import { api } from '$lib/core/api';
import { sse } from '$lib/core/sse';
import type { InputLink, Mod } from '../inputLink.svelte.js';
import { AGENT_MARK } from './mark';

export type Step =
  | { kind: 'key'; key: string; modifiers?: Mod[]; note?: string }
  | { kind: 'text'; text: string; note?: string }
  | { kind: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle'; double?: boolean; target?: string; note?: string }
  | { kind: 'scroll'; dy: number; note?: string }
  | { kind: 'wait'; ms: number; note?: string };

export interface Plan {
  summary: string;
  steps: Step[];
}

/** Keys the agent understands (crates/ao-desktop/src/input.rs). */
export const KEY_VOCAB =
  'single characters, enter, tab, esc, backspace, delete, space, up, down, left, right, home, end, pageup, pagedown, ' +
  'insert, printscreen, capslock, f1-f20, volumeup, volumedown, volumemute, playpause, next, prev, win. ' +
  'Modifiers: ctrl, alt, shift, win.';

const MODS: Mod[] = ['ctrl', 'alt', 'shift', 'win'];
const ALIAS: Record<string, string> = {
  escape: 'esc',
  return: 'enter',
  del: 'delete',
  windows: 'win',
  meta: 'win',
  super: 'win',
  cmd: 'win',
  command: 'win',
  control: 'ctrl',
  option: 'alt',
  spacebar: 'space',
  pgup: 'pageup',
  pgdn: 'pagedown',
  prtsc: 'printscreen',
  printscr: 'printscreen',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  mute: 'volumemute',
  'play/pause': 'playpause',
  previous: 'prev',
};
const NAMED = new Set([
  'enter', 'tab', 'esc', 'backspace', 'delete', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'insert', 'printscreen', 'capslock', 'volumeup', 'volumedown', 'volumemute', 'playpause', 'next', 'prev', 'win',
  // modifiers must normalise too, or "ctrl" in a plan's modifiers list is silently dropped (Ctrl+A → A)
  'ctrl', 'alt', 'shift',
]);

export function normKey(k: string): string | null {
  const l = ALIAS[k.trim().toLowerCase()] ?? k.trim().toLowerCase();
  if (NAMED.has(l)) return l;
  if (/^f([1-9]|1\d|20)$/.test(l)) return l;
  if ([...l].length === 1) return l;
  return null;
}

const LABEL: Record<string, string> = {
  ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win', enter: 'Enter', tab: 'Tab', esc: 'Esc', backspace: '⌫', delete: 'Del',
  space: 'Space', up: '↑', down: '↓', left: '←', right: '→', home: 'Home', end: 'End', pageup: 'PgUp', pagedown: 'PgDn',
  insert: 'Ins', printscreen: 'PrtSc', capslock: 'Caps', volumeup: 'Vol +', volumedown: 'Vol −', volumemute: 'Mute',
  playpause: 'Play', next: 'Next', prev: 'Prev',
};
/** Key cap text for a key name. */
export const keyLabel = (k: string) => LABEL[k] ?? (/^f\d+$/.test(k) ? k.toUpperCase() : k.length === 1 ? k.toUpperCase() : k);

/** Accessible / summary text for a step, e.g. `Press Win + Shift + S`, `Click "Yes" at (412, 288)`. */
export function describe(s: Step, size?: { width: number; height: number }): string {
  switch (s.kind) {
    case 'key':
      return `Press ${[...(s.modifiers ?? []), s.key].map(keyLabel).join(' + ')}`;
    case 'text':
      return `Type “${s.text.length > 48 ? s.text.slice(0, 47) + '…' : s.text}”`;
    case 'click': {
      const at = size ? ` at (${Math.round(s.x * size.width)}, ${Math.round(s.y * size.height)})` : '';
      const verb = s.button === 'right' ? 'Right-click' : s.double ? 'Double-click' : 'Click';
      return `${verb}${s.target ? ` on “${s.target}”` : ''}${at}`;
    }
    case 'scroll':
      return `Scroll ${s.dy > 0 ? 'down' : 'up'} ${Math.abs(s.dy)} notch${Math.abs(s.dy) === 1 ? '' : 'es'}`;
    case 'wait':
      return `Wait ${s.ms >= 1000 ? `${(s.ms / 1000).toFixed(1)} s` : `${s.ms} ms`}`;
  }
}

// ------------------------------------------------------------------------------------------ parsing

function clean(raw: unknown): Step | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const kind = String(o.kind ?? o.type ?? '');
  const note = typeof o.note === 'string' ? o.note : typeof o.why === 'string' ? o.why : undefined;
  if (kind === 'key' || kind === 'keys' || kind === 'press') {
    let key = typeof o.key === 'string' ? o.key : '';
    let mods = Array.isArray(o.modifiers) ? (o.modifiers as unknown[]).map(String) : [];
    if (key.includes('+') && key.length > 1) {
      const parts = key.split('+').map((p) => p.trim()).filter(Boolean);
      key = parts.pop() ?? '';
      mods = [...mods, ...parts];
    }
    const k = normKey(key);
    if (!k) return null;
    const modifiers = [...new Set(mods.map((m) => normKey(m)).filter((m): m is Mod => MODS.includes(m as Mod)))];
    return { kind: 'key', key: k, modifiers: modifiers.length ? modifiers : undefined, note };
  }
  if (kind === 'text' || kind === 'type') {
    const text = typeof o.text === 'string' ? o.text : '';
    return text ? { kind: 'text', text: text.slice(0, 2000), note } : null;
  }
  if (kind === 'click' || kind === 'double_click' || kind === 'right_click') {
    const x = Number(o.x);
    const y = Number(o.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const norm = (v: number) => Math.min(1, Math.max(0, v > 1 ? v / 1000 : v)); // accept 0..1 or 0..1000
    const button = kind === 'right_click' || o.button === 'right' ? 'right' : o.button === 'middle' ? 'middle' : 'left';
    return { kind: 'click', x: norm(x), y: norm(y), button, double: kind === 'double_click' || o.double === true, target: typeof o.target === 'string' ? o.target : undefined, note };
  }
  if (kind === 'scroll') {
    const dy = Math.round(Number(o.dy ?? o.amount ?? 0));
    return dy ? { kind: 'scroll', dy: Math.max(-20, Math.min(20, dy)), note } : null;
  }
  if (kind === 'wait') {
    const ms = Math.round(Number(o.ms ?? 500));
    return { kind: 'wait', ms: Math.max(100, Math.min(5000, ms)), note };
  }
  return null;
}

/** Pull `{summary, steps}` out of a model reply (fenced ```json block, or the first JSON object/array). */
export function parsePlan(text: string): Plan | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidates = [fenced, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1), text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)];
  for (const c of candidates) {
    if (!c || c.length < 2) continue;
    try {
      const j = JSON.parse(c) as unknown;
      const arr = Array.isArray(j) ? j : Array.isArray((j as { steps?: unknown }).steps) ? (j as { steps: unknown[] }).steps : null;
      if (!arr) continue;
      const steps = arr.map(clean).filter((s): s is Step => !!s).slice(0, 24);
      const summary = !Array.isArray(j) && typeof (j as { summary?: unknown }).summary === 'string' ? (j as { summary: string }).summary : '';
      return { summary, steps };
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** The prose part of a reply (everything outside the JSON block), for "thinking" / explanations. */
export const prose = (text: string) =>
  text
    .replace(/```[\s\S]*?(```|$)/g, '')
    .replace(/\{[\s\S]*$/, '')
    .trim();

/** Offline parser for the obvious forms: "press ctrl+shift+esc", "type hello", "ctrl+a then ctrl+c". */
export function localPlan(input: string): Plan | null {
  const parts = input
    .split(/\s*(?:,|;|\bthen\b|\band then\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const steps: Step[] = [];
  for (const p of parts) {
    const typed = p.match(/^(?:type|write|enter text)\s+["“]?(.+?)["”]?$/i);
    if (typed) {
      steps.push({ kind: 'text', text: typed[1] });
      continue;
    }
    const chord = p.replace(/^(?:press|hit|tap|push)\s+/i, '');
    const keys = chord.split(/\s*\+\s*/).filter(Boolean);
    if (!keys.length || keys.some((k) => !normKey(k))) return null;
    const norm = keys.map((k) => normKey(k)!);
    const key = norm.pop()!;
    const modifiers = norm.filter((m): m is Mod => MODS.includes(m as Mod));
    if (modifiers.length !== norm.length) return null;
    steps.push({ kind: 'key', key, modifiers: modifiers.length ? modifiers : undefined });
  }
  return steps.length ? { summary: '', steps } : null;
}

// ------------------------------------------------------------------------------------------ AI calls

const COMMAND_PROMPT = (q: string) =>
  `Turn this request into keystrokes for a Windows PC: "${q}".\n` +
  `Reply with one short sentence, then a single fenced json block: {"summary": string, "steps": [` +
  `{"kind":"key","key":string,"modifiers"?:string[]} | {"kind":"text","text":string} | {"kind":"wait","ms":number}]}.\n` +
  `Allowed keys: ${KEY_VOCAB} Never include anything that deletes data without saying so in the summary.`;

/** Gemini command mode: natural language → key/text steps (streams `onText` for the prose). */
export async function planKeys(q: string, signal?: AbortSignal, onText?: (t: string) => void): Promise<Plan> {
  let text = '';
  for await (const chunk of ask(COMMAND_PROMPT(q), { topic: 'input.command', data: { request: q, os: 'windows', keys: KEY_VOCAB } }, signal)) {
    text += chunk;
    onText?.(prose(text));
  }
  const plan = parsePlan(text);
  if (!plan || !plan.steps.length) {
    const local = localPlan(q);
    if (local) return local;
    throw new Error(prose(text) || 'Gemini couldn’t turn that into keys. Try “press …” or “type …”.');
  }
  return { summary: plan.summary || prose(text), steps: plan.steps.filter((s) => s.kind !== 'click' && s.kind !== 'scroll') };
}

export { AGENT_MARK };

const AGENT_PROMPT = (goal: string, w: number, h: number) =>
  `${AGENT_MARK} You control this Windows screen (${w}×${h} px screenshot attached) with a mouse and keyboard. ` +
  `Goal: "${goal}".\nLook at the screenshot and reply with one or two sentences describing what you see that matters, ` +
  `then a single fenced json block: {"summary": string, "steps": [` +
  `{"kind":"click","x":0..1,"y":0..1,"target":"visible label of the thing you click","button"?:"left"|"right","double"?:bool,"note"?:string} | ` +
  `{"kind":"key","key":string,"modifiers"?:string[]} | {"kind":"text","text":string} | {"kind":"scroll","dy":int} | {"kind":"wait","ms":int}]}. ` +
  `x and y are fractions of the screenshot width and height. Use as few steps as possible. ` +
  `If the goal is impossible or the thing isn't visible, return an empty steps array and say why. Keys: ${KEY_VOCAB}`;

export interface Shot {
  url: string;
  blob: Blob;
  width: number;
  height: number;
}

/** One JPEG of `monitor` (GET /screen/shot). Caller revokes `url`. */
export async function screenshot(monitor: number, signal?: AbortSignal): Promise<Shot> {
  const res = await api.get<Response>('/screen/shot', { query: { monitor, max_width: 1280, quality: 72 }, raw: true, retries: 0, signal });
  if (!res.ok) throw new Error('Couldn’t capture the screen');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const { width, height } = await new Promise<{ width: number; height: number }>((ok, bad) => {
    const im = new Image();
    im.onload = () => ok({ width: im.naturalWidth, height: im.naturalHeight });
    im.onerror = () => bad(new Error('The screenshot couldn’t be decoded'));
    im.src = url;
  });
  return { url, blob, width, height };
}

function b64(b: Blob): Promise<string> {
  return new Promise((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => bad(r.error);
    r.readAsDataURL(b);
  });
}

/** Computer use: screenshot + goal → plan with click coordinates. Streams the prose to `onText`. */
export async function planScreen(goal: string, shot: Shot, real: { width: number; height: number }, signal?: AbortSignal, onText?: (t: string) => void): Promise<Plan> {
  const body = { source: 'image', data_base64: await b64(shot.blob), prompt: AGENT_PROMPT(goal, real.width, real.height) };
  let text = '';
  for await (const ev of sse('/ai/vision', body, { signal })) {
    if (ev.event === 'delta') {
      const j = ev.json as { text?: string } | undefined;
      text += j?.text ?? '';
      onText?.(prose(text));
    } else if (ev.event === 'done') {
      const j = ev.json as { text?: string } | undefined;
      if (j?.text) text = j.text;
      break;
    } else if (ev.event === 'error') {
      const j = ev.json as { error?: string } | undefined;
      if (j?.error === 'cancelled') break;
      throw new Error(j?.error ?? 'The vision model ran into a problem');
    }
  }
  const plan = parsePlan(text);
  return { summary: plan?.summary || prose(text), steps: plan?.steps ?? [] };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Send one step through the input link (clicks use the link's selected monitor). */
export async function runStep(link: InputLink, s: Step) {
  switch (s.kind) {
    case 'key':
      link.send({ type: 'key', key: s.key, modifiers: s.modifiers });
      break;
    case 'text':
      link.send({ type: 'text', text: s.text });
      break;
    case 'click':
      link.send({ type: 'move', x: s.x, y: s.y });
      await pause(40);
      link.send({ type: 'click', button: s.button ?? 'left', x: s.x, y: s.y, double: s.double || undefined });
      break;
    case 'scroll':
      link.send({ type: 'scroll', dy: s.dy });
      break;
    case 'wait':
      await pause(s.ms);
      break;
  }
}

/** Run a whole key plan with a short gap between steps so apps keep up. */
export async function runSteps(link: InputLink, steps: Step[], onStep?: (i: number) => void, signal?: AbortSignal) {
  for (let i = 0; i < steps.length; i++) {
    if (signal?.aborted) return;
    onStep?.(i);
    await runStep(link, steps[i]);
    await pause(steps[i].kind === 'text' ? 120 : 70);
  }
}
