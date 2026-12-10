// Voice in / voice out for the assistant.
//
//   Dictation  — Web Speech API (SpeechRecognition / webkitSpeechRecognition) with interim results.
//                Where it doesn't exist we say so and point at the keyboard's dictation key.
//   Level      — a mic AnalyserNode for the waveform when getUserMedia is allowed, else a
//                synthetic level that breathes while words are arriving.
//   Speaking   — speechSynthesis with the best local English voice we can find.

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

export interface DictationHandlers {
  /** full transcript so far (final + interim) */
  onText: (text: string, final: boolean) => void;
  onEnd: (text: string) => void;
  onError: (message: string) => void;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it in your browser settings to dictate.',
  'service-not-allowed': 'Dictation isn’t available here. Use the mic key on your keyboard instead.',
  'audio-capture': 'No microphone was found.',
  network: 'Dictation needs a network connection.',
  'language-not-supported': 'Dictation doesn’t support your language yet.',
};

/** One dictation session. `level` (0..1) is readable every frame for the waveform. */
export class Dictation {
  level = 0;
  #rec: Rec | null = null;
  #final = '';
  #interim = '';
  #stream: MediaStream | null = null;
  #ctx: AudioContext | null = null;
  #analyser: AnalyserNode | null = null;
  #buf: Uint8Array<ArrayBuffer> | null = null;
  #raf = 0;
  #lastWord = 0;
  #h: DictationHandlers;
  #ended = false;

  constructor(h: DictationHandlers) {
    this.#h = h;
  }

  get text() {
    return (this.#final + ' ' + this.#interim).replace(/\s+/g, ' ').trim();
  }

  async start(prefix = '') {
    const C = RecCtor();
    if (!C) {
      this.#h.onError('Voice input isn’t supported in this browser. Tap the mic on your keyboard to dictate.');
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
      this.#h.onText(this.text, !interim);
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.#h.onError(ERRORS[e.error] ?? 'Dictation stopped unexpectedly.');
    };
    rec.onend = () => this.#finish();
    this.#rec = rec;
    try {
      rec.start();
    } catch {
      this.#h.onError('Couldn’t start dictation. Try again.');
      return false;
    }
    void this.#meter();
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

  #finish() {
    if (this.#ended) return;
    this.#ended = true;
    this.#cleanup();
    this.#h.onEnd(this.text);
  }

  async #meter() {
    // iOS can't share the mic between SpeechRecognition and getUserMedia reliably: synthetic level there
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios || !navigator.mediaDevices?.getUserMedia) return;
    try {
      this.#stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (this.#ended) return this.#cleanup();
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.#ctx = new Ctx();
      const src = this.#ctx.createMediaStreamSource(this.#stream);
      this.#analyser = this.#ctx.createAnalyser();
      this.#analyser.fftSize = 512;
      this.#buf = new Uint8Array(new ArrayBuffer(this.#analyser.fftSize));
      src.connect(this.#analyser);
    } catch {
      /* permission denied → synthetic */
    }
  }

  #loop() {
    const tick = (t: number) => {
      if (this.#ended) return;
      let target: number;
      if (this.#analyser && this.#buf) {
        this.#analyser.getByteTimeDomainData(this.#buf);
        let sum = 0;
        for (let i = 0; i < this.#buf.length; i++) {
          const v = (this.#buf[i] - 128) / 128;
          sum += v * v;
        }
        target = Math.min(1, Math.sqrt(sum / this.#buf.length) * 4.2);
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
    this.#stream?.getTracks().forEach((tr) => tr.stop());
    this.#stream = null;
    void this.#ctx?.close().catch(() => {});
    this.#ctx = null;
    this.#analyser = null;
    this.level = 0;
  }
}

// ---------------------------------------------------------------- speech synthesis

let voice: SpeechSynthesisVoice | null | undefined;
function pickVoice(): SpeechSynthesisVoice | null {
  if (voice !== undefined && voice) return voice;
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return null;
  const lang = (navigator.language || 'en-US').toLowerCase();
  const base = lang.split('-')[0];
  const score = (v: SpeechSynthesisVoice) =>
    (v.lang.toLowerCase() === lang ? 8 : v.lang.toLowerCase().startsWith(base) ? 4 : 0) +
    (/premium|enhanced|natural|neural/i.test(v.name) ? 3 : 0) +
    (/samantha|ava|zoe|google us english|aria|jenny/i.test(v.name) ? 2 : 0) +
    (v.localService ? 1 : 0);
  voice = [...voices].sort((a, b) => score(b) - score(a))[0] ?? null;
  return voice;
}

/** Speak text; resolves when finished or interrupted. */
export function speak(text: string, onstart?: () => void): Promise<void> {
  if (!canSpeak() || !text.trim()) return Promise.resolve();
  stopSpeaking();
  return new Promise((resolve) => {
    // long utterances get cut off on some engines: speak sentence-sized chunks
    const chunks = text.match(/[^.!?\n]+[.!?]*\s*|\n+/g)?.map((c) => c.trim()).filter(Boolean) ?? [text];
    let i = 0;
    const next = () => {
      if (i >= chunks.length) return resolve();
      const u = new SpeechSynthesisUtterance(chunks[i++]);
      const v = pickVoice();
      if (v) u.voice = v;
      u.rate = 1.04;
      u.pitch = 1;
      if (i === 1) u.onstart = () => onstart?.();
      u.onend = next;
      u.onerror = () => resolve();
      speechSynthesis.speak(u);
    };
    next();
  });
}

export function stopSpeaking() {
  if (canSpeak()) speechSynthesis.cancel();
}
