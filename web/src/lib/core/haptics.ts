// Haptics.
//  - Android / Chromium: navigator.vibrate patterns, only inside user gestures, gated by the setting.
//  - iOS Safari has no Vibration API. A real user tap that toggles an <input type="checkbox" switch>
//    produces the system haptic tick (iOS 17.4+/18). <Pressable>, <Switch>, <Slider> and friends wrap
//    their hit area in a <label> bound to a hidden switch so the user's own tap buzzes natively.
//    `haptic()` additionally tries the programmatic label.click() fallback (works before iOS 26.4;
//    Apple reportedly patched it after). Haptics always accompany a visual change, never replace one.

import { settings } from './settings.svelte.js';

export type HapticKind = 'tick' | 'select' | 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error';

const PATTERNS: Record<HapticKind, number | number[]> = {
  tick: 10,
  select: 18,
  light: 12,
  medium: 22,
  heavy: 35,
  success: [30, 40, 30],
  warning: [40, 60, 40],
  error: [50, 30, 50, 30, 80],
};

export const isIOS =
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

/** Whether this device can produce haptics at all (for showing the setting). */
export const hapticsSupported = canVibrate || isIOS;

let fallbackLabel: HTMLLabelElement | null = null;
function iosFallback() {
  if (!fallbackLabel) {
    fallbackLabel = document.createElement('label');
    fallbackLabel.setAttribute('aria-hidden', 'true');
    fallbackLabel.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);opacity:0;pointer-events:none';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    fallbackLabel.appendChild(input);
    document.body.appendChild(fallbackLabel);
  }
  fallbackLabel.click();
}

/**
 * True while the page has transient user activation (a tap/keypress within the last few seconds).
 * Browsers without the UserActivation API (older Safari) report true and rely on their own gating.
 */
export function hasUserActivation(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return ua ? ua.isActive : true;
}

/**
 * Fire a haptic for a user-initiated action. No-ops outside a user activation, so haptics fired from
 * mounts, effects or background state changes (a sheet opened by URL, an error arriving late) are
 * silently dropped instead of tripping Chrome's "Blocked call to navigator.vibrate".
 * @param native pass true when the tap already toggled a native switch (iOS buzzed by itself).
 */
export function haptic(kind: HapticKind = 'tick', native = false) {
  if (!settings.current.haptics) return;
  if (!hasUserActivation()) return;
  if (canVibrate) {
    try {
      navigator.vibrate(PATTERNS[kind]);
    } catch {
      /* not allowed outside a gesture */
    }
    return;
  }
  if (isIOS && !native) {
    try {
      iosFallback();
    } catch {
      /* ignore */
    }
  }
}

let uid = 0;
/** Unique id for a label/switch pair. */
export const hapticId = () => `ao-h${++uid}`;

/** Svelte action for the hidden haptic input: marks it as an iOS switch. */
export function hapticSwitch(node: HTMLInputElement) {
  node.setAttribute('switch', '');
  node.type = 'checkbox';
  node.tabIndex = -1;
  node.setAttribute('aria-hidden', 'true');
}
