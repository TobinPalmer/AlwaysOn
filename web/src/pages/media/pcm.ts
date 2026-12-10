// PCM audio for talkback: s16le mono @ 16 kHz in both directions.
//
//   PcmPlayer  — WebSocket chunks → scheduled AudioBuffers with a small jitter buffer + level meter.
//   MicCapture — getUserMedia → 16 kHz s16le 40 ms chunks (AudioWorklet, ScriptProcessor fallback).

export const RATE = 16000;
export const CHUNK = 640; // 40 ms

type Ctor = typeof AudioContext;
const AC = (): Ctor => (window.AudioContext ?? (window as unknown as { webkitAudioContext: Ctor }).webkitAudioContext) as Ctor;

/** RMS of a float block → 0..1 on a -60..0 dBFS scale (what a VU meter shows). */
export function levelOf(f: Float32Array): number {
  let s = 0;
  for (let i = 0; i < f.length; i++) s += f[i] * f[i];
  const rms = Math.sqrt(s / Math.max(1, f.length));
  if (rms < 1e-5) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

export class PcmPlayer {
  ctx: AudioContext;
  #gain: GainNode;
  #next = 0;
  #lead = 0.14; // jitter buffer (s)
  onlevel?: (l: number) => void;

  constructor() {
    this.ctx = new (AC())();
    this.#gain = this.ctx.createGain();
    this.#gain.connect(this.ctx.destination);
  }

  /** Call from a user gesture (iOS starts AudioContexts suspended). */
  resume() {
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get suspended() {
    return this.ctx.state === 'suspended';
  }

  set volume(v: number) {
    this.#gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  push(buf: ArrayBuffer) {
    const i16 = new Int16Array(buf, 0, buf.byteLength >> 1);
    if (!i16.length) return;
    const f = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768;
    this.onlevel?.(levelOf(f));
    if (this.ctx.state !== 'running') return;
    const ab = this.ctx.createBuffer(1, f.length, RATE);
    ab.getChannelData(0).set(f);
    const src = this.ctx.createBufferSource();
    src.buffer = ab;
    src.connect(this.#gain);
    const now = this.ctx.currentTime;
    // underrun → rebuild the cushion; runaway latency (tab was throttled) → drop back to it
    if (this.#next < now + 0.01 || this.#next > now + 0.8) this.#next = now + this.#lead;
    src.start(this.#next);
    this.#next += ab.duration;
  }

  close() {
    void this.ctx.close().catch(() => {});
  }
}

const WORKLET = `class T extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('ao-tap',T);`;

export class MicCapture {
  #stream: MediaStream | null = null;
  #ctx: AudioContext | null = null;
  #acc: number[] = [];
  #frac = 0;
  #sum = 0;
  #n = 0;
  onchunk?: (pcm: ArrayBuffer) => void;
  onlevel?: (l: number) => void;

  static get supported() {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;
  }

  async start() {
    this.#stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = (this.#ctx = new (AC())());
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(this.#stream);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);
    const ratio = ctx.sampleRate / RATE;
    const feed = (f: Float32Array) => {
      this.onlevel?.(levelOf(f));
      this.#downsample(f, ratio);
    };
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(ctx, 'ao-tap');
      node.port.onmessage = (e) => feed(e.data as Float32Array);
      src.connect(node).connect(sink);
    } catch {
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (e) => feed(e.inputBuffer.getChannelData(0));
      src.connect(sp).connect(sink);
    }
  }

  /** box-filter decimation to 16 kHz, emitted as 640-sample s16le chunks */
  #downsample(f: Float32Array, ratio: number) {
    for (let i = 0; i < f.length; i++) {
      this.#sum += f[i];
      this.#n++;
      this.#frac += 1;
      if (this.#frac >= ratio) {
        this.#frac -= ratio;
        this.#acc.push(this.#sum / this.#n);
        this.#sum = 0;
        this.#n = 0;
        if (this.#acc.length >= CHUNK) {
          const out = new Int16Array(CHUNK);
          for (let j = 0; j < CHUNK; j++) out[j] = Math.max(-32768, Math.min(32767, Math.round(this.#acc[j] * 32767)));
          this.#acc = this.#acc.slice(CHUNK);
          this.onchunk?.(out.buffer);
        }
      }
    }
  }

  stop() {
    this.#stream?.getTracks().forEach((t) => t.stop());
    this.#stream = null;
    void this.#ctx?.close().catch(() => {});
    this.#ctx = null;
    this.#acc = [];
  }
}
