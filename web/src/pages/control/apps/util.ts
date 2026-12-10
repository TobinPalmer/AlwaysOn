// Small helpers shared by the Apps page pieces.
import { authedUrl } from '$lib/core/api';
import type { GlazeWorkspace, WindowInfo } from '$lib/types/desktop';

/** `<img src>` for an agent icon URL (`/api/v1/windows/icon?pid=`, `/apps/icon?id=`): adds the token. */
export function iconSrc(u: string | null | undefined, size = 64): string {
  if (!u) return '';
  return u.startsWith('data:') || u.startsWith('blob:') || u.startsWith('http') ? u : authedUrl(u, { size });
}

/** "Visual Studio Code" → "VS Code" (subtitles, chips, toasts) */
export const shortApp = (name: string) =>
  name.replace('Visual Studio Code', 'VS Code').replace('Google Chrome', 'Chrome').replace('Microsoft Edge', 'Edge').replace('File Explorer', 'Explorer');

/** Launcher label: the name people actually say ("Microsoft Edge" → "Edge"), wraps to two lines at most */
const TILE: Record<string, string> = {
  'visual studio code': 'VS Code',
  'google chrome': 'Chrome',
  'microsoft edge': 'Edge',
  'microsoft teams': 'Teams',
  'microsoft store': 'Store',
  'windows terminal': 'Terminal',
  'file explorer': 'Explorer',
  'epic games launcher': 'Epic Games',
  'nvidia app': 'NVIDIA',
  'task manager': 'Task Manager',
};
export const tileName = (name: string) => TILE[name.toLowerCase()] ?? name.replace(/^Microsoft /, '');

/**
 * Window title without the app suffix Windows apps append ("Pull requests — Google Chrome" →
 * "Pull requests") and without an unsaved-changes dot, for lines that already name the app.
 * Falls back to the app name when nothing else is left.
 */
export function bareTitle(title: string, app: string): string {
  const t = title.replace(/^\s*[●•*]\s*/, '').trim();
  if (!t || t.toLowerCase() === app.toLowerCase()) return app;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = [...new Set([app, shortApp(app), app.replace(/^(Google|Microsoft|Mozilla) /, '')])].map(esc).join('|');
  const bare = t.replace(new RegExp(`\\s+[—–-]\\s+(?:${names})\\s*$`, 'i'), '').trim();
  return bare || app;
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "Workspace 2 · web" */
export function wsLabel(name: string | null | undefined, spaces: GlazeWorkspace[] | null | undefined): string {
  if (!name) return '';
  const s = spaces?.find((x) => x.name === name);
  return s?.display_name ? `${name} · ${s.display_name}` : name;
}

/**
 * Monitor index for each displayed workspace (GlazeWM shows one workspace per monitor). The agent
 * doesn't report monitors yet, so displayed workspaces in name order stand in for monitors 1..n.
 */
export function monitors(spaces: GlazeWorkspace[] | null | undefined): { index: number; workspace: string }[] {
  return (spaces ?? [])
    .filter((s) => s.displayed)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((s, index) => ({ index, workspace: s.name }));
}

export const sameApp = (w: WindowInfo, appName: string) => w.app.toLowerCase() === appName.toLowerCase();
