// Voice in / voice out for the assistant.
//
//   MicMeter      — a mic AnalyserNode (getUserMedia) giving a 0..1 level every frame. Not on iOS: there
//                   SpeechRecognition and getUserMedia can't share the mic reliably, so callers fall back
//                   to a synthetic level that breathes while words are arriving.
//   Dictation     — Web Speech API (SpeechRecognition / webkitSpeechRecognition) with interim results,
//                   settled vs. interim text, optional end-of-utterance detection (`silenceMs`) for
//                   hands-free turns. Where it doesn't exist we say so and point at the keyboard's mic key.
//   speak()       — read a whole text with speechSynthesis (best local voice), sentence-sized utterances.
//   SpeechStream  — read a reply *while it streams*: push the full text so far, complete sentences are
//                   spoken as soon as they exist, end() flushes the tail. Used by Voice mode and by the
//                   store's "Read replies aloud".
//   voicePrefs    — the chosen voice (a phone voice, a PC voice via POST /speak, or Automatic) and the
//                   speaking rate, persisted in localStorage. Automatic uses the best phone voice unless
//                   the only ones installed sound robotic, then the PC's voice when it has TTS.

import { plainText } from './md';
import { api } from '$lib/core/api';
import { caps } from '$lib/core/session.svelte.js';

type Rec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart?: (() => void) | null;
};

const RecCtor = (): (new () => Rec) | null => {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

export const canDictate = () => !!RecCtor();
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;
export const isIOSDevice = () =>
  typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** "0:07", "1:24" */
export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// ---------------------------------------------------------------- mic level

/** Live mic level (0..1). `start()` resolves false when there's no usable meter (iOS, denied, no API). */
export class MicMeter {
  level = 0;
  #stream: MediaStream | null = null;
  #ctx: AudioContext | null = null;
  #analyser: AnalyserNode | null = null;
  #buf: Uint8Array<ArrayBuffer> | null = null;
  #stopped = false;

  get live() {
    return !!this.#analyser;
  }

  async start(): Promise<boolean> {
    this.#stopped = false;
    if (isIOSDevice() || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.#stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.#stream = stream;
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.#ctx = new Ctx();
      const src = this.#ctx.createMediaStreamSource(stream);
      this.#analyser = this.#ctx.createAnalyser();
      this.#analyser.fftSize = 512;
      this.#buf = new Uint8Array(new ArrayBuffer(this.#analyser.fftSize));
      src.connect(this.#analyser);
      return true;
    } catch {
      return false;
    }
  }

  /** Raw RMS level now (0..1); also updates the smoothed `level`. */
  read(): number {
    if (!this.#analyser || !this.#buf) return 0;
    this.#analyser.getByteTimeDomainData(this.#buf);
    let sum = 0;
    for (let i = 0; i < this.#buf.length; i++) {
      const v = (this.#buf[i] - 128) / 128;
      sum += v * v;
    }
    const raw = Math.min(1, Math.sqrt(sum / this.#buf.length) * 4.2);
    this.level += (raw - this.level) * (raw > this.level ? 0.5 : 0.15);
    return raw;
  }

  stop() {
    this.#stopped = true;
    this.#stream?.getTracks().forEach((t) => t.stop());
    this.#stream = null;
    void this.#ctx?.close().catch(() => {});
    this.#ctx = null;
    this.#analyser = null;
    this.level = 0;
  }
}

// ---------------------------------------------------------------- dictation

export interface DictationHandlers {
  /** full transcript so far (settled + interim); `settled` is final words, `interim` may still change */
  onText: (text: string, final: boolean, settled: string, interim: string) => void;
  onEnd: (text: string) => void;
  /** `code` is the SpeechRecognition error ('not-allowed', 'network', …) */
  onError: (message: string, code: string) => void;
  /** first audible speech of the session (barge-in hook) */
  onSpeech?: () => void;
}

export interface DictationOptions {
  /** stop by itself after this much quiet once something was said (hands-free turns) */
  silenceMs?: number;
  /** reuse a running MicMeter instead of opening a second one */
  meter?: MicMeter | null;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it in your browser settings to talk to the assistant.',
  'service-not-allowed': 'Speech recognition isn’t available here. Turn on Dictation in Settings › General › Keyboard, or use the mic key on your keyboard.',
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs a network connection.',
  'language-not-supported': 'Speech recognition doesn’t support your language yet.',
};

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/** One dictation session. `level` (0..1) is readable every frame for the waveform / orb. */
export class Dictation {
  level = 0;
  /** performance.now() when listening started */
  startedAt = 0;
  #rec: Rec | null = null;
  #final = '';
  #interim = '';
  #meter: MicMeter | null = null;
  #ownMeter = false;
  #raf = 0;
  #lastWord = 0;
  #h: DictationHandlers;
  #o: DictationOptions;
  #ended = false;
  #silence: ReturnType<typeof setTimeout> | 0 = 0;
  #heard = false;

  constructor(h: DictationHandlers, o: DictationOptions = {}) {
    this.#h = h;
    this.#o = o;
  }

  get text() {
    return tidy(this.#final + ' ' + this.#interim);
  }
  get settled() {
    return tidy(this.#final);
  }
  get interim() {
    return tidy(this.#interim);
  }

  async start(prefix = '') {
    const C = RecCtor();
    if (!C) {
      this.#h.onError('Voice input isn’t supported in this browser. Tap the mic on your keyboard to dictate.', 'unsupported');
      return false;
    }
    this.#final = prefix ? prefix + ' ' : '';
    const rec = new C();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) this.#final += r[0].transcript + ' ';
        else interim += r[0].transcript;
      }
      this.#interim = interim;
      this.#lastWord = performance.now();
      if (!this.#heard && this.text) {
        this.#heard = true;
        this.#h.onSpeech?.();
      }
      this.#h.onText(this.text, !interim, this.settled, this.interim);
      this.#armSilence();
    };
    rec.onspeechstart = () => {
      if (!this.#heard) {
        this.#heard = true;
        this.#h.onSpeech?.();
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.#h.onError(ERRORS[e.error] ?? 'Speech recognition stopped unexpectedly.', e.error);
    };
    rec.onend = () => this.#finish();
    this.#rec = rec;
    try {
      rec.start();
    } catch {
      this.#h.onError('Couldn’t start the microphone. Try again.', 'start');
      return false;
    }
    this.startedAt = performance.now();
    if (this.#o.meter) this.#meter = this.#o.meter;
    else {
      this.#meter = new MicMeter();
      this.#ownMeter = true;
      void this.#meter.start().then((ok) => {
        if (this.#ended) this.#meter?.stop();
        else if (!ok) this.#meter = null;
      });
    }
    this.#loop();
    return true;
  }

  stop() {
    try {
      this.#rec?.stop();
    } catch {
      this.#finish();
    }
    // some engines never fire onend after stop(); don't hang the UI
    setTimeout(() => this.#finish(), 1200);
  }

  cancel() {
    this.#ended = true;
    try {
      this.#rec?.abort();
    } catch {
      /* already stopped */
    }
    this.#cleanup();
  }

  #armSilence() {
    const ms = this.#o.silenceMs;
    if (!ms) return;
    if (this.#silence) clearTimeout(this.#silence);
    // interim words that never settle still count: wait a little longer for them
    this.#silence = setTimeout(() => this.text && this.stop(), this.#interim ? ms * 1.5 : ms);
  }

  #finish() {
    if (this.#ended) return;
    this.#ended = true;
    this.#cleanup();
    this.#h.onEnd(this.text);
  }

  #loop() {
    const tick = (t: number) => {
      if (this.#ended) return;
      let target: number;
      if (this.#meter?.live) {
        target = this.#meter.read();
      } else {
        const since = t - this.#lastWord;
        const talking = since < 900 ? 1 - since / 900 : 0;
        target = 0.08 + talking * (0.45 + 0.4 * Math.abs(Math.sin(t / 110) * Math.sin(t / 47)));
      }
      this.level += (target - this.level) * (target > this.level ? 0.5 : 0.15);
      this.#raf = requestAnimationFrame(tick);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #cleanup() {
    cancelAnimationFrame(this.#raf);
    if (this.#silence) clearTimeout(this.#silence);
    if (this.#ownMeter) this.#meter?.stop();
    this.#meter = null;
    this.level = 0;
  }
}

// ---------------------------------------------------------------- speech synthesis

// ---------------------------------------------------------------- voice prefs

/** 'auto' = best phone voice, or the PC's voice when the phone only has robotic ones */
export type VoiceEngine = 'auto' | 'phone' | 'pc';
export interface VoicePrefs {
  engine: VoiceEngine;
  /** voiceURI of the chosen phone voice (engine 'phone') */
  voice: string | null;
  /** name of the chosen PC voice from GET /tts/voices (engine 'pc'; null = the PC's default) */
  pcVoice: string | null;
  /** speaking rate, 1 = normal (0.8 … 1.5) */
  rate: number;
}
const PREFS_KEY = 'ao.assistant.voice';
const DEFAULTS: VoicePrefs = { engine: 'auto', voice: null, pcVoice: null, rate: 1 };

function loadPrefs(): VoicePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      return {
        engine: raw.engine === 'phone' || raw.engine === 'pc' ? raw.engine : 'auto',
        voice: typeof raw.voice === 'string' ? raw.voice : null,
        pcVoice: typeof raw.pcVoice === 'string' ? raw.pcVoice : null,
        rate: typeof raw.rate === 'number' ? Math.min(1.5, Math.max(0.8, raw.rate)) : 1,
      };
    }
  } catch {
    /* private mode / bad JSON */
  }
  return { ...DEFAULTS };
}

/** Current voice settings (read anywhere; change with `setVoicePrefs`). */
export const voicePrefs: VoicePrefs = typeof localStorage === 'undefined' ? { ...DEFAULTS } : loadPrefs();

export function setVoicePrefs(p: Partial<VoicePrefs>) {
  Object.assign(voicePrefs, p);
  voice = undefined;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(voicePrefs));
  } catch {
    /* private mode */
  }
}

/** How a phone voice will sound: neural/premium voices are 'natural'; eSpeak and novelty voices 'robotic'. */
export type VoiceQuality = 'natural' | 'standard' | 'robotic';
const NOVELTY = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|pipe organ|superstar|trinoids|whisper|wobble|zarvox|ralph|fred|junior|kathy|princess|bruce|agnes|vicki|victoria)\b/i;
export function voiceQuality(v: SpeechSynthesisVoice): VoiceQuality {
  if (/espeak|festival|mbrola|pico|flite|robot/i.test(v.name) || NOVELTY.test(v.name)) return 'robotic';
  if (/premium|enhanced|natural|neural|siri|online|google|wavenet/i.test(v.name)) return 'natural';
  return 'standard';
}

const langScore = (v: SpeechSynthesisVoice) => {
  const lang = (typeof navigator !== 'undefined' ? navigator.language : 'en-US').toLowerCase();
  const l = v.lang.toLowerCase().replace('_', '-');
  return l === lang ? 8 : l.startsWith(lang.split('-')[0]) ? 4 : 0;
};
const voiceScore = (v: SpeechSynthesisVoice) =>
  langScore(v) + { natural: 3, standard: 0, robotic: -6 }[voiceQuality(v)] + (/samantha|ava|zoe|aria|jenny|google us english/i.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0);

/** Phone voices in the user's language (falling back to all), best first; novelty voices left out. */
export function phoneVoices(): SpeechSynthesisVoice[] {
  if (!canSpeak()) return [];
  const all = speechSynthesis.getVoices().filter((v) => !NOVELTY.test(v.name));
  const mine = all.filter((v) => langScore(v) > 0);
  return [...(mine.length ? mine : all)].sort((a, b) => voiceScore(b) - voiceScore(a));
}

/** Voices load asynchronously on most browsers: call back when the list changes. */
export function onVoicesChanged(cb: () => void): () => void {
  if (!canSpeak()) return () => {};
  speechSynthesis.addEventListener('voiceschanged', cb);
  return () => speechSynthesis.removeEventListener('voiceschanged', cb);
}

/** Where speech actually comes out right now. */
export function speechEngine(): 'phone' | 'pc' {
  if (voicePrefs.engine === 'pc') return caps.has('tts') ? 'pc' : 'phone';
  if (voicePrefs.engine === 'phone') return 'phone';
  // automatic: a decent phone voice wins; robotic-only (or none) → the PC's voice when it can speak
  const best = phoneVoices()[0];
  const robotic = !canSpeak() || !best || voiceQuality(best) === 'robotic';
  return robotic && caps.has('tts') ? 'pc' : 'phone';
}

let voice: SpeechSynthesisVoice | null | undefined;
function pickVoice(): SpeechSynthesisVoice | null {
  if (voice) return voice;
  const voices = phoneVoices();
  if (!voices.length) return null;
  voice = (voicePrefs.engine === 'phone' && voicePrefs.voice ? voices.find((v) => v.voiceURI === voicePrefs.voice) : null) ?? voices[0] ?? null;
  return voice;
}

/** The phone voice speech would use now (for the settings sheet). */
export const currentPhoneVoice = () => (canSpeak() ? pickVoice() : null);

/** SAPI rate (-10..10) for a rate multiplier: about 10% per step. */
const sapiRate = (r: number) => Math.max(-10, Math.min(10, Math.round(Math.log(r) / Math.log(1.1))));
/** Rough time the PC takes to say something (POST /speak returns straight away). */
const pcDuration = (text: string) => 350 + (text.split(/\s+/).length / (2.7 * voicePrefs.rate)) * 1000;

/** Say a short line through the PC's speakers (POST /speak). Resolves when it has probably finished. */
async function speakOnPc(text: string, signal?: { stopped: boolean }): Promise<void> {
  await api.post('/speak', { text, rate: sapiRate(voicePrefs.rate), ...(voicePrefs.pcVoice ? { voice: voicePrefs.pcVoice } : {}) }, { retries: 0 }).catch(() => {});
  await new Promise<void>((resolve) => {
    const t0 = performance.now();
    const ms = pcDuration(text);
    const tick = () => (signal?.stopped || performance.now() - t0 >= ms ? resolve() : setTimeout(tick, 100));
    tick();
  });
}

/** Play a sample of a voice right away (settings sheet). */
export function previewVoice(text = 'Hi! This is how I’ll sound when I answer you.') {
  stopSpeaking();
  void speak(text);
}

/** Markdown → something worth saying out loud (code blocks are skipped, not read). */
export function speakable(md: string): string {
  return plainText(md.replace(/```[\s\S]*?(```|$)/g, ' '))
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split text into sentence-sized pieces (long utterances get cut off on some engines). */
const sentences = (text: string) => text.match(/[^.!?…\n]+[.!?…]*["')\]]*\s*|\n+/g)?.map((c) => c.trim()).filter(Boolean) ?? [text];

function utter(text: string): SpeechSynthesisUtterance {
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) u.voice = v;
  u.rate = 1.04 * voicePrefs.rate;
  u.pitch = 1;
  return u;
}

let active: SpeechStream | null = null;
/** Chrome garbage-collects utterances mid-sentence (and never fires onend) unless we hold them. */
const holding = new Set<SpeechSynthesisUtterance>();

/**
 * iOS only lets speechSynthesis talk after it has spoken inside a user gesture: call this from the tap
 * that starts a voice session so later (non-gesture) replies are audible.
 */
export function primeSpeech() {
  if (!canSpeak()) return;
  try {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  } catch {
    /* ignore */
  }
}

/** Speak text; resolves when finished or interrupted. */
export function speak(text: string, onstart?: () => void): Promise<void> {
  if ((!canSpeak() && speechEngine() !== 'pc') || !text.trim()) return Promise.resolve();
  stopSpeaking();
  return new Promise((resolve) => {
    const s = new SpeechStream({ onstart, onend: () => resolve() });
    s.push(text);
    s.end();
  });
}

export function stopSpeaking() {
  active?.stop();
  active = null;
  if (canSpeak()) speechSynthesis.cancel();
}

export interface SpeechStreamOptions {
  /** first sentence starts playing */
  onstart?: () => void;
  /** everything spoken after end(), or stopped */
  onend?: (stopped: boolean) => void;
  /** Override the saved voice destination for this stream. */
  engine?: 'phone' | 'pc';
}

/**
 * Speak a reply while it streams. Push the *full* text so far as often as you like (markdown is fine):
 *
 *   const s = new SpeechStream({ onend: () => (speaking = false) });
 *   s.push(bot.text)   // on every delta: complete sentences start playing right away
 *   s.end()            // stream finished: speak the tail
 *   s.stop()           // interrupted
 *
 * `cursor` is how far into the pushed text the voice is (end of the sentence being spoken), for captions.
 * `level` is a synthetic 0..1 loudness that pulses on word boundaries (for an orb).
 */
export class SpeechStream {
  cursor = 0;
  #raw = '';
  #pos = 0;
  #queue: { text: string; end: number }[] = [];
  #playing = false;
  #ended = false;
  #done = false;
  #started = false;
  #o: SpeechStreamOptions;
  #pulse = 0;
  #pulseAt = 0;
  /** decided once per stream so a reply never switches voices halfway */
  #engine: 'phone' | 'pc';
  #pcStop = { stopped: false };

  constructor(o: SpeechStreamOptions = {}) {
    this.#o = o;
    this.#engine = o.engine ?? speechEngine();
  }

  /** speech comes out of the PC's speakers (POST /speak) rather than this phone */
  get onPc() {
    return this.#engine === 'pc';
  }

  get speaking() {
    return this.#playing;
  }
  get finished() {
    return this.#done;
  }

  /** synthetic loudness for visuals (0..1) */
  level(now = performance.now()): number {
    if (!this.#playing) return 0;
    const since = now - this.#pulseAt;
    const word = since < 260 ? (1 - since / 260) * this.#pulse : 0;
    return Math.min(1, 0.28 + 0.22 * Math.abs(Math.sin(now / 95) * Math.sin(now / 37)) + word * 0.5);
  }

  push(full: string) {
    if (this.#done || (!canSpeak() && this.#engine !== 'pc')) return;
    // the text was rewritten (e.g. the final reply differs): carry on from the same offset
    this.#raw = full;
    if (this.#pos > full.length) this.#pos = full.length;
    this.#take(false);
  }

  end() {
    if (this.#done) return;
    this.#ended = true;
    this.#take(true);
    if (!this.#playing && !this.#queue.length) this.#finish(false);
  }

  stop() {
    if (this.#done) return;
    this.#queue = [];
    this.#pcStop.stopped = true;
    this.#finish(true);
    if (canSpeak()) speechSynthesis.cancel();
  }

  #take(all: boolean) {
    const rest = this.#raw.slice(this.#pos);
    if (!rest) return;
    let cut = 0;
    if (all) cut = rest.length;
    else {
      // last sentence end that's followed by whitespace (so "66.5" or "e.g" mid-word never splits)
      const re = /[.!?…]+["')\]*_]*\s+|\n+/g;
      for (let m = re.exec(rest); m; m = re.exec(rest)) cut = m.index + m[0].length;
      // never speak half a code block
      if (cut && ((this.#raw.slice(0, this.#pos + cut).match(/```/g)?.length ?? 0) % 2 === 1)) cut = 0;
    }
    if (!cut) return;
    const chunk = rest.slice(0, cut);
    const startAt = this.#pos;
    this.#pos += cut;
    const said = speakable(chunk);
    if (said) {
      const parts = sentences(said);
      parts.forEach((p, i) => this.#queue.push({ text: p, end: i === parts.length - 1 ? this.#pos : startAt + Math.round((cut * (i + 1)) / parts.length) }));
    }
    this.#next();
  }

  #next() {
    if (this.#playing || this.#done) return;
    const item = this.#queue.shift();
    if (!item) {
      if (this.#ended) this.#finish(false);
      return;
    }
    if (active && active !== this) active.stop();
    active = this;
    this.#playing = true;
    this.cursor = item.end;
    if (this.#engine === 'pc') {
      // the PC speaks it; fake word pulses for the orb while it (probably) talks
      if (!this.#started) {
        this.#started = true;
        this.#o.onstart?.();
      }
      const pulse = setInterval(() => {
        this.#pulse = 0.6 + Math.random() * 0.4;
        this.#pulseAt = performance.now();
      }, 280);
      void speakOnPc(item.text, this.#pcStop).then(() => {
        clearInterval(pulse);
        if (this.#done) return;
        this.#playing = false;
        this.#next();
      });
      return;
    }
    const u = utter(item.text);
    holding.add(u);
    u.onstart = () => {
      if (!this.#started) {
        this.#started = true;
        this.#o.onstart?.();
      }
    };
    u.onboundary = () => {
      this.#pulse = 0.6 + Math.random() * 0.4;
      this.#pulseAt = performance.now();
    };
    const done = () => {
      holding.delete(u);
      if (this.#done) return;
      this.#playing = false;
      this.#next();
    };
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  }

  #finish(stopped: boolean) {
    if (this.#done) return;
    this.#done = true;
    this.#playing = false;
    if (!stopped) this.cursor = this.#raw.length;
    if (active === this) active = null;
    this.#o.onend?.(stopped);
  }
}
