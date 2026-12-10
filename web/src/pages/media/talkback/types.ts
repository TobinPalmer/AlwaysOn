// Talk & Listen: shapes for live captions, sound detection and TTS voices.
// Captions / sound events are proposed additions to /stream/mic (text frames next to the PCM);
// /tts/voices + /speak are real (docs/API.md); /mic/alerts is a proposed endpoint.

import type { IconName } from '$lib/ui/icons';

export type TalkMode = 'off' | 'connecting' | 'listening' | 'talking' | 'error';

export type SoundKind = 'doorbell' | 'knock' | 'alarm' | 'baby' | 'glass' | 'dog' | 'appliance';

/** S→C on /stream/mic: a streaming caption segment; partials repeat `id` until `final`. */
export interface CaptionMsg {
  type: 'caption';
  id: number;
  text: string;
  final: boolean;
  /** segment start (ms epoch) */
  ts: number;
}

/** S→C on /stream/mic: an on-device sound classifier hit. */
export interface SoundMsg {
  type: 'sound';
  kind: SoundKind;
  /** 0..1 */
  confidence: number;
  ts: number;
}

export type MicEventMsg = CaptionMsg | SoundMsg;

/** one sound the agent's always-on classifier heard (newest first in `recent`) */
export interface SoundEvent {
  kind: SoundKind;
  confidence: number;
  ts: number;
}

/**
 * GET/PUT /mic/alerts (proposed). Detection runs on the agent, independent of anyone listening:
 * the classifier watches the default input on-device and, for each enabled sound, sends a push
 * notification to paired phones (`push`). PUT takes a partial `{sounds?, push?}`; returns the whole.
 */
export interface MicAlerts {
  sounds: Record<SoundKind, boolean>;
  /** notify paired phones (Web Push) even when the app is closed */
  push: boolean;
  /** last detections, newest first (≤ 20, last 24 h) */
  recent?: SoundEvent[];
}

/** GET /tts/voices → { voices, default } */
export interface TtsVoice {
  name: string;
  lang: string;
  gender: 'female' | 'male' | null;
}
export interface TtsVoices {
  voices: TtsVoice[];
  default: string | null;
}

export type SoundTint = 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
/** `icon` is the shared-icon fallback (toasts); rows and pills draw <SoundGlyph> (local pawprint,
 *  washer, cracked pane, pram and smoke-detector glyphs — see glyphs.ts). */
export const SOUNDS: { kind: SoundKind; label: string; icon: IconName; tint: SoundTint; hint: string }[] = [
  { kind: 'doorbell', label: 'Doorbell', icon: 'door', tint: 'accent', hint: 'Chimes and ding-dongs' },
  { kind: 'knock', label: 'Knocking', icon: 'hand', tint: 'neutral', hint: 'Someone at the door' },
  { kind: 'alarm', label: 'Smoke alarm', icon: 'bell-ring', tint: 'bad', hint: 'Smoke and CO alarm beeps' },
  { kind: 'baby', label: 'Baby crying', icon: 'user', tint: 'cool', hint: 'Crying or fussing' },
  { kind: 'glass', label: 'Glass breaking', icon: 'warning', tint: 'cool', hint: 'A window or glass shattering' },
  { kind: 'dog', label: 'Dog barking', icon: 'speaker-wave', tint: 'warn', hint: 'Barking or howling' },
  { kind: 'appliance', label: 'Appliance beeps', icon: 'bell', tint: 'good', hint: 'Oven, microwave or washer done' },
];
export const soundMeta = (k: SoundKind) => SOUNDS.find((s) => s.kind === k) ?? SOUNDS[0];

/** target languages for live caption translation (AI, via /ai/ask topic `talkback.translate`) */
export const TRANSLATE_LANGS = [
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh', label: 'Chinese' },
] as const;
export type TranslateLang = (typeof TRANSLATE_LANGS)[number]['code'];
export const translateLabel = (c: string) => TRANSLATE_LANGS.find((l) => l.code === c)?.label ?? c;

/** "Microsoft Aria Online (Natural) - English (United States)" → "Aria" */
export function voiceName(full: string): string {
  const m = full.match(/^Microsoft\s+(\S+)/i);
  if (m) return m[1];
  return full.split(/\s+-\s+|\s*\(/)[0].trim() || full;
}

/** "Natural" for online neural voices, "Standard" for the classic desktop ones */
export function voiceQuality(full: string): 'Natural' | 'Standard' {
  return /online|natural|neural/i.test(full) ? 'Natural' : 'Standard';
}

const langNames = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }) : null;
/** "es-ES" → "Spanish (Spain)" */
export function langLabel(tag: string): string {
  try {
    return langNames?.of(tag) ?? tag;
  } catch {
    return tag;
  }
}
