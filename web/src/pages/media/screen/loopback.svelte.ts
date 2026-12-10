// PC sound for Screen: plays the PC's output (WASAPI loopback) alongside the picture.
//
// Proposed agent endpoint (mocked in pages/media/mock/loopback.ts; reported as a backend gap):
//   WS /stream/audio?rate=24000&channels=2 → info JSON, then s16le interleaved PCM chunks.
// Same framing as /stream/mic (talkback), so it reuses StreamClient + the talkback level meter;
// the player here accepts any rate / channel count from the info message (PcmPlayer is 16 kHz mono).

import { StreamClient } from '../stream.svelte.js';
import { levelOf } from '../pcm';

type Ctor = typeof AudioContext;
const AC = (): Ctor | undefined => (window.AudioContext ?? (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext) as Ctor | undefined;

interface AudioMsg {
  type?: string;
  format?: string;
  sample_rate?: number;
  channels?: number;
  chunk_ms?: number;
  device?: string;
  silent?: boolean;
  error?: string;
}

export class PcAudio {
  /** user wants sound (the toggle) */
  on = $state(false);
  /** 0..1 VU level of what the PC is playing */
  level = $state(0);
  device = $state<string | null>(null);
  /** the PC's output is idle (nothing playing) */
  silent = $state(false);
  /** the agent has no loopback stream (older agent) */
  unsupported = $state(false);

  #ctx: AudioContext | null = null;
  #gain: GainNode | null = null;
  #next = 0;
  #rate = 24000;
  #ch = 2;
  #muted = false;
  #client = new StreamClient<AudioMsg>({
    path: '/stream/audio',
    kind: 'raw',
    retries: 3,
    onjson: (m) => this.#json(m),
    onbinary: (b) => this.#push(b),
  });

  get status() {
    return this.#client.status;
  }
  get error() {
    return this.#client.error;
  }
  /** connected and receiving */
  get live() {
    return this.on && this.#client.status === 'live';
  }

  /** Start from a user gesture (iOS creates AudioContexts suspended otherwise). */
  start() {
    const C = AC();
    if (!C) {
      this.unsupported = true;
      return false;
    }
    if (!this.#ctx) {
      this.#ctx = new C({ latencyHint: 'interactive' });
      this.#gain = this.#ctx.createGain();
      this.#gain.connect(this.#ctx.destination);
    }
    if (this.#ctx.state === 'suspended') void this.#ctx.resume();
    this.on = true;
    this.unsupported = false;
    this.#next = 0;
    this.#client.open({ rate: 24000, channels: 2 });
    return true;
  }

  stop() {
    this.on = false;
    this.level = 0;
    this.silent = false;
    this.#client.close();
    void this.#ctx?.suspend().catch(() => {});
  }

  /** pause playback without dropping the socket (page hidden / stream paused) */
  set muted(v: boolean) {
    this.#muted = v;
    if (this.#gain && this.#ctx) this.#gain.gain.setTargetAtTime(v ? 0 : 1, this.#ctx.currentTime, 0.04);
  }

  dispose() {
    this.stop();
    void this.#ctx?.close().catch(() => {});
    this.#ctx = null;
    this.#gain = null;
  }

  #json(m: AudioMsg) {
    if (m.type === 'info') {
      if (m.sample_rate) this.#rate = m.sample_rate;
      if (m.channels) this.#ch = Math.max(1, Math.min(2, m.channels));
      this.device = m.device ?? null;
    } else if (m.type === 'silent') {
      this.silent = !!m.silent;
      if (m.silent) this.level = 0;
    } else if (m.type === 'error' && /unsupported|not found|unknown/i.test(m.error ?? '')) {
      this.unsupported = true;
    }
  }

  #push(buf: ArrayBuffer) {
    const ctx = this.#ctx;
    const ch = this.#ch;
    const i16 = new Int16Array(buf, 0, buf.byteLength >> 1);
    const frames = Math.floor(i16.length / ch);
    if (!frames || !ctx || !this.#gain) return;
    const ab = ctx.createBuffer(ch, frames, this.#rate);
    const mix = new Float32Array(frames);
    for (let c = 0; c < ch; c++) {
      const d = ab.getChannelData(c);
      for (let i = 0; i < frames; i++) {
        const v = i16[i * ch + c] / 32768;
        d[i] = v;
        mix[i] += v / ch;
      }
    }
    // a touch of smoothing so the meter doesn't flicker at 25 Hz
    const l = this.#muted ? 0 : levelOf(mix);
    this.level = this.level * 0.5 + l * 0.5;
    if (ctx.state !== 'running') return;
    const src = ctx.createBufferSource();
    src.buffer = ab;
    src.connect(this.#gain);
    const now = ctx.currentTime;
    // jitter buffer: rebuild the cushion on underrun, drop back to it on runaway latency
    if (this.#next < now + 0.01 || this.#next > now + 0.6) this.#next = now + 0.12;
    src.start(this.#next);
    this.#next += ab.duration;
  }
}
