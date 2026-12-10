// Presentation helpers shared by the Computers screen, its cards and the sidebar.
import { computers, platformName, type Computer, type ComputerStatus } from '$lib/core/computers.svelte.js';
import { hub } from '$lib/core/live.svelte.js';
import { ago } from '$lib/core/format';

export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

export interface Presence {
  tone: Tone;
  /** "Online" / "Offline" / "Checking…" / "Needs pairing" */
  label: string;
  online: boolean;
  /** "Last seen 12 min ago" (offline), null otherwise */
  seen: string | null;
}

/** Reachability of `c`, preferring the live socket for the computer on screen. */
export function presence(c: Computer, now = Date.now()): Presence {
  const st: ComputerStatus | undefined = computers.status[c.id];
  const active = c.id === computers.activeId && !computers.overview;
  const seen = c.lastSeen ? `Last seen ${ago(c.lastSeen, Math.max(now, c.lastSeen))}` : 'Not seen yet';
  if (st?.state === 'unpaired') return { tone: 'warn', label: 'Needs pairing', online: false, seen: null };
  if (active && hub.status === 'live') return { tone: 'good', label: 'Online', online: true, seen: null };
  if (st?.state === 'online') return { tone: 'good', label: 'Online', online: true, seen: null };
  if (st?.state === 'offline') return { tone: 'neutral', label: 'Offline', online: false, seen };
  return { tone: 'neutral', label: 'Checking…', online: false, seen: null };
}

/** "macOS · Laptop" */
export function kindLine(c: Computer): string {
  const form = c.form === 'desktop' ? 'Desktop' : c.form === 'laptop' ? 'Laptop' : null;
  return [platformName(c.platform), form].filter(Boolean).join(' · ');
}

/** "macbook-pro.tail4c2e.ts.net" */
export function hostOf(c: Computer): string {
  try {
    return new URL(c.url).host;
  } catch {
    return c.url;
  }
}
