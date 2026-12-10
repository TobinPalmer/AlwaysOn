// The PC's displays (GET /screen/monitors), fetched once per session and shared by the display
// mini-map, the move menus and Live View. Empty list = unknown (older agent / no screen capture);
// callers then fall back to `monitors(spaces)` (one display per displayed GlazeWM workspace).
import { api } from '$lib/core/api';
import type { GlazeWorkspace, Monitor } from '$lib/types/desktop';
import { monitors } from './util';

let list = $state<Monitor[] | null>(null);
let asked = false;

export function loadDisplays() {
  if (asked) return;
  asked = true;
  api
    .get<{ monitors: Monitor[] }>('/screen/monitors', { retries: 0, timeoutMs: 8000 })
    .then((r) => (list = [...(r?.monitors ?? [])].sort((a, b) => a.index - b.index)))
    .catch(() => (list = []));
}

export interface Display {
  index: number;
  /** "LG ULTRAGEAR" (or "Display 2" when the agent doesn't report names) */
  name: string;
  /** GlazeWM workspace currently shown there */
  workspace: string | null;
  primary: boolean;
  /** layout rect in desktop coordinates (synthesized side by side when unknown) */
  x: number;
  y: number;
  width: number;
  height: number;
}

const nice = (n: string) => (/^[A-Z0-9 \-]+$/.test(n) && n.length > 3 ? n.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\bLg\b/, 'LG') : n);

/** Displays merged with the GlazeWM workspace each one shows. */
export function displaysFor(spaces: GlazeWorkspace[] | null | undefined): Display[] {
  const mons = monitors(spaces);
  const known = list ?? [];
  const n = Math.max(known.length, mons.length);
  const out: Display[] = [];
  for (let i = 0; i < n; i++) {
    const m = known.find((k) => k.index === i);
    out.push({
      index: i,
      name: m?.name ? nice(m.name) : `Display ${i + 1}`,
      workspace: mons.find((x) => x.index === i)?.workspace ?? null,
      primary: m?.primary ?? i === 0,
      x: m?.x ?? i * 2600,
      y: m?.y ?? 0,
      width: m?.width ?? 2560,
      height: m?.height ?? 1440,
    });
  }
  return out;
}

export const displayLabel = (d: Display) => `Display ${d.index + 1}`;
