// Push-to-talk shared by Talkback and Camera: your phone mic → /stream/talk → PC speakers.
// Holding starts capture; releasing (or losing the page) stops it. While talking, an optional
// MicListener is ducked to 0 so there's no echo, and `history` keeps your own mic level.
//
//   const ptt = new PushToTalk({ duck: mic });
//   <Pressable onpointerdown={() => ptt.start()} onpointerup={() => ptt.stop()} …>
//   onDestroy(() => ptt.dispose());

import { haptic } from '$lib/core/haptics';
import { toast } from '$lib/core/toast.svelte.js';
import type { AudioServerMsg } from '$lib/types/desktop';
import { StreamClient } from './stream.svelte.js';
import { MicCapture } from './pcm';
import type { MicListener } from './listen.svelte.js';

export interface PushToTalkOptions {
  /** listener to mute while talking (no echo); its volume is restored afterwards */
  duck?: MicListener | null;
  /** volume to restore on the ducked listener (read when talking stops) */
  restoreVolume?: () => number;
  /** play a short two-note chime on the PC before your voice (sent as PCM) */
  chime?: () => boolean;
}

const HISTORY = 48;

/** Two soft sine notes (E6 → A5), 16 kHz s16le, ~360 ms, in 40 ms chunks. */
export function chimePcm(): ArrayBuffer[] {
  const rate = 16000;
  const notes = [
    [1318.5, 0.16],
    [880, 0.2],
  ] as const;
  const total = notes.reduce((s, [, d]) => s + Math.round(d * rate), 0);
  const out = new Int16Array(Math.ceil(total / 640) * 640);
  let o = 0;
  for (const [f, d] of notes) {
    const n = Math.round(d * rate);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const env = Math.min(1, i / 160) * Math.exp(-t * 9);
      out[o++] = Math.round(Math.sin(2 * Math.PI * f * t) * env * 0.32 * 32767);
    }
  }
  const chunks: ArrayBuffer[] = [];
  for (let i = 0; i < out.length; i += 640) chunks.push(out.slice(i, i + 640).buffer);
  return chunks;
}

export class PushToTalk {
  talking = $state(false);
  starting = $state(false);
  /** latched (slid up to lock): keeps talking after the finger lifts until `stop()` */
  locked = $state(false);
  /** smoothed 0..1 level of your own voice */
  level = $state(0);
  /** rolling level history while talking (for a sparkline / waveform) */
  history = $state<number[]>([]);
  /** connection state of the talk socket */
  get status() {
    return this.#talk.status;
  }
  get error() {
    return this.#talk.error;
  }

  readonly supported = MicCapture.supported;
  #holding = false;
  #capture: MicCapture | null = null;
  #talk = new StreamClient<AudioServerMsg>({ path: '/stream/talk', kind: 'none', retries: 0 });
  #o: PushToTalkOptions;
  #tick = 0;
  #watch: ReturnType<typeof setInterval> | undefined;

  constructor(o: PushToTalkOptions = {}) {
    this.#o = o;
  }

  async start() {
    if (this.talking) return;
    if (!this.supported) {
      toast.warning('Talking needs a secure (HTTPS) connection to use your microphone', { icon: 'mic-off' });
      return;
    }
    this.#holding = true;
    this.talking = true;
    this.starting = true;
    this.history = [];
    haptic('heavy');
    if (this.#o.duck) this.#o.duck.volume = 0;
    this.#talk.open();
    // surface "someone else is talking" (server refuses the socket)
    clearInterval(this.#watch);
    this.#watch = setInterval(() => {
      if (this.#talk.status === 'error' && this.talking) {
        const msg = this.#talk.error && this.#talk.error !== "Couldn't connect to the stream" ? this.#talk.error : 'Someone else may be talking right now';
        toast.warning(msg, { icon: 'mic-off' });
        this.stop(false);
      }
    }, 150);
    if (this.#o.chime?.()) {
      const send = () => chimePcm().forEach((c) => this.#talk.send(c));
      if (this.#talk.status === 'live') send();
      else setTimeout(send, 220);
    }
    const c = (this.#capture = new MicCapture());
    c.onchunk = (b) => this.#talk.send(b);
    c.onlevel = (l) => {
      this.level = l > this.level ? l : this.level * 0.8 + l * 0.2;
      if (++this.#tick % 3 === 0) this.history = [...this.history.slice(-(HISTORY - 1)), Math.min(1, this.level * 1.6)];
    };
    try {
      await c.start();
    } catch (e) {
      const denied = (e as Error).name === 'NotAllowedError';
      toast.error(denied ? 'Microphone access was blocked — allow it in your browser settings' : "Couldn't start your microphone", { icon: 'mic-off' });
      this.stop(false);
      return;
    } finally {
      this.starting = false;
    }
    if (!this.#holding) this.stop();
  }

  stop(feedback = true) {
    this.#holding = false;
    this.locked = false;
    if (!this.talking) return;
    this.talking = false;
    clearInterval(this.#watch);
    this.#capture?.stop();
    this.#capture = null;
    this.#talk.close();
    this.level = 0;
    if (this.#o.duck) this.#o.duck.volume = this.#o.restoreVolume?.() ?? 1;
    if (feedback) haptic('light');
  }

  /** latch the current talk on (slide-up-to-lock); release no longer stops it */
  lock() {
    if (!this.talking || this.locked) return;
    this.locked = true;
    haptic('medium');
  }

  /** keyboard: Space/Enter hold to talk (press again to end a locked talk) */
  key(e: KeyboardEvent, down: boolean) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (this.locked) {
      if (down && !e.repeat) this.stop();
      return;
    }
    if (down && !e.repeat) void this.start();
    if (!down) this.stop();
  }

  dispose() {
    this.stop(false);
    this.#talk.dispose();
  }
}
