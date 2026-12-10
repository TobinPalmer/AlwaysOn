// Screen clip recorder: draws each streamed JPEG frame onto a canvas and records the canvas with
// MediaRecorder (MP4 on Safari, WebM elsewhere). Entirely on the phone — no agent support needed;
// the clip has the stream's resolution and frame rate.
//
//   const rec = new ClipRecorder();
//   rec.start(1280, 720);  rec.frame(objectUrl) for every new frame;  const r = await rec.stop();

export interface ClipResult {
  blob: Blob;
  poster: Blob | null;
  duration: number;
  width: number;
  height: number;
}

export const MAX_CLIP_S = 60;

export function canRecord(): boolean {
  return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
}

function pickMime(): string | undefined {
  const opts = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return opts.find((m) => MediaRecorder.isTypeSupported?.(m));
}

export class ClipRecorder {
  recording = $state(false);
  /** seconds since start */
  elapsed = $state(0);

  #canvas: HTMLCanvasElement | null = null;
  #ctx: CanvasRenderingContext2D | null = null;
  #rec: MediaRecorder | null = null;
  #chunks: Blob[] = [];
  #t0 = 0;
  #tick: ReturnType<typeof setInterval> | undefined;
  #img: HTMLImageElement | null = null;
  #poster: Promise<Blob | null> | null = null;
  #done: ((r: ClipResult | null) => void) | null = null;
  /** called when the clip hits MAX_CLIP_S on its own */
  onlimit: (() => void) | null = null;

  start(width: number, height: number, firstFrame?: string | null) {
    if (this.recording || !canRecord()) return false;
    const c = document.createElement('canvas');
    c.width = Math.round(width / 2) * 2;
    c.height = Math.round(height / 2) * 2;
    const ctx = c.getContext('2d');
    if (!ctx) return false;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    this.#canvas = c;
    this.#ctx = ctx;
    const mime = pickMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(c.captureStream(15), { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 2_500_000 });
    } catch {
      return false;
    }
    this.#chunks = [];
    rec.ondataavailable = (e) => e.data.size && this.#chunks.push(e.data);
    rec.onstop = () => void this.#finish(rec.mimeType || mime || 'video/webm');
    rec.start(1000);
    this.#rec = rec;
    this.#t0 = performance.now();
    this.elapsed = 0;
    this.recording = true;
    this.#poster = null;
    this.#tick = setInterval(() => {
      this.elapsed = (performance.now() - this.#t0) / 1000;
      if (this.elapsed >= MAX_CLIP_S) this.onlimit?.();
    }, 250);
    if (firstFrame) this.frame(firstFrame);
    return true;
  }

  /** draw the latest frame (object URL of a JPEG) */
  frame(src: string | null) {
    if (!this.recording || !src || !this.#ctx || !this.#canvas) return;
    const img = (this.#img ??= new Image());
    img.onload = () => {
      if (!this.#ctx || !this.#canvas) return;
      this.#ctx.drawImage(img, 0, 0, this.#canvas.width, this.#canvas.height);
      this.#poster ??= new Promise((r) => this.#canvas!.toBlob((b) => r(b), 'image/jpeg', 0.7));
    };
    img.src = src;
  }

  stop(): Promise<ClipResult | null> {
    if (!this.recording || !this.#rec) return Promise.resolve(null);
    clearInterval(this.#tick);
    this.recording = false;
    return new Promise((resolve) => {
      this.#done = resolve;
      try {
        this.#rec!.stop();
      } catch {
        resolve(null);
      }
    });
  }

  async #finish(type: string) {
    const duration = (performance.now() - this.#t0) / 1000;
    const blob = new Blob(this.#chunks, { type: type.split(';')[0] });
    const poster = (await this.#poster) ?? null;
    const r = blob.size ? { blob, poster, duration, width: this.#canvas?.width ?? 0, height: this.#canvas?.height ?? 0 } : null;
    this.#chunks = [];
    this.#rec = null;
    this.#canvas = null;
    this.#ctx = null;
    this.#done?.(r);
    this.#done = null;
  }

  dispose() {
    if (this.recording) void this.stop();
  }
}
