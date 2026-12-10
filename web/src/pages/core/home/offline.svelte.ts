// Home's view of "is the PC reachable, and when did we last hear from it" — shared by the header status
// line, the OfflineBanner and the Briefing so all three tell the same story.
//
//   homeOffline(demo)   true while the PC is unreachable (or the ?offline=1 demo)
//   lastSeenAt(demo)    epoch ms of the last frame from the PC (the last successful poll/push)
//
// Demo: ?offline=1 forces the offline UI while the mock hub is actually live, so "last seen" is pinned
// to a stable moment 4 minutes before the app loaded instead of the (constantly updating) last frame.

import { hub } from '$lib/core/live.svelte.js';

const DEMO_LAST_SEEN = Date.now() - 4 * 60_000;

export function homeOffline(demo: boolean): boolean {
  // a single dropped socket reconnects within a second or two: only call it offline after a few failures
  return demo || hub.status === 'offline' || (hub.status === 'reconnecting' && hub.attempts >= 3);
}

export function lastSeenAt(demo: boolean): number {
  return demo && hub.status === 'live' ? DEMO_LAST_SEEN : hub.lastFrame;
}
