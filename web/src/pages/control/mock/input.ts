// Mock for the Input page (trackpad & keyboard).
//
//   /stream/input   wraps the media mock's input socket (which moves the fake desktop's cursor and records
//                   clicks/typing) and delays `pong` by a realistic LAN round-trip, so the RTT readout isn't "1 ms".
//   /screen/*       monitors, frames and shots come from the media mock (one fake desktop for every page).
//   /ai/ask         topic `input.command`: natural language → a ```json {summary, steps}``` key plan.
//                   topic `input.dictation`: a raw voice transcript → the cleaned-up text (punctuation,
//                   capitals, fillers and stutters removed), nothing else.
//   /ai/vision      prompts tagged with AGENT_MARK get a computer-use plan grounded in the fake desktop's
//                   layout (monitor 0); every other vision prompt falls through to the media mock.
//   Effects         the fake desktop (pages/media/mock/desktop.ts) draws Spotify's mini player from the shared
//                   media state but doesn't wire its buttons. Here a left click on its ⏮ ⏯ ⏭ buttons (and the
//                   playpause / next / prev media keys) goes through POST /media/{toggle|next|previous}, like
//                   the real Spotify would, so the agent's fresh screenshot after “Pause the music” really shows
//                   the track paused and the Media page / Now Playing update too.
import type { SocketLike } from '$lib/core/transport';
import { EXT, sleep, sse, type Body, type MockRaw, type MockSocketFactory, type RawHandler } from '$lib/mock/ext';
import { desk, SIZE } from '../../media/mock/desktop';
import { AGENT_MARK } from '../input/mark';

// ------------------------------------------------------------------------------------------ desktop effects

type MediaCmd = 'toggle' | 'next' | 'previous';

function media(cmd: MediaCmd) {
  // through the mock transport, so the media topic, Now Playing and the desktop's player all agree
  void import('$lib/core/api').then(({ api }) => api.post(`/media/${cmd}`).catch(() => {}));
}

/** Spotify mini-player button under a click on monitor 0 (same geometry as desktop.ts draws it). */
function spotifyButton(x: number, y: number): MediaCmd | null {
  if (desk.mon !== 0) return null;
  const [W, H] = SIZE[0];
  const p = { x: x * W, y: y * H };
  const on = (w: { x: number; y: number; w: number; h: number }) => p.x >= w.x && p.x <= w.x + w.w && p.y >= w.y && p.y <= w.y + w.h;
  // topmost window under the click (wins are back → front)
  const top = [...desk.wins].reverse().find((w) => w.m === 0 && on(w));
  if (top?.id !== 'spotify') return null;
  const s = top.h - 52;
  const tx = top.x + 36 + s;
  const cx = tx + (top.w - (tx - top.x) - 20) / 2;
  const cy = top.y + top.h - 52;
  const near = (bx: number, r: number) => Math.hypot(p.x - bx, p.y - cy) <= r;
  return near(cx, 22) ? 'toggle' : near(cx - 46, 16) ? 'previous' : near(cx + 46, 16) ? 'next' : null;
}

const MEDIA_KEYS: Record<string, MediaCmd> = { playpause: 'toggle', next: 'next', prev: 'previous' };

/** Side effects a message has on the PC beyond what the desktop mock models. */
function effects(raw: string) {
  let m: Body;
  try {
    m = JSON.parse(raw) as Body;
  } catch {
    return;
  }
  if (m.type === 'click' && (m.button ?? 'left') === 'left') {
    // absolute clicks carry x/y; relative ones land wherever the desktop's cursor is
    const x = typeof m.x === 'number' ? m.x : desk.cursor?.x;
    const y = typeof m.y === 'number' ? m.y : desk.cursor?.y;
    const cmd = x != null && y != null ? spotifyButton(x, y) : null;
    if (cmd) media(cmd);
  } else if (m.type === 'key' && m.action !== 'up' && !(m.modifiers as unknown[] | undefined)?.length) {
    const cmd = MEDIA_KEYS[String(m.key ?? '').toLowerCase()];
    if (cmd) media(cmd);
  }
}

// ------------------------------------------------------------------------------------------ socket

/** `#/input?latency=270` simulates a slow link (to preview the High-latency pill and its popover). */
function forcedLatency(): number | null {
  const m = /[?&]latency=(\d{1,4})\b/.exec(location.hash);
  return m ? Math.max(0, +m[1] - 6) : null;
}

class LatencySocket implements SocketLike {
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  #inner: SocketLike;
  #base = forcedLatency() ?? 14 + Math.random() * 10;

  constructor(inner: SocketLike) {
    this.#inner = inner;
    inner.onopen = (e) => this.onopen?.(e);
    inner.onclose = (e) => this.onclose?.(e);
    inner.onerror = (e) => this.onerror?.(e);
    inner.onmessage = (e) => {
      const isPong = typeof e.data === 'string' && e.data.includes('"pong"');
      if (!isPong) return this.onmessage?.(e);
      // Wi-Fi jitter: mostly ~15–30 ms, the occasional 60 ms hiccup.
      const ms = this.#base + Math.random() * 12 + (Math.random() < 0.08 ? 40 : 0);
      setTimeout(() => this.readyState === 1 && this.onmessage?.(e), ms);
    };
  }
  get readyState() {
    return this.#inner.readyState;
  }
  send(data: string) {
    this.#inner.send(data);
    if (this.readyState === 1) effects(data);
  }
  close() {
    this.#inner.close();
  }
}

/** A minimal socket for when no other mock serves /stream/input. */
class EchoSocket implements SocketLike {
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.(new Event('open'));
    }, 160);
  }
  send(raw: string) {
    if (this.readyState === 1 && raw.includes('"ping"')) queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: '{"type":"pong"}' })));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code: 1000 }));
  }
}

const INPUT_RE = /\/stream\/input/;
function makeInputSocket(url: string): SocketLike {
  // First match wins in the transport, and control/* loads before media/*, so delegate explicitly.
  const next = EXT.sockets.find(([re, make]) => make !== makeInputSocket && re.test(url));
  return new LatencySocket(next ? next[1](url) : new EchoSocket());
}

export const sockets: MockSocketFactory[] = [[INPUT_RE, makeInputSocket]];

// ------------------------------------------------------------------------------------------ /ai/ask: command mode

interface PStep {
  kind: string;
  [k: string]: unknown;
}
const key = (k: string, ...modifiers: string[]): PStep => (modifiers.length ? { kind: 'key', key: k, modifiers } : { kind: 'key', key: k });
const text = (t: string): PStep => ({ kind: 'text', text: t });
const wait = (ms: number): PStep => ({ kind: 'wait', ms });
const reply = (say: string, summary: string, steps: PStep[]) => `${say}\n\n\`\`\`json\n${JSON.stringify({ summary, steps })}\n\`\`\``;

const CHORD = /^(?:press|hit|tap|push)?\s*((?:(?:ctrl|control|alt|shift|win|windows|cmd)\s*\+\s*)*[a-z0-9]+)$/i;

function commandAnswer(b: Body): string {
  const data = (b.data ?? {}) as Body;
  const q = String(data.request ?? b.question ?? '')
    .trim()
    .replace(/[.!?]+$/, '');
  const l = q.toLowerCase();

  // personal details are never known to (or sent to) the model — say so instead of inventing them
  if (/(e-?mail|phone number|home address|password|card number)/.test(l) && /\b(my|our)\b/.test(l))
    return 'I don’t have your personal details, and AlwaysOn never sends them to Gemini. Type it once yourself — or type it with “type …” and save that as a shortcut on this phone.';
  if (/select all/.test(l) && /copy/.test(l)) return reply('Select everything, then copy it.', 'Select all and copy', [key('a', 'ctrl'), key('c', 'ctrl')]);
  if (/select all/.test(l) && /cut/.test(l)) return reply('Select everything, then cut it to the clipboard.', 'Select all and cut', [key('a', 'ctrl'), key('x', 'ctrl')]);
  if (/screenshot|snip|screen clip|win\s*\+\s*shift\s*\+\s*s/.test(l)) return reply('Opens Snipping Tool’s screen-clip overlay.', 'Take a screen clip', [key('s', 'win', 'shift')]);
  if (/task manager/.test(l)) return reply('Ctrl + Shift + Esc opens Task Manager directly.', 'Open Task Manager', [key('esc', 'ctrl', 'shift')]);
  if (/lock/.test(l) && /(pc|computer|screen)/.test(l)) return reply('Win + L locks the PC immediately.', 'Lock the PC', [key('l', 'win')]);
  if (/new tab/.test(l)) {
    const site = q.match(/(?:to|open|for)\s+([\w.-]+\.\w{2,}|github|youtube|gmail)\s*$/i)?.[1];
    const url = site ? (site.includes('.') ? site : `${site.toLowerCase()}.com`) : '';
    return url
      ? reply(`Opens a new browser tab and goes to ${url}.`, `New tab → ${url}`, [key('t', 'ctrl'), wait(250), text(url), key('enter')])
      : reply('Opens a new tab in the focused browser.', 'New tab', [key('t', 'ctrl')]);
  }
  if (/close (the )?(tab)/.test(l)) return reply('Closes the current tab.', 'Close tab', [key('w', 'ctrl')]);
  if (/close (the )?(window|app)/.test(l)) return reply('Alt + F4 closes the focused window (it may ask to save).', 'Close the window', [key('f4', 'alt')]);
  if (/undo/.test(l)) return reply('Undo the last change.', 'Undo', [key('z', 'ctrl')]);
  if (/save/.test(l)) return reply('Saves the current document.', 'Save', [key('s', 'ctrl')]);
  if (/paste.*plain|plain text/.test(l)) return reply('Ctrl + Shift + V pastes without formatting in most apps.', 'Paste as plain text', [key('v', 'ctrl', 'shift')]);
  if (/rename/.test(l)) return reply('F2 renames the selected file in Explorer.', 'Rename', [key('f2')]);
  if (/emoji/.test(l)) return reply('Win + . opens the emoji panel.', 'Emoji panel', [key('.', 'win')]);
  if (/settings/.test(l)) return reply('Win + I opens Windows Settings.', 'Open Settings', [key('i', 'win')]);
  if (/(open|launch|start)\s+(.+)/.test(l)) {
    const app = q.match(/(?:open|launch|start)\s+(.+)$/i)![1];
    return reply(`Searches Start for “${app}” and opens the top result.`, `Open ${app}`, [key('win'), wait(400), text(app), wait(300), key('enter')]);
  }
  const typed = q.match(/^(?:type|write)\s+["“]?(.+?)["”]?$/i);
  if (typed) return reply('I’ll type that exactly.', `Type “${typed[1]}”`, [text(typed[1])]);
  const chord = q.match(CHORD);
  if (chord) {
    const parts = chord[1].split('+').map((p) => p.trim().toLowerCase());
    const k = parts.pop()!;
    return reply('Here’s that shortcut.', `Press ${[...parts, k].join(' + ')}`, [key(k, ...parts)]);
  }
  return `I’m not sure which keys that means on Windows. Try something like “press ctrl+shift+t”, “open task manager” or “select all and copy”.`;
}

// ------------------------------------------------------------------------------------------ /ai/ask: dictation clean-up

const FILLERS = /\b(?:um+|uh+|erm*|ah+|hmm+|you know|i mean|like,|sort of like|basically)\b[,]?\s*/gi;

function dictationAnswer(b: Body): string {
  const data = (b.data ?? {}) as Body;
  let t = String(data.text ?? b.question ?? '').trim();
  t = t
    .replace(/^(?:so|okay so|ok so|well)\s+/i, '') // leading "so …"
    .replace(FILLERS, '')
    .replace(/\b(\w+)\s+\1\b/gi, '$1') // stutters: "the the"
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\bi\b/g, 'I')
    .replace(/\b(i)'(m|ll|ve|d)\b/gi, (_m, _i: string, r: string) => `I’${r}`)
    .replace(/\s+(but|so)\s+/gi, (_m, w: string) => `, ${w.toLowerCase()} `)
    .trim();
  if (!t) return '';
  // sentence case: first letter and after . ! ?
  t = t.replace(/(^|[.!?]\s+)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());
  if (!/[.!?…]$/.test(t)) t += /^(what|why|how|when|where|who|can|could|should|would|is|are|do|does|did)\b/i.test(t) ? '?' : '.';
  return t;
}

export const ask: Record<string, (body: Body) => string> = { 'input.command': commandAnswer, 'input.dictation': dictationAnswer };

// ------------------------------------------------------------------------------------------ /ai/vision: computer use

// Grounded in the media mock's fake desktop (monitor 0, 1600×900 logical): Spotify mini player bottom-right,
// Chrome (GitHub PRs) top-right, VS Code left, taskbar at the bottom.
function agentAnswer(prompt: string): string {
  const goal = (prompt.match(/Goal: "([^"]*)"/)?.[1] ?? '').toLowerCase();
  if (/uac|admin|elevat|user account|accept the prompt|yes on the prompt/.test(goal))
    return reply(
      'I don’t see a User Account Control prompt on this screen. When one appears, Windows moves it to the secure desktop, where screen capture and remote input are blocked by design — you’ll need to approve it at the PC.',
      'No UAC prompt visible (and it can’t be clicked remotely)',
      [],
    );
  if (/steam/.test(goal)) return reply('There’s no Steam window or popup open — only VS Code, Chrome, Spotify and the taskbar are on screen.', 'No Steam popup on screen', []);
  if (/music|spotify|song|pause|play/.test(goal))
    return reply('Spotify’s mini player is in the bottom-right corner and the track is playing; the pause button is in the middle of its controls.', 'Pause Spotify', [
      { kind: 'click', x: 0.851, y: 0.84, target: 'Pause', note: 'Spotify mini player' },
    ]);
  if (/pr|pull request|review|128/.test(goal))
    return reply('Chrome is showing the GitHub pull-request list; “#128 Media pages” is the second row.', 'Open PR #128', [{ kind: 'click', x: 0.594, y: 0.401, target: '#128 Media pages', note: 'GitHub in Chrome' }]);
  if (/close|quit|dismiss/.test(goal) && /chrome|browser|github/.test(goal))
    return reply('Chrome is the window in the top-right; its close button is the × at the right end of the title bar.', 'Close Chrome', [{ kind: 'click', x: 0.961, y: 0.119, target: '×', note: 'Chrome title bar' }]);
  if (/start( menu)?|windows menu/.test(goal)) return reply('The Start button is in the centre of the taskbar.', 'Open Start', [{ kind: 'click', x: 0.421, y: 0.974, target: 'Start' }]);
  const open = goal.match(/(?:open|launch|start)\s+(.+)/)?.[1];
  if (open)
    return reply(`I don’t see ${open} on screen, so I’ll search for it from Start.`, `Open ${open}`, [
      { kind: 'click', x: 0.421, y: 0.974, target: 'Start' },
      { kind: 'wait', ms: 500 },
      { kind: 'text', text: open },
      { kind: 'key', key: 'enter' },
    ]);
  if (/scroll/.test(goal)) return reply('VS Code has focus; I’ll scroll the editor down.', 'Scroll down', [{ kind: 'click', x: 0.32, y: 0.45, target: 'Editor' }, { kind: 'scroll', dy: 5 }]);
  return reply('I can see VS Code, Chrome with GitHub, and Spotify, but nothing that clearly matches that request. Try naming a button or window you can see.', 'Nothing matched', []);
}

const agentVision: RawHandler = (b, init, m, q) => {
  const prompt = String(b.prompt ?? '');
  if (!prompt.includes(AGENT_MARK)) {
    const next = EXT.raw.find(([meth, re, h]) => meth === 'POST' && h !== agentVision && re.test('/ai/vision'));
    return next ? next[2](b, init, m, q) : new Response(JSON.stringify({ error: 'No vision model', code: 'unsupported' }), { status: 501 });
  }
  const text = agentAnswer(prompt);
  return sse(async function* (sig) {
    yield ['meta', { request_id: 'v' + Date.now(), model: 'gemini-3-pro', feature: 'computer-use' }];
    await sleep(600, sig);
    const words = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < words.length; i += 3) {
      yield ['delta', { text: words.slice(i, i + 3).join('') }];
      await sleep(18 + Math.random() * 26, sig);
    }
    yield ['done', { text, model: 'gemini-3-pro', latency_ms: 2600, warm: true }];
  }, init.signal);
};

export const raw: MockRaw[] = [['POST', /^\/ai\/vision$/, agentVision]];
