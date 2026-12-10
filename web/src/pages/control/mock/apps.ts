// Mock for Apps & windows (+ GlazeWM workspaces, layouts, thumbnails, per-window usage, GPU
// processes and the apps.* AI topics). Helpers from $lib/mock/ext are only touched inside
// functions (ext.ts imports this module eagerly through control.ts → circular import).
import type { App, GlazeWorkspace, WindowInfo, WindowsState } from '$lib/types/desktop';
import type { Proposal } from '$lib/types/ai';
import type { Body, MockAction, MockRaw, MockRoute } from '$lib/mock/ext';
import * as X from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { transport } from '$lib/core/transport';
import { APP_NAMES, appIcon, windowThumb } from '../apps/mockart';

const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const jit = (v: number, f = 0.08) => v * (1 + (Math.random() * 2 - 1) * f);

// ------------------------------------------------------------------ apps

const APPS: App[] = [...APP_NAMES].sort((a, b) => a.localeCompare(b)).map((name) => ({ id: name.replace(/\W+/g, '.').toLowerCase() + '!App', name, icon_url: appIcon(name) }));

// Demo launch history so Suggested shows real reasons ("Usually opened around 9 PM", "Opened with
// Discord") on a fresh mock install. Same key/shape as apps/history.svelte.ts; only written once.
(function seedLaunches() {
  try {
    if (typeof localStorage === 'undefined' || localStorage.getItem('ao.apps.launches')) return;
    const id = (n: string) => n.replace(/\W+/g, '.').toLowerCase() + '!App';
    const at = (daysAgo: number, h: number, m: number) => {
      const d = new Date();
      d.setDate(d.getDate() - daysAgo);
      d.setHours(h, m, 0, 0);
      return d.getTime();
    };
    const L: Record<string, number[]> = {};
    const add = (n: string, t: number) => (L[id(n)] ??= []).push(t);
    [[1, 21, 4], [2, 20, 52], [3, 21, 9], [4, 20, 58], [5, 21, 2], [6, 21, 11]].forEach(([d, h, m]) => add('OBS Studio', at(d, h, m)));
    [[1, 19, 30], [2, 18, 10], [4, 20, 40]].forEach(([d, h, m]) => { add('Discord', at(d, h, m)); add('Battle.net', at(d, h, m + 3)); });
    [[1, 9, 0], [2, 14, 0], [3, 17, 30], [5, 11, 0]].forEach(([d, h, m]) => add('Notion', at(d, h, m)));
    add('Blender', at(2, 16, 20));
    for (const k in L) L[k].sort((a, b) => a - b);
    localStorage.setItem('ao.apps.launches', JSON.stringify(L));
  } catch { /* storage unavailable */ }
})();

const EXE: Record<string, string> = {
  'Visual Studio Code': 'Code.exe', 'Google Chrome': 'chrome.exe', Spotify: 'Spotify.exe', Discord: 'Discord.exe', Terminal: 'WindowsTerminal.exe', 'File Explorer': 'explorer.exe',
  Steam: 'steam.exe', Obsidian: 'Obsidian.exe', Figma: 'Figma.exe', Notion: 'Notion.exe', Slack: 'slack.exe', 'OBS Studio': 'obs64.exe', Notepad: 'notepad.exe', 'Microsoft Edge': 'msedge.exe',
};
/** launch → first window (ms); null = tray app, never opens a window */
const DELAY: Record<string, number | null> = { 'Armoury Crate': null, Steam: 3400, 'OBS Studio': 2600, Blender: 4200, 'Battle.net': 3800, 'Epic Games': 3600, Figma: 2400 };
const FIRST_TITLE: Record<string, string> = {
  'Google Chrome': 'New Tab — Google Chrome', 'Visual Studio Code': 'Welcome — Visual Studio Code', 'OBS Studio': 'OBS 31.0.2 — Profile: Streaming — Scenes: Desk', Spotify: 'Spotify Premium',
  Terminal: 'PowerShell', Notepad: 'Untitled - Notepad', Steam: 'Steam', Discord: 'Friends — Discord', 'File Explorer': 'Home — File Explorer', Calculator: 'Calculator', Settings: 'Settings',
};
/** idle resource profile per app: [mem MB, cpu %, gpu %] */
const COST: Record<string, [number, number, number]> = {
  'Google Chrome': [3400, 2.1, 9], 'Visual Studio Code': [1400, 3.2, 2], Figma: [1240, 1.4, 6], Steam: [640, 0.4, 4], Discord: [720, 0.8, 3], Spotify: [380, 0.6, 1], Obsidian: [410, 0.2, 1],
  'OBS Studio': [520, 6.5, 14], Terminal: [96, 0.4, 0], 'File Explorer': [120, 0.1, 0], Notepad: [40, 0, 0], Blender: [1800, 4, 22], 'Microsoft Teams': [900, 1.2, 3], Slack: [620, 0.6, 2],
};

// ------------------------------------------------------------------ windows

interface MW extends WindowInfo {
  workspace: string | null;
  mem: number;
  cpu: number;
  gpu: number;
  /** last time the window had focus (ms) */
  seen: number;
}
let nextHwnd = 0x3a0f2;
let nextPid = 21400;
const ago = (min: number) => Date.now() - min * 60_000;
function mk(title: string, app: string, workspace: string | null, extra: Partial<MW> = {}): MW {
  const [mem, cpu, gpu] = COST[app] ?? [260, 0.3, 1];
  return {
    id: (nextHwnd += 0x1a6), title, app, exe: EXE[app] ?? app.replace(/\W/g, '') + '.exe', pid: (nextPid += 4 * (3 + Math.floor(Math.random() * 40))),
    focused: false, minimized: false, maximized: false, icon_url: appIcon(app), workspace, mem: mem * MB, cpu, gpu, seen: Date.now(), ...extra,
  };
}
let wins: MW[] = [
  mk('● control.ts — alwayson — Visual Studio Code', 'Visual Studio Code', '1', { focused: true, maximized: true, seen: Date.now() }),
  mk('PowerShell — bzminer', 'Terminal', '1', { seen: ago(25) }),
  mk('Pull requests · tobin/alwayson — Google Chrome', 'Google Chrome', '2', { seen: ago(12) }),
  mk('Fan curve tuning — Vault — Obsidian', 'Obsidian', '2', { seen: ago(95) }),
  mk('AlwaysOn iOS kit — Figma', 'Figma', '2', { seen: ago(190) }),
  mk('Daft Punk - Instant Crush', 'Spotify', '3', { seen: ago(40) }),
  mk('#hardware | Tinkerers — Discord', 'Discord', '3', { minimized: true, seen: ago(18) }),
  mk('Downloads — File Explorer', 'File Explorer', '4', { minimized: true, seen: ago(300) }),
  mk('*todo.txt - Notepad', 'Notepad', '4', { seen: ago(140) }),
  mk('Steam', 'Steam', '5', { seen: ago(420) }),
];
const WS_NAMES: Record<string, string | null> = { '1': 'code', '2': 'web', '3': 'chat', '4': 'files', '5': 'games', '6': null };
const WS_MON: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 1, '5': 1, '6': 1 };
let focusedWs = '1';
const shown: Record<number, string> = { 0: '1', 1: '4' };

const pub = (ms = 60) => later(() => X.publish('windows'), ms);
function windows(): WindowsState {
  const workspaces: GlazeWorkspace[] = Object.keys(WS_NAMES).map((name) => ({
    name, display_name: WS_NAMES[name], focused: name === focusedWs, displayed: shown[WS_MON[name]] === name, window_count: wins.filter((w) => w.workspace === name).length,
  }));
  return { windows: wins.map(({ mem: _m, cpu: _c, gpu: _g, seen: _s, ...w }) => w), workspaces, glazewm: true };
}
function showWs(name: string) {
  focusedWs = name;
  shown[WS_MON[name] ?? 0] = name;
}
function focusWin(id: number) {
  const w = wins.find((x) => x.id === id);
  if (!w) return;
  wins = wins.map((x) => (x.id === id ? { ...x, focused: true, minimized: false, seen: Date.now() } : { ...x, focused: false }));
  if (w.workspace) showWs(w.workspace);
}
const get = (id: number) => wins.find((x) => x.id === id) ?? X.fail(404, 'That window has closed');
function winAction(id: number, op: string) {
  get(id);
  if (op === 'focus' || op === 'restore') {
    focusWin(id);
    if (op === 'restore') wins = wins.map((x) => (x.id === id ? { ...x, maximized: false } : x));
  }
  if (op === 'close') {
    wins = wins.filter((x) => x.id !== id);
    if (!wins.some((w) => w.focused) && wins.length) {
      const next = wins.find((w) => w.workspace === focusedWs && !w.minimized);
      if (next) focusWin(next.id);
    }
  }
  if (op === 'minimize') wins = wins.map((x) => (x.id === id ? { ...x, minimized: true, focused: false } : x));
  if (op === 'maximize') wins = wins.map((x) => (x.id === id ? { ...x, maximized: true, minimized: false } : x));
  pub();
  return { ok: true };
}
function moveWin(id: number, b: Body) {
  const w = get(id);
  let ws = b.workspace != null ? String(b.workspace) : null;
  if (ws == null && b.monitor != null) ws = shown[Number(b.monitor)] ?? null;
  if (!ws || !(ws in WS_NAMES)) X.fail(400, 'Unknown workspace');
  wins = wins.map((x) => (x.id === w.id ? { ...x, workspace: ws } : x));
  if (b.follow) showWs(ws!);
  pub();
  return { ok: true, id, workspace: ws };
}

// ------------------------------------------------------------------ launch

function findApp(b: Body): App {
  const n = String(b.name ?? '').toLowerCase();
  return APPS.find((a) => a.id === b.id) ?? APPS.find((a) => n && a.name.toLowerCase().includes(n)) ?? X.fail(404, 'No app by that name');
}
function launch(b: Body) {
  const app = findApp(b);
  const args = String(b.args ?? '').trim();
  const admin = !!b.admin;
  const ws = b.workspace != null ? String(b.workspace) : b.monitor != null ? (shown[Number(b.monitor)] ?? focusedWs) : focusedWs;
  const existing = wins.find((w) => w.app === app.name);
  if (existing && !args && !admin) {
    focusWin(existing.id);
    pub(160);
    return { ok: true, app: app.name, pid: existing.pid, existing: true };
  }
  const delay = app.name in DELAY ? DELAY[app.name] : 900 + Math.random() * 900;
  if (delay != null) {
    later(() => {
      let title = FIRST_TITLE[app.name] ?? app.name;
      if (args && app.name === 'Google Chrome') title = /incognito/.test(args) ? 'New Incognito tab — Google Chrome' : `${args.replace(/^https?:\/\//, '')} — Google Chrome`;
      else if (args && app.name === 'Visual Studio Code') title = `${args.split(/[\\/]/).filter(Boolean).pop()} — Visual Studio Code`;
      else if (args) title = `${title} — ${args}`;
      if (admin) title = `Administrator: ${title}`;
      const w = mk(title, app.name, ws);
      wins = [w, ...wins];
      focusWin(w.id);
      X.publish('windows');
    }, delay);
  }
  return { ok: true, app: app.name, pid: nextPid + 4 };
}

// ------------------------------------------------------------------ layouts

interface Layout {
  id: string;
  name: string;
  icon: string;
  summary: string;
  windows: { app: string; workspace: string }[];
  close: string[];
  focus: string;
}
let layouts: Layout[] = [
  { id: 'work', name: 'Work', icon: 'briefcase', summary: 'Code + Terminal on 1, Chrome + Obsidian on 2, Slack on 3', windows: [{ app: 'Visual Studio Code', workspace: '1' }, { app: 'Terminal', workspace: '1' }, { app: 'Google Chrome', workspace: '2' }, { app: 'Obsidian', workspace: '2' }, { app: 'Slack', workspace: '3' }], close: ['Steam'], focus: '1' },
  { id: 'gaming', name: 'Gaming', icon: 'gamepad', summary: 'Steam on 5, Discord on 4 · closes Figma and Chrome', windows: [{ app: 'Steam', workspace: '5' }, { app: 'Discord', workspace: '4' }, { app: 'Spotify', workspace: '4' }], close: ['Figma', 'Google Chrome'], focus: '5' },
  { id: 'streaming', name: 'Streaming', icon: 'record', summary: 'OBS + Spotify on 3, Discord on 4', windows: [{ app: 'OBS Studio', workspace: '3' }, { app: 'Spotify', workspace: '3' }, { app: 'Discord', workspace: '4' }], close: ['Figma'], focus: '3' },
];
async function restoreLayout(id: string) {
  const l = layouts.find((x) => x.id === id) ?? X.fail(404, 'Layout not found');
  await X.sleep(300);
  const launched: string[] = [];
  let moved = 0;
  const closed = wins.filter((w) => l.close.includes(w.app)).map((w) => w.app);
  wins = wins.filter((w) => !l.close.includes(w.app));
  for (const e of l.windows) {
    const w = wins.find((x) => x.app === e.app);
    if (w) {
      if (w.workspace !== e.workspace) moved++;
      wins = wins.map((x) => (x.app === e.app ? { ...x, workspace: e.workspace, minimized: false } : x));
    } else {
      launched.push(e.app);
      launch({ name: e.app, workspace: e.workspace });
    }
  }
  showWs(l.focus);
  const f = wins.find((w) => w.workspace === l.focus);
  if (f) focusWin(f.id);
  pub();
  return { ok: true, id, launched, moved, closed };
}
function saveLayout(b: Body) {
  const name = String(b.name ?? '').trim() || 'My Layout';
  const l: Layout = {
    id: name.toLowerCase().replace(/\W+/g, '-') + '-' + Date.now().toString(36).slice(-3), name, icon: 'sidebar',
    summary: `${wins.length} windows across ${new Set(wins.map((w) => w.workspace)).size} workspaces`,
    windows: wins.filter((w) => w.workspace).map((w) => ({ app: w.app, workspace: w.workspace! })), close: [], focus: focusedWs,
  };
  layouts = [...layouts, l];
  return l;
}
/** `windows` carries the saved position per monitor; `close` what the layout shuts (backend gap: richer /layouts) */
const layoutOut = (l: Layout) => ({
  id: l.id, name: l.name, icon: l.icon, summary: l.summary, apps: [...new Set(l.windows.map((w) => w.app))], focus: l.focus,
  windows: l.windows.map((w) => ({ ...w, monitor: WS_MON[w.workspace] ?? 0 })), close: l.close,
});

// ------------------------------------------------------------------ usage

function usage() {
  const now = Date.now();
  return {
    ts: now,
    windows: wins.map((w) => ({
      id: w.id, pid: w.pid, cpu: +(w.focused ? jit(w.cpu * 1.6, 0.3) : jit(w.cpu, 0.3)).toFixed(1), mem: Math.round(jit(w.mem, 0.02)),
      gpu: Math.round(jit(w.gpu, 0.25)), idle_s: w.focused ? 0 : Math.round((now - w.seen) / 1000),
    })),
  };
}
function gpuProcs() {
  const on = S.minerOn;
  const list = [
    { name: 'bzminer.exe', gpu: on ? 78 : 0, vram: (on ? 5.6 : 0) * GB, title: 'BzMiner' },
    { name: 'chrome.exe', gpu: 9, vram: 1.1 * GB, title: 'Google Chrome' },
    { name: 'Figma.exe', gpu: wins.some((w) => w.app === 'Figma') ? 6 : 0, vram: 0.62 * GB, title: 'Figma' },
    { name: 'dwm.exe', gpu: 4, vram: 0.38 * GB, title: 'Desktop Window Manager' },
    { name: 'Discord.exe', gpu: 3, vram: 0.24 * GB, title: 'Discord' },
    { name: 'obs64.exe', gpu: wins.some((w) => w.app === 'OBS Studio') ? 14 : 0, vram: 0.48 * GB, title: 'OBS Studio' },
    { name: 'Code.exe', gpu: 2, vram: 0.18 * GB, title: 'Visual Studio Code' },
  ];
  return { ts: Date.now(), gpu: 'NVIDIA GeForce RTX 5080 Laptop GPU', processes: list.filter((p) => p.gpu > 0).map((p) => ({ ...p, gpu: Math.round(jit(p.gpu, 0.12)) })).sort((a, b) => b.gpu - a.gpu) };
}

// ------------------------------------------------------------------ AI (topics apps.*)

const isUnsaved = (t: string) => /^[●•*]|[●•]\s|\*\s*[-—]/.test(t);
const short = (w: MW) => w.app.replace('Visual Studio Code', 'VS Code').replace('Google Chrome', 'Chrome');
function prop(action: string, title: string, args: Body, reason: string, dangerous = false): Proposal {
  return X.registerProposal({ proposal_id: '', action, title, args, reason, dangerous, status: 'proposed', source: 'ask', created_ms: Date.now() });
}
const gb = (n: number) => (n / GB >= 1 ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / MB)} MB`);
const idleMin = (w: MW) => Math.round((Date.now() - w.seen) / 60_000);
const idleTxt = (w: MW) => (idleMin(w) >= 60 ? `${Math.round(idleMin(w) / 60)} h` : `${idleMin(w)} min`);

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/**
 * The plan's prose, written from its steps (opens / moves / restores / closes / pauses / switches),
 * so what Gemini says and what the NOW → AFTER diagram shows always agree.
 */
function narrate(actions: Proposal[], o: { freed?: number; minerGpu?: number } = {}): string {
  const app = (p: Proposal) => {
    const id = Number(p.args?.id);
    return p.action === 'apps.launch' ? String(p.args?.name ?? '') : (wins.find((w) => w.id === id)?.app ?? p.title.replace(/^\w+ /, ''));
  };
  const of = (a: string) => actions.filter((p) => p.action === a);
  const opens = of('apps.launch');
  const moves = of('windows.move');
  const shows = new Set(of('windows.focus').map((p) => Number(p.args?.id)));
  const closes = of('windows.close');
  const ws = of('glazewm.focus_workspace')[0]?.args?.name as string | undefined;
  const mon = (w: string) => ((WS_MON[w] ?? 0) > 0 ? ` on Display ${(WS_MON[w] ?? 0) + 1}` : '');
  const parts: string[] = [];
  // apps that are already on the target desk ride along ("OBS opens on 3 next to Spotify")
  if (opens.length) {
    const at = String(opens[0].args?.workspace ?? ws ?? focusedWs);
    const there = wins.filter((w) => w.workspace === at && !moves.some((m) => Number(m.args?.id) === w.id)).map(short);
    parts.push(`**${list(opens.map(app))} ${opens.length === 1 ? 'opens' : 'open'} on workspace ${at}**${there.length ? ` next to ${list([...new Set(there)])}` : ''}`);
  }
  for (const m of moves) {
    const to = String(m.args?.workspace);
    const id = Number(m.args?.id);
    parts.push(`**${app(m)} moves to workspace ${to}**${mon(to)}${shows.has(id) ? ' and is restored so chat stays readable, off-camera' : ''}`);
    shows.delete(id);
  }
  for (const id of shows) parts.push(`**${wins.find((w) => w.id === id)?.app ?? 'the window'} is restored**`);
  if (closes.length) parts.push(`I'll close ${list(closes.map(app))}${o.freed ? ` to free **${gb(o.freed)}**` : ''}`);
  let text = parts.length ? `Here's a streaming setup: ${list(parts)}.` : 'Your desk is already set up for streaming.';
  if (of('miner.pause').length) text += `\n\nBzMiner is using ${o.minerGpu ? `~${o.minerGpu}% of` : 'most of'} the GPU, so I'll **pause it while you stream** — Undo All resumes it.`;
  if (ws) text += ` Then I'll switch to **workspace ${ws}**.`;
  return text;
}

function planFor(q: string): { text: string; actions: Proposal[] } {
  const s = q.toLowerCase();
  const except = s.match(/close (?:everything|all(?: windows)?|all apps) (?:except|but) (.+)/);
  if (except) {
    const keep = except[1].replace(/[.!?]$/, '').split(/,| and /).map((x) => x.trim()).filter(Boolean);
    const kept = wins.filter((w) => keep.some((k) => w.app.toLowerCase().includes(k) || w.title.toLowerCase().includes(k)));
    const rest = wins.filter((w) => !kept.includes(w));
    const dirty = rest.filter((w) => isUnsaved(w.title));
    const clean = rest.filter((w) => !isUnsaved(w.title));
    const freed = clean.reduce((n, w) => n + w.mem, 0);
    const actions = [
      ...clean.map((w) => prop('windows.close', `Close ${short(w)}`, { id: w.id }, w.title, true)),
      ...dirty.map((w) => prop('windows.minimize', `Minimize ${short(w)}`, { id: w.id }, 'Has unsaved changes — minimized instead of closed', false)),
    ];
    const text = `I'll keep **${kept.map(short).join(', ') || keep.join(', ')}** and close **${clean.length} window${clean.length === 1 ? '' : 's'}**, freeing about **${gb(freed)}** of memory.${dirty.length ? `\n\n${dirty.map(short).join(' and ')} ${dirty.length === 1 ? 'has' : 'have'} unsaved changes, so I'll minimize ${dirty.length === 1 ? 'it' : 'them'} rather than risk losing work.` : ''}`;
    return { text, actions };
  }
  if (/stream|go live|obs/.test(s)) {
    // Steps first, then the narrative is written from those steps (`narrate`), so the prose can
    // never promise something the before/after diagram doesn't show.
    const actions: Proposal[] = [];
    for (const name of ['OBS Studio', 'Spotify']) {
      const w = wins.find((x) => x.app === name);
      if (!w) actions.push(prop('apps.launch', `Open ${name}`, { name, workspace: '3' }, 'Opens on workspace 3'));
      else if (w.workspace !== '3') actions.push(prop('windows.move', `Move ${name} to workspace 3`, { id: w.id, workspace: '3' }, `Currently on workspace ${w.workspace}`));
    }
    const d = wins.find((x) => x.app === 'Discord');
    const chatWs = '4';
    const chatMon = `Display ${(WS_MON[chatWs] ?? 0) + 1}`;
    if (d && d.workspace !== chatWs) actions.push(prop('windows.move', `Move Discord to workspace ${chatWs}`, { id: d.id, workspace: chatWs }, `${chatMon} · off the stream`));
    // a minimized window would land in workspace 4's tray: bring it up so chat is actually readable
    if (d?.minimized) actions.push(prop('windows.focus', 'Restore Discord', { id: d.id }, `Shows chat on ${chatMon}, off-camera`));
    const heavy = wins.filter((w) => ['Figma', 'Steam'].includes(w.app));
    for (const w of heavy) actions.push(prop('windows.close', `Close ${short(w)}`, { id: w.id }, `Untouched ${idleTxt(w)} · ${gb(w.mem)}${w.gpu ? ` · ${w.gpu}% GPU` : ''}`, true));
    const miner = S.minerOn ? gpuProcs().processes.find((p) => p.name === 'bzminer.exe') : undefined;
    if (miner) actions.push(prop('miner.pause', 'Pause Miner while streaming', {}, `BzMiner is using ~${miner.gpu}% of the GPU · frees the encoder · Undo All resumes it`));
    actions.push(prop('glazewm.focus_workspace', 'Switch to workspace 3', { name: '3' }, 'Your streaming desk'));
    const freed = heavy.reduce((n, w) => n + w.mem, 0);
    return { text: narrate(actions, { freed, minerGpu: miner?.gpu }), actions };
  }
  const open = s.match(/^(?:open|launch|start)\s+(.+)/);
  if (open) {
    const a = APPS.find((x) => x.name.toLowerCase().includes(open[1].trim()));
    if (a) return { text: `Opening **${a.name}** on workspace ${focusedWs}.`, actions: [prop('apps.launch', `Open ${a.name}`, { id: a.id }, `On workspace ${focusedWs}`)] };
  }
  if (/minimi[sz]e (everything|all)/.test(s)) {
    const vis = wins.filter((w) => !w.minimized);
    return { text: `Minimizing **${vis.length} windows** to clear the desktop.`, actions: vis.map((w) => prop('windows.minimize', `Minimize ${short(w)}`, { id: w.id }, w.title)) };
  }
  return { text: `I can arrange windows and apps for you — try **“set up for streaming”**, **“close everything except Discord”** or **“open Spotify”**.`, actions: [] };
}

function tidyPlan(): { text: string; actions: Proposal[] } {
  const cands = wins
    .filter((w) => !w.focused && idleMin(w) >= 60 && (w.mem >= 300 * MB || w.gpu >= 3 || isUnsaved(w.title)))
    .sort((a, b) => b.mem - a.mem);
  const actions = cands.map((w) => {
    const dirty = isUnsaved(w.title);
    const close = idleMin(w) >= (dirty ? 120 : 150);
    const why = `Untouched ${idleTxt(w)} · ${gb(w.mem)}${w.gpu >= 3 ? ` · ${w.gpu}% GPU` : ''}`;
    return close
      ? prop('windows.close', `Close ${short(w)}`, { id: w.id }, dirty ? `Unsaved changes · Untouched ${idleTxt(w)}` : why, true)
      : prop('windows.minimize', `Minimize ${short(w)}`, { id: w.id }, why);
  });
  const dirty = cands.filter((w) => isUnsaved(w.title));
  const freed = cands.filter((w, i) => actions[i].action === 'windows.close' && !isUnsaved(w.title)).reduce((n, w) => n + w.mem, 0);
  const text = cands.length
    ? `${cands.length} windows haven't been touched in over an hour. Closing the idle ones frees about **${gb(freed)}** of RAM${cands.some((w) => w.gpu >= 4) ? ' and takes a little load off the GPU' : ''}.${dirty.length ? ` ${list(dirty.map(short))} ${dirty.length === 1 ? 'has' : 'have'} unsaved changes, so ${dirty.length === 1 ? 'it stays' : 'they stay'} unchecked unless you tick ${dirty.length === 1 ? 'it' : 'them'}.` : ''}`
    : 'Everything open has been used recently — nothing worth tidying right now.';
  return { text, actions };
}

function windowAnswer(b: Body): { text: string; actions: Proposal[] } {
  const d = (b.data ?? {}) as { id?: number };
  const w = wins.find((x) => x.id === Number(d.id));
  const g = gpuProcs().processes;
  const top = g[0];
  const lines = g.slice(0, 4).map((p) => `- **${p.title}** — ${p.gpu}% · ${gb(p.vram)} VRAM`).join('\n');
  const mine = w ? g.find((p) => p.title === w.app) : null;
  const text = `${top ? `**${top.title}** is using most of the GPU (${top.gpu}%).` : 'The GPU is mostly idle.'}\n\n${lines}\n\n${w ? (mine ? `${w.app} itself is at ${mine.gpu}% — mostly page compositing and video decode, which is normal.` : `${w.app} isn't using the GPU in any meaningful way.`) : ''}${top?.name === 'bzminer.exe' ? ' The miner is expected to be near 100%; it backs off automatically when a game starts.' : ''}`;
  const actions = w && mine && mine.gpu >= 5 && !w.focused ? [prop('windows.minimize', `Minimize ${short(w)}`, { id: w.id }, 'Minimized windows stop rendering')] : [];
  return { text, actions };
}

/**
 * Streams like the real agent with a warm Flash session: a short time-to-first-token, a few words
 * per delta, then the proposals as a bare `Proposal[]` on `actions` (lib/core/ai.ts `proposalsFrom`
 * also accepts `{actions}`, which `done` carries). The whole answer lands in well under 1.5 s.
 */
function askApps(b: Body, init: RequestInit): Response {
  const topic = String(b.topic ?? '');
  const { text, actions } = topic === 'apps.tidy' ? tidyPlan() : topic === 'apps.window' ? windowAnswer(b) : planFor(String(b.question ?? ''));
  return X.sse(async function* (sig) {
    yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3-flash', feature: 'ask', topic }];
    await X.sleep(220, sig);
    const words = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < words.length; i += 4) {
      yield ['delta', { text: words.slice(i, i + 4).join('') }];
      await X.sleep(14 + Math.random() * 14, sig);
    }
    if (actions.length) yield ['actions', actions];
    yield ['done', { text, model: 'gemini-3-flash', latency_ms: 760, warm: true, actions }];
  }, init.signal);
}

/** Matches POST /ai/ask except while we re-dispatch a non-apps topic to the base mock. */
let bypass = false;
class AskRe extends RegExp {
  [Symbol.match](s: string): RegExpMatchArray | null {
    return bypass ? null : super[Symbol.match](s);
  }
}
function askRoute(b: Body, init: RequestInit): Response | Promise<Response> {
  if (String(b.topic ?? '').startsWith('apps.')) return askApps(b, init);
  bypass = true; // handle()'s raw loop runs synchronously, so the flag only covers this call
  try {
    return transport().fetch('/api/v1/ai/ask', init);
  } finally {
    bypass = false;
  }
}

/** automation.ts registers a no-op `apps.launch` first; point it at the real mock launcher. */
let rebound = false;
function rebind() {
  if (rebound) return;
  rebound = true;
  for (const a of X.EXT.actions) if (a.id === 'apps.launch') a.run = (x: Body) => launch(x);
}

// ------------------------------------------------------------------ exports

export const topics = { windows };
export const cadence = { windows: 0 };
export const caps = { glazewm: true, apps: true, windows: true };
export const raw: MockRaw[] = [
  ['POST', new AskRe('^/ai/ask$'), (b, init) => (rebind(), askRoute(b, init))],
  [
    'GET',
    /^\/windows\/(\d+)\/thumb$/,
    async (_b, init, m, q) => {
      // a big preview frame (the preview sheet asks for 720 px) takes a real capture + encode
      const big = Number(q.get('w') ?? 240) >= 600;
      await X.sleep(big ? 450 + Math.random() * 250 : 90 + Math.random() * 120, init.signal);
      const w = wins.find((x) => x.id === Number(m[1]));
      if (!w) return new Response(JSON.stringify({ error: 'That window has closed', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      return new Response(windowThumb({ id: w.id, app: w.app, title: w.title, minimized: w.minimized, t: Date.now() }), { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' } });
    },
  ],
];
export const routes: MockRoute[] = [
  ['GET', /^\/apps$/, async (_b, _m, q) => (q.get('refresh') ? await X.sleep(500) : undefined, { apps: APPS })],
  ['POST', /^\/apps\/launch$/, (b) => (rebind(), launch(b))],
  ['GET', /^\/windows$/, () => windows()],
  ['GET', /^\/windows\/usage$/, () => usage()],
  ['POST', /^\/windows\/(\d+)\/(focus|close|minimize|maximize|restore)$/, (_b, m) => winAction(Number(m[1]), m[2])],
  ['POST', /^\/windows\/(\d+)\/move$/, (b, m) => moveWin(Number(m[1]), b)],
  ['GET', /^\/glazewm$/, () => ({ workspaces: windows().workspaces })],
  ['POST', /^\/glazewm\/workspace$/, (b) => (showWs(String(b.name)), pub(), { ok: true })],
  ['GET', /^\/layouts$/, () => ({ layouts: layouts.map(layoutOut) })],
  ['POST', /^\/layouts$/, (b) => layoutOut(saveLayout(b))],
  ['POST', /^\/layouts\/([^/]+)\/restore$/, (_b, m) => restoreLayout(decodeURIComponent(m[1]))],
  ['DELETE', /^\/layouts\/([^/]+)$/, (_b, m) => ((layouts = layouts.filter((l) => l.id !== decodeURIComponent(m[1]))), { ok: true })],
  ['GET', /^\/processes\/gpu$/, () => gpuProcs()],
];
export const actions: MockAction[] = [
  { id: 'apps.launch', title: 'Open app', args: { name: 'string' }, dangerous: false, run: (a) => launch(a) },
  { id: 'windows.focus', title: 'Bring a window to the front', args: { id: 'number' }, dangerous: false, run: (a) => winAction(Number(a.id), 'focus') },
  { id: 'windows.close', title: 'Close a window', args: { id: 'number' }, dangerous: true, run: (a) => winAction(Number(a.id), 'close') },
  { id: 'windows.minimize', title: 'Minimize a window', args: { id: 'number' }, dangerous: false, run: (a) => winAction(Number(a.id), 'minimize') },
  { id: 'windows.move', title: 'Move a window to a workspace', args: { id: 'number', workspace: 'string' }, dangerous: false, run: (a) => moveWin(Number(a.id), a) },
  { id: 'glazewm.focus_workspace', title: 'Switch GlazeWM workspace', args: { name: 'string' }, dangerous: false, run: (a) => (showWs(String(a.name)), pub(), { ok: true }) },
  { id: 'layouts.restore', title: 'Restore a saved window layout', args: { id: 'string' }, dangerous: false, run: (a) => restoreLayout(String(a.id)) },
];
