// In-app QR scanning for pairing: camera → BarcodeDetector (Chrome/Android, Safari when enabled),
// falling back to jsQR (lazily imported, so it only loads when the scanner opens on browsers without
// a native detector — notably iOS Safari).
//
//   const stop = await startScan(video, { onCode: (code, url) => …, onOther: (text) => … });
//   stop();
//
// Errors are ScanError with a `kind` the UI turns into guidance (HTTPS needed, permission off…).

import { encodeQr } from './qr';

export type ScanErrorKind = 'insecure' | 'unsupported' | 'denied' | 'nocamera' | 'failed';

export class ScanError extends Error {
  constructor(
    readonly kind: ScanErrorKind,
    message: string = kind,
  ) {
    super(message);
  }
}

export interface PairPayload {
  code: string;
  /** origin the QR points at (when it's a full link), e.g. http://192.168.1.20:7766 */
  origin?: string;
}

/** Accepts `…/#/pair?code=123456`, `?code=` in the query, or a bare 6-digit code. */
export function parsePairPayload(text: string): PairPayload | null {
  const t = text.trim();
  try {
    const u = new URL(t);
    const hashQuery = u.hash.includes('?') ? u.hash.slice(u.hash.indexOf('?') + 1) : '';
    const code = (new URLSearchParams(hashQuery).get('code') ?? u.searchParams.get('code') ?? '').replace(/\D/g, '');
    if (code.length === 6) return { code, origin: u.origin };
    return null;
  } catch {
    /* not a URL */
  }
  const m = /^(\d{3})[\s-]?(\d{3})$/.exec(t);
  return m ? { code: m[1] + m[2] } : null;
}

interface Detector {
  detect(src: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
interface DetectorCtor {
  new (o: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<string[]>;
}

type JsQR = (data: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: 'dontInvert' | 'attemptBoth' }) => { data: string } | null;

async function nativeDetector(): Promise<Detector | null> {
  const BD = (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (!BD) return null;
  try {
    const formats = await BD.getSupportedFormats();
    return formats.includes('qr_code') ? new BD({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

export interface ScanOptions {
  onCode: (p: PairPayload, raw: string) => void;
  /** a QR that isn't an AlwaysOn pairing code */
  onOther?: (raw: string) => void;
  /** demo stream for the mock transport when there's no camera */
  demo?: boolean;
  /** which engine ended up running (for the footnote) */
  onEngine?: (e: 'native' | 'jsqr') => void;
}

export async function startScan(video: HTMLVideoElement, o: ScanOptions): Promise<() => void> {
  let stream: MediaStream;
  let stopDemo: (() => void) | null = null;
  try {
    stream = await camera();
  } catch (e) {
    if (!o.demo || !(e instanceof ScanError) || e.kind === 'insecure') throw e;
    const d = demoStream();
    stream = d.stream;
    stopDemo = d.stop;
  }

  let stopped = false;
  const stop = () => {
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    stopDemo?.();
    video.srcObject = null;
  };

  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.srcObject = stream;
  try {
    await video.play();
  } catch {
    /* autoplay quirk: frames still arrive */
  }

  const native = await nativeDetector();
  let jsqr: JsQR | null = null;
  if (!native) {
    try {
      jsqr = ((await import('jsqr')) as unknown as { default: JsQR }).default;
    } catch {
      stop();
      throw new ScanError('unsupported', 'No QR decoder available');
    }
  }
  o.onEngine?.(native ? 'native' : 'jsqr');

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let lastOther = '';
  let busy = false;

  const tick = async () => {
    if (stopped) return;
    if (!busy && video.readyState >= 2 && video.videoWidth) {
      busy = true;
      try {
        let text: string | null = null;
        if (native) {
          const r = await native.detect(video);
          text = r[0]?.rawValue ?? null;
        } else if (jsqr && ctx) {
          // decode a centred, downscaled square — faster and matches the on-screen viewfinder
          const s = Math.min(video.videoWidth, video.videoHeight);
          const side = Math.min(560, s);
          canvas.width = canvas.height = side;
          ctx.drawImage(video, (video.videoWidth - s) / 2, (video.videoHeight - s) / 2, s, s, 0, 0, side, side);
          const img = ctx.getImageData(0, 0, side, side);
          text = jsqr(img.data, side, side, { inversionAttempts: 'attemptBoth' })?.data ?? null;
        }
        if (text && !stopped) {
          const p = parsePairPayload(text);
          if (p) {
            stop();
            o.onCode(p, text);
            return;
          }
          if (text !== lastOther) {
            lastOther = text;
            o.onOther?.(text);
          }
        }
      } catch {
        /* transient decode failure */
      } finally {
        busy = false;
      }
    }
    setTimeout(tick, 140);
  };
  tick();
  return stop;
}

async function camera(): Promise<MediaStream> {
  if (typeof isSecureContext !== 'undefined' && !isSecureContext) throw new ScanError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new ScanError('unsupported');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new ScanError('denied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError') throw new ScanError('nocamera');
    throw new ScanError('failed', (e as Error)?.message);
  }
}

/**
 * Mock-only camera: a canvas "photo" of the PC's pairing window with a real QR, drifting slightly,
 * that comes into focus after ~2.5 s so the demo shows the scanning state before it succeeds.
 */
function demoStream(): { stream: MediaStream; stop: () => void } {
  const W = 720;
  const H = 960;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const qr = encodeQr(`${location.origin}/#/pair?code=482913`, 'M');
  const t0 = performance.now();
  let raf = 0;
  const draw = () => {
    const t = (performance.now() - t0) / 1000;
    const focus = Math.min(1, Math.max(0, (t - 1.8) / 0.8));
    g.fillStyle = '#1b1d22';
    g.fillRect(0, 0, W, H);
    // desk glow + monitor bezel
    const grad = g.createRadialGradient(W / 2, H * 0.45, 40, W / 2, H * 0.45, W);
    grad.addColorStop(0, '#2b3140');
    grad.addColorStop(1, '#121317');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    g.save();
    g.translate(W / 2 + Math.sin(t * 0.9) * 10, H * 0.46 + Math.cos(t * 0.7) * 8);
    g.rotate(Math.sin(t * 0.5) * 0.035 - 0.03);
    g.filter = focus < 1 ? `blur(${(1 - focus) * 9}px)` : 'none';
    // window card
    g.fillStyle = '#f3f3f3';
    roundRect(g, -250, -300, 500, 600, 26);
    g.fill();
    g.fillStyle = '#202124';
    g.font = '600 30px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText('Pair a phone', 0, -238);
    g.fillStyle = '#5f6368';
    g.font = '22px system-ui, sans-serif';
    g.fillText('Scan with your iPhone', 0, -200);
    const mod = 9;
    const side = qr.size * mod;
    g.fillStyle = '#fff';
    g.fillRect(-side / 2 - 18, -side / 2 - 18 + 30, side + 36, side + 36);
    g.fillStyle = '#000';
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.modules[y][x]) g.fillRect(-side / 2 + x * mod, -side / 2 + 30 + y * mod, mod, mod);
    g.fillStyle = '#202124';
    g.font = '600 40px ui-monospace, monospace';
    g.fillText('482 913', 0, 262);
    g.restore();
    raf = requestAnimationFrame(draw);
  };
  draw();
  const stream = (c as HTMLCanvasElement & { captureStream(fps?: number): MediaStream }).captureStream(30);
  return { stream, stop: () => cancelAnimationFrame(raf) };
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
