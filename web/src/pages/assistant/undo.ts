// How to reverse an action the assistant ran. The reversal is computed from live state captured
// *before* the action runs (perf mode, volume, miner, media, brightness, VPN), so "Undo" puts things
// back exactly as they were. Actions without a safe inverse return undefined (no Undo offered).

import { topic } from '$lib/core/live.svelte.js';
import type { PerfState } from '$lib/types/system';
import type { AudioState, DisplayState, MediaState } from '$lib/types/desktop';
import type { MinerStatus } from '$lib/types/miner';

export interface Undo {
  action: string;
  args: Record<string, unknown>;
  title: string;
}

export interface Snapshot {
  perfMode?: string;
  volume?: number;
  muted?: boolean;
  mining?: boolean;
  playing?: boolean;
  brightness?: number | null;
  vpn?: boolean;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Current values of everything an assistant action may change. Safe to call outside effects. */
export function snapshot(): Snapshot {
  const perf = topic<PerfState>('perf').value;
  const audio = topic<AudioState>('audio').value;
  const miner = topic<MinerStatus>('miner').value;
  const media = topic<MediaState>('media').value;
  const display = topic<DisplayState>('display').value;
  const vpn = topic<{ connected?: boolean }>('vpn').value;
  return {
    perfMode: perf?.mode ?? undefined,
    volume: audio?.volume,
    muted: audio?.muted,
    mining: miner ? miner.state === 'mining' || miner.state === 'starting' : undefined,
    playing: media?.active ? media.playing : undefined,
    brightness: display?.brightness,
    vpn: vpn?.connected,
  };
}

/** The inverse of `action(args)` given the state before it ran, or undefined if it can't be undone. */
export function reversal(action: string, args: Record<string, unknown>, s: Snapshot): Undo | undefined {
  switch (action) {
    case 'perf.set_mode':
      if (!s.perfMode || s.perfMode === args.mode) return;
      return { action, args: { mode: s.perfMode }, title: `Back to ${cap(s.perfMode)}` };
    case 'audio.set_volume':
      if (s.volume == null) return;
      return { action, args: { value: s.volume }, title: `Volume back to ${Math.round(s.volume * 100)}%` };
    case 'audio.mute':
      return { action, args: {}, title: s.muted ? 'Mute again' : 'Unmute' };
    case 'display.set_brightness':
      if (s.brightness == null) return;
      return { action, args: { value: s.brightness }, title: `Brightness back to ${Math.round(s.brightness * 100)}%` };
    case 'miner.stop':
      return s.mining === false ? undefined : { action: 'miner.start', args: {}, title: 'Start miner again' };
    case 'miner.start':
      return s.mining === true ? undefined : { action: 'miner.stop', args: {}, title: 'Stop miner again' };
    case 'media.pause':
      return s.playing ? { action: 'media.toggle', args: {}, title: 'Resume playback' } : undefined;
    case 'media.toggle':
      return { action: 'media.toggle', args: {}, title: s.playing ? 'Resume playback' : 'Pause again' };
    case 'media.next':
      return { action: 'media.previous', args: {}, title: 'Previous track' };
    case 'vpn.connect':
      return s.vpn ? undefined : { action: 'vpn.disconnect', args: {}, title: 'Disconnect VPN' };
    case 'vpn.disconnect':
      return s.vpn === false ? undefined : { action: 'vpn.connect', args: {}, title: 'Reconnect VPN' };
    default:
      return;
  }
}
