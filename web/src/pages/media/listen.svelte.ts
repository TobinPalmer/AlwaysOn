// Listen to the PC microphone: /stream/mic (s16le 16 kHz PCM) → WebAudio, with a live level.
//
//   const mic = new MicListener();
//   mic.start();   // call from a tap (iOS needs a gesture to start audio)
//   mic.level, mic.history, mic.device, mic.status   mic.stop()
//   mic.onevent = (m) => …   // other JSON frames on the stream (e.g. captions / sound events)
//   mic.since                 // ms epoch the stream went live (null when off)

import { StreamClient } from './stream.svelte.js';
import { PcmPlayer } from './pcm';
import type { AudioServerMsg } from '$lib/types/desktop';

export class MicListener {
  on = $state(false);
  /** 0..1, smoothed */
  level = $state(0);
  /** recent levels for a sparkline (≈ 6 s) */
  history = $state<number[]>([]);
  device = $state<string | null>(null);
  /** audio is arriving but the AudioContext is still suspended (needs a tap) */
  blocked = $state(false);
  /** when the stream first went live this session (ms epoch), null while off */
  since = $state<number | null>(null);
  /** every JSON frame other than `info` / `pong` (captions, sound events…) */
  onevent?: (m: { type?: string } & Record<string, unknown>) => void;

  #player: PcmPlayer | null = null;
  #volume = 1;
  #tick = 0;
  #peak = 0;
  readonly stream: StreamClient<AudioServerMsg>;

  constructor() {
    this.stream = new StreamClient<AudioServerMsg>({
      path: '/stream/mic',
      kind: 'raw',
      onjson: (m) => {
        if (m.type === 'info') this.device = m.device;
        else this.onevent?.(m as unknown as { type?: string } & Record<string, unknown>);
      },
      onopen: () => (this.since ??= Date.now()),
      onbinary: (b) => this.#player?.push(b),
    });
  }

  get status() {
    return this.stream.status;
  }
  get error() {
    return this.stream.error;
  }

  set volume(v: number) {
    this.#volume = v;
    if (this.#player) this.#player.volume = v;
  }

  start() {
    if (this.on) return;
    if (!this.#player) {
      try {
        this.#player = new PcmPlayer();
      } catch {
        this.stream.error = "This browser can't play live audio";
        this.stream.status = 'error';
        return;
      }
      this.#player.volume = this.#volume;
      this.#player.onlevel = (l) => {
        // fast attack, slow release
        this.level = l > this.level ? l : this.level * 0.82 + l * 0.18;
        this.#peak = Math.max(this.#peak, l);
        if (++this.#tick % 3 === 0) {
          this.history = [...this.history.slice(-49), this.#peak];
          this.#peak = 0;
        }
        this.blocked = !!this.#player?.suspended;
      };
    }
    this.#player.resume();
    this.on = true;
    this.stream.open();
  }

  /** resume audio after a tap (if the context was suspended) */
  unblock() {
    this.#player?.resume();
    this.blocked = false;
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    this.stream.close();
    this.level = 0;
    this.history = [];
    this.blocked = false;
    this.since = null;
  }

  dispose() {
    this.stop();
    this.stream.dispose();
    this.#player?.close();
    this.#player = null;
  }
}
