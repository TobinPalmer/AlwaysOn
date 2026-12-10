// Types for the control "extras": display (per-monitor brightness / refresh / HDR, MUX),
// keyboard lighting (Aura + AniMe Matrix / Slash lid lighting) and the shared helpers the pages,
// the entry rows and the AI plans use. Everything beyond `brightness` on GET /display is a
// proposed agent extension (see the extras report) — the pages degrade to brightness-only.
import type { GpuMode, PerfState } from '$lib/types/system';

export interface DisplayMonitor {
  id: string;
  name: string;
  internal: boolean;
  primary: boolean;
  width: number;
  height: number;
  /** diagonal in inches, null when EDID doesn't say */
  size_in: number | null;
  panel: 'OLED' | 'IPS' | 'VA' | 'TN' | 'Mini LED' | null;
  /** 0..1; null when the monitor can't be dimmed (no WMI / DDC-CI) */
  brightness: number | null;
  brightness_via: 'wmi' | 'ddc' | null;
  /** current refresh rate (Hz) */
  hz: number;
  /** refresh rates the current resolution supports, ascending */
  modes: number[];
  /** variable refresh rate name, e.g. "G-SYNC" / "FreeSync", null when none */
  vrr: string | null;
  hdr_supported: boolean;
  hdr: boolean;
  /** ASUS "panel power saver": drop to 60 Hz on battery. null when not offered (externals) */
  auto_hz: boolean | null;
}

export interface AdvancedOptimus {
  supported: boolean;
  enabled: boolean;
}

/** GET /display. `brightness` is the real (shipping) field; the rest is the proposed superset. */
export interface DisplayConfig {
  brightness: number | null;
  monitors?: DisplayMonitor[];
  advanced_optimus?: AdvancedOptimus | null;
}

export type PerfLite = PerfState & { gpu_mode_pending?: GpuMode | null; pending_restart?: boolean };

// ------------------------------------------------------------------ lighting

export type AuraMode = 'static' | 'breathing' | 'cycle' | 'rainbow' | 'strobe' | 'off';
export type AuraSpeed = 'slow' | 'medium' | 'fast';
/** 0 = off, 1 = low, 2 = medium, 3 = high (the ASUS keyboard backlight levels) */
export type AuraLevel = 0 | 1 | 2 | 3;

export interface LidAnimation {
  id: string;
  label: string;
}

export interface LidLighting {
  /** AniMe Matrix (dot-matrix lid, older Zephyrus) or Slash (LED strip, 2024 Zephyrus) */
  kind: 'anime' | 'slash';
  enabled: boolean;
  animation: string;
  animations: LidAnimation[];
  /** 1 = low, 2 = medium, 3 = high */
  brightness: 1 | 2 | 3;
  /** turn off automatically on battery */
  battery_off: boolean;
}

export interface LightingState {
  supported: boolean;
  /** 1 = single zone, 4 = four-zone, 'per-key' */
  zones: 1 | 4 | 'per-key';
  mode: AuraMode;
  modes: AuraMode[];
  /** #rrggbb, used by static / breathing / strobe */
  color: string;
  brightness: AuraLevel;
  speed: AuraSpeed;
  /** turn the backlight off on battery */
  battery_off: boolean;
  lid: LidLighting | null;
}

export const AURA_META: Record<AuraMode, { label: string; animated: boolean; colored: boolean; blurb: string }> = {
  static: { label: 'Static', animated: false, colored: true, blurb: 'One steady colour.' },
  breathing: { label: 'Breathing', animated: true, colored: true, blurb: 'Fades slowly in and out.' },
  cycle: { label: 'Color Cycle', animated: true, colored: false, blurb: 'The whole deck moves through the spectrum.' },
  rainbow: { label: 'Rainbow', animated: true, colored: false, blurb: 'A wave of colour sweeps across the keys.' },
  strobe: { label: 'Strobe', animated: true, colored: true, blurb: 'Quick flashes. Can be distracting.' },
  off: { label: 'Off', animated: false, colored: false, blurb: 'Backlight off.' },
};

export const LEVEL_LABEL = ['Off', 'Low', 'Medium', 'High'] as const;
export const SPEED_LABEL: Record<AuraSpeed, string> = { slow: 'Slow', medium: 'Medium', fast: 'Fast' };

// ------------------------------------------------------------------ colour helpers

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0xffffff;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** hue 0..360 (full saturation / value) → #rrggbb */
export function hueToHex(h: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return rgbToHex(f(5), f(3), f(1));
}
/** #rrggbb → {h 0..360, s 0..1, v 0..1} */
export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const [r, g, b] = hexToRgb(hex).map((x) => x / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}
/** low-saturation colours read as "white" on RGB keyboards */
export const isNeutral = (hex: string) => hexToHsv(hex).s < 0.18;

/** Friendly colour name for summaries / VoiceOver ("Red", "Ice blue", …). */
export function colorName(hex: string): string {
  const { h, s, v } = hexToHsv(hex);
  if (v < 0.15) return 'Black';
  if (s < 0.18) return 'White';
  const names: [number, string][] = [
    [12, 'Red'], [35, 'Orange'], [52, 'Amber'], [68, 'Yellow'], [95, 'Lime'], [150, 'Green'], [175, 'Mint'],
    [195, 'Cyan'], [215, 'Ice blue'], [245, 'Blue'], [275, 'Indigo'], [300, 'Violet'], [330, 'Magenta'], [348, 'Pink'], [361, 'Red'],
  ];
  return names.find(([max]) => h < max)?.[1] ?? 'Red';
}

// ------------------------------------------------------------------ AI plans

/** What the display optimiser proposes (parsed from the ```json block of the streamed answer). */
export type DisplayChange =
  | { kind: 'brightness'; monitor: string; value: number }
  | { kind: 'refresh'; monitor: string; hz: number }
  | { kind: 'hdr'; monitor: string; on: boolean }
  | { kind: 'auto_hz'; monitor: string; enabled: boolean }
  | { kind: 'mux'; mode: GpuMode };

export interface LightingLook {
  mode: AuraMode;
  color: string;
  brightness: AuraLevel;
  speed: AuraSpeed;
  name?: string;
}

/** Split a streamed answer into prose + the trailing ```json plan (hidden while it streams in). */
export function splitPlan<T>(text: string): { prose: string; plan: T | null } {
  const at = text.indexOf('```');
  if (at < 0) return { prose: text.replace(/`{1,2}\s*$/, '').trim(), plan: null };
  const prose = text.slice(0, at).trim();
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text.slice(at));
  if (!m) return { prose, plan: null };
  try {
    return { prose, plan: JSON.parse(m[1]) as T };
  } catch {
    return { prose, plan: null };
  }
}
