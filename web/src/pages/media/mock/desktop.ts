// Demo-only fake Windows desktop, rendered to a canvas and streamed as JPEG frames by the mock
// /stream/screen socket. Wallpaper and heavy windows are cached; clock, Spotify progress, caret,
// cursor and click ripples are drawn per frame. Remote-control input from the page really drives it:
// clicks focus windows and press dialog buttons, long-press-drag moves windows by their title bar or
// draws a selection box, two-finger scroll scrolls the window under the cursor, keys/text type into
// the VS Code terminal, Esc/Enter answer the dialog, Win opens Start and Alt+Tab switches windows.

import { artFor } from './art';

export const MONITORS = [
  { index: 0, name: 'LG ULTRAGEAR', x: 0, y: 0, width: 2560, height: 1440, primary: true },
  { index: 1, name: 'Built-in Display', x: 2560, y: 180, width: 2560, height: 1600, primary: false },
];

/** logical render size per monitor */
export const SIZE: [number, number][] = [
  [1600, 900],
  [1440, 900],
];

export interface TrackInfo {
  index: number;
  title: string;
  artist: string;
  pos: number;
  dur: number;
  playing: boolean;
}

/** A window on the fake desktop, in logical px of its monitor (see SIZE). */
export interface Win {
  id: string;
  m: number;
  x: number;
  y: number;
  w: number;
  h: number;
  app: string;
  title: string;
}

type Drag = { kind: 'move'; id: string; ox: number; oy: number } | { kind: 'select'; m: number; x0: number; y0: number; x1: number; y1: number };

export const desk = {
  /** monitor the input socket is pointed at */
  mon: 0,
  cursor: null as { x: number; y: number; ts: number; m?: number } | null,
  clicks: [] as { x: number; y: number; ts: number; right: boolean; m?: number }[],
  typed: '',
  history: [] as string[],
  /** back → front */
  wins: [
    { id: 'code', m: 0, x: 34, y: 26, w: 1000, h: 700, app: 'Visual Studio Code', title: 'camera.rs — AlwaysOn — Visual Studio Code' },
    { id: 'chrome', m: 0, x: 760, y: 92, w: 800, h: 520, app: 'Google Chrome', title: 'Pull requests · tobin/AlwaysOn — Google Chrome' },
    { id: 'spotify', m: 0, x: 1030, y: 640, w: 530, h: 168, app: 'Spotify', title: 'Spotify Premium' },
    { id: 'note', m: 1, x: 1010, y: 70, w: 360, h: 220, app: 'Sticky Notes', title: 'Sticky Notes' },
    { id: 'terminal', m: 1, x: 50, y: 60, w: 900, h: 640, app: 'Windows Terminal', title: 'ao-agent — Windows Terminal' },
  ] as Win[],
  scroll: {} as Record<string, number>,
  drag: null as Drag | null,
  /** Docker's "engine stopped" dialog on the main monitor — what the AI "Fix this" chip is about */
  dialog: { state: 'open' as 'open' | 'updating' | 'hidden', t: 0 },
  toast: null as { title: string; body: string; ts: number } | null,
  start: 0,
  track: (): TrackInfo => ({ index: 0, title: 'Midnight City', artist: 'M83', pos: 64, dur: 243, playing: true }),
  /** PC clipboard bridge (wired to the clipboard mock by ext/media) */
  getClipboard: (): string => '',
  setClipboard: (_t: string): void => {},
};

const UI = '"Segoe UI", "Inter", system-ui, sans-serif';
const MONO = '"Cascadia Code", Consolas, "DejaVu Sans Mono", monospace';

const art = new Map<number, HTMLImageElement>();
function artImg(i: number): HTMLImageElement | null {
  let im = art.get(i);
  if (!im) {
    im = new Image();
    im.src = artFor(i);
    art.set(i, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}

function rr(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, size = 12, weight = 400, font = UI) {
  g.fillStyle = color;
  g.font = `${weight} ${size}px ${font}`;
  g.fillText(s, x, y);
}

function windowFrame(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, bar: string, dark = true) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.45)';
  g.shadowBlur = 36;
  g.shadowOffsetY = 12;
  rr(g, x, y, w, h, 8);
  g.fillStyle = bar;
  g.fill();
  g.restore();
  // caption buttons
  const c = dark ? 'rgba(255,255,255,.75)' : 'rgba(0,0,0,.7)';
  g.strokeStyle = c;
  g.lineWidth = 1;
  const by = y + 15;
  g.beginPath();
  g.moveTo(x + w - 118, by);
  g.lineTo(x + w - 108, by);
  g.stroke();
  g.strokeRect(x + w - 72.5, by - 5.5, 10, 10);
  g.beginPath();
  g.moveTo(x + w - 28, by - 5);
  g.lineTo(x + w - 18, by + 5);
  g.moveTo(x + w - 18, by - 5);
  g.lineTo(x + w - 28, by + 5);
  g.stroke();
}

// ------------------------------------------------------------------------------------- wallpaper

function wallpaper(g: CanvasRenderingContext2D, W: number, H: number, variant: number) {
  const lg = g.createLinearGradient(0, 0, W * 0.3, H);
  if (variant === 0) {
    lg.addColorStop(0, '#0a2540');
    lg.addColorStop(0.55, '#145a74');
    lg.addColorStop(1, '#0a3346');
  } else {
    lg.addColorStop(0, '#102a43');
    lg.addColorStop(0.6, '#1d4e6b');
    lg.addColorStop(1, '#c9764a');
  }
  g.fillStyle = lg;
  g.fillRect(0, 0, W, H);
  g.save();
  g.filter = 'blur(60px)';
  const blobs: [number, number, number, string][] =
    variant === 0
      ? [
          [0.72, 0.38, 0.32, 'rgba(56,189,222,.55)'],
          [0.86, 0.62, 0.22, 'rgba(32,120,200,.6)'],
          [0.62, 0.7, 0.18, 'rgba(120,220,210,.35)'],
        ]
      : [
          [0.3, 0.8, 0.35, 'rgba(255,170,110,.45)'],
          [0.7, 0.3, 0.25, 'rgba(70,160,220,.45)'],
        ];
  for (const [bx, by, br, col] of blobs) {
    g.fillStyle = col;
    g.beginPath();
    g.ellipse(bx * W, by * H, br * W, br * W * 0.55, -0.5, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

// ------------------------------------------------------------------------------------- VS Code

const CODE: [string, string][][] = [
  [['kw', 'use'], ['tx', ' crate::stream::{Frame, Viewer};']],
  [['kw', 'use'], ['tx', ' nokhwa::{Camera, utils::RequestedFormat};']],
  [],
  [['cm', '/// Opens the webcam only while at least one viewer is connected.']],
  [['cm', '/// The privacy LED is hardware-wired and always lights up.']],
  [['kw', 'pub async fn'], ['fn', ' stream_camera'], ['tx', '(ws: WebSocket, q: CameraQuery) {']],
  [['tx', '    '], ['kw', 'let'], ['tx', ' viewer = Viewer::'], ['fn', 'join'], ['tx', '('], ['st', '"camera"'], ['tx', ', &q.device_name);']],
  [['tx', '    '], ['kw', 'let mut'], ['tx', ' cam = Camera::'], ['fn', 'new'], ['tx', '(q.device, RequestedFormat::'], ['fn', 'mjpeg'], ['tx', '())?;']],
  [['tx', '    cam.'], ['fn', 'open_stream'], ['tx', '()?;']],
  [['tx', '    ws.'], ['fn', 'send_json'], ['tx', '(&Info { width: cam.'], ['fn', 'width'], ['tx', '(), fps: q.fps })'], ['kw', '.await'], ['tx', ';']],
  [],
  [['tx', '    '], ['kw', 'loop'], ['tx', ' {']],
  [['tx', '        '], ['kw', 'let'], ['tx', ' frame = cam.'], ['fn', 'frame'], ['tx', '()?;']],
  [['tx', '        '], ['kw', 'if'], ['tx', ' ws.'], ['fn', 'send_binary'], ['tx', '(frame.'], ['fn', 'jpeg'], ['tx', '()).'], ['kw', 'await'], ['tx', '.'], ['fn', 'is_err'], ['tx', '() {']],
  [['tx', '            '], ['kw', 'break'], ['tx', ';']],
  [['tx', '        }']],
  [['tx', '        tokio::time::'], ['fn', 'sleep'], ['tx', '(q.'], ['fn', 'interval'], ['tx', '())'], ['kw', '.await'], ['tx', ';']],
  [['tx', '    }']],
  [['tx', '    cam.'], ['fn', 'stop_stream'], ['tx', '()?; '], ['cm', '// LED off once the last viewer leaves']],
  [['tx', '    viewer.'], ['fn', 'leave'], ['tx', '();']],
  [['tx', '}']],
  [],
  [['cm', '/// Lists webcams by index; the friendly name is what the phone shows.']],
  [['kw', 'pub fn'], ['fn', ' list_cameras'], ['tx', '() -> Result<Vec<CameraInfo>> {']],
  [['tx', '    '], ['kw', 'let'], ['tx', ' devices = nokhwa::'], ['fn', 'query'], ['tx', '(ApiBackend::MediaFoundation)?;']],
  [['tx', '    '], ['kw', 'Ok'], ['tx', '(devices']],
  [['tx', '        .'], ['fn', 'into_iter'], ['tx', '()']],
  [['tx', '        .'], ['fn', 'enumerate'], ['tx', '()']],
  [['tx', '        .'], ['fn', 'map'], ['tx', '(|(i, d)| CameraInfo {']],
  [['tx', '            index: i '], ['kw', 'as'], ['tx', ' u32,']],
  [['tx', '            name: d.'], ['fn', 'human_name'], ['tx', '(),']],
  [['tx', '            facing: '], ['fn', 'facing_from'], ['tx', '(&d),']],
  [['tx', '        })']],
  [['tx', '        .'], ['fn', 'collect'], ['tx', '())']],
  [['tx', '}']],
  [],
  [['kw', '#[cfg(test)]']],
  [['kw', 'mod'], ['tx', ' tests {']],
  [['tx', '    '], ['kw', 'use super'], ['tx', '::*;']],
  [['tx', '    '], ['kw', '#[test]']],
  [['tx', '    '], ['kw', 'fn'], ['fn', ' interval_respects_fps'], ['tx', '() {']],
  [['tx', '        '], ['fn', 'assert_eq!'], ['tx', '(CameraQuery { fps: '], ['st', '10'], ['tx', ', ..'], ['fn', 'Default::default'], ['tx', '() }.'], ['fn', 'interval'], ['tx', '().'], ['fn', 'as_millis'], ['tx', '(), '], ['st', '100'], ['tx', ');']],
  [['tx', '    }']],
  [['tx', '}']],
];
const CODE_ROWS = 19;
const TOK: Record<string, string> = { kw: '#569cd6', fn: '#dcdcaa', st: '#ce9178', cm: '#6a9955', tx: '#d4d4d4' };

/** caret positions computed by the last vscode() draw, relative to the window origin */
const vsCaret = { code: null as { x: number; y: number } | null, term: { x: 0, y: 0 } };

const PROMPT = 'PS C:\\Users\\tobin\\AlwaysOn> ';
function reply(cmd: string): [string, string] | null {
  const c = cmd.trim().toLowerCase();
  if (!c) return null;
  if (c.startsWith('git status')) return ['#cccccc', 'On branch main · nothing to commit, working tree clean'];
  if (c.startsWith('git pull')) return ['#cccccc', 'Already up to date.'];
  if (c.startsWith('cargo')) return ['#4ec9b0', '    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.42s'];
  if (c === 'cls' || c === 'clear') return null;
  return null;
}

function vscode(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, first: number, typed: string, history: string[]) {
  windowFrame(g, x, y, w, h, '#1f1f1f');
  g.save();
  rr(g, x, y, w, h, 8);
  g.clip();
  g.fillStyle = '#1f1f1f';
  g.fillRect(x, y, w, 32);
  text(g, 'File   Edit   Selection   View   Go   Run   Terminal   Help', x + 44, y + 20, '#cccccc', 12);
  text(g, 'camera.rs — AlwaysOn — Visual Studio Code', x + w / 2 - 120, y + 20, '#9d9d9d', 12);
  // activity bar
  g.fillStyle = '#181818';
  g.fillRect(x, y + 32, 46, h - 54);
  g.fillStyle = '#0078d4';
  g.fillRect(x, y + 44, 2, 30);
  for (let i = 0; i < 5; i++) {
    g.strokeStyle = i === 0 ? '#d7d7d7' : '#868686';
    g.lineWidth = 1.6;
    rr(g, x + 13, y + 48 + i * 46, 20, 22, 3);
    g.stroke();
  }
  // sidebar
  g.fillStyle = '#181818';
  g.fillRect(x + 46, y + 32, 230, h - 54);
  text(g, 'EXPLORER', x + 66, y + 54, '#bbbbbb', 11, 600);
  const tree: [number, string, boolean?][] = [
    [0, '⌄ ALWAYSON'],
    [1, '⌄ crates'],
    [2, '› ao-agent'],
    [2, '› ao-ai'],
    [2, '⌄ ao-desktop'],
    [3, '⌄ src'],
    [4, 'audio.rs'],
    [4, 'camera.rs', true],
    [4, 'media.rs'],
    [4, 'screen.rs'],
    [4, 'stream.rs'],
    [4, 'talkback.rs'],
    [2, '› ao-extras'],
    [1, '⌄ web'],
    [2, '⌄ src'],
    [3, '› lib'],
    [3, '⌄ pages'],
    [4, 'Camera.svelte'],
    [4, 'Media.svelte'],
    [4, 'Screen.svelte'],
    [1, 'Cargo.toml'],
    [1, 'README.md'],
  ];
  tree.forEach(([d, name, sel], i) => {
    const ty = y + 80 + i * 22;
    if (sel) {
      g.fillStyle = '#37373d';
      g.fillRect(x + 46, ty - 15, 230, 22);
    }
    const col = name.endsWith('.rs') ? '#dea584' : name.endsWith('.svelte') ? '#ff6b3d' : '#cccccc';
    text(g, name, x + 62 + d * 12, ty, sel ? '#ffffff' : name.includes('.') ? col : '#cccccc', 13);
  });
  // tabs
  const ex = x + 276;
  g.fillStyle = '#181818';
  g.fillRect(ex, y + 32, w - 276, 36);
  const tabs = ['camera.rs', 'stream.rs', 'Camera.svelte'];
  tabs.forEach((t, i) => {
    const tx = ex + i * 150;
    g.fillStyle = i === 0 ? '#1f1f1f' : '#181818';
    g.fillRect(tx, y + 32, 150, 36);
    if (i === 0) {
      g.fillStyle = '#0078d4';
      g.fillRect(tx, y + 32, 150, 2);
    }
    text(g, t, tx + 18, y + 55, i === 0 ? '#ffffff' : '#9d9d9d', 13);
  });
  text(g, 'crates › ao-desktop › src › camera.rs › stream_camera', ex + 18, y + 88, '#a9a9a9', 12);
  // code
  const top = y + 112;
  vsCaret.code = null;
  for (let r = 0; r < CODE_ROWS; r++) {
    const i = first + r;
    const line = CODE[i];
    if (!line) break;
    const ly = top + r * 19;
    text(g, String(i + 40), ex + 14, ly, i === 6 ? '#c6c6c6' : '#6e7681', 13, 400, MONO);
    if (i === 6) vsCaret.code = { x: 62 + 276 + 8.1 * 26 - 0, y: ly - 13 - y };
    let cx = ex + 62;
    g.font = `400 13.5px ${MONO}`;
    for (const [k, s] of line) {
      g.fillStyle = TOK[k];
      g.fillText(s, cx, ly);
      cx += g.measureText(s).width;
    }
  }
  // scrollbar thumb
  const track = CODE_ROWS * 19;
  const thumb = Math.max(30, (track * CODE_ROWS) / CODE.length);
  g.fillStyle = 'rgba(121,121,121,.35)';
  g.fillRect(x + w - 14, top - 14 + ((track - thumb) * first) / Math.max(1, CODE.length - CODE_ROWS), 10, thumb);
  // terminal panel
  const py = y + h - 196;
  g.fillStyle = '#181818';
  g.fillRect(ex, py, w - 276, 174);
  g.fillStyle = '#2b2b2b';
  g.fillRect(ex, py, w - 276, 1);
  text(g, 'PROBLEMS    OUTPUT    DEBUG CONSOLE    TERMINAL', ex + 18, py + 24, '#9d9d9d', 11, 600);
  g.fillStyle = '#e7e7e7';
  g.fillRect(ex + 268, py + 30, 62, 1.5);
  const term: [string, string][] = [
    ['#cccccc', PROMPT + 'cargo run -p ao-agent --release'],
    ['#4ec9b0', '   Compiling ao-desktop v0.4.2 (C:\\Users\\tobin\\AlwaysOn\\crates\\ao-desktop)'],
    ['#4ec9b0', '    Finished `release` profile [optimized] target(s) in 41.27s'],
    ['#cccccc', '     Running `target\\release\\ao-agent.exe`'],
    ['#9cdcfe', ' INFO ao_agent: listening on 0.0.0.0:8787 (tailscale: tobin-pc)'],
  ];
  for (const cmd of history) {
    term.push(['#cccccc', PROMPT + cmd]);
    const r = reply(cmd);
    if (r) term.push(r);
  }
  const shown = term.slice(-5);
  shown.forEach(([c, s], i) => text(g, s, ex + 18, py + 54 + i * 19, c, 12.5, 400, MONO));
  const pyy = py + 54 + shown.length * 19;
  text(g, PROMPT, ex + 18, pyy, '#cccccc', 12.5, 400, MONO);
  g.font = `400 12.5px ${MONO}`;
  const pw = g.measureText(PROMPT).width;
  text(g, typed, ex + 18 + pw, pyy, '#ffffff', 12.5, 400, MONO);
  vsCaret.term = { x: ex + 18 + pw + g.measureText(typed).width + 1 - x, y: pyy - 12 - y };
  // status bar
  g.fillStyle = '#0078d4';
  g.fillRect(x, y + h - 22, w, 22);
  text(g, '⎇ main    ⊗ 0  ⚠ 0', x + 12, y + h - 7, '#ffffff', 12);
  text(g, 'Ln 42, Col 18    Spaces: 4    UTF-8    CRLF    Rust', x + w - 330, y + h - 7, '#ffffff', 12);
  g.restore();
}

// ------------------------------------------------------------------------------------- Chrome

function chrome(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, scroll = 0) {
  windowFrame(g, x, y, w, h, '#dfe3e7', false);
  g.save();
  rr(g, x, y, w, h, 8);
  g.clip();
  // tab
  rr(g, x + 10, y + 6, 250, 30, 8);
  g.fillStyle = '#ffffff';
  g.fill();
  g.fillStyle = '#1f2328';
  g.beginPath();
  g.arc(x + 28, y + 21, 7, 0, Math.PI * 2);
  g.fill();
  text(g, 'Pull requests · tobin/AlwaysOn', x + 44, y + 26, '#1f1f1f', 12);
  text(g, '+', x + 274, y + 27, '#444', 18);
  // toolbar
  g.fillStyle = '#ffffff';
  g.fillRect(x, y + 36, w, 40);
  text(g, '←   →   ↻', x + 14, y + 62, '#5f6368', 15);
  rr(g, x + 104, y + 42, w - 170, 28, 14);
  g.fillStyle = '#eef1f4';
  g.fill();
  text(g, 'github.com/tobin/AlwaysOn/pulls', x + 128, y + 61, '#202124', 13);
  g.fillStyle = '#e3e3e3';
  g.fillRect(x, y + 76, w, 1);
  // page content scrolls under the toolbar
  g.beginPath();
  g.rect(x, y + 77, w, h - 77);
  g.clip();
  g.translate(0, -scroll);
  // GitHub header
  const gy = y + 77;
  g.fillStyle = '#f6f8fa';
  g.fillRect(x, gy, w, 96);
  g.fillStyle = '#1f2328';
  g.beginPath();
  g.arc(x + 34, gy + 26, 12, 0, Math.PI * 2);
  g.fill();
  text(g, 'tobin / ', x + 56, gy + 31, '#59636e', 15);
  text(g, 'AlwaysOn', x + 108, gy + 31, '#1f2328', 15, 600);
  rr(g, x + 186, gy + 16, 50, 20, 10);
  g.strokeStyle = '#d1d9e0';
  g.stroke();
  text(g, 'Private', x + 194, gy + 30, '#59636e', 11);
  const nav = ['Code', 'Issues  3', 'Pull requests  2', 'Actions', 'Projects', 'Security', 'Insights'];
  let nx = x + 22;
  nav.forEach((n, i) => {
    text(g, n, nx, gy + 76, '#1f2328', 13, i === 2 ? 600 : 400);
    g.font = `400 13px ${UI}`;
    const ww = g.measureText(n).width;
    if (i === 2) {
      g.fillStyle = '#fd8c73';
      g.fillRect(nx - 6, gy + 92, ww + 12, 2.5);
    }
    nx += ww + 30;
  });
  g.fillStyle = '#d1d9e0';
  g.fillRect(x, gy + 95, w, 1);
  // PR list
  g.fillStyle = '#ffffff';
  g.fillRect(x, gy + 96, w, CHROME_PAGE);
  const lx = x + 22;
  const ly = gy + 122;
  const lw = w - 44;
  rr(g, lx, ly, lw, 44 + 84 * 5, 6);
  g.strokeStyle = '#d1d9e0';
  g.stroke();
  g.fillStyle = '#f6f8fa';
  g.fillRect(lx + 1, ly + 1, lw - 2, 42);
  text(g, '◯  2 Open      ✓  41 Closed', lx + 16, ly + 27, '#1f2328', 13, 600);
  text(g, 'Author ▾    Label ▾    Reviews ▾    Sort ▾', lx + lw - 290, ly + 27, '#59636e', 13);
  const prs: [string, string, string, boolean][] = [
    ['web: media, screen & camera pages', '#128 opened 2 hours ago by tobin · Review required', '✓', true],
    ['desktop: per-app volume sessions', '#127 opened yesterday by tobin · Draft', '•', false],
    ['extras: AirPods battery via BLE adverts', '#124 merged 3 days ago', '✓', true],
    ['ai: warm sessions + vision proposals', '#121 merged last week', '✓', true],
    ['agent: tailscale-only bind by default', '#119 merged last week', '✓', true],
  ];
  prs.forEach(([t, m, ck, ok], i) => {
    const ry = ly + 44 + i * 84;
    g.fillStyle = '#d1d9e0';
    g.fillRect(lx, ry, lw, 1);
    g.strokeStyle = i >= 2 ? '#8250df' : '#1a7f37';
    g.lineWidth = 1.8;
    g.beginPath();
    g.arc(lx + 24, ry + 26, 6, 0, Math.PI * 2);
    g.stroke();
    text(g, t, lx + 44, ry + 31, '#1f2328', 15, 600);
    text(g, m, lx + 44, ry + 54, '#59636e', 12);
    text(g, ck, lx + lw - 40, ry + 31, ok ? '#1a7f37' : '#9a6700', 16, 700);
  });
  text(g, 'ProTip! Find all pull requests that aren’t yet reviewed with review:none.', lx + 130, ly + 44 + 84 * 5 + 36, '#59636e', 12);
  g.restore();
}
const CHROME_PAGE = 640;
const CHROME_MAX = 96 + 122 + 44 + 84 * 5 + 60 - (520 - 77);

// ------------------------------------------------------------------------------------- Spotify

function spotify(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: TrackInfo, now: number) {
  windowFrame(g, x, y, w, h, '#121212');
  g.save();
  rr(g, x, y, w, h, 8);
  g.clip();
  g.fillStyle = '#1db954';
  g.beginPath();
  g.arc(x + 20, y + 16, 7, 0, Math.PI * 2);
  g.fill();
  text(g, 'Spotify Premium', x + 34, y + 21, '#b3b3b3', 12);
  const s = h - 52;
  const im = artImg(t.index);
  if (im) g.drawImage(im, x + 18, y + 36, s, s);
  else {
    g.fillStyle = '#282828';
    g.fillRect(x + 18, y + 36, s, s);
  }
  const tx = x + 36 + s;
  text(g, t.title, tx, y + 64, '#ffffff', 19, 700);
  text(g, t.artist, tx, y + 86, '#b3b3b3', 14);
  // controls
  const cy = y + h - 52;
  const cx = tx + (w - (tx - x) - 20) / 2;
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(cx, cy, 16, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#000';
  if (t.playing) {
    g.fillRect(cx - 5, cy - 6, 3.5, 12);
    g.fillRect(cx + 1.5, cy - 6, 3.5, 12);
  } else {
    g.beginPath();
    g.moveTo(cx - 4, cy - 7);
    g.lineTo(cx + 7, cy);
    g.lineTo(cx - 4, cy + 7);
    g.fill();
  }
  g.fillStyle = '#b3b3b3';
  for (const dir of [-1, 1]) {
    const bx = cx + dir * 46;
    g.beginPath();
    g.moveTo(bx - dir * 5, cy - 6);
    g.lineTo(bx + dir * 5, cy);
    g.lineTo(bx - dir * 5, cy + 6);
    g.fill();
    g.fillRect(bx + dir * 5 - (dir > 0 ? 0 : 2), cy - 6, 2, 12);
  }
  // progress
  const pos = t.playing ? t.pos + ((now / 1000) % 1) : t.pos;
  const fr = Math.min(1, pos / t.dur);
  const px = tx + 40;
  const pw = w - (px - x) - 60;
  const py = y + h - 20;
  const fmt = (v: number) => `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, '0')}`;
  text(g, fmt(pos), tx, py + 4, '#a7a7a7', 11);
  text(g, fmt(t.dur), px + pw + 10, py + 4, '#a7a7a7', 11);
  rr(g, px, py - 2, pw, 4, 2);
  g.fillStyle = '#4d4d4d';
  g.fill();
  rr(g, px, py - 2, pw * fr, 4, 2);
  g.fillStyle = '#ffffff';
  g.fill();
  g.restore();
}

// ------------------------------------------------------------------------------------- terminal + note (monitor 2)

function terminal(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, now: number, back = 0) {
  windowFrame(g, x, y, w, h, '#0c0c0c');
  g.save();
  rr(g, x, y, w, h, 8);
  g.clip();
  rr(g, x + 10, y + 6, 200, 26, 6);
  g.fillStyle = '#1f1f1f';
  g.fill();
  text(g, '>_  ao-agent', x + 22, y + 24, '#ffffff', 12);
  const base = Math.max(0, Math.floor(now / 4000) - back);
  const pool: [string, string][] = [
    ['#6a9955', 'INFO  ao_hub: ws client connected (Tobin\'s iPhone, 100.101.7.12)'],
    ['#9cdcfe', 'INFO  ao_desktop::screen: viewer joined monitor=0 fps=8 max_width=1600'],
    ['#cccccc', 'DEBUG ao_system: sample cpu=14% gpu=62% mem=46% temp=58°C'],
    ['#cccccc', 'DEBUG ao_extras::bluetooth: AirPods Pro L 84% R 79% case 62%'],
    ['#dcdcaa', 'INFO  ao_ai::runner: warm session ready (gemini-3-pro, 412 ms)'],
    ['#cccccc', 'DEBUG ao_desktop::media: Spotify.exe playing "Midnight City"'],
    ['#9cdcfe', 'INFO  ao_miner: hashrate 1.92 kH/s, shares 41/41 accepted'],
    ['#cccccc', 'DEBUG ao_system: sample cpu=17% gpu=61% mem=46% temp=59°C'],
  ];
  for (let i = 0; i < 24; i++) {
    const [c, s] = pool[(base + i) % pool.length];
    const hh = 21 + Math.floor((base + i) / 900);
    const ts = `${hh % 24}:${String(Math.floor((base + i) / 15) % 60).padStart(2, '0')}:${String(((base + i) * 4) % 60).padStart(2, '0')}`;
    const ly = y + 56 + i * 19;
    if (ly > y + h - 16) break;
    text(g, ts, x + 16, ly, '#767676', 12.5, 400, MONO);
    text(g, s, x + 92, ly, c, 12.5, 400, MONO);
  }
  g.restore();
}

function note(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.35)';
  g.shadowBlur = 24;
  g.shadowOffsetY = 8;
  rr(g, x, y, w, h, 8);
  g.fillStyle = '#fff4b0';
  g.fill();
  g.restore();
  g.fillStyle = '#f6e27a';
  g.fillRect(x, y, w, 28);
  text(g, 'Sticky Notes', x + 14, y + 19, '#5c5300', 12, 600);
  ['This week', '• Ship media pages', '• AirPods battery poll', '• Renew domain (Fri)', '• Call Mom, 7 pm'].forEach((s, i) =>
    text(g, s, x + 18, y + 62 + i * 30, '#3b3500', i === 0 ? 17 : 15, i === 0 ? 700 : 400),
  );
}

// ------------------------------------------------------------------------------------- taskbar

function taskbar(g: CanvasRenderingContext2D, W: number, H: number, now: number, tray: boolean) {
  const y = H - 46;
  g.fillStyle = 'rgba(28,32,38,.88)';
  g.fillRect(0, y, W, 46);
  g.fillStyle = 'rgba(255,255,255,.08)';
  g.fillRect(0, y, W, 1);
  const icons = ['start', 'search', 'files', 'chrome', 'code', 'spotify', 'term'];
  const x0 = W / 2 - (icons.length * 42) / 2;
  icons.forEach((k, i) => {
    const cx = x0 + i * 42 + 21;
    const cy = y + 23;
    if (k === 'start') {
      g.fillStyle = '#4cc2ff';
      for (const [dx, dy] of [
        [-8, -8],
        [1, -8],
        [-8, 1],
        [1, 1],
      ])
        g.fillRect(cx + dx, cy + dy, 7, 7);
    } else if (k === 'search') {
      g.strokeStyle = '#fff';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(cx - 2, cy - 2, 6, 0, Math.PI * 2);
      g.moveTo(cx + 2.5, cy + 2.5);
      g.lineTo(cx + 7, cy + 7);
      g.stroke();
    } else if (k === 'files') {
      g.fillStyle = '#f8c43a';
      rr(g, cx - 10, cy - 7, 20, 15, 2);
      g.fill();
      g.fillStyle = '#e3a91c';
      g.fillRect(cx - 10, cy - 9, 8, 4);
    } else if (k === 'chrome') {
      const cols = ['#ea4335', '#fbbc05', '#34a853'];
      cols.forEach((c, j) => {
        g.fillStyle = c;
        g.beginPath();
        g.moveTo(cx, cy);
        g.arc(cx, cy, 10, (j * 2 * Math.PI) / 3 - Math.PI / 2, ((j + 1) * 2 * Math.PI) / 3 - Math.PI / 2);
        g.fill();
      });
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(cx, cy, 5, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#4285f4';
      g.beginPath();
      g.arc(cx, cy, 3.6, 0, Math.PI * 2);
      g.fill();
    } else if (k === 'code') {
      rr(g, cx - 10, cy - 10, 20, 20, 4);
      g.fillStyle = '#2489ca';
      g.fill();
      text(g, '⟨⟩', cx - 7, cy + 5, '#fff', 12, 700);
    } else if (k === 'spotify') {
      g.fillStyle = '#1db954';
      g.beginPath();
      g.arc(cx, cy, 10, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#000';
      g.lineWidth = 1.6;
      for (let j = 0; j < 3; j++) {
        g.beginPath();
        g.arc(cx, cy + 9 - j * 1.5, 9 - j * 2.2, Math.PI * 1.2, Math.PI * 1.8);
        g.stroke();
      }
    } else {
      rr(g, cx - 10, cy - 9, 20, 18, 3);
      g.fillStyle = '#2d2d2d';
      g.fill();
      text(g, '>_', cx - 7, cy + 4, '#fff', 10, 700, MONO);
    }
    if (['chrome', 'code', 'spotify', 'term'].includes(k)) {
      g.fillStyle = k === 'chrome' ? '#4cc2ff' : 'rgba(255,255,255,.5)';
      rr(g, cx - (k === 'chrome' ? 8 : 3), y + 40, k === 'chrome' ? 16 : 6, 3, 1.5);
      g.fill();
    }
  });
  const d = new Date(now);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const date = d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' });
  g.textAlign = 'right';
  text(g, time, W - 16, y + 20, '#fff', 12);
  text(g, date, W - 16, y + 37, '#fff', 12);
  if (tray) {
    text(g, 'ENG', W - 170, y + 28, 'rgba(255,255,255,.9)', 12);
    g.strokeStyle = 'rgba(255,255,255,.9)';
    g.lineWidth = 1.6;
    for (let j = 1; j <= 3; j++) {
      g.beginPath();
      g.arc(W - 122, y + 30, j * 4, Math.PI * 1.25, Math.PI * 1.75);
      g.stroke();
    }
    rr(g, W - 104, y + 18, 18, 10, 2);
    g.stroke();
    g.fillStyle = 'rgba(255,255,255,.9)';
    g.fillRect(W - 102, y + 20, 11, 6);
  }
  g.textAlign = 'left';
}

function cursor(g: CanvasRenderingContext2D, x: number, y: number) {
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(0, 19);
  g.lineTo(4.5, 14.5);
  g.lineTo(8, 22);
  g.lineTo(11, 20.8);
  g.lineTo(7.6, 13.6);
  g.lineTo(13.6, 13.6);
  g.closePath();
  g.fillStyle = '#fff';
  g.strokeStyle = '#000';
  g.lineWidth = 1.2;
  g.shadowColor = 'rgba(0,0,0,.35)';
  g.shadowBlur = 4;
  g.shadowOffsetY = 1;
  g.fill();
  g.shadowColor = 'transparent';
  g.stroke();
  g.restore();
}

// ------------------------------------------------------------------------------------- dialog, toast, Start

const UPDATE_MS = 3800;
const REARM_MS = 150_000;
type R = { x: number; y: number; w: number; h: number };

/** Docker's dialog + its buttons, in logical px of monitor 0 */
export function dialogRect() {
  const [W, H] = SIZE[0];
  const w = 452;
  const h = 206;
  const x = Math.round((W - w) / 2) + 70;
  const y = Math.round((H - h) / 2) - 36;
  const by = y + h - 16 - 32;
  return {
    x,
    y,
    w,
    h,
    update: { x: x + w - 16 - 108, y: by, w: 108, h: 32 },
    later: { x: x + w - 16 - 108 - 8 - 108, y: by, w: 108, h: 32 },
    close: { x: x + w - 46, y, w: 46, h: 32 },
  };
}

/** normalized centre of a dialog control (for AI click proposals) */
export function dialogTarget(k: 'update' | 'later' | 'close') {
  const [W, H] = SIZE[0];
  const r = dialogRect()[k];
  return { x: +((r.x + r.w / 2) / W).toFixed(4), y: +((r.y + r.h / 2) / H).toFixed(4) };
}

/** normalized bounds of a dialog control (outlined on the AI's frame preview before it clicks) */
export function dialogBounds(k: 'update' | 'later' | 'close') {
  const [W, H] = SIZE[0];
  const r = dialogRect()[k];
  const n = (v: number) => +v.toFixed(4);
  return { x: n(r.x / W), y: n(r.y / H), w: n(r.w / W), h: n(r.h / H) };
}

export const dialogOpen = () => desk.dialog.state === 'open';

function whale(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  rr(g, x, y, s, s, s * 0.22);
  g.fillStyle = '#1d63ed';
  g.fill();
  g.fillStyle = '#fff';
  const b = s * 0.16;
  for (const [cx, cy] of [
    [0.22, 0.42],
    [0.42, 0.42],
    [0.62, 0.42],
    [0.42, 0.24],
  ])
    g.fillRect(x + cx * s, y + cy * s, b, b);
  g.beginPath();
  g.moveTo(x + s * 0.14, y + s * 0.62);
  g.quadraticCurveTo(x + s * 0.5, y + s * 0.9, x + s * 0.88, y + s * 0.6);
  g.lineTo(x + s * 0.14, y + s * 0.62);
  g.fill();
}

function button(g: CanvasRenderingContext2D, r: R, label: string, primary: boolean) {
  rr(g, r.x, r.y, r.w, r.h, 4);
  g.fillStyle = primary ? '#005fb8' : '#fdfdfd';
  g.fill();
  if (!primary) {
    g.strokeStyle = 'rgba(0,0,0,.14)';
    g.lineWidth = 1;
    g.stroke();
  }
  g.textAlign = 'center';
  text(g, label, r.x + r.w / 2, r.y + 21, primary ? '#ffffff' : '#1a1a1a', 13, primary ? 600 : 400);
  g.textAlign = 'left';
}

function dialog(g: CanvasRenderingContext2D, now: number) {
  const d = dialogRect();
  const updating = desk.dialog.state === 'updating';
  g.save();
  g.shadowColor = 'rgba(0,0,0,.4)';
  g.shadowBlur = 40;
  g.shadowOffsetY = 14;
  rr(g, d.x, d.y, d.w, d.h, 8);
  g.fillStyle = '#fafafa';
  g.fill();
  g.restore();
  g.save();
  rr(g, d.x, d.y, d.w, d.h, 8);
  g.clip();
  // title bar
  whale(g, d.x + 12, d.y + 9, 16);
  text(g, 'Docker Desktop', d.x + 36, d.y + 21, '#1a1a1a', 12);
  g.strokeStyle = 'rgba(0,0,0,.7)';
  g.lineWidth = 1;
  const cx = d.close.x + 23;
  const cy = d.close.y + 16;
  g.beginPath();
  g.moveTo(cx - 5, cy - 5);
  g.lineTo(cx + 5, cy + 5);
  g.moveTo(cx + 5, cy - 5);
  g.lineTo(cx - 5, cy + 5);
  g.stroke();
  // body
  const ix = d.x + 40;
  const iy = d.y + 70;
  g.fillStyle = updating ? '#005fb8' : '#f7b500';
  g.beginPath();
  g.arc(ix, iy, 16, 0, Math.PI * 2);
  g.fill();
  g.textAlign = 'center';
  text(g, updating ? '↓' : '!', ix, iy + 7, updating ? '#fff' : '#1a1a1a', 20, 700);
  g.textAlign = 'left';
  const tx = d.x + 72;
  if (!updating) {
    text(g, 'Docker Engine stopped unexpectedly', tx, d.y + 66, '#1a1a1a', 15, 600);
    text(g, 'Docker Desktop 4.37.1 fixes this crash. Update now? Docker', tx, d.y + 90, '#424242', 12.5);
    text(g, 'restarts and your containers start again.', tx, d.y + 108, '#424242', 12.5);
  } else {
    const fr = Math.min(1, (now - desk.dialog.t) / UPDATE_MS);
    text(g, 'Updating Docker Desktop…', tx, d.y + 66, '#1a1a1a', 15, 600);
    rr(g, tx, d.y + 84, d.w - 72 - 28, 4, 2);
    g.fillStyle = '#e0e0e0';
    g.fill();
    rr(g, tx, d.y + 84, (d.w - 72 - 28) * fr, 4, 2);
    g.fillStyle = '#005fb8';
    g.fill();
    text(g, fr < 0.7 ? `Downloading 4.37.1 · ${Math.round(fr * 214)} of 214 MB` : 'Installing and restarting the engine…', tx, d.y + 108, '#616161', 12);
  }
  // footer
  g.fillStyle = '#f0f0f0';
  g.fillRect(d.x, d.y + d.h - 64, d.w, 64);
  g.fillStyle = 'rgba(0,0,0,.07)';
  g.fillRect(d.x, d.y + d.h - 64, d.w, 1);
  g.globalAlpha = updating ? 0.45 : 1;
  button(g, d.later, 'Not now', false);
  button(g, d.update, 'Update', true);
  g.globalAlpha = 1;
  g.restore();
}

function toastWin(g: CanvasRenderingContext2D, W: number, H: number, t: { title: string; body: string; ts: number }, now: number) {
  const age = now - t.ts;
  const slide = Math.max(0, 1 - age / 320) ** 3 * 60;
  const w = 364;
  const h = 100;
  const x = W - w - 14 + slide;
  const y = H - 46 - 14 - h;
  g.save();
  g.globalAlpha = Math.min(1, age / 200, (6500 - age) / 300);
  g.shadowColor = 'rgba(0,0,0,.45)';
  g.shadowBlur = 28;
  g.shadowOffsetY = 8;
  rr(g, x, y, w, h, 8);
  g.fillStyle = '#2b2b2b';
  g.fill();
  g.shadowColor = 'transparent';
  g.strokeStyle = 'rgba(255,255,255,.08)';
  g.stroke();
  whale(g, x + 16, y + 14, 16);
  text(g, 'Docker Desktop', x + 40, y + 27, '#c8c8c8', 12);
  text(g, t.title, x + 16, y + 58, '#ffffff', 14, 600);
  text(g, t.body, x + 16, y + 80, '#c8c8c8', 12.5);
  g.restore();
}

const PINNED: [string, string][] = [
  ['Edge', '#0f7bd8'],
  ['Word', '#2b5797'],
  ['Excel', '#1e7145'],
  ['Outlook', '#0063b1'],
  ['Photos', '#3a8ee6'],
  ['Settings', '#5d6b7a'],
  ['Store', '#2a7de1'],
  ['Spotify', '#1db954'],
  ['VS Code', '#2489ca'],
  ['Terminal', '#3a3a3a'],
  ['Discord', '#5865f2'],
  ['Steam', '#1b2838'],
  ['Explorer', '#e3a91c'],
  ['Calculator', '#4a4a4a'],
  ['Docker', '#1d63ed'],
  ['Notepad', '#3f9ed8'],
  ['Paint', '#e3742a'],
  ['Xbox', '#107c10'],
];

function startMenu(g: CanvasRenderingContext2D, W: number, H: number, age: number) {
  const w = 620;
  const h = 640;
  const x = (W - w) / 2;
  const rise = Math.max(0, 1 - age / 260) ** 3 * 40;
  const y = H - 46 - 12 - h + rise;
  g.save();
  g.globalAlpha = Math.min(1, age / 160);
  g.shadowColor = 'rgba(0,0,0,.5)';
  g.shadowBlur = 40;
  g.shadowOffsetY = 10;
  rr(g, x, y, w, h, 10);
  g.fillStyle = 'rgba(38,42,48,.97)';
  g.fill();
  g.shadowColor = 'transparent';
  g.strokeStyle = 'rgba(255,255,255,.08)';
  g.stroke();
  rr(g, x + 32, y + 26, w - 64, 36, 18);
  g.fillStyle = '#1d2026';
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,.12)';
  g.stroke();
  g.strokeStyle = '#c8c8c8';
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(x + 54, y + 43, 5.5, 0, Math.PI * 2);
  g.moveTo(x + 58, y + 47);
  g.lineTo(x + 62, y + 51);
  g.stroke();
  text(g, 'Search for apps, settings, and documents', x + 72, y + 49, '#9aa0a6', 13);
  text(g, 'Pinned', x + 44, y + 100, '#ffffff', 14, 600);
  text(g, 'All  ›', x + w - 84, y + 100, '#c8c8c8', 12);
  PINNED.forEach(([name, col], i) => {
    const cx = x + 44 + (i % 6) * 90 + 45;
    const cy = y + 122 + Math.floor(i / 6) * 88;
    rr(g, cx - 18, cy + 4, 36, 36, 8);
    g.fillStyle = col;
    g.fill();
    g.textAlign = 'center';
    text(g, name[0], cx, cy + 28, '#ffffff', 15, 700);
    text(g, name, cx, cy + 62, '#dddddd', 11.5);
    g.textAlign = 'left';
  });
  text(g, 'Recommended', x + 44, y + 418, '#ffffff', 14, 600);
  const rec: [string, string][] = [
    ['camera.rs', 'Just now'],
    ['Q4 budget.xlsx', '2h ago'],
    ['Screen.svelte', '17m ago'],
    ['Flight confirmation.pdf', 'Yesterday'],
  ];
  rec.forEach(([n, t], i) => {
    const rx = x + 44 + (i % 2) * 270;
    const ry = y + 440 + Math.floor(i / 2) * 58;
    rr(g, rx, ry + 6, 28, 34, 4);
    g.fillStyle = n.endsWith('.rs') ? '#dea584' : n.endsWith('.xlsx') ? '#1e7145' : n.endsWith('.pdf') ? '#d24726' : '#ff6b3d';
    g.fill();
    text(g, n, rx + 40, ry + 21, '#ffffff', 12.5);
    text(g, t, rx + 40, ry + 38, '#9aa0a6', 11.5);
  });
  g.fillStyle = 'rgba(0,0,0,.2)';
  g.fillRect(x, y + h - 58, w, 58);
  g.fillStyle = '#5a7fa8';
  g.beginPath();
  g.arc(x + 58, y + h - 29, 14, 0, Math.PI * 2);
  g.fill();
  g.textAlign = 'center';
  text(g, 'T', x + 58, y + h - 24, '#fff', 13, 700);
  g.textAlign = 'left';
  text(g, 'Tobin', x + 82, y + h - 24, '#ffffff', 13);
  g.strokeStyle = '#dddddd';
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(x + w - 50, y + h - 28, 7, -Math.PI * 0.3, Math.PI * 1.3);
  g.moveTo(x + w - 50, y + h - 38);
  g.lineTo(x + w - 50, y + h - 29);
  g.stroke();
  g.restore();
}

// ------------------------------------------------------------------------------------- frame

const walls = new Map<number, HTMLCanvasElement>();
function wall(m: number): HTMLCanvasElement {
  let c = walls.get(m);
  if (c) return c;
  const [W, H] = SIZE[m] ?? SIZE[0];
  c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  wallpaper(c.getContext('2d')!, W, H, m);
  walls.set(m, c);
  return c;
}

const PAD = 60;
const winCache = new Map<string, { key: string; c: HTMLCanvasElement }>();
/** heavy windows are drawn once per state into their own canvas (with room for the drop shadow) */
function cachedWin(w: Win, key: string, draw: (g: CanvasRenderingContext2D, x: number, y: number) => void) {
  let e = winCache.get(w.id);
  if (!e || e.key !== key) {
    const c = e?.c ?? document.createElement('canvas');
    c.width = w.w + PAD * 2;
    c.height = w.h + PAD * 2;
    draw(c.getContext('2d')!, PAD, PAD);
    e = { key, c };
    winCache.set(w.id, e);
  }
  return e.c;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const codeFirst = () => clamp(Math.round((desk.scroll.code ?? 0) / 19), 0, CODE.length - CODE_ROWS);
const SCROLL_LIMIT: Record<string, [number, number]> = {
  code: [0, 0], // filled below once CODE is known
  chrome: [0, CHROME_MAX],
  terminal: [-19 * 160, 0],
};
SCROLL_LIMIT.code = [0, (CODE.length - CODE_ROWS) * 19];

function drawWin(g: CanvasRenderingContext2D, w: Win, now: number) {
  if (w.id === 'code') {
    const first = codeFirst();
    g.drawImage(cachedWin(w, `${first}|${desk.typed}|${desk.history.length}`, (cg, x, y) => vscode(cg, x, y, w.w, w.h, first, desk.typed, desk.history)), w.x - PAD, w.y - PAD);
    if (Math.floor(now / 530) % 2 === 0) {
      g.fillStyle = '#aeafad';
      if (desk.typed || desk.history.length) g.fillRect(w.x + vsCaret.term.x, w.y + vsCaret.term.y, 7, 15);
      else if (vsCaret.code) g.fillRect(w.x + vsCaret.code.x, w.y + vsCaret.code.y, 2, 17);
    }
  } else if (w.id === 'chrome') {
    const s = clamp(desk.scroll.chrome ?? 0, 0, CHROME_MAX);
    g.drawImage(cachedWin(w, String(s), (cg, x, y) => chrome(cg, x, y, w.w, w.h, s)), w.x - PAD, w.y - PAD);
  } else if (w.id === 'note') {
    g.drawImage(cachedWin(w, '', (cg, x, y) => note(cg, x, y, w.w, w.h)), w.x - PAD, w.y - PAD);
  } else if (w.id === 'spotify') spotify(g, w.x, w.y, w.w, w.h, desk.track(), now);
  else if (w.id === 'terminal') terminal(g, w.x, w.y, w.w, w.h, now, Math.round(-(desk.scroll.terminal ?? 0) / 19));
}

/** Draw one frame of monitor `m` into `c` (resized to fit `maxWidth`). */
export function renderDesktop(c: HTMLCanvasElement, m: number, now = Date.now(), maxWidth = 1600) {
  const [W, H] = SIZE[m] ?? SIZE[0];
  const k = Math.min(1, maxWidth / W);
  const cw = Math.round(W * k);
  const ch = Math.round(H * k);
  if (c.width !== cw || c.height !== ch) {
    c.width = cw;
    c.height = ch;
  }
  const g = c.getContext('2d')!;
  g.setTransform(k, 0, 0, k, 0, 0);
  g.drawImage(wall(m), 0, 0);
  for (const w of desk.wins) if (w.m === m) drawWin(g, w, now);
  if (m === 0) {
    const d = desk.dialog;
    if (d.state === 'updating' && now - d.t > UPDATE_MS) {
      desk.dialog = { state: 'hidden', t: now };
      desk.toast = { title: 'Update installed', body: 'Docker Engine is running again · 4.37.1', ts: now };
    } else if (d.state === 'hidden' && now - d.t > REARM_MS) desk.dialog = { state: 'open', t: now };
    if (desk.dialog.state !== 'hidden') dialog(g, now);
    if (desk.toast && now - desk.toast.ts > 6500) desk.toast = null;
    if (desk.toast) toastWin(g, W, H, desk.toast, now);
  }
  const dr = desk.drag;
  if (dr?.kind === 'select' && dr.m === m) {
    const x = Math.min(dr.x0, dr.x1);
    const y = Math.min(dr.y0, dr.y1);
    g.fillStyle = 'rgba(0,120,215,.22)';
    g.fillRect(x, y, Math.abs(dr.x1 - dr.x0), Math.abs(dr.y1 - dr.y0));
    g.strokeStyle = 'rgba(0,120,215,.95)';
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, Math.abs(dr.x1 - dr.x0), Math.abs(dr.y1 - dr.y0));
  }
  taskbar(g, W, H, now, m === 0);
  if (desk.start && desk.mon === m) {
    if (now - desk.start > 20_000) desk.start = 0;
    else startMenu(g, W, H, now - desk.start);
  }
  // cursor: follows remote input, otherwise idles on the active window
  const fresh = desk.cursor && now - desk.cursor.ts < 20000 ? desk.cursor : null;
  for (const cl of desk.clicks) {
    const age = (now - cl.ts) / 600;
    if (age > 1 || (cl.m ?? 0) !== m) continue;
    g.strokeStyle = cl.right ? `rgba(255,190,80,${1 - age})` : `rgba(76,194,255,${1 - age})`;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cl.x * W, cl.y * H, 8 + age * 26, 0, Math.PI * 2);
    g.stroke();
  }
  desk.clicks = desk.clicks.filter((cl) => now - cl.ts < 700);
  if (fresh && (fresh.m ?? 0) === m) cursor(g, fresh.x * W, fresh.y * H);
  else if (!fresh || (fresh.m ?? 0) !== m) cursor(g, (0.6 + 0.05 * Math.sin(now / 2600)) * W, (0.42 + 0.04 * Math.sin(now / 1900)) * H);
  g.setTransform(1, 0, 0, 1, 0, 0);
}

// ------------------------------------------------------------------------------------- windows + input

const inside = (p: { x: number; y: number }, r: R) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

function winAt(m: number, p: { x: number; y: number }) {
  for (let i = desk.wins.length - 1; i >= 0; i--) {
    const w = desk.wins[i];
    if (w.m === m && inside(p, w)) return w;
  }
  return null;
}
function focus(w: Win) {
  desk.wins = [...desk.wins.filter((x) => x !== w), w];
}
export function focusedWin(m: number): Win | null {
  for (let i = desk.wins.length - 1; i >= 0; i--) if (desk.wins[i].m === m) return desk.wins[i];
  return null;
}

/** windows on monitor `m`, front first, rects normalized to the monitor (0..1) */
export function windowsOn(m: number) {
  const [W, H] = SIZE[m] ?? SIZE[0];
  const list = desk.wins.filter((w) => w.m === m).reverse();
  const r4 = (v: number) => +v.toFixed(4);
  return list.map((w, i) => ({
    id: w.id,
    app: w.app,
    title: w.title,
    focused: i === 0,
    rect: { x: r4(Math.max(0, w.x) / W), y: r4(Math.max(0, w.y) / H), w: r4(Math.min(w.w, W - Math.max(0, w.x)) / W), h: r4(Math.min(w.h, H - Math.max(0, w.y)) / H) },
  }));
}

export function pressUpdate() {
  if (desk.dialog.state === 'open') desk.dialog = { state: 'updating', t: Date.now() };
}
export function dismissDialog() {
  if (desk.dialog.state === 'open') desk.dialog = { state: 'hidden', t: Date.now() };
}

function dialogHit(m: number, p: { x: number; y: number }) {
  if (m !== 0 || desk.dialog.state === 'hidden') return null;
  const d = dialogRect();
  if (!inside(p, d)) return null;
  if (desk.dialog.state === 'updating') return 'body';
  return inside(p, d.update) ? 'update' : inside(p, d.later) ? 'later' : inside(p, d.close) ? 'close' : 'body';
}

function clickAt(m: number, p: { x: number; y: number }) {
  const [W, H] = SIZE[m] ?? SIZE[0];
  const onBar = p.y > H - 46;
  const startX = W / 2 - (7 * 42) / 2 + 21;
  if (onBar && Math.abs(p.x - startX) < 20) {
    desk.start = desk.start ? 0 : Date.now();
    return;
  }
  if (desk.start) {
    desk.start = 0;
    return;
  }
  const h = dialogHit(m, p);
  if (h === 'update') pressUpdate();
  else if (h === 'later' || h === 'close') dismissDialog();
  if (h) return;
  const w = winAt(m, p);
  if (w) focus(w);
}

function submit() {
  const t = desk.typed.trim();
  if (t === 'cls' || t === 'clear') desk.history = [];
  else desk.history.push(desk.typed);
  desk.typed = '';
}

function scrollBy(w: Win | null, notches: number) {
  if (!w || !SCROLL_LIMIT[w.id]) return;
  const per = w.id === 'chrome' ? 100 : 57;
  const [a, b] = SCROLL_LIMIT[w.id];
  desk.scroll[w.id] = clamp((desk.scroll[w.id] ?? 0) + notches * per, a, b);
}

function pressKey(k: string, mods: string[]) {
  const m = desk.mon;
  const ctrl = mods.includes('ctrl');
  const alt = mods.includes('alt');
  const top = focusedWin(m);
  if (k === 'esc') {
    if (desk.start) desk.start = 0;
    else dismissDialog();
  } else if (k === 'win' || k === 'meta') desk.start = desk.start ? 0 : Date.now();
  else if (alt && k === 'tab') {
    const list = desk.wins.filter((w) => w.m === m);
    if (list.length > 1) focus(list[list.length - 2]);
  } else if (ctrl && k === 'v') desk.typed = (desk.typed + desk.getClipboard().replace(/\s*\n\s*/g, ' ')).slice(-90);
  else if (ctrl && k === 'c') {
    desk.setClipboard(top?.id === 'chrome' ? 'https://github.com/tobin/AlwaysOn/pull/128' : top?.id === 'terminal' ? 'INFO  ao_miner: hashrate 1.92 kH/s, shares 41/41 accepted' : 'pub async fn stream_camera(ws: WebSocket, q: CameraQuery) {');
  } else if (ctrl && alt && k === 'delete') {
    /* the secure attention sequence can't be synthesised by SendInput — nothing visible */
  } else if (k === 'enter') {
    if (m === 0 && desk.dialog.state === 'open' && !desk.typed) pressUpdate();
    else submit();
  } else if (k === 'backspace') desk.typed = desk.typed.slice(0, -1);
  else if (k === 'space') desk.typed += ' ';
  else if (k === 'up' || k === 'down') scrollBy(top, k === 'up' ? -1 / 3 : 1 / 3);
  else if (k === 'pageup' || k === 'pagedown') scrollBy(top, k === 'pageup' ? -4 : 4);
  else if (k.length === 1 && !ctrl && !alt) desk.typed = (desk.typed + (mods.includes('shift') ? k.toUpperCase() : k)).slice(-90);
}

/** Apply one /stream/input (or POST /input) message to the fake desktop. */
export function deskInput(msg: Record<string, unknown>) {
  const now = Date.now();
  const type = msg.type;
  if (type === 'monitor') {
    if (typeof msg.index === 'number' && MONITORS[msg.index]) desk.mon = msg.index;
    return;
  }
  if (typeof msg.monitor === 'number' && MONITORS[msg.monitor]) desk.mon = msg.monitor;
  const m = desk.mon;
  const [W, H] = SIZE[m] ?? SIZE[0];
  if (typeof msg.x === 'number' && typeof msg.y === 'number') desk.cursor = { x: clamp(msg.x, 0, 1), y: clamp(msg.y, 0, 1), ts: now, m };
  if (type === 'move_rel') {
    const c = desk.cursor ?? { x: 0.6, y: 0.42, ts: now, m };
    desk.cursor = { x: clamp(c.x + Number(msg.dx ?? 0) / W, 0, 1), y: clamp(c.y + Number(msg.dy ?? 0) / H, 0, 1), ts: now, m };
  }
  const cur = desk.cursor ?? { x: 0.6, y: 0.42, ts: now, m };
  const p = { x: cur.x * W, y: cur.y * H };
  if (type === 'click') {
    desk.clicks.push({ x: cur.x, y: cur.y, ts: now, right: msg.button === 'right', m });
    if (msg.button !== 'right') clickAt(m, p);
  } else if (type === 'down') {
    if (msg.button === 'right') return;
    if (dialogHit(m, p)) {
      desk.drag = null;
      return;
    }
    const w = winAt(m, p);
    if (w) focus(w);
    desk.drag = w && p.y - w.y < 32 && p.x < w.x + w.w - 140 ? { kind: 'move', id: w.id, ox: p.x - w.x, oy: p.y - w.y } : { kind: 'select', m, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  } else if (type === 'move' || type === 'move_rel') {
    const d = desk.drag;
    if (d?.kind === 'move') {
      const w = desk.wins.find((x) => x.id === d.id);
      if (w) {
        w.x = clamp(p.x - d.ox, -w.w + 140, W - 140);
        w.y = clamp(p.y - d.oy, 0, H - 46 - 32);
      }
    } else if (d?.kind === 'select') {
      d.x1 = p.x;
      d.y1 = p.y;
    }
  } else if (type === 'up') {
    const d = desk.drag;
    desk.drag = null;
    if (d?.kind === 'select' && Math.hypot(d.x1 - d.x0, d.y1 - d.y0) < 6) clickAt(m, p);
  } else if (type === 'scroll') {
    scrollBy(winAt(m, p) ?? focusedWin(m), Number(msg.dy ?? 0));
  } else if (type === 'text') {
    const parts = String(msg.text ?? '').split(/\r?\n/);
    parts.forEach((s, i) => {
      if (i > 0) submit();
      desk.typed = (desk.typed + s).slice(-90);
    });
  } else if (type === 'key') {
    if (msg.action === 'up') return;
    pressKey(String(msg.key ?? '').toLowerCase(), Array.isArray(msg.modifiers) ? (msg.modifiers as string[]).map((x) => x.toLowerCase()) : []);
  }
}
