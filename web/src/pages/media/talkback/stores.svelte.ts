// Talk & Listen page state: live captions, sound alerts, saved phrases and the TTS voice.

import { api, ApiError } from '$lib/core/api';
import { toast } from '$lib/core/toast.svelte';
import { haptic } from '$lib/core/haptics';
import { soundMeta, type CaptionMsg, type MicAlerts, type SoundKind, type SoundMsg, type TtsVoice, type TtsVoices } from './types';

const load = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
const save = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode / full */
  }
};

// ------------------------------------------------------------------------------------------ captions

export type CaptionItem =
  | { kind: 'line'; id: number; text: string; final: boolean; ts: number }
  | { kind: 'sound'; id: string; sound: SoundKind; confidence: number; ts: number };

/** Streaming transcript of what the PC microphone hears, with sound events interleaved. */
export class LiveCaptions {
  items = $state<CaptionItem[]>([]);
  /** last sound heard this session (for the alerts card) */
  lastSound = $state<SoundMsg | null>(null);
  #max = 40;

  /** feed one JSON frame from /stream/mic; returns the sound event, if it was one */
  handle(m: { type?: string } & Record<string, unknown>): SoundMsg | null {
    if (m.type === 'caption') {
      const c = m as unknown as CaptionMsg;
      const text = c.text.trim();
      if (!text) return null;
      const i = this.items.findIndex((x) => x.kind === 'line' && x.id === c.id);
      const line: CaptionItem = { kind: 'line', id: c.id, text, final: c.final, ts: c.ts };
      if (i >= 0) this.items[i] = line;
      else this.items = [...this.items.slice(-(this.#max - 1)), line];
      return null;
    }
    if (m.type === 'sound') {
      const s = m as unknown as SoundMsg;
      this.lastSound = s;
      this.items = [...this.items.slice(-(this.#max - 1)), { kind: 'sound', id: `${s.kind}-${s.ts}`, sound: s.kind, confidence: s.confidence, ts: s.ts }];
      return s;
    }
    return null;
  }

  clear() {
    this.items = [];
  }
}

// ------------------------------------------------------------------------------------------ sound alerts

export class SoundAlerts {
  alerts = $state<MicAlerts['alerts'] | null>(null);
  status = $state<'loading' | 'ok' | 'unsupported' | 'error'>('loading');
  #busy = new Set<SoundKind>();

  async load() {
    try {
      const r = await api.get<MicAlerts>('/mic/alerts');
      this.alerts = r.alerts;
      this.status = 'ok';
    } catch (e) {
      this.status = e instanceof ApiError && (e.status === 501 || e.status === 404) ? 'unsupported' : 'error';
    }
  }

  get count() {
    return this.alerts ? Object.values(this.alerts).filter(Boolean).length : 0;
  }

  on(k: SoundKind) {
    return !!this.alerts?.[k];
  }

  async toggle(k: SoundKind) {
    if (!this.alerts || this.#busy.has(k)) return;
    const next = !this.alerts[k];
    this.alerts = { ...this.alerts, [k]: next };
    this.#busy.add(k);
    try {
      const r = await api.put<MicAlerts>('/mic/alerts', { alerts: { [k]: next } });
      this.alerts = r.alerts;
    } catch (e) {
      this.alerts = { ...this.alerts, [k]: !next };
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : `Couldn't change the ${soundMeta(k).label.toLowerCase()} alert`);
    } finally {
      this.#busy.delete(k);
    }
  }
}

// ------------------------------------------------------------------------------------------ phrases

export const PHRASES_KEY = 'ao.talkback.phrases';
const DEFAULT_PHRASES = ['Dinner’s ready!', 'Be right there', 'Can you check your phone?', 'Time to go', 'Please feed the cat'];

export class Phrases {
  list = $state<string[]>(load(PHRASES_KEY, DEFAULT_PHRASES));

  #commit(next: string[]) {
    this.list = next;
    save(PHRASES_KEY, next);
  }
  add(text: string) {
    const t = text.trim();
    if (!t) return false;
    if (this.list.some((p) => p.toLowerCase() === t.toLowerCase())) {
      toast.show('That phrase is already saved', { icon: 'info' });
      return false;
    }
    this.#commit([...this.list, t]);
    return true;
  }
  update(i: number, text: string) {
    const t = text.trim();
    if (!t || i < 0 || i >= this.list.length) return;
    this.#commit(this.list.map((p, j) => (j === i ? t : p)));
  }
  remove(i: number) {
    const prev = this.list;
    const gone = prev[i];
    this.#commit(prev.filter((_, j) => j !== i));
    toast.show(`Deleted “${gone}”`, { icon: 'trash', action: { label: 'Undo', run: () => this.#commit(prev) } });
  }
  move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= this.list.length) return;
    const next = [...this.list];
    [next[i], next[j]] = [next[j], next[i]];
    this.#commit(next);
  }
  reset() {
    this.#commit([...DEFAULT_PHRASES]);
  }
}

// ------------------------------------------------------------------------------------------ voice

export class VoicePrefs {
  voices = $state<TtsVoice[]>([]);
  systemDefault = $state<string | null>(null);
  status = $state<'loading' | 'ok' | 'unsupported' | 'error'>('loading');
  /** chosen voice name (null = the PC's default) */
  voice = $state<string | null>(load('ao.talkback.voice', null));
  /** SAPI rate −10..10 */
  rate = $state<number>(load('ao.talkback.rate', 0));
  /** play a short chime on the PC before talking / speaking */
  chime = $state<boolean>(load('ao.talkback.chime', true));

  async load() {
    try {
      const r = await api.get<TtsVoices>('/tts/voices');
      this.voices = r.voices ?? [];
      this.systemDefault = r.default ?? null;
      this.status = 'ok';
      if (this.voice && !this.voices.some((v) => v.name === this.voice)) this.setVoice(null);
    } catch (e) {
      this.status = e instanceof ApiError && e.status === 501 ? 'unsupported' : 'error';
    }
  }

  /** the voice /speak will use */
  get current(): TtsVoice | null {
    const n = this.voice ?? this.systemDefault;
    return this.voices.find((v) => v.name === n) ?? null;
  }

  /** best installed voice for a language prefix ("es"), preferring natural ones */
  forLang(prefix: string): TtsVoice | null {
    const m = this.voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    return m.find((v) => /natural|online/i.test(v.name)) ?? m[0] ?? null;
  }

  setVoice(name: string | null) {
    this.voice = name;
    save('ao.talkback.voice', name);
  }
  setRate(r: number) {
    this.rate = r;
    save('ao.talkback.rate', r);
  }
  setChime(on: boolean) {
    this.chime = on;
    save('ao.talkback.chime', on);
  }
}

export const rateLabel = (r: number) => (r === 0 ? 'Normal' : r > 0 ? `+${r}` : `${r}`);
