// Installed apps/games (names + icons) shared by Miner home (held hero), Miner Settings and the app
// picker. Backend gap: GET /apps/installed?kind=game → {apps:[{id,name,exe,source,icon_url,last_played_ms}]}.
// Fetched once per session; older agents without the endpoint fall back to prettified exe names.

import { api } from '$lib/core/api';

export interface InstalledApp {
  id: string;
  name: string;
  exe: string;
  source: 'steam' | 'xbox' | 'epic' | string;
  icon_url: string | null;
  last_played_ms: number | null;
}

let byExe = $state<Record<string, InstalledApp>>({});
let loaded = $state(false);
let ok = $state(true);
let inflight: Promise<void> | null = null;

/** Load (once) the installed-games list; safe to call from many components. */
export function loadInstalled(): Promise<void> {
  if (loaded) return Promise.resolve();
  inflight ??= api
    .get<{ apps: InstalledApp[] }>('/apps/installed', { query: { kind: 'game' }, retries: 0 })
    .then((r) => {
      byExe = Object.fromEntries(r.apps.map((a) => [a.exe.toLowerCase(), a]));
    })
    .catch(() => {
      ok = false;
    })
    .finally(() => {
      loaded = true;
      inflight = null;
    });
  return inflight;
}

export const installed = {
  get all(): InstalledApp[] {
    return Object.values(byExe);
  },
  get loaded() {
    return loaded;
  },
  /** false when the agent lacks /apps/installed */
  get ok() {
    return ok;
  },
};

/** "eldenring.exe" → "Eldenring" */
// common non-game apps the schedule suggestion can name (the installed list is games only)
const KNOWN: Record<string, string> = { 'ms-teams.exe': 'Microsoft Teams', 'teams.exe': 'Microsoft Teams', 'zoom.exe': 'Zoom', 'discord.exe': 'Discord', 'obs64.exe': 'OBS Studio', 'resolve.exe': 'DaVinci Resolve', 'premiere pro.exe': 'Premiere Pro', 'blender.exe': 'Blender' };
export const prettyExe = (exe: string) => KNOWN[exe.toLowerCase()] ?? exe.replace(/\.exe$/i, '').replace(/^./, (ch) => ch.toUpperCase());
export const appOf = (exe: string): InstalledApp | undefined => byExe[exe.toLowerCase()];
/** Friendly name: installed-app name ("ELDEN RING") or the prettified exe. */
export const appName = (exe: string) => appOf(exe)?.name ?? prettyExe(exe);
export const appIcon = (exe: string) => appOf(exe)?.icon_url ?? null;
