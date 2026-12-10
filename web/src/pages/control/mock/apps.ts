// Mock for Apps & windows (+ GlazeWM workspaces).
import type { App, GlazeWorkspace, WindowInfo, WindowsState } from '$lib/types/desktop';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

const TILE: Record<string, [string, string]> = {
  // name → [background, glyph]   (mock icon art only)
  'Visual Studio Code': ['#1f7ad4', '‹›'],
  'Google Chrome': ['#e8eaed', 'G'],
  Spotify: ['#1db954', '♪'],
  Discord: ['#5865f2', 'D'],
  Terminal: ['#2b2b2b', '>_'],
  'File Explorer': ['#f5c04a', '▤'],
  Steam: ['#1b2838', 'S'],
  Obsidian: ['#3d3d46', 'O'],
  Figma: ['#1e1e1e', 'F'],
  Notion: ['#ffffff', 'N'],
  Slack: ['#4a154b', '#'],
  'Microsoft Edge': ['#0f7bcf', 'e'],
  Outlook: ['#0a64c2', 'O'],
  'Microsoft Teams': ['#4b53bc', 'T'],
  OBS: ['#302e31', '●'],
  'Armoury Crate': ['#c4122f', 'A'],
  'NVIDIA App': ['#76b900', 'N'],
  Blender: ['#e87d0d', 'B'],
  'Epic Games': ['#202020', 'E'],
  'Battle.net': ['#148eff', 'B'],
  Settings: ['#6b7280', '⚙'],
  Calculator: ['#3a3a3c', '='],
  Photos: ['#2f8fe0', '▲'],
  Paint: ['#e9a23b', 'P'],
  'Task Manager': ['#2f7d6b', '≋'],
  'Snipping Tool': ['#e04f5f', '✂'],
  Postman: ['#ff6c37', 'P'],
  Docker: ['#1d63ed', 'D'],
  VLC: ['#f08a00', '▶'],
  Ubuntu: ['#e95420', 'U'],
};
function icon(name: string): string {
  const [bg, g] = TILE[name] ?? ['#636366', name[0]];
  const light = /^#(e|f)/i.test(bg);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bg}"/><text x="32" y="42" font-family="system-ui,Segoe UI,sans-serif" font-size="${g.length > 1 ? 22 : 30}" font-weight="700" text-anchor="middle" fill="${light ? '#1c1c1e' : '#ffffff'}">${g.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</text></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}
const APPS: App[] = Object.keys(TILE)
  .sort((a, b) => a.localeCompare(b))
  .map((name) => ({ id: name.replace(/\W+/g, '.').toLowerCase() + '!App', name, icon_url: icon(name) }));

const EXE: Record<string, string> = {
  'Visual Studio Code': 'Code.exe', 'Google Chrome': 'chrome.exe', Spotify: 'Spotify.exe', Discord: 'Discord.exe', Terminal: 'WindowsTerminal.exe',
  'File Explorer': 'explorer.exe', Steam: 'steam.exe', Obsidian: 'Obsidian.exe', Figma: 'Figma.exe', Notion: 'Notion.exe', Slack: 'slack.exe',
};
let nextHwnd = 200000;
const win = (title: string, app: string, ws: string, extra: Partial<WindowInfo> = {}): WindowInfo & { ws: string } => ({
  id: nextHwnd++, title, app, exe: EXE[app] ?? app.replace(/\s/g, '') + '.exe', pid: 1000 + (nextHwnd % 9000), focused: false, minimized: false, maximized: false, icon_url: icon(app), ws, ...extra,
});
let wins: (WindowInfo & { ws: string })[] = [
  win('alwayson — control.ts — Visual Studio Code', 'Visual Studio Code', '1', { focused: true, maximized: true }),
  win('Pull requests · tobin/alwayson — Google Chrome', 'Google Chrome', '2'),
  win('Fan curve tuning notes — Obsidian', 'Obsidian', '2'),
  win('Spotify Premium', 'Spotify', '3'),
  win('#hardware — Discord', 'Discord', '3', { minimized: true }),
  win('PowerShell — bzminer', 'Terminal', '1'),
  win('Downloads — File Explorer', 'File Explorer', '4', { minimized: true }),
];
const WS_NAMES: Record<string, string | null> = { '1': 'code', '2': 'web', '3': 'chat', '4': 'files', '5': null };
let focusedWs = '1';
function windows(): WindowsState {
  const workspaces: GlazeWorkspace[] = Object.keys(WS_NAMES).map((name) => ({
    name, display_name: WS_NAMES[name], focused: name === focusedWs, displayed: name === focusedWs, window_count: wins.filter((w) => w.ws === name).length,
  }));
  return { windows: wins.map(({ ws: _ws, ...w }) => w), workspaces, glazewm: true };
}
function focusWin(id: number) {
  const w = wins.find((x) => x.id === id);
  if (!w) return;
  wins = wins.map((x) => ({ ...x, focused: x.id === id, minimized: x.id === id ? false : x.minimized }));
  focusedWs = w.ws;
}
function winAction(id: number, op: string) {
  const w = wins.find((x) => x.id === id);
  if (!w) throw new Error('That window is gone');
  if (op === 'focus' || op === 'restore') focusWin(id);
  if (op === 'close') wins = wins.filter((x) => x.id !== id);
  if (op === 'minimize') wins = wins.map((x) => (x.id === id ? { ...x, minimized: true, focused: false } : x));
  if (op === 'maximize') wins = wins.map((x) => (x.id === id ? { ...x, maximized: true, minimized: false } : x));
  later(() => publish('windows'));
  return { ok: true };
}
function launch(b: Body) {
  const app = APPS.find((a) => a.id === b.id) ?? APPS.find((a) => a.name.toLowerCase().includes(String(b.name ?? '#').toLowerCase()));
  if (!app) throw new Error('No app by that name');
  const existing = wins.find((w) => w.app === app.name);
  if (existing) focusWin(existing.id);
  else {
    const w = win(app.name, app.name, focusedWs);
    wins = [w, ...wins];
    focusWin(w.id);
  }
  later(() => publish('windows'), 700);
  return { ok: true, app: app.name };
}

export const topics = { windows };
export const cadence = { windows: 0 };
export const caps = { glazewm: true };
export const routes: MockRoute[] = [
  ['GET', /^\/apps$/, async (_b, _m, q) => (q.get('refresh') ? await sleep(500) : undefined, { apps: APPS })],
  ['POST', /^\/apps\/launch$/, (b) => launch(b)],
  ['GET', /^\/windows$/, () => windows()],
  ['POST', /^\/windows\/(\d+)\/(focus|close|minimize|maximize|restore)$/, (_b, m) => winAction(Number(m[1]), m[2])],
  ['GET', /^\/glazewm$/, () => ({ workspaces: windows().workspaces })],
  ['POST', /^\/glazewm\/workspace$/, (b) => ((focusedWs = String(b.name)), later(() => publish('windows')), { ok: true })],
];
export const actions: MockAction[] = [
  { id: 'apps.launch', title: 'Open app', args: { name: 'string' }, dangerous: false, run: (a) => launch(a) },
];
