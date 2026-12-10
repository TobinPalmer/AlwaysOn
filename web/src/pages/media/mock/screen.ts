// Screen-page mock helpers (wired in by lib/mock/ext/media.ts):
//  - mock-only endpoints the real agent doesn't have yet: GET /screen/windows (window rects, for
//    "fit the active window") and POST /ai/vision/suggest (contextual Ask-AI chips from the frame)
//  - input.click / input.key / input.text actions so AI vision proposals really drive the fake desktop
//  - dialog-aware vision answers ("Fix this" → Click 'Update' / Close this dialog)
//  - a second viewer (Tobin's iPad) that comes and goes, so "Also watching" can be demonstrated
//  - the PC clipboard bridge: Ctrl+C / Ctrl+V on the fake desktop read/write the clipboard mock

import { EXT, publish, type Body, type MockAction, type MockRoute } from '$lib/mock/ext';
import { MONITORS, desk, deskInput, dialogOpen, dialogTarget, focusedWin, windowsOn } from './desktop';

// ------------------------------------------------------------------------------------------ clipboard bridge

function clipHandler(method: 'GET' | 'POST') {
  for (const [m, re, h] of EXT.routes) {
    if (m !== method) continue;
    const match = '/clipboard'.match(re);
    if (match) return (b: Body) => h(b, match, new URLSearchParams());
  }
  return null;
}
let fallbackClip = '';
desk.getClipboard = () => {
  try {
    const v = clipHandler('GET')?.({});
    if (v && !(v instanceof Promise)) return String((v as { text?: string }).text ?? '');
  } catch {
    /* no clipboard mock */
  }
  return fallbackClip;
};
desk.setClipboard = (text: string) => {
  fallbackClip = text;
  try {
    clipHandler('POST')?.({ text });
  } catch {
    /* no clipboard mock */
  }
};

// ------------------------------------------------------------------------------------------ other viewers

const OTHER = "Tobin's iPad";
/** The iPad watches for the first 75 s of every 3 minutes (wall clock), so both states show up. */
export const otherViewers = (now = Date.now()) => (now % 180_000 < 75_000 ? [OTHER] : []);

type G = typeof globalThis & { __aoScreenViewers?: ReturnType<typeof setInterval> };
const g = globalThis as G;
if (g.__aoScreenViewers) clearInterval(g.__aoScreenViewers);
let lastOthers = otherViewers().join();
g.__aoScreenViewers = setInterval(() => {
  const k = otherViewers().join();
  if (k === lastOthers) return;
  lastOthers = k;
  publish('screen');
}, 2000);

// ------------------------------------------------------------------------------------------ suggestions

interface Suggestion {
  label: string;
  prompt: string;
  icon?: string;
  tone?: 'warn' | 'accent';
}

function suggest(b: Body) {
  const m = Number(b.monitor ?? desk.mon) || 0;
  const top = focusedWin(m);
  const out: Suggestion[] = [];
  let dialog: { app: string; title: string } | null = null;
  if (m === 0 && dialogOpen()) {
    dialog = { app: 'Docker Desktop', title: 'Docker Engine stopped unexpectedly' };
    out.push({ label: 'Fix this', prompt: 'Docker says the engine stopped unexpectedly. Fix this.', icon: 'wand', tone: 'warn' });
  }
  if (top?.id === 'code') out.push({ label: 'Explain this code', prompt: 'Explain the code that is open in VS Code.', icon: 'command' });
  else if (top?.id === 'chrome') out.push({ label: 'Summarize this page', prompt: 'Summarize the page open in Chrome.', icon: 'text' });
  else if (top?.id === 'terminal') out.push({ label: 'Any errors in the log?', prompt: 'Are there any warnings or errors in the terminal log?', icon: 'terminal' });
  else if (top?.id === 'note') out.push({ label: 'Make these reminders', prompt: 'Turn the sticky note into reminders.', icon: 'check' });
  out.push({ label: "What's on screen?", prompt: "What's on my screen?", icon: 'eye' });
  if (!dialog) out.push({ label: 'What should I do next?', prompt: 'Based on my screen, what should I do next?', icon: 'sparkle' });
  return {
    monitor: m,
    context: { app: top?.app ?? null, title: top?.title ?? null, dialog },
    suggestions: out.slice(0, 4),
  };
}

export const screenRoutes: MockRoute[] = [
  // mock-only (backend gap): window rects normalized to the monitor, front first
  ['GET', /^\/screen\/windows$/, (_b, _m, q) => {
    const m = Math.max(0, Math.min(MONITORS.length - 1, Number(q.get('monitor') ?? 0) || 0));
    return { monitor: m, windows: windowsOn(m) };
  }],
  ['POST', /^\/ai\/vision\/suggest$/, (b) => suggest(b)],
];

// ------------------------------------------------------------------------------------------ actions

const mon = (a: Body) => (typeof a.monitor === 'number' ? a.monitor : undefined);

export const screenActions: MockAction[] = [
  {
    id: 'input.click',
    title: 'Click on the screen',
    args: { x: 'float 0..1', y: 'float 0..1', button: 'left|right?', monitor: 'int?' },
    dangerous: false,
    run: (a) => {
      deskInput({ type: 'click', x: Number(a.x), y: Number(a.y), button: a.button ?? 'left', monitor: mon(a) });
      return { ok: true };
    },
  },
  {
    id: 'input.key',
    title: 'Press a key / shortcut on the computer',
    args: { key: 'string', modifiers: '[ctrl, shift, alt, win]?' },
    dangerous: false,
    run: (a) => (deskInput({ type: 'key', key: a.key, modifiers: a.modifiers ?? [], monitor: mon(a) }), { ok: true }),
  },
  {
    id: 'input.text',
    title: 'Type text on the computer',
    args: { text: 'string' },
    dangerous: false,
    run: (a) => (deskInput({ type: 'text', text: a.text, monitor: mon(a) }), { ok: true }),
  },
];

// ------------------------------------------------------------------------------------------ vision

const proposal = (action: string, title: string, args: Body, reason: string, dangerous: boolean) => ({
  proposal_id: '',
  action,
  title,
  args,
  reason,
  dangerous,
  status: 'proposed',
  source: 'vision',
  created_ms: Date.now(),
});

const DOCKER = `**Docker Desktop crashed:** the dialog in the middle of your main monitor says *"Docker Engine stopped unexpectedly"*.

- Docker offers to **update to 4.37.1**, which fixes this crash. It restarts Docker and your containers start again — takes about half a minute.
- Nothing else on screen looks wrong: VS Code shows 0 problems and the last build succeeded.

Want me to click **Update**? Or I can just close the dialog for now.`;

const DOCKER_UPDATING = `Docker Desktop is **installing the update** right now — the progress bar in the dialog is moving. It'll restart the engine on its own; nothing for you to do.`;

const DOCKER_GONE = `**The Docker dialog is gone.** Your main monitor shows VS Code and Chrome again with nothing asking for attention. If the engine is still stopped, Docker will show the prompt again the next time it starts.`;

/** Dialog-aware answers for the main monitor; null → ext/media's regular screen answers. */
export function screenVision(prompt: string, idx: number): { text: string; actions: unknown[] } | null {
  if (idx !== 0) return null;
  const p = prompt.toLowerCase();
  if (desk.dialog.state === 'updating' && /fix|error|docker|dialog|wrong|problem|update|work|again/.test(p)) return { text: DOCKER_UPDATING, actions: [] };
  if (desk.dialog.state === 'hidden' && /did (that|it) work|again/.test(p)) return { text: DOCKER_GONE, actions: [] };
  if (!dialogOpen()) return null;
  if (/fix|error|wrong|problem|warning|dialog|docker|crash|mean|what('|’)?s on|what is on|anything/.test(p)) {
    return {
      text: DOCKER,
      actions: [
        proposal('input.click', "Click 'Update'", { ...dialogTarget('update'), button: 'left', monitor: 0 }, 'Installs Docker 4.37.1 and restarts the engine', true),
        proposal('input.key', 'Close this dialog', { key: 'esc', modifiers: [] }, 'Dismisses it until next time', false),
      ],
    };
  }
  return null;
}
