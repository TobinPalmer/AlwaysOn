// Push-to-talk shared by Talkback and Camera: your phone mic → /stream/talk → PC speakers.
// Holding starts capture; releasing (or losing the page) stops it. While talking, an optional
// MicListener is ducked to 0 so there's no echo, and `history` keeps your own mic level.
//
// `phase` is honest about when your voice is actually going out:
//   connecting → socket opening / mic warming up (nothing reaches the PC yet)
//   chime      → the PC acknowledged the stream (`info`) and the first audio went out (success
//                haptic); the two-note chime is playing there and your voice is held back
//   live       → speak now (medium haptic + a soft tick on the phone when a chime was played)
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
/** the PC's jitter buffer (~150 ms, docs/API.md) — the chime ends audibly about this much after it's sent */
const PC_BUFFER_MS = 150;
/** start anyway if the server never sends its `info` greeting */
const ACK_FALLBACK_MS = 450;

export type TalkPhase = 'idle' | 'connecting' | 'chime' | 'live';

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
  /** connecting → chime → live while `talking`; idle otherwise */
  phase = $state<TalkPhase>('idle');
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
  /** talking, but no audio has reached the PC yet */
  get connecting() {
    return this.talking && this.phase === 'connecting';
  }

  readonly supported = MicCapture.supported;
  #holding = false;
  #capture: MicCapture | null = null;
  #talk = new StreamClient<AudioServerMsg>({
    path: '/stream/talk',
    kind: 'none',
    retries: 0,
    onopen: () => (this.#openedAt = performance.now()),
    onjson: (m) => {
      if (m.type === 'info') this.#acked = true;
    },
  });
  #o: PushToTalkOptions;
  #tick = 0;
  #watch: ReturnType<typeof setInterval> | undefined;
  #chimeTimer: ReturnType<typeof setTimeout> | undefined;
  #acked = false;
  #openedAt = 0;
  #ctx: AudioContext | null = null;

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
    this.phase = 'connecting';
    this.#acked = false;
    this.#openedAt = 0;
    this.history = [];
    haptic('heavy');
    this.#primeTick();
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
    const c = (this.#capture = new MicCapture());
    c.onchunk = (b) => this.#chunk(b);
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

  /** first audio out once the PC has acknowledged the stream; the voice waits for the chime */
  #chunk(b: ArrayBuffer) {
    if (!this.talking) return;
    if (this.phase === 'connecting') {
      if (!this.#talk.ready) return;
      if (!this.#acked && performance.now() - this.#openedAt < ACK_FALLBACK_MS) return;
      this.#begin();
    }
    if (this.phase === 'chime') return;
    this.#talk.send(b);
  }

  #begin() {
    haptic('success');
    if (!this.#o.chime?.()) {
      this.phase = 'live';
      return;
    }
    const chunks = chimePcm();
    for (const c of chunks) this.#talk.send(c);
    this.phase = 'chime';
    clearTimeout(this.#chimeTimer);
    this.#chimeTimer = setTimeout(
      () => {
        if (!this.talking || this.phase !== 'chime') return;
        this.phase = 'live';
        haptic('medium');
        this.#playTick();
      },
      chunks.length * 40 + PC_BUFFER_MS,
    );
  }

  /** create/resume the tick's AudioContext inside the press gesture (iOS needs that) */
  #primeTick() {
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.#ctx ??= new AC();
      if (this.#ctx.state === 'suspended') void this.#ctx.resume();
    } catch {
      this.#ctx = null;
    }
  }

  /** a short, soft tick on the phone: "you're live" */
  #playTick() {
    const ctx = this.#ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(1760, t);
    o.frequency.exponentialRampToValueAtTime(1320, t + 0.05);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.07, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.08);
  }

  stop(feedback = true) {
    this.#holding = false;
    this.locked = false;
    if (!this.talking) return;
    this.talking = false;
    this.phase = 'idle';
    clearTimeout(this.#chimeTimer);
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
    void this.#ctx?.close().catch(() => {});
    this.#ctx = null;
  }
}
