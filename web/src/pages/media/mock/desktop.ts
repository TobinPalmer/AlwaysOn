// Demo-only fake Windows desktop, rendered to a canvas and streamed as JPEG frames by the mock
// /stream/screen socket. Static chrome is cached per monitor; clock, Spotify progress, caret, cursor
// and click ripples are drawn per frame. Remote-control input from the page moves the cursor here.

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

export const desk = {
  cursor: null as { x: number; y: number; ts: number } | null,
  clicks: [] as { x: number; y: number; ts: number; right: boolean }[],
  typed: '',
  track: (): TrackInfo => ({ index: 0, title: 'Midnight City', artist: 'M83', pos: 64, dur: 243, playing: true }),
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
];
const TOK: Record<string, string> = { kw: '#569cd6', fn: '#dcdcaa', st: '#ce9178', cm: '#6a9955', tx: '#d4d4d4' };

function vscode(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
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
  CODE.forEach((line, i) => {
    const ly = top + i * 19;
    if (ly > y + h - 210) return;
    text(g, String(i + 40), ex + 14, ly, i === 2 ? '#c6c6c6' : '#6e7681', 13, 400, MONO);
    let cx = ex + 62;
    g.font = `400 13.5px ${MONO}`;
    for (const [k, s] of line) {
      g.fillStyle = TOK[k];
      g.fillText(s, cx, ly);
      cx += g.measureText(s).width;
    }
  });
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
    ['#cccccc', 'PS C:\\Users\\tobin\\AlwaysOn> cargo run -p ao-agent --release'],
    ['#4ec9b0', '   Compiling ao-desktop v0.4.2 (C:\\Users\\tobin\\AlwaysOn\\crates\\ao-desktop)'],
    ['#4ec9b0', '    Finished `release` profile [optimized] target(s) in 41.27s'],
    ['#cccccc', '     Running `target\\release\\ao-agent.exe`'],
    ['#9cdcfe', ' INFO ao_agent: listening on 0.0.0.0:8787 (tailscale: tobin-pc)'],
  ];
  term.forEach(([c, s], i) => text(g, s, ex + 18, py + 54 + i * 19, c, 12.5, 400, MONO));
  // status bar
  g.fillStyle = '#0078d4';
  g.fillRect(x, y + h - 22, w, 22);
  text(g, '⎇ main    ⊗ 0  ⚠ 0', x + 12, y + h - 7, '#ffffff', 12);
  text(g, 'Ln 42, Col 18    Spaces: 4    UTF-8    CRLF    Rust', x + w - 330, y + h - 7, '#ffffff', 12);
  g.restore();
}

// ------------------------------------------------------------------------------------- Chrome

function chrome(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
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
  g.fillRect(x, gy + 96, w, h - 173);
  const lx = x + 22;
  const ly = gy + 122;
  const lw = w - 44;
  rr(g, lx, ly, lw, 300, 6);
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
  ];
  prs.forEach(([t, m, ck, ok], i) => {
    const ry = ly + 44 + i * 84;
    g.fillStyle = '#d1d9e0';
    g.fillRect(lx, ry, lw, 1);
    g.strokeStyle = i === 2 ? '#8250df' : '#1a7f37';
    g.lineWidth = 1.8;
    g.beginPath();
    g.arc(lx + 24, ry + 26, 6, 0, Math.PI * 2);
    g.stroke();
    text(g, t, lx + 44, ry + 31, '#1f2328', 15, 600);
    text(g, m, lx + 44, ry + 54, '#59636e', 12);
    text(g, ck, lx + lw - 40, ry + 31, ok ? '#1a7f37' : '#9a6700', 16, 700);
  });
  g.restore();
}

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

function terminal(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, now: number) {
  windowFrame(g, x, y, w, h, '#0c0c0c');
  g.save();
  rr(g, x, y, w, h, 8);
  g.clip();
  rr(g, x + 10, y + 6, 200, 26, 6);
  g.fillStyle = '#1f1f1f';
  g.fill();
  text(g, '>_  ao-agent', x + 22, y + 24, '#ffffff', 12);
  const base = Math.floor(now / 4000);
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

// ------------------------------------------------------------------------------------- frame

const statics = new Map<number, HTMLCanvasElement>();

function staticLayer(m: number): HTMLCanvasElement {
  let c = statics.get(m);
  if (c) return c;
  const [W, H] = SIZE[m];
  c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  wallpaper(g, W, H, m);
  if (m === 0) {
    vscode(g, 34, 26, 1000, 700);
    chrome(g, 760, 92, 800, 520);
  } else {
    note(g, 1010, 70, 360, 220);
  }
  statics.set(m, c);
  return c;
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
  g.drawImage(staticLayer(m), 0, 0);
  if (m === 0) {
    spotify(g, 1030, 640, 530, 168, desk.track(), now);
    // blinking caret in the editor
    if (Math.floor(now / 530) % 2 === 0) {
      g.fillStyle = '#aeafad';
      g.fillRect(34 + 276 + 62 + 8.1 * 26, 26 + 112 + 6 * 19 - 13, 2, 17);
    }
  } else terminal(g, 50, 60, 900, 640, now);
  taskbar(g, W, H, now, m === 0);
  // cursor: follows remote input, otherwise idles on the active window
  const cur = desk.cursor && now - desk.cursor.ts < 20000 ? desk.cursor : { x: 0.6 + 0.05 * Math.sin(now / 2600), y: 0.42 + 0.04 * Math.sin(now / 1900), ts: 0 };
  for (const cl of desk.clicks) {
    const age = (now - cl.ts) / 600;
    if (age > 1) continue;
    g.strokeStyle = cl.right ? `rgba(255,190,80,${1 - age})` : `rgba(76,194,255,${1 - age})`;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cl.x * W, cl.y * H, 8 + age * 26, 0, Math.PI * 2);
    g.stroke();
  }
  desk.clicks = desk.clicks.filter((cl) => now - cl.ts < 700);
  cursor(g, cur.x * W, cur.y * H);
  g.setTransform(1, 0, 0, 1, 0, 0);
}
