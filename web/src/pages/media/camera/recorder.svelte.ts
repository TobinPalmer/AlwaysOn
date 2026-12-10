// Record a short clip of the live view on this phone: frames from the MJPEG-style image stream are drawn
// to a canvas and captured with MediaRecorder (MP4 on Safari, WebM elsewhere). No server support needed;
// clips are saved with the snapshots. Backend gap for full-quality clips: GET /camera/clip/{id}.mp4.
//   const rec = new ClipRecorder();  rec.supported  await rec.start(() => stream.lastBlob, filter)
//   rec.recording  rec.elapsed  const clip = await rec.stop()   // { blob, poster, duration, ext }

export interface Clip {
  blob: Blob;
  poster: Blob | null;
  duration: number;
  ext: 'mp4' | 'webm';
}

const MIMES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
export const MAX_CLIP_S = 60;

export class ClipRecorder {
  recording = $state(false);
  elapsed = $state(0);
  readonly supported =
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    'captureStream' in HTMLCanvasElement.prototype &&
    MIMES.some((m) => MediaRecorder.isTypeSupported?.(m));

  #rec: MediaRecorder | null = null;
  #chunks: Blob[] = [];
  #timer: ReturnType<typeof setInterval> | undefined;
  #t0 = 0;
  #poster: Blob | null = null;
  #done: ((c: Clip | null) => void) | null = null;
  #mime = '';
  /** called when the clip hits MAX_CLIP_S and stops itself */
  onautostop: ((c: Clip | null) => void) | null = null;

  async start(frame: () => Blob | null, filter = '', fps = 12): Promise<boolean> {
    if (!this.supported || this.recording) return false;
    const first = frame();
    if (!first) return false;
    const bmp = await createImageBitmap(first);
    const w = Math.min(1280, bmp.width);
    const h = Math.round((bmp.height / bmp.width) * w);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    let last: Blob | null = null;
    const draw = async () => {
      const b = frame();
      if (!b || b === last) return;
      last = b;
      try {
        const img = await createImageBitmap(b);
        ctx.filter = filter || 'none';
        ctx.drawImage(img, 0, 0, w, h);
        img.close();
      } catch {
        /* skip a bad frame */
      }
    };
    ctx.filter = filter || 'none';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    last = first;
    this.#poster = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82));

    this.#mime = MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    const cs = canvas.captureStream(fps);
    const rec = new MediaRecorder(cs, { mimeType: this.#mime, videoBitsPerSecond: 2_500_000 });
    this.#chunks = [];
    rec.ondataavailable = (e) => e.data.size && this.#chunks.push(e.data);
    rec.onstop = () => {
      cs.getTracks().forEach((t) => t.stop());
      const type = (rec.mimeType || this.#mime).split(';')[0] || 'video/webm';
      const blob = new Blob(this.#chunks, { type });
      const clip: Clip | null = blob.size
        ? { blob, poster: this.#poster, duration: Math.max(1, Math.round((performance.now() - this.#t0) / 1000)), ext: type.includes('mp4') ? 'mp4' : 'webm' }
        : null;
      const done = this.#done;
      this.#done = null;
      if (done) done(clip);
      else this.onautostop?.(clip);
    };
    rec.start(1000);
    this.#rec = rec;
    this.#t0 = performance.now();
    this.elapsed = 0;
    this.recording = true;
    this.#timer = setInterval(() => {
      void draw();
      this.elapsed = (performance.now() - this.#t0) / 1000;
      if (this.elapsed >= MAX_CLIP_S) this.#finish();
    }, 1000 / fps);
    return true;
  }

  #finish() {
    clearInterval(this.#timer);
    this.recording = false;
    if (this.#rec && this.#rec.state !== 'inactive') this.#rec.stop();
    this.#rec = null;
  }

  stop(): Promise<Clip | null> {
    if (!this.#rec) return Promise.resolve(null);
    return new Promise((res) => {
      this.#done = res;
      this.#finish();
    });
  }

  /** stop and throw the clip away */
  cancel() {
    this.#done = () => {};
    this.#finish();
  }
}
