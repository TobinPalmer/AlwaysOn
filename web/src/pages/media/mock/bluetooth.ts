// Mock Bluetooth / AirPods for the Bluetooth page (wired into lib/mock/ext/media.ts).
// A believable day: the AirPods went in your ears 1h 50m ago and drain live; the case sits on a
// charger; the mouse and keyboard tick down slowly; the Xbox controller was used last night.
// Endpoints beyond GET /bluetooth, /airpods, refresh and connect/disconnect are backend gaps.

import type { Body, MockRaw, MockRoute } from '$lib/mock/ext';
import { fail, publish, sleep, sse } from '$lib/mock/ext';
import type { Alerts, Anc, BtTopic, Device, Found, HistoryPoint, Pods } from '../airpods/types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.now();
const PODS = '7C:C1:80:3A:91:0E';

export const btDevices: Device[] = [
  { address: PODS, name: 'AirPods Pro', connected: true, battery: 65, kind: 'le', category: 'airpods', auto_connect: true, last_connected_ms: T0 },
  { address: 'D4:3B:04:8E:12:A7', name: 'MX Master 3S', connected: true, battery: 64, charging: false, kind: 'le', category: 'mouse', auto_connect: true, last_connected_ms: T0 },
  { address: 'DC:2C:26:11:4F:B0', name: 'Keychron K3 Pro', connected: true, battery: 41, charging: true, kind: 'classic', category: 'keyboard', auto_connect: true, last_connected_ms: T0 },
  // a Forza session this afternoon, ~4 h ago
  { address: '98:7A:14:C2:55:03', name: 'Xbox Wireless Controller', connected: false, battery: null, kind: 'le', category: 'gamepad', auto_connect: false, last_connected_ms: T0 - 3.9 * HOUR },
  { address: '38:18:4C:6A:E2:91', name: 'WH-1000XM4', connected: false, battery: null, kind: 'classic', category: 'headphones', auto_connect: false, last_connected_ms: T0 - 2 * 24 * HOUR - 5 * HOUR },
];

export const BT = {
  updated: T0 - 42_000,
  anc: 'anc' as Anc,
  alerts: { low_battery: { enabled: true, threshold: 20 } } as Alerts,
  /** buds came out of the case at… */
  inEarSince: T0 - 110 * MIN,
  /** case went on the charger at… */
  caseCharging: T0 - 40 * MIN,
  /** ear detection (flip from devtools to try Automatic Ear Detection: BT.inEar.left = false; then publish) */
  inEar: { left: true, right: true },
};

const podsDev = () => btDevices.find((d) => d.address === PODS);
export const podsOn = () => !!podsDev()?.connected;

// ------------------------------------------------------------------ live AirPods battery
const RATE = { left: 16, right: 22 }; // %/h while in ear (the right bud does the mic work on calls)
const budNow = (side: 'left' | 'right', t = Date.now()) => Math.max(3, Math.round(100 - (RATE[side] * (t - BT.inEarSince)) / HOUR));
const caseNow = (t = Date.now()) => Math.min(100, Math.round(46 + (11 * Math.max(0, t - BT.caseCharging)) / HOUR));

export function pods(): Pods {
  const d = podsDev();
  if (!d) return { connected: false, error: 'AirPods aren’t paired with this PC' };
  if (!d.connected) return { connected: false, name: d.name };
  const left = budNow('left');
  const right = budNow('right');
  d.battery = Math.min(left, right);
  return {
    connected: true,
    name: d.name,
    left: { percent: left, charging: false },
    right: { percent: right, charging: false },
    case: { percent: caseNow(), charging: caseNow() < 100 },
    min_percent: Math.min(left, right),
    anc: BT.anc,
    in_ear: { ...BT.inEar },
    in_use: BT.inEar.left || BT.inEar.right,
  };
}

export const bluetooth = (): BtTopic => {
  pods(); // keeps the AirPods row's battery in step with the buds
  const now = Date.now();
  for (const d of btDevices) if (d.connected) d.last_connected_ms = now; // connected = "seen now"
  return { devices: btDevices, airpods: podsDev() ? pods() : null, updated_ms: BT.updated };
};

function touch(isPods = false) {
  BT.updated = Date.now();
  publish('bluetooth');
  if (isPods) {
    publish('airpods');
    publish('audio');
  }
}

// ------------------------------------------------------------------ connect / disconnect
export async function btConnect(b: Body, on: boolean) {
  const d = btDevices.find((x) => x.address === b.address);
  if (!d) return fail(404, 'Device not found');
  await sleep(on ? 1600 : 700);
  if (on && d.name.startsWith('WH-1000')) fail(504, "WH-1000XM4 didn't respond. Make sure it's on and nearby.", 'timeout');
  d.connected = on;
  d.last_connected_ms = Date.now();
  if (on && d.address === PODS) BT.inEarSince = Date.now() - 4 * MIN;
  d.battery = on ? (d.address === PODS ? budNow('right') : d.category === 'gamepad' ? 88 : 70) : null;
  if (d.address !== PODS) d.charging = on ? false : null;
  touch(d.address === PODS);
  return { ok: true, device: d };
}

// ------------------------------------------------------------------ battery history (24 h)
// Deterministic jitter so the chart doesn't look synthetic.
const jit = (i: number, k: number) => Math.sin(i * 12.9898 + k * 78.233) * 0.6;
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/** Piecewise-linear [hoursAgo, value] keyframes → value at `h` hours ago (null = no data). */
function track(keys: [number, number | null][], h: number): number | null {
  for (let i = 0; i < keys.length - 1; i++) {
    const [h0, v0] = keys[i];
    const [h1, v1] = keys[i + 1];
    if (h <= h0 && h >= h1) {
      if (v0 == null || v1 == null) return null;
      return lerp(v0, v1, (h0 - h) / (h0 - h1 || 1));
    }
  }
  return null;
}

function podsHistory(): HistoryPoint[] {
  const now = Date.now();
  const inEar = (now - BT.inEarSince) / HOUR;
  const charge = (now - BT.caseCharging) / HOUR;
  const L = budNow('left', now);
  const R = budNow('right', now);
  const C = caseNow(now);
  // morning: both buds (right drains faster); midday: a left-bud-only call while the right sat in the case
  const left: [number, number | null][] = [[24, 100], [15.5, 100], [13, 66], [12, 97], [11.6, 97], [9.5, 58], [8.4, 100], [inEar, 100], [0, L]];
  const right: [number, number | null][] = [[24, 100], [15.5, 100], [13, 50], [11.9, 100], [inEar, 100], [0, R]];
  const kase: [number, number | null][] = [[24, 91], [15.5, 89], [13, 88], [11.9, 68], [9.5, 67], [8.3, 58], [charge, 46], [0, C]];
  const pts: HistoryPoint[] = [];
  for (let i = 0; i <= 96; i++) {
    const h = 24 - i / 4;
    const v = (k: [number, number | null][], n: number) => {
      const x = track(k, h);
      return x == null ? null : Math.max(0, Math.min(100, Math.round(x + (x < 100 && h > 0.01 ? jit(i, n) : 0))));
    };
    pts.push({ ts: now - h * HOUR, left: v(left, 1), right: v(right, 2), case: v(kase, 3) });
  }
  return pts;
}

function deviceHistory(d: Device): HistoryPoint[] {
  const now = Date.now();
  const cur = d.battery;
  const keys: Record<string, [number, number | null][]> = {
    mouse: [[24, 71], [0, cur ?? 64]],
    keyboard: [[24, 52], [1.3, 35], [0, cur ?? 41]], // on its USB-C cable for the last hour
    gamepad: [[24, null], [6.2, null], [6.2, 100], [3.9, 81], [3.9, null], [0, null]],
    headphones: [[24, null], [0, null]],
  };
  const k = keys[d.category ?? 'other'] ?? [[24, cur], [0, cur]];
  const pts: HistoryPoint[] = [];
  for (let i = 0; i <= 96; i++) {
    const h = 24 - i / 4;
    const x = track(k, h);
    pts.push({ ts: now - h * HOUR, percent: x == null ? null : Math.round(x + jit(i, 5) * 0.4) });
  }
  return pts;
}

// ------------------------------------------------------------------ discovery + pairing
const NEARBY: (Found & { at: number })[] = [
  { at: 700, address: 'F4:7B:09:3C:A1:52', name: 'MX Anywhere 3', kind: 'le', rssi: -48, category: 'mouse' },
  { at: 1500, address: '64:A2:F9:0D:7E:11', name: 'Galaxy Buds2 Pro', kind: 'le', rssi: -61, category: 'headphones' },
  { at: 2600, address: 'B8:F6:53:22:9C:E4', name: 'JBL Flip 6', kind: 'classic', rssi: -67, category: 'speaker' },
  { at: 3900, address: '20:15:82:7A:4B:C9', name: 'Magic Keyboard', kind: 'le', rssi: -73, category: 'keyboard' },
  { at: 5600, address: 'A0:C5:89:E1:30:6F', name: "Mia's Pixel 8", kind: 'le', rssi: -84, category: 'phone' },
];

async function pair(b: Body) {
  const f = NEARBY.find((x) => x.address === b.address);
  if (!f) return fail(404, "That device isn't nearby any more. Scan again.");
  if (btDevices.some((d) => d.address === f.address)) return fail(409, `${f.name} is already paired`);
  await sleep(2200);
  if (f.category === 'phone') fail(409, `${f.name} declined the pairing request`);
  const d: Device = { address: f.address, name: f.name, connected: true, battery: f.category === 'speaker' ? 90 : f.category === 'mouse' ? 82 : 76, charging: false, kind: f.kind, category: f.category, auto_connect: true, last_connected_ms: Date.now() };
  const at = btDevices.findIndex((x) => !x.connected);
  btDevices.splice(at < 0 ? btDevices.length : at, 0, d);
  touch();
  return { ok: true, device: d };
}

async function forget(b: Body) {
  const i = btDevices.findIndex((x) => x.address === b.address);
  if (i < 0) return fail(404, 'Device not found');
  await sleep(900);
  const [d] = btDevices.splice(i, 1);
  touch(d.address === PODS);
  return { ok: true };
}

async function setDevice(address: string, b: Body) {
  const d = btDevices.find((x) => x.address === address);
  if (!d) return fail(404, 'Device not found');
  await sleep(350);
  if (typeof b.auto_connect === 'boolean') d.auto_connect = b.auto_connect;
  touch();
  return { ok: true, device: d };
}

async function setAnc(b: Body) {
  const mode = String(b.mode);
  if (!['off', 'anc', 'transparency', 'adaptive'].includes(mode)) return fail(400, 'Unknown noise-control mode');
  if (!podsOn()) return fail(409, 'AirPods aren’t connected');
  await sleep(380);
  BT.anc = mode as Anc;
  publish('airpods');
  publish('bluetooth');
  return { ok: true, anc: BT.anc };
}

async function setAlerts(b: Body) {
  const lb = (b.low_battery ?? {}) as Partial<Alerts['low_battery']>;
  await sleep(250);
  if (typeof lb.enabled === 'boolean') BT.alerts.low_battery.enabled = lb.enabled;
  if (typeof lb.threshold === 'number') BT.alerts.low_battery.threshold = Math.max(5, Math.min(50, Math.round(lb.threshold)));
  return BT.alerts;
}

// ------------------------------------------------------------------ Find My-style play sound
// POST /bluetooth/devices/{address}/play-sound {side: 'left'|'right'|'both'} → {ok, side, until_ms}
// POST /bluetooth/devices/{address}/stop-sound → {ok}   (backend gap: AAP/Find My chime over the link)
const sounding = new Map<string, { side: string; until: number }>();
async function playSound(address: string, b: Body) {
  const d = btDevices.find((x) => x.address === address);
  if (!d) return fail(404, 'Device not found');
  if (!d.connected) return fail(409, `${d.name} isn’t connected`);
  const side = String(b.side ?? 'both');
  if (!['left', 'right', 'both'].includes(side)) return fail(400, 'side must be left, right or both');
  await sleep(450);
  const until = Date.now() + 2 * MIN;
  sounding.set(address, { side, until });
  return { ok: true, side, until_ms: until };
}
async function stopSound(address: string) {
  await sleep(200);
  sounding.delete(address);
  return { ok: true };
}

export const btRoutes: MockRoute[] = [
  ['GET', /^\/airpods$/, () => pods()],
  ['POST', /^\/airpods\/anc$/, (b) => setAnc(b)],
  ['GET', /^\/bluetooth$/, () => bluetooth()],
  ['POST', /^\/bluetooth\/refresh$/, async () => (await sleep(1100), touch(), bluetooth())],
  ['POST', /^\/bluetooth\/connect$/, (b) => btConnect(b, true)],
  ['POST', /^\/bluetooth\/disconnect$/, (b) => btConnect(b, false)],
  [
    'GET',
    /^\/bluetooth\/battery\/history$/,
    async (_b, _m, q) => {
      await sleep(320);
      const a = q.get('address') ?? PODS;
      const d = btDevices.find((x) => x.address === a);
      if (!d) return fail(404, 'Device not found');
      return { address: a, points: a === PODS ? podsHistory() : deviceHistory(d) };
    },
  ],
  ['GET', /^\/bluetooth\/alerts$/, () => BT.alerts],
  ['PUT', /^\/bluetooth\/alerts$/, (b) => setAlerts(b)],
  ['PUT', /^\/bluetooth\/devices\/([^/]+)$/, (b, m) => setDevice(decodeURIComponent(m[1]), b)],
  ['POST', /^\/bluetooth\/devices\/([^/]+)\/play-sound$/, (b, m) => playSound(decodeURIComponent(m[1]), b)],
  ['POST', /^\/bluetooth\/devices\/([^/]+)\/stop-sound$/, (_b, m) => stopSound(decodeURIComponent(m[1]))],
  ['POST', /^\/bluetooth\/pair$/, (b) => pair(b)],
  ['POST', /^\/bluetooth\/forget$/, (b) => forget(b)],
];

export const btRaw: MockRaw[] = [
  [
    'POST',
    /^\/bluetooth\/scan$/,
    (_b, init) =>
      sse(async function* (sig) {
        const start = Date.now();
        let n = 0;
        for (const f of NEARBY) {
          if (btDevices.some((d) => d.address === f.address)) continue;
          await sleep(Math.max(0, f.at - (Date.now() - start)), sig);
          const { at: _at, ...dev } = f;
          n++;
          yield ['device', { ...dev, rssi: dev.rssi + Math.round(jit(n, Date.now() % 7) * 4) }];
        }
        await sleep(Math.max(0, 8000 - (Date.now() - start)), sig);
        yield ['done', { count: n }];
      }, init.signal),
  ],
];

// ------------------------------------------------------------------ /ai/ask
const clockAt = (h: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(Date.now() + h * HOUR);

type BattData = { bud?: string; hours?: number; left?: number | null; right?: number | null; case?: number | null; case_charging?: boolean; advice?: boolean };

export const btAsk = {
  'bluetooth.battery': (b: Body) => {
    const d = (b.data ?? {}) as BattData;
    // BatteryHistory's footnote: the forecast is already the headline, so only add advice
    if (d.advice) {
      if (d.case != null && d.case >= 40) return `At ${d.case}%, the case has plenty for a **15-minute top-up** — that's about 1½ more hours of listening.`;
      if (d.case != null) return `The case is down to ${d.case}% — put it on a charger tonight so it can refill the buds tomorrow.`;
      return 'A **15-minute rest in the case** buys about 1½ hours of listening.';
    }
    // the Battery card's explain sheet: a fuller read of the day
    if (d.left == null || d.right == null) return 'Not enough recent listening to read your AirPods battery yet.';
    const lo = Math.min(d.left, d.right);
    const side = d.right < d.left ? 'right' : 'left';
    const end = d.hours ? ` — it runs out around **${clockAt(d.hours)}**` : '';
    const kase = d.case != null ? ` The case is at ${d.case}%${d.case_charging ? ' and charging' : ''}, enough for about ${Math.max(1, Math.floor(d.case / 35))} full recharge${d.case >= 70 ? 's' : ''}.` : '';
    return `Your **${side} bud** is lower (${lo}%) because it handles the microphone on calls${end}.${kase} Swap one bud into the case at a time if you want to keep listening.`;
  },
};
