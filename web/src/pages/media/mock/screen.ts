// Screen-page mock helpers (wired in by lib/mock/ext/media.ts):
//  - mock-only endpoints the real agent doesn't have yet: GET /screen/windows (window rects, for
//    "fit the active window") and POST /ai/vision/suggest (contextual Ask-AI chips from the frame)
//  - input.click / input.key / input.text actions so AI vision proposals really drive the fake desktop
//  - dialog-aware vision answers ("Fix this" → Click 'Update' / Close this dialog)
//  - a second viewer (Tobin's iPad) that comes and goes, so "Also watching" can be demonstrated
//  - the PC clipboard bridge: Ctrl+C / Ctrl+V on the fake desktop read/write the clipboard mock

import { EXT, publish, type Body, type MockAction, type MockRoute } from '$lib/mock/ext';
import type { ClipboardHistory, ClipboardHistoryEntry } from '$lib/types/desktop';
import { classify } from '../screen/clipkind';
import { MONITORS, desk, deskInput, dialogBounds, dialogOpen, dialogTarget, focusedWin, windowsOn } from './desktop';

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

// ------------------------------------------------------------------------------------------ clipboard source app
// Backend gap: GET /clipboard/history has no `source_app`. The real agent could record it on each
// clipboard change (Windows: GetClipboardOwner → GetWindowThreadProcessId → process exe name;
// macOS: NSWorkspace.frontmostApplication). The clipboard mock belongs to the Clipboard page
// (pages/control/mock/clipboard.ts), so its GET handler is wrapped here — lazily, because the ext
// registry is still being filled while this module evaluates — to add a plausible exe per entry.

const srcById = new Map<string, string>();
/** mock-only (backend gap): DELETE /clipboard/history/{id} removes one entry; hidden from every GET */
const deletedClips = new Set<string>();
function sourceOf(e: ClipboardHistoryEntry): string {
  if (e.kind === 'image') return (e.width ?? 0) >= (e.height ?? 0) ? 'SnippingTool.exe' : 'PhoneExperienceHost.exe';
  const t = e.text ?? '';
  const c = classify(t);
  if (Date.now() - e.ts < 5000) return 'ao-agent.exe'; // just sent from the phone
  if (c.kind === 'otp' || /flight|gate|seat|confirmation/i.test(t) || /^thanks/i.test(t)) return 'olk.exe';
  if (c.kind === 'password') return 'StickyNotes.exe';
  if (c.kind === 'url') return 'chrome.exe';
  if (c.kind === 'email') return 'olk.exe';
  if (/Get-|Where-Object|\$ /.test(t)) return 'WindowsTerminal.exe';
  if (c.kind === 'code' || c.kind === 'key') return 'Code.exe';
  if (/\b(St|Ave|Rd|CA)\b.*\d{5}/.test(t)) return 'chrome.exe';
  return 'slack.exe';
}
let histWrapped = false;
function wrapClipHistory() {
  if (histWrapped) return;
  const i = EXT.routes.findIndex(([m, re]) => m === 'GET' && re.test('/clipboard/history'));
  if (i < 0) return;
  const [m, re, h] = EXT.routes[i];
  EXT.routes[i] = [
    m,
    re,
    async (b, match, q) => {
      const r = (await h(b, match, q)) as ClipboardHistory;
      const entries = (r.entries ?? []).filter((e) => !deletedClips.has(e.id)).map((e) => {
        if ('source_app' in e) return e;
        let s = srcById.get(e.id);
        if (!s) srcById.set(e.id, (s = sourceOf(e)));
        return { ...e, source_app: s };
      });
      return { ...r, entries };
    },
  ];
  histWrapped = true;
}
setTimeout(wrapClipHistory, 0);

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
  let dialog: { app: string; title: string; fix?: Body } | null = null;
  if (m === 0 && dialogOpen()) {
    // mock-only (backend gap): the single action that fixes the dialog, previewed before it runs
    const fix = { action: 'input.click', title: 'Click Update in Docker Desktop', args: { ...dialogTarget('update'), button: 'left', monitor: 0 }, reason: 'Installs Docker 4.37.1 and restarts the engine — about half a minute' };
    dialog = { app: 'Docker Desktop', title: 'Docker Engine stopped unexpectedly', fix };
    out.push({ label: 'Fix this', prompt: 'Docker says the engine stopped unexpectedly. Fix this.', icon: 'wand', tone: 'warn' });
    // chips read off the dialog itself: its default button, its close box, the window behind it
    out.push({ label: 'Click Update', prompt: 'Click “Update” in the Docker Desktop dialog.', icon: 'cursor' });
    out.push({ label: 'Dismiss this', prompt: 'Close the Docker dialog for now without updating.', icon: 'close' });
    out.push({ label: 'Summarise this window', prompt: 'Summarise the window behind the Docker dialog.', icon: 'text' });
    out.push({ label: 'Why did it crash?', prompt: 'Why did the Docker engine stop unexpectedly?', icon: 'info' });
    return { monitor: m, context: { app: 'Docker Desktop', title: dialog.title, dialog }, suggestions: out };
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
  // mock-only (backend gap): remove one clipboard history entry
  ['DELETE', /^\/clipboard\/history\/([^/]+)$/, (_b, m) => {
    deletedClips.add(decodeURIComponent(m[1]));
    publish('clipboard');
    return { ok: true };
  }],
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

const DOCKER_CLICK = `The **Update** button is the blue one at the bottom right of the Docker dialog — I've outlined it on your frame. Clicking it installs **Docker 4.37.1** and restarts the engine (about half a minute); your containers start again on their own.`;

const DOCKER_DISMISS = `I can close the dialog with **Esc** — that's the same as *Later*. The engine stays stopped until you start Docker again, and it'll ask about the update next time.`;

const DOCKER_WINDOW = `**Behind the dialog is VS Code** with \`crates/ao-desktop/src/camera.rs\` open in the AlwaysOn repo — you're on \`stream_camera\`, which opens the webcam only while someone is watching.

- The terminal shows a **clean release build** (41 s) and the agent listening on port 8787.
- 0 problems in the status bar.

The Docker dialog is the only thing asking for attention.`;

const DOCKER_WHY = `Docker's engine (the WSL 2 backend) **exited after a version mismatch** — Docker Desktop 4.37.0 has a known crash when WSL updates itself in the background. That's why it's offering **4.37.1**: the update contains the fix. Updating is the quickest way back.`;

const DOCKER_GONE = `**The Docker dialog is gone.** Your main monitor shows VS Code and Chrome again with nothing asking for attention. If the engine is still stopped, Docker will show the prompt again the next time it starts.`;

/** Dialog-aware answers for the main monitor; null → ext/media's regular screen answers. */
/** demo/screenshot hook: `#/screen?ai=1&aifail=1` makes the first vision turn fail (Retry state) */
let failOnce = typeof location !== 'undefined' && /aifail=1/.test(location.hash + location.search);

export function screenVision(prompt: string, idx: number): { text: string; actions: unknown[] } | null {
  if (failOnce) {
    failOnce = false;
    throw new Error("Can't reach your PC");
  }
  if (idx !== 0) return null;
  const p = prompt.toLowerCase();
  if (desk.dialog.state === 'updating' && /fix|error|docker|dialog|wrong|problem|update|work|again/.test(p)) return { text: DOCKER_UPDATING, actions: [] };
  if (desk.dialog.state === 'hidden' && /did (that|it) work|again/.test(p)) return { text: DOCKER_GONE, actions: [] };
  if (!dialogOpen()) return null;
  // `bounds` (normalized control rect) is a mock-only hint so the sheet can outline the click
  // target on the frame — backend gap: /ai/vision proposals should carry it for input.click.
  const update = () =>
    proposal('input.click', 'Click “Update” in Docker Desktop', { ...dialogTarget('update'), bounds: dialogBounds('update'), button: 'left', monitor: 0 }, 'Installs Docker 4.37.1 and restarts the engine', true);
  const close = () => proposal('input.key', 'Close the Docker dialog', { key: 'esc', modifiers: [] }, 'Same as “Later” — asks again next time', false);
  if (/^click .*update/.test(p)) return { text: DOCKER_CLICK, actions: [update()] };
  if (/^close|dismiss/.test(p)) return { text: DOCKER_DISMISS, actions: [close()] };
  if (/summari[sz]e the window|behind/.test(p)) return { text: DOCKER_WINDOW, actions: [] };
  if (/^why/.test(p)) return { text: DOCKER_WHY, actions: [update()] };
  if (/fix|error|wrong|problem|warning|dialog|docker|crash|mean|what('|’)?s on|what is on|anything/.test(p)) {
    return { text: DOCKER, actions: [update(), close()] };
  }
  return null;
}
