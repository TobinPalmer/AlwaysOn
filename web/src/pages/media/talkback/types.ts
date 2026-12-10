// Talk & Listen: shapes for live captions, sound detection and TTS voices.
// Captions / sound events are proposed additions to /stream/mic (text frames next to the PCM);
// /tts/voices + /speak are real (docs/API.md); /mic/alerts is a proposed endpoint.

import type { IconName } from '$lib/ui/icons';

export type TalkMode = 'off' | 'connecting' | 'listening' | 'talking' | 'error';

export type SoundKind = 'doorbell' | 'baby' | 'alarm' | 'glass' | 'dog';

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

/** GET/PUT /mic/alerts */
export interface MicAlerts {
  alerts: Record<SoundKind, boolean>;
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

export const SOUNDS: { kind: SoundKind; label: string; icon: IconName }[] = [
  { kind: 'doorbell', label: 'Doorbell', icon: 'door' },
  { kind: 'baby', label: 'Baby crying', icon: 'bed' },
  { kind: 'alarm', label: 'Smoke alarm', icon: 'bell-ring' },
  { kind: 'glass', label: 'Glass breaking', icon: 'window' },
  { kind: 'dog', label: 'Dog barking', icon: 'speaker-wave' },
];
export const soundMeta = (k: SoundKind) => SOUNDS.find((s) => s.kind === k) ?? SOUNDS[0];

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
