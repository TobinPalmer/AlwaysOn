// Alert inbox state shared by More (unread badge), Settings › Notifications (link) and the Alerts page.
// Alerts = warning/error timeline entries (GET /timeline?level=warning,error + live `timeline` emits).
// "Read" is per phone: the newest alert timestamp this phone has seen, kept in localStorage
// (the agent has no per-device ack yet — backend gap).

import { getTimeline, needsAttention } from '$lib/core/timeline';
import { on } from '$lib/core/live.svelte';
import type { TimelineEntry } from '$lib/types/core';
import type { IconName } from '$lib/ui/icons';

const KEY = 'ao.inbox.seen';
const DAY = 86_400_000;

function readSeen(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (v > 0) return v;
  } catch {
    /* private mode */
  }
  // first launch: treat the last day as new so the inbox isn't empty-but-silent
  return Date.now() - DAY;
}

class Inbox {
  /** newest alert ts this phone has seen */
  seen = $state(readSeen());
  /** unread warning/error alerts (ts > seen), capped at 99 */
  unread = $state(0);
  /** any error among the unread */
  urgent = $state(false);
  #loading: Promise<void> | null = null;
  #last = 0;

  /** Refresh the unread count (coalesced; at most every 20 s unless forced). */
  refresh(force = false): Promise<void> {
    if (this.#loading) return this.#loading;
    if (!force && Date.now() - this.#last < 20_000) return Promise.resolve();
    this.#loading = getTimeline({ level: ['warning', 'error'], since: this.seen, limit: 100 })
      .then((es) => {
        const fresh = es.filter((e) => e.ts > this.seen && needsAttention(e.level));
        this.unread = Math.min(99, fresh.length);
        this.urgent = fresh.some((e) => e.level === 'error');
        this.#last = Date.now();
      })
      .catch(() => {})
      .finally(() => (this.#loading = null));
    return this.#loading;
  }

  /** Mark everything up to `ts` as read. */
  markSeen(ts = Date.now()) {
    if (ts <= this.seen) return;
    this.seen = ts;
    this.unread = 0;
    this.urgent = false;
    try {
      localStorage.setItem(KEY, String(ts));
    } catch {
      /* private mode */
    }
  }

  /** Live: bump the count when the PC raises a new warning/error. Returns unsubscribe. */
  watch(): () => void {
    return on<TimelineEntry>('timeline', (d) => {
      if (!d || !needsAttention(d.level) || d.ts <= this.seen) return;
      this.unread = Math.min(99, this.unread + 1);
      if (d.level === 'error') this.urgent = true;
    });
  }
}

export const inbox = new Inbox();

/** Where an alert from a timeline source should take you. */
export const SOURCE_ROUTE: Record<string, string> = {
  miner: 'miner',
  packages: 'packages',
  network: 'network',
  battery: 'battery',
  power: 'power',
  perf: 'performance',
  processes: 'processes',
  camera: 'camera',
  mic: 'talkback',
  screen: 'screen',
  files: 'files',
  auth: 'settings/devices',
  agent: 'settings/agent',
  automations: 'automations',
  vpn: 'vpn',
  airpods: 'airpods',
};

export const SOURCE_LABEL: Record<string, string> = {
  miner: 'Miner',
  packages: 'Updates',
  network: 'Network',
  battery: 'Battery',
  power: 'Power',
  perf: 'Performance',
  processes: 'Processes',
  camera: 'Camera',
  mic: 'Microphone',
  screen: 'Screen',
  files: 'Files',
  auth: 'Security',
  agent: 'Agent',
  ai: 'Assistant',
  reliability: 'Reliability',
  automations: 'Automations',
  system: 'System',
};

export const SOURCE_ICON: Record<string, IconName> = {
  miner: 'pickaxe',
  packages: 'package',
  network: 'network',
  battery: 'battery',
  power: 'power',
  perf: 'gauge',
  processes: 'activity',
  camera: 'camera',
  mic: 'mic',
  screen: 'screen',
  files: 'folder',
  auth: 'shield',
  agent: 'server',
  ai: 'sparkle',
  reliability: 'warning',
  automations: 'automation',
  system: 'cpu',
};
