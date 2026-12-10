// Demo-only fake webcam scenes for the mock /stream/camera socket and /camera/snapshot:
//   device 0 "Logitech BRIO"          — living room at night, lamp on, a ginger cat asleep on the sofa
//   device 1 "USB2.0 HD UVC WebCam"   — the desk: an empty office chair, shelves, monitor glow
// The static scene is cached; the cat breathes, the grain moves, so it reads as live video.
// `Scene` options re-stage the same rooms for past motion events (daylight, lamp off, the cat
// elsewhere, a person walking through, the robot vacuum) so event thumbnails look like real clips.

export type CatSpot = 'sofa' | 'sill' | 'floor' | 'none';
export interface Scene {
  /** daylight through the window instead of night + lamp */
  day?: boolean;
  /** floor lamp on (default: on at night) */
  lamp?: boolean;
  /** where the cat is (living room) */
  cat?: CatSpot;
  /** a person walking through, 0..1 across the frame (living room) or sitting at the desk (desk) */
  person?: number | null;
  /** the robot vacuum on the rug, 0..1 across */
  vacuum?: number | null;
  /** desk: monitor glow 0..1 (default 1) */
  glow?: number;
}

export const CAMERAS = [
  { index: 0, id: 'usb#vid_046d&pid_085e', name: 'Logitech BRIO' },
  { index: 1, id: 'usb#vid_0c45&pid_6366', name: 'USB2.0 HD UVC WebCam' },
];

const W = 960;
const H = 540;

const statics = new Map<string, HTMLCanvasElement>();
const noise: HTMLCanvasElement[] = [];

function canvas(w = W, h = H) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function rr(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function grain() {
  if (noise.length) return noise;
  for (let n = 0; n < 4; n++) {
    const c = canvas(480, 270);
    const g = c.getContext('2d')!;
    const id = g.createImageData(480, 270);
    for (let i = 0; i < id.data.length; i += 4) {
      const v = Math.random() * 255;
      id.data[i] = id.data[i + 1] = id.data[i + 2] = v;
      id.data[i + 3] = 255;
    }
    g.putImageData(id, 0, 0);
    noise.push(c);
  }
  return noise;
}

// ------------------------------------------------------------------------------------- living room

function room(g: CanvasRenderingContext2D, day = false, lamp = true) {
  // wall
  const wall = g.createLinearGradient(0, 0, 0, 420);
  wall.addColorStop(0, day ? '#8d7c6b' : lamp ? '#5b4c40' : '#3a3029');
  wall.addColorStop(1, day ? '#6f604f' : lamp ? '#3f342c' : '#272019');
  g.fillStyle = wall;
  g.fillRect(0, 0, W, 430);
  if (day) {
    // daylight spilling from the window
    const sun = g.createRadialGradient(175, 190, 20, 175, 220, 620);
    sun.addColorStop(0, 'rgba(235,240,250,.45)');
    sun.addColorStop(1, 'rgba(235,240,250,0)');
    g.fillStyle = sun;
    g.fillRect(0, 0, W, 430);
  }
  if (lamp) {
    // lamp light on the wall
    const glow = g.createRadialGradient(820, 150, 10, 820, 170, 520);
    glow.addColorStop(0, `rgba(255,200,130,${day ? 0.35 : 0.75})`);
    glow.addColorStop(0.35, `rgba(255,180,110,${day ? 0.12 : 0.28})`);
    glow.addColorStop(1, 'rgba(255,170,100,0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, W, 430);
  }
  // skirting
  g.fillStyle = '#2c241e';
  g.fillRect(0, 418, W, 12);
  // floor
  const fl = g.createLinearGradient(0, 430, 0, H);
  fl.addColorStop(0, day ? '#6a4d36' : '#3b2a1e');
  fl.addColorStop(1, day ? '#45311f' : '#22170f');
  g.fillStyle = fl;
  g.fillRect(0, 430, W, H - 430);
  g.strokeStyle = 'rgba(0,0,0,.25)';
  g.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    const y = 438 + i * i * 4 + i * 8;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
  }
  // window (night) + city bokeh
  const wx = 60;
  const wy = 64;
  const ww = 230;
  const wh = 250;
  const sky = g.createLinearGradient(0, wy, 0, wy + wh);
  sky.addColorStop(0, day ? '#9cc3e6' : '#0b1626');
  sky.addColorStop(1, day ? '#dfe9f1' : '#1f3048');
  g.fillStyle = sky;
  g.fillRect(wx, wy, ww, wh);
  g.save();
  g.beginPath();
  g.rect(wx, wy, ww, wh);
  g.clip();
  g.filter = 'blur(3px)';
  let seed = 11;
  const r = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  if (day) {
    // rooftops across the street
    g.fillStyle = 'rgba(120,130,140,.55)';
    for (let i = 0; i < 7; i++) {
      const bw = 30 + r() * 30;
      const bh = 40 + r() * 70;
      g.fillRect(wx + i * 36 - 10, wy + wh - bh, bw, bh);
    }
  } else
    for (let i = 0; i < 46; i++) {
      const bx = wx + r() * ww;
      const by = wy + wh * 0.45 + r() * wh * 0.55;
      g.fillStyle = r() > 0.6 ? `rgba(255,214,150,${0.35 + r() * 0.5})` : `rgba(200,220,255,${0.2 + r() * 0.4})`;
      g.beginPath();
      g.arc(bx, by, 2 + r() * 5, 0, Math.PI * 2);
      g.fill();
    }
  g.filter = 'none';
  g.restore();
  g.strokeStyle = '#8c7e70';
  g.lineWidth = 9;
  g.strokeRect(wx, wy, ww, wh);
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(wx + ww / 2, wy);
  g.lineTo(wx + ww / 2, wy + wh);
  g.moveTo(wx, wy + wh * 0.42);
  g.lineTo(wx + ww, wy + wh * 0.42);
  g.stroke();
  // curtains
  for (const cx of [wx - 34, wx + ww - 22]) {
    const cg = g.createLinearGradient(cx, 0, cx + 58, 0);
    for (let k = 0; k <= 6; k++) cg.addColorStop(k / 6, k % 2 ? '#3b4846' : '#4c5a57');
    g.fillStyle = cg;
    g.fillRect(cx, 40, 58, 380);
  }
  g.fillStyle = '#2a221c';
  g.fillRect(wx - 46, 36, ww + 92, 6);
  // framed print
  g.fillStyle = '#2a2018';
  g.fillRect(452, 96, 168, 118);
  g.fillStyle = '#e9e1d2';
  g.fillRect(462, 106, 148, 98);
  const pr = g.createLinearGradient(0, 112, 0, 196);
  pr.addColorStop(0, '#c8d6dc');
  pr.addColorStop(1, '#e8d8bf');
  g.fillStyle = pr;
  g.fillRect(474, 116, 124, 78);
  g.fillStyle = '#6f8790';
  g.beginPath();
  g.moveTo(474, 194);
  g.lineTo(512, 148);
  g.lineTo(538, 172);
  g.lineTo(566, 138);
  g.lineTo(598, 194);
  g.fill();
  // floor lamp
  g.fillStyle = '#1b1612';
  g.fillRect(817, 160, 5, 300);
  g.beginPath();
  g.ellipse(820, 462, 34, 7, 0, 0, Math.PI * 2);
  g.fill();
  const shade = g.createLinearGradient(780, 0, 862, 0);
  shade.addColorStop(0, lamp ? '#f2d2a0' : '#a8977e');
  shade.addColorStop(0.5, lamp ? '#fff1d6' : '#bcae98');
  shade.addColorStop(1, lamp ? '#e9c48d' : '#9a8a72');
  g.fillStyle = shade;
  g.beginPath();
  g.moveTo(790, 104);
  g.lineTo(850, 104);
  g.lineTo(866, 168);
  g.lineTo(774, 168);
  g.closePath();
  g.fill();
  // side table + mug
  g.fillStyle = '#2b211a';
  g.fillRect(744, 360, 70, 8);
  g.fillRect(750, 368, 5, 70);
  g.fillRect(803, 368, 5, 70);
  g.fillStyle = '#d9d2c5';
  rr(g, 766, 340, 16, 20, 3);
  g.fill();
  // rug
  g.fillStyle = '#76695a';
  g.beginPath();
  g.moveTo(250, 470);
  g.lineTo(720, 470);
  g.lineTo(820, 540);
  g.lineTo(150, 540);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,.08)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(262, 480);
  g.lineTo(708, 480);
  g.stroke();
  // sofa
  const so = g.createLinearGradient(290, 0, 740, 0);
  so.addColorStop(0, '#3a4652');
  so.addColorStop(1, '#55616b');
  g.fillStyle = so;
  rr(g, 300, 236, 430, 120, 26); // back
  g.fill();
  g.fillStyle = '#3e4a56';
  rr(g, 290, 330, 450, 80, 18); // seat
  g.fill();
  g.fillStyle = '#4d5965';
  rr(g, 300, 322, 205, 34, 12);
  g.fill();
  rr(g, 515, 322, 205, 34, 12);
  g.fill();
  g.fillStyle = '#34404b';
  rr(g, 264, 280, 52, 132, 20); // arms
  g.fill();
  g.fillStyle = '#5a6670';
  rr(g, 714, 280, 52, 132, 20);
  g.fill();
  g.fillStyle = '#1d1712';
  g.fillRect(304, 410, 10, 18);
  g.fillRect(716, 410, 10, 18);
  // cushions
  g.fillStyle = '#b08d57';
  rr(g, 600, 262, 92, 74, 18);
  g.fill();
  g.fillStyle = '#7d8a75';
  rr(g, 330, 266, 84, 66, 18);
  g.fill();
  // throw on the arm
  g.fillStyle = '#8a5a44';
  rr(g, 708, 300, 64, 70, 10);
  g.fill();
  // plant
  g.fillStyle = '#9a5b3c';
  g.beginPath();
  g.moveTo(108, 430);
  g.lineTo(168, 430);
  g.lineTo(160, 500);
  g.lineTo(116, 500);
  g.fill();
  const leaves: [number, number, number][] = [
    [-0.9, 70, 1],
    [-0.5, 86, 0],
    [-0.15, 96, 1],
    [0.25, 90, 0],
    [0.6, 80, 1],
    [0.95, 64, 0],
    [-0.3, 60, 1],
    [0.45, 58, 0],
  ];
  for (const [a, len, shade2] of leaves) {
    g.save();
    g.translate(138, 430);
    g.rotate(a);
    g.fillStyle = shade2 ? '#3f6b3a' : '#2f5530';
    g.beginPath();
    g.ellipse(0, -len / 2, 13, len / 2, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
}

const CAT_AT: Record<Exclude<CatSpot, 'none'>, [number, number, number]> = {
  sofa: [452, 318, 1],
  sill: [178, 296, 0.62],
  floor: [560, 500, 1.12],
};

function cat(g: CanvasRenderingContext2D, t: number, spot: Exclude<CatSpot, 'none'> = 'sofa') {
  const breath = 1 + 0.035 * Math.sin((t / 3200) * Math.PI * 2);
  const cx = 452;
  const cy = 318;
  const [ax, ay, k] = CAT_AT[spot];
  g.save();
  g.translate(ax - cx * k, ay - cy * k);
  g.scale(k, k);
  // shadow
  g.fillStyle = 'rgba(0,0,0,.25)';
  g.beginPath();
  g.ellipse(cx + 6, cy + 24, 70, 10, 0, 0, Math.PI * 2);
  g.fill();
  // body
  const body = g.createRadialGradient(cx + 20, cy - 14, 6, cx, cy, 80);
  body.addColorStop(0, '#e39a55');
  body.addColorStop(1, '#a95f2b');
  g.fillStyle = body;
  g.beginPath();
  g.ellipse(cx, cy, 66, 30 * breath, 0, Math.PI, 0);
  g.ellipse(cx, cy, 66, 18, 0, 0, Math.PI);
  g.fill();
  // stripes
  g.strokeStyle = 'rgba(130,64,22,.55)';
  g.lineWidth = 5;
  g.lineCap = 'round';
  for (let i = 0; i < 5; i++) {
    const sx = cx - 20 + i * 15;
    g.beginPath();
    g.moveTo(sx, cy - 27 * breath + Math.abs(i - 2) * 2);
    g.quadraticCurveTo(sx + 6, cy - 12, sx + 2, cy - 2);
    g.stroke();
  }
  // tail curling round the front
  g.strokeStyle = '#b86a32';
  g.lineWidth = 13;
  g.beginPath();
  g.moveTo(cx + 60, cy + 6);
  g.quadraticCurveTo(cx + 40, cy + 26, cx - 20, cy + 20);
  const tip = Math.sin(t / 900) > 0.92 ? 4 : 0;
  g.quadraticCurveTo(cx - 52, cy + 18, cx - 58, cy + 8 - tip);
  g.stroke();
  // head, tucked on the left
  const hx = cx - 58;
  const hy = cy - 4;
  g.fillStyle = '#d78a47';
  g.beginPath();
  g.ellipse(hx, hy, 24, 20, -0.2, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(hx - 20, hy - 8);
  g.lineTo(hx - 16, hy - 32);
  g.lineTo(hx - 4, hy - 16);
  g.moveTo(hx + 2, hy - 18);
  g.lineTo(hx + 14, hy - 30);
  g.lineTo(hx + 18, hy - 6);
  g.fill();
  g.fillStyle = 'rgba(240,170,150,.6)';
  g.beginPath();
  g.moveTo(hx - 15, hy - 12);
  g.lineTo(hx - 14, hy - 26);
  g.lineTo(hx - 8, hy - 16);
  g.fill();
  // closed eyes
  g.strokeStyle = '#4a2a14';
  g.lineWidth = 1.8;
  g.beginPath();
  g.arc(hx - 9, hy - 1, 4, 0.2, Math.PI - 0.2);
  g.moveTo(hx + 7, hy - 3);
  g.arc(hx + 3, hy - 3, 4, 0.2, Math.PI - 0.2);
  g.stroke();
  g.fillStyle = '#e8a8a0';
  g.beginPath();
  g.arc(hx - 3, hy + 6, 2.4, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

// ------------------------------------------------------------------------------------- desk

function desk(g: CanvasRenderingContext2D, glow = 1) {
  const wall = g.createLinearGradient(0, 0, 0, H);
  wall.addColorStop(0, '#2a3038');
  wall.addColorStop(1, '#1b1f25');
  g.fillStyle = wall;
  g.fillRect(0, 0, W, H);
  // monitor glow from below
  const mg = g.createRadialGradient(W / 2, H + 60, 20, W / 2, H, 620);
  mg.addColorStop(0, `rgba(120,170,230,${(0.45 * glow).toFixed(3)})`);
  mg.addColorStop(1, 'rgba(120,170,230,0)');
  g.fillStyle = mg;
  g.fillRect(0, 0, W, H);
  // LED strip
  g.fillStyle = 'rgba(80,200,220,.6)';
  g.fillRect(0, 22, W, 3);
  const led = g.createLinearGradient(0, 25, 0, 120);
  led.addColorStop(0, 'rgba(80,200,220,.25)');
  led.addColorStop(1, 'rgba(80,200,220,0)');
  g.fillStyle = led;
  g.fillRect(0, 25, W, 95);
  // shelves with books
  const books = ['#7a3b2e', '#c49a4a', '#3c5a74', '#d9d4c7', '#4f6b4a', '#8a6a9a', '#2f3e52', '#b85c38', '#e0c27a'];
  for (const [sx, sy, n] of [
    [80, 150, 9],
    [640, 120, 7],
    [660, 260, 6],
  ] as [number, number, number][]) {
    g.fillStyle = '#4a3b30';
    g.fillRect(sx, sy + 70, 230, 8);
    let bx = sx + 10;
    for (let i = 0; i < n; i++) {
      const bw = 14 + ((i * 7) % 10);
      const bh = 52 + ((i * 13) % 18);
      g.fillStyle = books[(i + sx) % books.length];
      g.fillRect(bx, sy + 70 - bh, bw, bh);
      bx += bw + 2;
    }
  }
  // poster
  g.fillStyle = '#111';
  g.fillRect(360, 70, 210, 150);
  const pg = g.createLinearGradient(368, 78, 562, 212);
  pg.addColorStop(0, '#173f5f');
  pg.addColorStop(1, '#20639b');
  g.fillStyle = pg;
  g.fillRect(368, 78, 194, 134);
  g.fillStyle = '#f6d55c';
  g.beginPath();
  g.arc(465, 150, 34, 0, Math.PI * 2);
  g.fill();
  // chair back (foreground)
  g.fillStyle = '#121418';
  rr(g, 330, 250, 300, 320, 70);
  g.fill();
  g.strokeStyle = 'rgba(160,190,230,.18)';
  g.lineWidth = 2;
  for (let i = 0; i < 9; i++) {
    g.beginPath();
    g.moveTo(350 + i * 32, 270);
    g.lineTo(350 + i * 32, 540);
    g.stroke();
  }
  g.fillStyle = 'rgba(160,190,230,.22)';
  rr(g, 340, 256, 280, 8, 4);
  g.fill();
}

// ------------------------------------------------------------------------------------- frame

function person(g: CanvasRenderingContext2D, x: number, t: number, warm: boolean) {
  // an adult walking across in front of the sofa, a little motion-blurred
  const px = 120 + x * 720;
  const feet = 512;
  const stride = Math.sin(t / 140) * 16;
  const draw = (ox: number, a: number) => {
    g.globalAlpha = a;
    const cx = px + ox;
    // legs
    g.fillStyle = '#262c38';
    rr(g, cx - 26 + stride * 0.4, feet - 140, 22, 140, 10);
    g.fill();
    rr(g, cx + 4 - stride * 0.4, feet - 140, 22, 140, 10);
    g.fill();
    g.fillStyle = '#15171b';
    rr(g, cx - 30 + stride * 0.6, feet - 12, 32, 14, 6);
    g.fill();
    rr(g, cx + 2 - stride * 0.6, feet - 12, 32, 14, 6);
    g.fill();
    // hoodie
    const hb = g.createLinearGradient(cx - 50, 0, cx + 50, 0);
    hb.addColorStop(0, '#2b2f36');
    hb.addColorStop(1, warm ? '#4a4540' : '#3a3f47');
    g.fillStyle = hb;
    rr(g, cx - 46, feet - 262, 92, 134, 26);
    g.fill();
    // arms swinging
    g.fillStyle = '#2f333a';
    rr(g, cx - 60 - stride * 0.3, feet - 250, 22, 112, 11);
    g.fill();
    rr(g, cx + 38 + stride * 0.3, feet - 250, 22, 112, 11);
    g.fill();
    // hood + head
    g.fillStyle = '#25282e';
    g.beginPath();
    g.ellipse(cx, feet - 270, 34, 22, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = warm ? '#c79a7c' : '#a8826a';
    g.beginPath();
    g.ellipse(cx + 3, feet - 292, 21, 25, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1b1714';
    g.beginPath();
    g.ellipse(cx + 1, feet - 306, 23, 14, 0, Math.PI, 0);
    g.fill();
  };
  g.save();
  g.filter = 'blur(1.6px)';
  draw(-22, 0.18);
  draw(-10, 0.35);
  g.filter = 'blur(0.9px)';
  draw(0, 1);
  g.restore();
  g.globalAlpha = 1;
}

function seated(g: CanvasRenderingContext2D) {
  // someone at the desk, facing the webcam
  g.save();
  g.filter = 'blur(1px)';
  const sh = g.createLinearGradient(0, 300, 0, H);
  sh.addColorStop(0, '#3d4a5c');
  sh.addColorStop(1, '#283240');
  g.fillStyle = sh;
  rr(g, 330, 330, 300, 260, 90);
  g.fill();
  g.fillStyle = '#9c7a63';
  rr(g, 455, 280, 50, 60, 18);
  g.fill();
  g.fillStyle = '#b48a70';
  g.beginPath();
  g.ellipse(480, 236, 50, 60, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#231c18';
  g.beginPath();
  g.ellipse(480, 206, 54, 38, 0, Math.PI, 0);
  g.fill();
  // monitor light on the face
  g.fillStyle = 'rgba(140,190,255,.16)';
  g.beginPath();
  g.ellipse(480, 246, 46, 50, 0, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function vacuum(g: CanvasRenderingContext2D, x: number) {
  const vx = 220 + x * 520;
  const vy = 498;
  g.save();
  g.fillStyle = 'rgba(0,0,0,.35)';
  g.beginPath();
  g.ellipse(vx + 4, vy + 12, 52, 12, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#1c1e21';
  g.beginPath();
  g.ellipse(vx, vy, 48, 15, 0, 0, Math.PI * 2);
  g.fill();
  g.fillRect(vx - 48, vy - 8, 96, 8);
  g.fillStyle = '#2c2f33';
  g.beginPath();
  g.ellipse(vx, vy - 8, 48, 15, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#3a3e43';
  g.beginPath();
  g.ellipse(vx, vy - 12, 16, 5, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#48d6e8';
  g.beginPath();
  g.arc(vx + 20, vy - 10, 2, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function staticLayer(dev: number, o: Scene): HTMLCanvasElement {
  const day = !!o.day;
  const lamp = o.lamp ?? !day;
  const glow = o.glow ?? 1;
  const key = dev === 1 ? `1:${glow.toFixed(2)}` : `0:${+day}:${+lamp}`;
  let c = statics.get(key);
  if (c) return c;
  const raw = canvas();
  const g0 = raw.getContext('2d')!;
  if (dev === 1) desk(g0, glow);
  else room(g0, day, lamp);
  c = canvas();
  const g = c.getContext('2d')!;
  g.filter = 'blur(0.7px) saturate(0.9)';
  g.drawImage(raw, 0, 0);
  statics.set(key, c);
  return c;
}

export function renderCamera(c: HTMLCanvasElement, dev: number, now = Date.now(), w = W, o: Scene = {}) {
  const k = Math.min(1, w / W);
  const cw = Math.round(W * k);
  const ch = Math.round(H * k);
  if (c.width !== cw || c.height !== ch) {
    c.width = cw;
    c.height = ch;
  }
  const g = c.getContext('2d')!;
  g.setTransform(k, 0, 0, k, 0, 0);
  g.drawImage(staticLayer(dev, o), 0, 0);
  if (dev !== 1) {
    const spot = o.cat ?? 'sofa';
    if (o.vacuum != null) vacuum(g, o.vacuum);
    if (spot !== 'none') {
      g.filter = 'blur(0.6px)';
      cat(g, now, spot);
      g.filter = 'none';
    }
    if (o.person != null) person(g, o.person, now, !o.day);
  } else if (o.person != null) seated(g);
  // sensor grain + vignette
  const n = grain()[Math.floor(now / 90) % 4];
  g.globalAlpha = o.day ? 0.05 : 0.07;
  g.globalCompositeOperation = 'overlay';
  g.drawImage(n, 0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.95);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, `rgba(0,0,0,${o.day ? 0.3 : 0.5})`);
  g.fillStyle = v;
  g.fillRect(0, 0, W, H);
  g.setTransform(1, 0, 0, 1, 0, 0);
}

export const toJpeg = (c: HTMLCanvasElement, q = 0.78) => new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', q));
