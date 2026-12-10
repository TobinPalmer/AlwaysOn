// Voice preview on the phone: the PC's TTS voices can't be streamed back (docs/API.md has no
// endpoint that returns audio), so tapping a voice chip speaks a ~2 s sample with the closest
// matching Web Speech voice here — same language/region, the same name when the phone has it
// (e.g. "Microsoft Aria" in Edge), at the chosen speaking rate. Purely a taste of the voice.

import type { TtsVoice } from './types';
import { voiceName } from './types';

const SAMPLES: Record<string, (n: string) => string> = {
  en: (n) => `Hi, I'm ${n}. This is how I'll sound.`,
  es: (n) => `Hola, soy ${n}. Así sonará mi voz.`,
  fr: (n) => `Bonjour, je suis ${n}. Voici ma voix.`,
  de: (n) => `Hallo, ich bin ${n}. So klinge ich.`,
  it: (n) => `Ciao, sono ${n}. Ecco la mia voce.`,
  pt: (n) => `Olá, eu sou ${n}. Esta é a minha voz.`,
  ja: (n) => `こんにちは、${n}です。`,
  zh: (n) => `你好，我是${n}。`,
};

export const canPreview = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

/** the phone voice that sounds most like the PC voice */
function closest(v: TtsVoice): SpeechSynthesisVoice | null {
  const all = speechSynthesis.getVoices();
  if (!all.length) return null;
  const lang = v.lang.toLowerCase().replace('_', '-');
  const base = lang.slice(0, 2);
  const first = voiceName(v.name).split(/\s+/)[0]?.toLowerCase() ?? '';
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const p of all) {
    const pl = p.lang.toLowerCase().replace('_', '-');
    let s = 0;
    if (pl === lang) s += 4;
    else if (pl.slice(0, 2) === base) s += 2;
    else continue;
    if (first && p.name.toLowerCase().includes(first)) s += 6;
    if (/natural|neural|enhanced|premium/i.test(p.name) === /natural|online/i.test(v.name)) s += 1;
    if (p.localService) s += 0.5;
    if (s > bestScore) {
      bestScore = s;
      best = p;
    }
  }
  return best;
}

/** SAPI −10..10 → Web Speech rate (≈ ×3 at +10 on SAPI; kept gentler and clamped here) */
const toRate = (r: number) => Math.min(2, Math.max(0.5, Math.pow(1.07, r)));

/** Speak a short sample; resolves when it ends (or right away if unsupported). */
export function previewVoice(v: TtsVoice, rate = 0, signal?: AbortSignal): Promise<boolean> {
  if (!canPreview) return Promise.resolve(false);
  speechSynthesis.cancel();
  const base = v.lang.slice(0, 2).toLowerCase();
  const name = voiceName(v.name).split(/\s+/)[0] ?? 'your PC';
  const u = new SpeechSynthesisUtterance((SAMPLES[base] ?? SAMPLES.en)(name));
  u.lang = v.lang;
  const pv = closest(v);
  if (pv) u.voice = pv;
  u.rate = toRate(rate);
  u.volume = 0.9;
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      signal?.removeEventListener('abort', abort);
      resolve(ok);
    };
    const abort = () => {
      speechSynthesis.cancel();
      done(false);
    };
    signal?.addEventListener('abort', abort, { once: true });
    u.onend = () => done(true);
    u.onerror = () => done(false);
    // a stuck engine shouldn't leave the chip "playing"
    setTimeout(() => done(false), 6000);
    speechSynthesis.speak(u);
  });
}

export function stopPreview() {
  if (canPreview) speechSynthesis.cancel();
}
