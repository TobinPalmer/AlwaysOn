// Reduced-motion gate for the editor's svelte/transition + animate durations (same rule as Shortcuts.svelte).
import { settings } from '$lib/core/settings.svelte.js';

/** `ms` normally, 0 when the user asked for reduced motion. */
export const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
