// Mock for the proposed PC-sound stream (WASAPI loopback of the default output), used by Screen's
// "Sound" toggle. Not in ao-desktop yet: see the backend gap in docs (WS /stream/audio).
//
//   WS /stream/audio?rate=24000&channels=2
//   ← {"type":"info","format":"s16le","sample_rate":24000,"channels":2,"chunk_ms":40,
//      "device":"Speakers (Realtek(R) Audio)","device_rate":48000,"source":"loopback"}
//   ← binary: s16le interleaved PCM, chunk_ms per message
//   ← {"type":"silent","silent":true|false}   (render endpoint idle / active — lets the UI say "Nothing playing")
//   → {"type":"ping"} / ← {"type":"pong"}
//
// The fake PC plays a soft synth arpeggio while Spotify (the mock track) is playing and goes silent
// when it's paused, so the level meter and "Nothing playing" state are demoable.

import type { SocketLike } from '$lib/core/transport';
import type { MockSocketFactory } from '$lib/mock/ext';
import { desk } from './desktop';

const CHORDS = [
  [220, 277.18, 329.63, 440], // A
  [196, 246.94, 293.66, 392], // G
  [174.61, 220, 261.63, 349.23], // F
  [196, 246.94, 293.66, 392], // G
];

class LoopbackSocket implements SocketLike {
  readyState = 0;
  binaryType = 'blob';
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  rate: number;
  ch: number;
  t = 0;
  env = 0;
  silent: boolean | null = null;
  timer: ReturnType<typeof setInterval> | undefined;

  constructor(url: string) {
    const q = new URL(url).searchParams;
    this.rate = [16000, 24000, 48000].includes(Number(q.get('rate'))) ? Number(q.get('rate')) : 24000;
    this.ch = q.get('channels') === '1' ? 1 : 2;
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      this.json({ type: 'info', format: 's16le', sample_rate: this.rate, channels: this.ch, chunk_ms: 40, device: 'Speakers (Realtek(R) Audio)', device_rate: 48000, source: 'loopback' });
      this.timer = setInterval(() => this.chunk(), 40);
    }, 180);
  }
  emit(data: string | ArrayBuffer) {
    if (this.readyState === 1) this.onmessage?.(new MessageEvent('message', { data }));
  }
  json(o: unknown) {
    this.emit(JSON.stringify(o));
  }
  send(raw: string) {
    try {
      if ((JSON.parse(raw) as { type?: string }).type === 'ping') this.json({ type: 'pong' });
    } catch {
      /* ignore */
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearInterval(this.timer);
    setTimeout(() => this.onclose?.(new CloseEvent('close', { code: 1000 })), 0);
  }
  chunk() {
    const playing = desk.track().playing;
    if (this.silent !== !playing) {
      this.silent = !playing;
      this.json({ type: 'silent', silent: this.silent });
    }
    const n = Math.round((this.rate * 40) / 1000);
    const out = new Int16Array(n * this.ch);
    const dt = 1 / this.rate;
    for (let i = 0; i < n; i++) {
      this.t += dt;
      this.env += ((playing ? 1 : 0) - this.env) * 0.0006;
      const bar = Math.floor(this.t / 2) % CHORDS.length;
      const chord = CHORDS[bar];
      const step = Math.floor(this.t * 4) % 4; // 16th-ish arpeggio
      const ph = (this.t * 4) % 1;
      const pluck = Math.exp(-ph * 5);
      const f = chord[step];
      // arpeggio voice + soft pad + kick on each beat
      const arp = (Math.sin(2 * Math.PI * f * 2 * this.t) * 0.6 + Math.sin(2 * Math.PI * f * 4 * this.t) * 0.15) * pluck;
      let pad = 0;
      for (const p of chord) pad += Math.sin(2 * Math.PI * p * this.t);
      const beat = this.t % 0.5;
      const kick = Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-beat * 30)) * beat) * Math.exp(-beat * 9);
      const mono = (arp * 0.14 + pad * 0.025 + kick * 0.22) * this.env;
      if (this.ch === 1) out[i] = Math.round(Math.max(-1, Math.min(1, mono)) * 32767);
      else {
        const pan = Math.sin(this.t * 0.7) * 0.3;
        out[i * 2] = Math.round(Math.max(-1, Math.min(1, mono * (1 - pan))) * 32767);
        out[i * 2 + 1] = Math.round(Math.max(-1, Math.min(1, mono * (1 + pan))) * 32767);
      }
    }
    this.emit(out.buffer);
  }
}

export const screenSockets: MockSocketFactory[] = [[/\/stream\/audio/, (u) => new LoopbackSocket(u)]];
