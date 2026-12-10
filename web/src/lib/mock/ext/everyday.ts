// Mock data for the "everyday" pages: Files, Updates (packages), VPN, Send to PC, Weather, Calendar.
// Everything here is self-contained state; topics are overridden so the pages get rich, realistic data.

import { publish, sleep, fail, type Body, type MockRoute, type MockRaw } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import type { FileEntry, FileRoot } from '$lib/types/system';
import type { PackageJob, PackageManagerStatus, PackageUpdate, PackagesTopic } from '$lib/types/packages';
import type { CalendarEvent, CalendarTopic, VpnTopic, WeatherDay, WeatherHour, WeatherTopic } from '$lib/types/extras';

const now = () => Date.now();
const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 86400e3;

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const rnd = (seed: string, lo: number, hi: number) => lo + (hash(seed) % 10000) / 10000 * (hi - lo);

// ============================================================================================ files

const SEP = '\\';
const HOME = 'C:\\Users\\tobin';
const WSL = '\\\\wsl.localhost\\Ubuntu\\home\\tobin';
const join = (dir: string, name: string) => (dir.endsWith(SEP) ? dir + name : dir + SEP + name);
const parentOf = (p: string): string | null => {
  if (/^[A-Z]:\\?$/i.test(p) || p === WSL) return null;
  const i = p.lastIndexOf(SEP);
  if (i < 0) return null;
  const par = p.slice(0, i);
  return /^[A-Z]:$/i.test(par) ? par + SEP : par;
};

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', wav: 'audio/wav',
  pdf: 'application/pdf', zip: 'application/zip', '7z': 'application/x-7z-compressed', exe: 'application/vnd.microsoft.portable-executable', msi: 'application/x-msi',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', csv: 'text/csv', json: 'application/json', toml: 'application/toml', rs: 'text/x-rust', ts: 'text/typescript',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  iso: 'application/x-iso9660-image', sh: 'text/x-shellscript', py: 'text/x-python',
};

const tree = new Map<string, FileEntry[]>();
const content = new Map<string, string>();

function mk(dir: string, name: string, size: number | null, ageMin: number, kind: FileEntry['kind'] = 'file'): FileEntry {
  const ext = kind === 'dir' ? null : name.includes('.') ? name.split('.').pop()!.toLowerCase() : null;
  return {
    name,
    path: join(dir, name),
    kind,
    size: kind === 'dir' ? null : size,
    modified_ms: now() - ageMin * MIN,
    hidden: name.startsWith('.') || name === 'desktop.ini' || name === 'AppData',
    ext,
    mime: ext ? (MIME[ext] ?? 'application/octet-stream') : null,
  };
}
type Spec = [name: string, size: number | null | 'dir', ageMin: number, text?: string];
function dir(path: string, items: Spec[]) {
  tree.set(
    path,
    items.map(([n, s, a, t]) => {
      const e = s === 'dir' ? mk(path, n, null, a, 'dir') : mk(path, n, s, a);
      if (t) content.set(e.path, t);
      if (s === 'dir' && !tree.has(e.path)) tree.set(e.path, []);
      return e;
    }),
  );
}

const KB = 1024;
const MB = KB * KB;
const GB = MB * KB;

const NOTES = `# Meeting notes — AlwaysOn roadmap

**Date:** Monday, December 8
**Attendees:** Tobin, Priya, Sam

## Decisions
- Ship the PWA redesign before the holidays; freeze features on Dec 19.
- Move the miner auto-pause to idle detection instead of a fixed schedule.
- Keep the agent single-binary; no Electron.

## Action items
1. Tobin — finish the Files page (upload from phone, thumbnails).
2. Priya — write the pairing flow copy and QR fallback.
3. Sam — benchmark WebSocket reconnect on flaky LTE.

## Open questions
- Do we expose Windows Update from the phone, or only notify?
- How much AI is too much? Keep it optional and explain-first.
`;
const README = `AlwaysOn — control your PC from your phone.

Build:   cargo build --release -p ao-agent
Web:     cd web && pnpm dev
Config:  %APPDATA%\\AlwaysOn\\config.toml

The agent listens on port 8787 and pairs with a 6-digit code. All traffic
stays on your LAN or Tailscale network. See docs/API.md for every endpoint.
`;
const BUDGET = `Category,Monthly,Notes
Rent,2450,Lease renews in March
Utilities,180,PG&E + water
Internet,70,Sonic gigabit
Groceries,620,
Transit,95,Clipper
Gym,85,Mission Cliffs
Subscriptions,64,Spotify / iCloud / Proton
Savings,1500,Auto-transfer on the 1st
`;
const LOG = `2026-12-09 08:02:11 INFO  ao_agent: listening on 0.0.0.0:8787
2026-12-09 08:02:11 INFO  ao_system: sensors ready (LibreHardwareMonitor bridge)
2026-12-09 08:02:12 INFO  ao_miner: profile "night" loaded, gpu 0 limit 70%
2026-12-09 08:14:40 WARN  ao_system: fan 2 reported 0 rpm for 3 samples
2026-12-09 08:14:46 INFO  ao_system: fan 2 recovered (1240 rpm)
2026-12-09 09:31:05 INFO  ao_packages: winget check finished: 8 updates
2026-12-09 10:12:55 ERROR ao_extras: calendar source "Work" timed out after 10s
2026-12-09 10:13:25 INFO  ao_extras: calendar source "Work" ok (14 events)
`;

function seedFiles() {
  dir(HOME, [
    ['Desktop', 'dir', 40], ['Documents', 'dir', 300], ['Downloads', 'dir', 12], ['Pictures', 'dir', 900], ['Videos', 'dir', 4000], ['Music', 'dir', 9000],
    ['dev', 'dir', 60], ['AppData', 'dir', 30], ['.gitconfig', 214, 20000, '[user]\n\tname = Tobin\n\temail = tobin@example.com\n[init]\n\tdefaultBranch = main\n'], ['.wslconfig', 96, 40000, '[wsl2]\nmemory=16GB\nprocessors=8\n'],
  ]);
  dir(join(HOME, 'Desktop'), [
    ['Projects', 'dir', 120], ['Screenshot 2026-12-09 094112.png', 1.8 * MB, 95], ['Screenshot 2026-12-08 211530.png', 2.4 * MB, 760],
    ['Project ideas.md', 2.1 * KB, 300, NOTES.replace('Meeting notes — AlwaysOn roadmap', 'Project ideas')], ['AlwaysOn.lnk', 1.4 * KB, 9000], ['Steam.lnk', 1.2 * KB, 40000],
    ['desktop.ini', 282, 90000],
  ]);
  dir(join(HOME, 'Desktop\\Projects'), [['alwayson-logo.svg', 4.2 * KB, 3000], ['wireframes.pdf', 3.6 * MB, 4200]]);
  dir(join(HOME, 'Downloads'), [
    ['IMG_4821.jpg', 3.4 * MB, 12], ['IMG_4820.jpg', 3.1 * MB, 14], ['IMG_4817.HEIC', 2.2 * MB, 61],
    ['Boarding pass - SFO to NRT.pdf', 212 * KB, 180], ['meeting-notes.md', 1.1 * KB, 240, NOTES], ['OBS-Studio-32.0.3-Windows-Installer.exe', 148 * MB, 1440 + 300],
    ['ubuntu-24.04.3-desktop-amd64.iso', 6.1 * GB, 1440 * 3], ['Invoice_2026-11.pdf', 88 * KB, 1440 * 8], ['budget-2026.csv', 312, 1440 * 9, BUDGET],
    ['agent.log', 18 * KB, 1440 * 2, LOG], ['wallpapers.zip', 412 * MB, 1440 * 12], ['screen-recording.mp4', 86 * MB, 1440 * 4],
    ['Lease renewal.docx', 46 * KB, 1440 * 20], ['PowerToysSetup-0.96.0-x64.exe', 312 * MB, 1440 * 22],
  ]);
  dir(join(HOME, 'Documents'), [
    ['Taxes 2025', 'dir', 1440 * 40], ['Notes', 'dir', 200], ['Resumes', 'dir', 1440 * 90], ['Budget 2026.xlsx', 38 * KB, 1440 * 6],
    ['Lease agreement.pdf', 1.2 * MB, 1440 * 200], ['README.txt', 512, 1440 * 30, README], ['Q4 review.pptx', 9.8 * MB, 1440 * 14],
  ]);
  dir(join(HOME, 'Documents\\Notes'), [['meeting-notes.md', 1.1 * KB, 200, NOTES], ['groceries.txt', 120, 1440, 'oat milk\neggs\nsourdough\nspinach\nlemons\ncoffee beans (light roast)\n']]);
  dir(join(HOME, 'Documents\\Taxes 2025'), [['W-2 2025.pdf', 180 * KB, 1440 * 40], ['1099-INT.pdf', 96 * KB, 1440 * 41]]);
  dir(join(HOME, 'Documents\\Resumes'), [['Tobin - Resume 2026.pdf', 140 * KB, 1440 * 90], ['Tobin - Resume 2026.docx', 64 * KB, 1440 * 90]]);
  dir(join(HOME, 'Pictures'), [
    ['Camera Roll', 'dir', 30], ['Screenshots', 'dir', 95], ['Japan 2025', 'dir', 1440 * 60],
    ['sunset-ocean-beach.jpg', 4.8 * MB, 1440 * 2], ['golden-gate-fog.jpg', 5.2 * MB, 1440 * 5], ['twin-peaks-night.jpg', 3.9 * MB, 1440 * 9], ['yosemite-valley.jpg', 6.4 * MB, 1440 * 33],
    ['dolores-park.jpg', 4.1 * MB, 1440 * 40], ['big-sur.jpg', 5.6 * MB, 1440 * 52],
  ]);
  dir(join(HOME, 'Pictures\\Japan 2025'), Array.from({ length: 14 }, (_, i): Spec => [`DSC_${String(1180 + i * 7).padStart(4, '0')}.jpg`, (5 + (i % 4)) * MB, 1440 * 60 + i * 30]));
  dir(join(HOME, 'Pictures\\Camera Roll'), Array.from({ length: 9 }, (_, i): Spec => [`IMG_${4790 + i * 3}.jpg`, (2.6 + (i % 3) * 0.4) * MB, 30 + i * 400]));
  dir(join(HOME, 'Pictures\\Screenshots'), [['Screenshot 2026-12-09 094112.png', 1.8 * MB, 95], ['Screenshot 2026-12-07 160233.png', 1.1 * MB, 2900]]);
  dir(join(HOME, 'Videos'), [['Captures', 'dir', 1440 * 4], ['japan-highlights.mp4', 1.4 * GB, 1440 * 55], ['screen-recording.mp4', 86 * MB, 1440 * 4]]);
  dir(join(HOME, 'Music'), [['Burial - Untrue', 'dir', 1440 * 300], ['voice-memo-ideas.m4a', 4.6 * MB, 1440 * 10]]);
  dir(join(HOME, 'dev'), [['alwayson', 'dir', 60], ['dotfiles', 'dir', 1440 * 30], ['notes.md', 2 * KB, 600, NOTES]]);
  dir(join(HOME, 'dev\\alwayson'), [['crates', 'dir', 60], ['web', 'dir', 15], ['docs', 'dir', 300], ['Cargo.toml', 1.6 * KB, 1440, '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n'], ['README.md', 3.2 * KB, 1440, README], ['.gitignore', 120, 9000, 'target/\nnode_modules/\nweb/dist/\n']]);
  dir('C:\\', [['Program Files', 'dir', 1440 * 2], ['Program Files (x86)', 'dir', 1440 * 8], ['Users', 'dir', 1440 * 100], ['Windows', 'dir', 1440], ['dev', 'dir', 1440 * 3], ['pagefile.sys', 24 * GB, 30]]);
  dir('C:\\Users', [['tobin', 'dir', 12], ['Public', 'dir', 1440 * 300]]);
  dir('D:\\', [['Games', 'dir', 1440 * 2], ['Backups', 'dir', 1440 * 7], ['Media', 'dir', 1440 * 30], ['Photos archive', 'dir', 1440 * 90]]);
  dir('D:\\Games', [['SteamLibrary', 'dir', 1440 * 2], ['Epic Games', 'dir', 1440 * 40]]);
  dir('D:\\Backups', [['phone-backup-2026-11.zip', 38 * GB, 1440 * 20], ['laptop-2026-12-02.7z', 112 * GB, 1440 * 7]]);
  dir('E:\\', [['Photos to sort', 'dir', 1440 * 3], ['Firmware', 'dir', 1440 * 30], ['IMG_0091.jpg', 3.2 * MB, 1440 * 3], ['IMG_0092.jpg', 3.4 * MB, 1440 * 3]]);
  dir(WSL, [['projects', 'dir', 200], ['.bashrc', 3.9 * KB, 1440 * 50, '# ~/.bashrc\nexport PATH="$HOME/.cargo/bin:$PATH"\nalias ll="ls -alF"\n'], ['.profile', 807, 1440 * 200], ['notes.txt', 640, 300, 'wsl: remember to run `sudo apt upgrade` after the 24.04.3 point release.\n'], ['setup.sh', 2.2 * KB, 1440 * 12, '#!/usr/bin/env bash\nset -euo pipefail\nsudo apt update && sudo apt install -y build-essential pkg-config libssl-dev\ncurl https://sh.rustup.rs -sSf | sh -s -- -y\n']]);
  dir(join(WSL, 'projects'), [['ao-agent-linux', 'dir', 200], ['scratch', 'dir', 1440 * 4]]);
}
seedFiles();

const DRIVES: FileRoot[] = [
  { id: 'drive:C:\\', name: 'Windows (C:)', path: 'C:\\', kind: 'drive', total: 1000 * GB, free: 312 * GB },
  { id: 'drive:D:\\', name: 'Data (D:)', path: 'D:\\', kind: 'drive', total: 2000 * GB, free: 724 * GB },
  { id: 'drive:E:\\', name: 'SanDisk (E:)', path: 'E:\\', kind: 'removable', total: 64 * GB, free: 41 * GB },
];
const roots = () => ({
  quick: [
    { id: 'recent', name: 'Recent', path: null, kind: 'recent', total: null, free: null },
    { id: 'desktop', name: 'Desktop', path: join(HOME, 'Desktop'), kind: 'folder', total: null, free: null },
    { id: 'downloads', name: 'Downloads', path: join(HOME, 'Downloads'), kind: 'folder', total: null, free: null },
    { id: 'documents', name: 'Documents', path: join(HOME, 'Documents'), kind: 'folder', total: null, free: null },
    { id: 'pictures', name: 'Pictures', path: join(HOME, 'Pictures'), kind: 'folder', total: null, free: null },
    { id: 'videos', name: 'Videos', path: join(HOME, 'Videos'), kind: 'folder', total: null, free: null },
    { id: 'music', name: 'Music', path: join(HOME, 'Music'), kind: 'folder', total: null, free: null },
    { id: 'home', name: 'tobin', path: HOME, kind: 'folder', total: null, free: null },
  ],
  drives: DRIVES,
  other: [{ id: 'wsl', name: 'Ubuntu (WSL)', path: WSL, kind: 'wsl', total: 1000 * GB, free: 940 * GB }],
  home: HOME,
  separator: SEP,
});

const PROTECTED = new Set([HOME, ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music'].map((n) => join(HOME, n)), 'C:\\', 'D:\\', 'E:\\', WSL]);
const norm = (p: string) => (/^[A-Z]:$/i.test(p) ? p.toUpperCase() + SEP : p.replace(/[\\/]+$/, '') || p);
function findEntry(path: string): FileEntry | null {
  const par = parentOf(path);
  return par ? (tree.get(par)?.find((e) => e.path === path) ?? null) : null;
}
function list(path: string) {
  const p = norm(path);
  const entries = tree.get(p);
  if (!entries) fail(404, `Folder not found: ${p}`);
  return entries!;
}
function removeTree(path: string) {
  for (const k of [...tree.keys()]) if (k === path || k.startsWith(path + SEP)) tree.delete(k);
}
function uniqueName(dirPath: string, name: string) {
  const names = new Set((tree.get(dirPath) ?? []).map((e) => e.name.toLowerCase()));
  if (!names.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; ; i++) if (!names.has(`${base} (${i})${ext}`.toLowerCase())) return `${base} (${i})${ext}`;
}

/** A small generated landscape "photo" for any image path (stable per path). */
function photoSvg(path: string, size = 256): string {
  let h = hash(path);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h = (h ^ (h >>> 12)) >>> 0;
  const hue = h % 360;
  const night = h % 7 === 0;
  const sky1 = night ? `hsl(${(hue + 200) % 360} 45% 12%)` : `hsl(${(hue + 190) % 360} 70% ${55 + (h % 15)}%)`;
  const sky2 = night ? `hsl(${(hue + 230) % 360} 40% 28%)` : `hsl(${(hue + 20) % 360} 85% ${72 + (h % 10)}%)`;
  const sunY = 40 + (h % 50);
  const sunX = 30 + ((h >> 3) % 180);
  const m = (o: number, a: number, light: number) => {
    let d = `M0 ${o}`;
    for (let x = 0; x <= 256; x += 32) d += ` L${x} ${o - Math.abs(Math.sin((x + (h >> 5) * a) / 37)) * a}`;
    return `<path d="${d} L256 256 L0 256Z" fill="hsl(${(hue + 140) % 360} ${night ? 20 : 30}% ${light}%)"/>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky1}"/><stop offset="1" stop-color="${sky2}"/></linearGradient></defs><rect width="256" height="256" fill="url(#s)"/><circle cx="${sunX}" cy="${sunY}" r="${night ? 12 : 22}" fill="${night ? '#f4f1e1' : '#fff6d8'}" opacity="0.92"/>${m(170, 50, night ? 18 : 48)}${m(200, 34, night ? 12 : 36)}${m(232, 20, night ? 8 : 24)}</svg>`;
}
const screenshotSvg = (path: string) => {
  const h = hash(path);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="160" viewBox="0 0 256 160"><rect width="256" height="160" fill="#1e1f24"/><rect x="0" y="0" width="256" height="14" fill="#2b2d34"/><circle cx="9" cy="7" r="3" fill="#ff5f57"/><circle cx="19" cy="7" r="3" fill="#febc2e"/><circle cx="29" cy="7" r="3" fill="#28c840"/><rect x="0" y="14" width="56" height="146" fill="#25262c"/>${Array.from({ length: 9 }, (_, i) => `<rect x="70" y="${26 + i * 14}" width="${60 + ((h >> i) % 120)}" height="6" rx="3" fill="hsl(${(h + i * 40) % 360} 60% 65%)" opacity="0.8"/>`).join('')}${Array.from({ length: 6 }, (_, i) => `<rect x="10" y="${26 + i * 14}" width="36" height="6" rx="3" fill="#4a4c55"/>`).join('')}</svg>`;
};

function textFor(e: FileEntry): string {
  const t = content.get(e.path);
  if (t) return t;
  return `${e.name}\n\nGenerated demo content for ${e.path}.\nThis file is ${e.size ?? 0} bytes on your PC.\n`;
}

const filesRoutes: MockRoute[] = [
  ['GET', /^\/files\/roots$/, () => roots()],
  [
    'GET',
    /^\/files\/recent$/,
    (_b, _m, q) => {
      const all: FileEntry[] = [];
      for (const [k, v] of tree) if (k.startsWith(HOME + SEP) && !k.includes('AppData')) all.push(...v.filter((e) => e.kind === 'file' && !e.hidden && !e.name.endsWith('.lnk')));
      const seen = new Set<string>();
      const uniq = all.sort((a, b) => (b.modified_ms ?? 0) - (a.modified_ms ?? 0)).filter((e) => (seen.has(e.name) ? false : (seen.add(e.name), true)));
      return { entries: uniq.slice(0, Number(q.get('limit') ?? 60)) };
    },
  ],
  [
    'GET',
    /^\/files\/list$/,
    async (_b, _m, q) => {
      const p = norm(q.get('path') ?? HOME);
      await sleep(120 + Math.random() * 160);
      const entries = list(p).filter((e) => q.get('hidden') === 'true' || !e.hidden);
      return { path: p, parent: parentOf(p), entries };
    },
  ],
  ['GET', /^\/files\/stat$/, (_b, _m, q) => findEntry(norm(q.get('path') ?? '')) ?? fail(404, 'Not found')],
  [
    'POST',
    /^\/files\/mkdir$/,
    (b) => {
      const parent = norm(String(b.parent ?? ''));
      const name = String(b.name ?? '').trim();
      if (!name || /[\\/:*?"<>|]/.test(name)) fail(400, 'That name contains characters Windows doesn’t allow');
      const entries = list(parent);
      if (entries.some((e) => e.name.toLowerCase() === name.toLowerCase())) fail(409, `“${name}” already exists`);
      const e = mk(parent, name, null, 0, 'dir');
      entries.push(e);
      tree.set(e.path, []);
      return e;
    },
  ],
  [
    'POST',
    /^\/files\/rename$/,
    (b) => {
      const path = String(b.path ?? '');
      const nn = String(b.new_name ?? '').trim();
      if (PROTECTED.has(path)) fail(403, 'This folder can’t be renamed');
      if (!nn || /[\\/:*?"<>|]/.test(nn)) fail(400, 'That name contains characters Windows doesn’t allow');
      const par = parentOf(path)!;
      const entries = list(par);
      const i = entries.findIndex((e) => e.path === path);
      if (i < 0) fail(404, 'Not found');
      if (entries.some((e) => e.name.toLowerCase() === nn.toLowerCase() && e.path !== path)) fail(409, `“${nn}” already exists`);
      const old = entries[i];
      const ne = { ...mk(par, nn, old.size, (now() - (old.modified_ms ?? now())) / MIN, old.kind) };
      entries[i] = ne;
      if (content.has(path)) content.set(ne.path, content.get(path)!);
      if (old.kind === 'dir') {
        for (const [k, v] of [...tree]) {
          if (k === path || k.startsWith(path + SEP)) {
            tree.delete(k);
            const nk = ne.path + k.slice(path.length);
            tree.set(nk, v.map((e) => ({ ...e, path: ne.path + e.path.slice(path.length) })));
          }
        }
      }
      return ne;
    },
  ],
  [
    'POST',
    /^\/files\/delete$/,
    (b) => {
      const paths = (b.paths as string[]) ?? [];
      for (const p of paths) if (PROTECTED.has(p)) fail(403, `${p.split(SEP).pop()} is a protected folder`);
      for (const p of paths) {
        const par = parentOf(p);
        if (!par) continue;
        tree.set(par, (tree.get(par) ?? []).filter((e) => e.path !== p));
        removeTree(p);
      }
      return { ok: true, deleted: paths.length, permanent: !!b.permanent };
    },
  ],
  ['POST', /^\/files\/open$/, async (b) => (await sleep(300), { ok: true, path: b.path })],
];

const filesRaw: MockRaw[] = [
  [
    'GET',
    /^\/files\/thumb$/,
    async (_b, init, _m, q) => {
      const p = q.get('path') ?? '';
      await sleep(80 + Math.random() * 260, init.signal);
      const svg = /screenshot/i.test(p) ? screenshotSvg(p) : photoSvg(p, Number(q.get('size') ?? 256));
      return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
    },
  ],
  [
    'GET',
    /^\/files\/download$/,
    async (_b, init, _m, q) => {
      const p = q.get('path') ?? '';
      const e = findEntry(p);
      await sleep(200, init.signal);
      if (!e) return new Response(JSON.stringify({ error: 'Not found', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      if (e.mime?.startsWith('image/')) return new Response(/screenshot/i.test(p) ? screenshotSvg(p) : photoSvg(p, 1024), { headers: { 'content-type': 'image/svg+xml' } });
      if (e.mime?.startsWith('text/') || ['json', 'toml', 'csv', 'md', 'log', 'gitconfig', 'wslconfig', 'bashrc', 'gitignore'].includes(e.ext ?? '')) {
        let t = textFor(e);
        const range = new Headers(init.headers).get('range');
        const m = range?.match(/bytes=(\d+)-(\d+)?/);
        if (m) t = t.slice(Number(m[1]), m[2] ? Number(m[2]) + 1 : undefined);
        return new Response(t, { status: m ? 206 : 200, headers: { 'content-type': (e.mime ?? 'text/plain') + '; charset=utf-8' } });
      }
      const n = Math.min(e.size ?? 1024, 256 * KB);
      return new Response(new Uint8Array(n), { headers: { 'content-type': e.mime ?? 'application/octet-stream' } });
    },
  ],
  [
    'POST',
    /^\/files\/upload$/,
    async (_b, init, _m, q) => {
      const d = norm(q.get('dir') ?? join(HOME, 'Downloads'));
      const entries = tree.get(d);
      if (!entries) return new Response(JSON.stringify({ error: 'Folder not found', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      const fd = init.body instanceof FormData ? init.body : null;
      const uploaded: { name: string | null; path: string; size: number }[] = [];
      for (const v of fd?.values() ?? []) {
        if (typeof v === 'string') continue;
        await sleep(Math.min(1400, 250 + v.size / (8 * MB)), init.signal);
        const name = q.get('overwrite') === 'true' ? v.name : uniqueName(d, v.name);
        const e = mk(d, name, v.size, 0);
        const i = entries.findIndex((x) => x.name === name);
        if (i >= 0) entries[i] = e;
        else entries.push(e);
        if (v.type.startsWith('text/') && v.size < 64 * KB) content.set(e.path, await v.text());
        uploaded.push({ name: v.name, path: e.path, size: v.size });
      }
      return new Response(JSON.stringify({ uploaded }), { headers: { 'content-type': 'application/json' } });
    },
  ],
];

// ======================================================================================== packages

type Mgr = { id: string; name: string; side: 'host' | 'linux'; version: string; check: boolean; selected: boolean; updates: PackageUpdate[]; error?: string };
const u = (id: string, name: string, current: string, latest: string, extra: Partial<PackageUpdate> = {}): PackageUpdate => ({ id, name, current, latest, ...extra });
const MGRS: Mgr[] = [
  {
    id: 'winget', name: 'winget', side: 'host', version: '1.12.350', check: true, selected: true,
    updates: [
      u('Microsoft.VisualStudioCode', 'Microsoft Visual Studio Code', '1.106.2', '1.107.0', { source: 'winget' }),
      u('Google.Chrome', 'Google Chrome', '143.0.7499.41', '143.0.7499.110', { source: 'winget' }),
      u('Discord.Discord', 'Discord', '1.0.9213', '1.0.9218', { source: 'winget' }),
      u('Microsoft.PowerToys', 'PowerToys (Preview)', '0.95.1', '0.96.0', { source: 'winget' }),
      u('Git.Git', 'Git', '2.51.2', '2.52.0', { source: 'winget' }),
      u('OBSProject.OBSStudio', 'OBS Studio', '32.0.2', '32.0.3', { source: 'winget', explicit: true }),
      u('9NKSQGP7F2NH', 'WhatsApp', '2.2547.4.0', '2.2549.2.0', { source: 'msstore' }),
      u('Microsoft.WindowsAppRuntime.1…', 'Windows App Runtime', '1.7.4', '1.8.2', { source: 'winget', truncated: true }),
    ],
  },
  {
    id: 'winupdate', name: 'Windows Update', side: 'host', version: '26200.7462', check: true, selected: false,
    updates: [
      u('KB5072033', '2026-12 Cumulative Update for Windows 11 Version 25H2', '26200.7309', '26200.7462', { detail: 'KB5072033 · 812 MB · restart required' }),
      u('KB2267602', 'Microsoft Defender Antivirus – Security Intelligence Update', '1.441.188.0', '1.441.207.0', { detail: 'KB2267602 · 98 MB' }),
    ],
  },
  { id: 'npm', name: 'npm (global)', side: 'host', version: '11.6.2', check: true, selected: true, updates: [u('npm', 'npm', '11.6.2', '11.7.0', { source: 'npmjs' }), u('typescript', 'typescript', '5.9.2', '5.9.3', { source: 'npmjs' }), u('vercel', 'vercel', '48.10.2', '50.1.0', { source: 'npmjs' })] },
  { id: 'pnpm', name: 'pnpm', side: 'host', version: '10.24.0', check: true, selected: true, updates: [u('pnpm', 'pnpm', '10.24.0', '10.25.1', { source: 'npmjs' })] },
  { id: 'agy', name: 'Antigravity CLI', side: 'host', version: '2.3.1', check: false, selected: false, updates: [] },
  {
    id: 'apt', name: 'apt (Ubuntu 24.04)', side: 'linux', version: '2.8.3', check: true, selected: true,
    updates: [
      u('openssl', 'openssl', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', { source: 'noble-security' }),
      u('libssl3t64', 'libssl3t64', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', { source: 'noble-security' }),
      u('curl', 'curl', '8.5.0-2ubuntu10.6', '8.5.0-2ubuntu10.7', { source: 'noble-updates' }),
      u('git', 'git', '1:2.43.0-1ubuntu7.3', '1:2.43.0-1ubuntu7.4', { source: 'noble-updates' }),
      u('tzdata', 'tzdata', '2025b-0ubuntu0.24.04.1', '2025c-0ubuntu0.24.04', { source: 'noble-updates' }),
    ],
  },
  { id: 'cargo', name: 'cargo', side: 'linux', version: '1.91.1', check: true, selected: true, updates: [u('ripgrep', 'ripgrep', '14.1.1', '15.1.0', { source: 'crates.io' }), u('bat', 'bat', '0.25.0', '0.26.0', { source: 'crates.io' })] },
  { id: 'rustup', name: 'rustup', side: 'linux', version: '1.28.2', check: true, selected: false, updates: [u('stable-x86_64-unknown-linux-gnu', 'stable toolchain', '1.91.1', '1.92.0', { detail: 'rustc 1.92.0 (ded5c06cf 2025-12-08)' })] },
];
const P = { lastCheck: now() - 47 * MIN, checking: new Set<string>(), jobs: [] as PackageJob[], history: [] as PackageJob[], cancel: new Set<string>(), queue: [] as string[], all: false };
const logs = new Map<string, string[]>();

function seedHistory() {
  const h = (id: string, manager: string, ids: string[], status: PackageJob['status'], ago: number, dur: number, log: string[]): PackageJob => {
    logs.set(id, log);
    return { id, manager, kind: 'upgrade', ids, status, started_ms: now() - ago, finished_ms: now() - ago + dur, steps_total: ids.length || 1, steps_done: ids.length || 1, current: null, results: (ids.length ? ids : [manager]).map((p, i) => ({ label: p, pkgs: [p], ok: status === 'success' || (status === 'partial' && i > 0), code: status === 'success' || (status === 'partial' && i > 0) ? 0 : 1603 })), log_tail: log };
  };
  P.history = [
    h('j-h4', 'winget', ['Spotify.Spotify', 'Mozilla.Firefox', 'Microsoft.Teams', 'Valve.Steam'], 'success', 26 * HOUR, 4 * MIN + 12e3, ['▶ winget upgrade Spotify.Spotify', 'Found Spotify [Spotify.Spotify] Version 1.2.77.358', 'Successfully installed', '✓ exit code 0', '▶ winget upgrade Mozilla.Firefox', 'Successfully installed', '✓ exit code 0', '▶ winget upgrade Microsoft.Teams', 'Successfully installed', '✓ exit code 0', '▶ winget upgrade Valve.Steam', 'Successfully installed', '✓ exit code 0']),
    h('j-h3', 'apt', [], 'success', 3 * DAY, 2 * MIN + 40e3, ['▶ sudo apt-get upgrade -y', 'Reading package lists...', 'The following packages will be upgraded:', '  libc6 libc-bin locales', '3 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.', 'Setting up libc6:amd64 (2.39-0ubuntu8.6) ...', '✓ exit code 0']),
    h('j-h2', 'winget', ['NVIDIA.GeForceExperience', 'Microsoft.Edge'], 'partial', 5 * DAY, 6 * MIN, ['▶ winget upgrade NVIDIA.GeForceExperience', 'Downloading https://us.download.nvidia.com/GFE/GFEClient/3.28.0.417/GeForce_Experience_v3.28.0.417.exe', 'Installer failed with exit code: 1603', '✗ exit code 1603', '▶ winget upgrade Microsoft.Edge', 'Successfully installed', '✓ exit code 0']),
    h('j-h1', 'rustup', ['stable-x86_64-unknown-linux-gnu'], 'success', 9 * DAY, 58e3, ['▶ rustup update stable', "info: syncing channel updates for 'stable-x86_64-unknown-linux-gnu'", 'stable-x86_64-unknown-linux-gnu updated - rustc 1.91.1 (ed61e7d7e 2025-11-07)', '✓ exit code 0']),
  ];
}
seedHistory();

const brief = (j: PackageJob) => ({ id: j.id, manager: j.manager, kind: j.kind, status: j.status, started_ms: j.started_ms, finished_ms: j.finished_ms, steps_total: j.steps_total, steps_done: j.steps_done, current: j.current });
function packagesTopic(): PackagesTopic {
  const managers: PackageManagerStatus[] = MGRS.map((m) => {
    const busy = P.jobs.find((j) => j.manager === m.id && j.status === 'running');
    return {
      id: m.id, name: m.name, side: m.side, available: true, checking: P.checking.has(m.id) || (S.checking && m.check), updates: m.updates, error: m.error, version: m.version,
      last_check_ms: m.check ? P.lastCheck : null,
      features: { check: m.check, upgrade_selected: m.selected, search: m.selected, install: m.selected, uninstall: m.selected },
      busy_job: busy?.id,
    };
  });
  const running = P.jobs.find((j) => j.status === 'running');
  const last = running ?? P.jobs[0] ?? null;
  return {
    managers, total_updates: managers.reduce((n, m) => n + m.updates.length, 0), last_check_ms: P.lastCheck, checking: P.checking.size > 0 || S.checking,
    job: last ? brief(last) : null, jobs: P.jobs.map((j) => ({ ...j, log_tail: [] })), upgrade_all_running: P.all,
  };
}
const pub = () => publish('packages', packagesTopic());

async function check(manager?: string) {
  const ids = manager ? [manager] : MGRS.filter((m) => m.check).map((m) => m.id);
  ids.forEach((i) => P.checking.add(i));
  pub();
  await sleep(2600);
  ids.forEach((i) => P.checking.delete(i));
  P.lastCheck = now();
  pub();
}

function line(job: string, l: string, stream: 'stdout' | 'stderr' | 'meta' = 'stdout') {
  logs.get(job)?.push(l);
  publish('packages.log', { job, line: l, stream });
}

function cmdFor(m: Mgr, id: string) {
  switch (m.id) {
    case 'winget': return `winget upgrade --id ${id} --silent --accept-package-agreements`;
    case 'npm': return `npm install -g ${id}@latest`;
    case 'pnpm': return `pnpm self-update`;
    case 'apt': return `sudo apt-get install --only-upgrade -y ${id}`;
    case 'cargo': return `cargo install ${id}`;
    case 'rustup': return `rustup update stable`;
    case 'agy': return `agy update`;
    case 'winupdate': return `UsoClient StartInstall (${id})`;
    default: return `${m.id} upgrade ${id}`;
  }
}
function outputFor(m: Mgr, up: PackageUpdate | undefined, id: string): [string, 'stdout' | 'stderr'][] {
  const v = up?.latest ?? 'latest';
  switch (m.id) {
    case 'winget': return [[`Found ${up?.name ?? id} [${id}] Version ${v}`, 'stdout'], ['This application is licensed to you by its owner.', 'stdout'], [`Downloading https://cdn.example.com/${id}/${v}/setup.exe`, 'stdout'], ['  ██████████████████████████████  100%', 'stdout'], ['Successfully verified installer hash', 'stdout'], ['Starting package install...', 'stdout'], ['Successfully installed', 'stdout']];
    case 'apt': return [['Reading package lists...', 'stdout'], ['Building dependency tree...', 'stdout'], [`The following packages will be upgraded:\n  ${id}`, 'stdout'], [`Get:1 http://archive.ubuntu.com/ubuntu noble-updates/main amd64 ${id} amd64 ${v} [1,204 kB]`, 'stdout'], [`Unpacking ${id} (${v}) over (${up?.current}) ...`, 'stdout'], [`Setting up ${id} (${v}) ...`, 'stdout']];
    case 'cargo': return [['    Updating crates.io index', 'stderr'], [`  Installing ${id} v${v}`, 'stderr'], ['   Compiling memchr v2.7.4', 'stderr'], ['   Compiling regex-automata v0.4.9', 'stderr'], [`   Compiling ${id} v${v}`, 'stderr'], ['    Finished `release` profile [optimized] target(s) in 41.07s', 'stderr'], [`   Replacing /home/tobin/.cargo/bin/${id}`, 'stderr']];
    case 'rustup': return [["info: syncing channel updates for 'stable-x86_64-unknown-linux-gnu'", 'stderr'], ["info: latest update on 2025-12-11, rust version 1.92.0", 'stderr'], ["info: downloading component 'rustc'", 'stderr'], ["info: installing component 'rustc'", 'stderr'], [`  stable-x86_64-unknown-linux-gnu updated - rustc ${v}`, 'stdout']];
    case 'winupdate': return [['Downloading update… 34%', 'stdout'], ['Downloading update… 100%', 'stdout'], ['Installing update…', 'stdout'], ['Installed. A restart is required to finish.', 'stdout']];
    default: return [[`changed 1 package in 3s`, 'stdout']];
  }
}

async function runJob(job: PackageJob) {
  const m = MGRS.find((x) => x.id === job.manager)!;
  const targets = job.ids.length ? job.ids : m.updates.map((x) => x.id);
  if (!targets.length) targets.push(m.id);
  job.steps_total = targets.length;
  line(job.id, `▶ ${m.name}: upgrading ${targets.length} package${targets.length === 1 ? '' : 's'}`, 'meta');
  for (const id of targets) {
    if (P.cancel.has(job.id)) break;
    const up = m.updates.find((x) => x.id === id);
    job.current = up?.name ?? id;
    pub();
    line(job.id, `▶ ${cmdFor(m, id)}`, 'meta');
    const fails = id === 'Discord.Discord';
    const out = fails ? outputFor(m, up, id).slice(0, 4).concat([['Starting package install...', 'stdout'], ['Installer failed with exit code: 1603', 'stderr'], ['Another version of this product is already running (Discord.exe, pid 18244).', 'stderr']]) : outputFor(m, up, id);
    for (const [l, s] of out) {
      if (P.cancel.has(job.id)) break;
      await sleep(260 + Math.random() * 420);
      line(job.id, l, s);
    }
    if (P.cancel.has(job.id)) break;
    const code = fails ? 1603 : 0;
    line(job.id, code ? `✗ exit code ${code}` : '✓ exit code 0', 'meta');
    job.results.push({ label: up?.name ?? id, pkgs: [id], ok: !code, code });
    if (!code) m.updates = m.updates.filter((x) => x.id !== id);
    job.steps_done++;
    pub();
  }
  const cancelled = P.cancel.has(job.id);
  if (cancelled) line(job.id, 'cancelled', 'meta');
  const bad = job.results.filter((r) => !r.ok).length;
  job.status = cancelled ? 'cancelled' : bad === 0 ? 'success' : bad === job.results.length ? 'failed' : 'partial';
  job.finished_ms = now();
  job.current = null;
  line(job.id, `■ ${job.status} · ${job.results.filter((r) => r.ok).length}/${job.steps_total} upgraded`, 'meta');
  P.history.unshift({ ...job, log_tail: logs.get(job.id) ?? [] });
  pub();
}

function startJob(manager: string, ids: string[] = []): PackageJob {
  const m = MGRS.find((x) => x.id === manager);
  if (!m) fail(404, `Unknown package manager: ${manager}`);
  if (P.jobs.some((j) => j.manager === manager && j.status === 'running')) fail(409, `${m!.name} is already upgrading`);
  const job: PackageJob = { id: 'j' + Math.random().toString(36).slice(2, 8), manager, kind: 'upgrade', ids, status: 'running', started_ms: now(), finished_ms: null, steps_total: ids.length || m!.updates.length || 1, steps_done: 0, current: null, results: [], log_tail: [] };
  logs.set(job.id, []);
  P.jobs.unshift(job);
  P.jobs = P.jobs.slice(0, 12);
  pub();
  void runJob(job);
  return job;
}

async function upgradeAll() {
  P.all = true;
  P.queue = MGRS.filter((m) => m.updates.length && m.id !== 'winupdate').map((m) => m.id);
  pub();
  for (const id of [...P.queue]) {
    const j = startJob(id);
    while (j.status === 'running') await sleep(400);
    P.queue = P.queue.filter((x) => x !== id);
  }
  P.all = false;
  pub();
}

const packagesRoutes: MockRoute[] = [
  ['GET', /^\/packages$/, () => packagesTopic()],
  ['POST', /^\/packages\/check$/, (b) => (void check(b.manager as string | undefined), { ok: true })],
  ['POST', /^\/packages\/upgrade$/, (b) => ({ job: startJob(String(b.manager), (b.ids as string[]) ?? []).id })],
  ['POST', /^\/packages\/upgrade_all$/, () => (void upgradeAll(), { ok: true, managers: MGRS.filter((m) => m.updates.length && m.id !== 'winupdate').map((m) => m.id) })],
  ['GET', /^\/packages\/jobs$/, () => P.jobs.map((j) => ({ ...j, log_tail: [] }))],
  [
    'GET',
    /^\/packages\/jobs\/([^/]+)$/,
    (_b, m, q) => {
      const j = P.jobs.find((x) => x.id === m[1]) ?? P.history.find((x) => x.id === m[1]);
      if (!j) fail(404, 'Job not found');
      return { ...j, log_tail: (logs.get(j!.id) ?? j!.log_tail).slice(-Number(q.get('tail') ?? 400)) };
    },
  ],
  [
    'POST',
    /^\/packages\/jobs\/([^/]+)\/cancel$/,
    (_b, m) => {
      const j = P.jobs.find((x) => x.id === m[1]);
      if (!j || j.status !== 'running') fail(409, 'That job isn’t running');
      P.cancel.add(m[1]);
      return { ok: true };
    },
  ],
  ['GET', /^\/packages\/history$/, (_b, _m, q) => P.history.slice(0, Number(q.get('limit') ?? 50))],
];

// ========================================================================================= weather

// WMO code → [condition, icon base]
const W: Record<number, [string, string]> = {
  0: ['Clear', 'clear'], 1: ['Mostly clear', 'mostly-clear'], 2: ['Partly cloudy', 'partly-cloudy'], 3: ['Overcast', 'overcast'], 45: ['Fog', 'fog'],
  51: ['Drizzle', 'drizzle'], 61: ['Light rain', 'rain'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'heavy-rain'], 71: ['Light snow', 'snow'], 80: ['Showers', 'showers'], 95: ['Thunderstorm', 'thunderstorm'],
};
const iso = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
const DAILY: [code: number, max: number, min: number, pop: number, sum: number, uv: number, wind: number][] = [
  [2, 61, 49, 20, 0, 3, 13], [61, 57, 50, 80, 0.42, 2, 18], [95, 55, 47, 90, 0.88, 1, 24], [80, 56, 46, 60, 0.21, 2, 15], [3, 58, 47, 15, 0, 3, 10],
  [1, 62, 48, 5, 0, 4, 8], [0, 65, 49, 0, 0, 4, 7], [0, 67, 51, 0, 0, 4, 6], [45, 59, 50, 10, 0, 2, 5], [2, 60, 49, 20, 0, 3, 11],
];
function weatherTopic(): WeatherTopic {
  const h0 = new Date();
  h0.setMinutes(0, 0, 0);
  const hour = h0.getHours();
  const sunrise = 7.25;
  const sunset = 16.9;
  const isDayAt = (h: number) => h >= sunrise && h < sunset;
  const tempAt = (absH: number) => {
    const h = absH % 24;
    const d = Math.floor(absH / 24);
    const [, max, min] = DAILY[Math.min(d, DAILY.length - 1)];
    return Math.round(min + (max - min) * (0.5 + 0.5 * Math.sin(((h - 9) / 24) * 2 * Math.PI)));
  };
  const codeAt = (i: number) => (i < 5 ? 2 : i < 9 ? 3 : i < 14 ? 61 : i < 17 ? 63 : 61);
  const hourly: WeatherHour[] = Array.from({ length: 25 }, (_, i) => {
    const abs = hour + i;
    const hh = abs % 24;
    const code = codeAt(i);
    const [cond, base] = W[code];
    const pop = code >= 61 ? 55 + ((i * 7) % 35) : code === 3 ? 15 + i : 5 + i;
    const night = !isDayAt(hh);
    const icon = ['clear', 'mostly-clear', 'partly-cloudy'].includes(base) ? `${base}-${night ? 'night' : 'day'}` : base;
    return { time: iso(h0.getTime() + i * HOUR), temp: tempAt(abs), feels_like: tempAt(abs) - 2, precip_prob: Math.min(95, pop), precip: code >= 61 ? 0.03 + (i % 3) * 0.02 : 0, code, condition: cond, icon, wind: 9 + (i % 5), humidity: 60 + (code >= 61 ? 25 : 4), uv: night ? 0 : Math.max(0, Math.round(3 - Math.abs(hh - 12.5) / 2)) };
  });
  const daily: WeatherDay[] = DAILY.map(([code, max, min, pop, sum, uv, wind], i) => {
    const d = new Date(now() + i * DAY);
    const [cond, base] = W[code];
    return { date: iso(d.getTime()).slice(0, 10), code, condition: cond, icon: ['clear', 'mostly-clear', 'partly-cloudy'].includes(base) ? `${base}-day` : base, max, min, sunrise: `${iso(d.setHours(7, 14 + Math.floor(i / 3), 0, 0))}`, sunset: `${iso(d.setHours(16, 52 + Math.floor(i / 4), 0, 0))}`, precip_prob: pop, precip_sum: sum, uv_max: uv, wind_max: wind };
  });
  const isDay = isDayAt(new Date().getHours() + new Date().getMinutes() / 60);
  const cur = hourly[0];
  return {
    location: { latitude: 37.77, longitude: -122.42, name: 'San Francisco', source: 'ipwho.is', fetched_ms: now() - HOUR },
    units: { temp: '°F', wind: 'mph', precip: 'in', system: 'imperial' },
    timezone: 'America/Los_Angeles',
    current: { time: iso(now()), temp: cur.temp, feels_like: cur.temp - 3, humidity: 68, precip: 0, code: 2, condition: 'Partly cloudy', icon: isDay ? 'partly-cloudy-day' : 'partly-cloudy-night', cloud_cover: 46, wind: 11, wind_dir: 285, gust: 19, pressure: 1016, visibility: 14500, uv: isDay ? 3 : 0, is_day: isDay },
    today: daily[0],
    hourly: hourly.slice(0, 24),
    daily,
    aqi: { us_aqi: 34, category: 'Good', pm2_5: 7.8, pm10: 13, ozone: 38, no2: 11 },
    updated_ms: now() - 6 * MIN,
  };
}

// ======================================================================================== calendar

const CAL = { Work: '#0a84ff', Personal: '#ff9f0a', Family: '#30d158', Holidays: '#ff375f' } as const;
type Ev = [dayOff: number, startH: number, durMin: number, title: string, cal: keyof typeof CAL, location?: string, url?: string];
const EVENTS: Ev[] = [
  [0, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [0, 10.5, 60, 'Design review — Files & Updates', 'Work', 'https://zoom.us/j/93411200871?pwd=demo'],
  [0, 12.5, 45, 'Lunch with Alex', 'Personal', 'Tartine Manufactory, 595 Alabama St'],
  [0, 14, 30, '1:1 with Priya', 'Work', 'Microsoft Teams', 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo'],
  [0, 16, 60, 'Focus: ship pairing flow', 'Work'],
  [0, 18.5, 90, 'Climbing with Sam', 'Personal', 'Mission Cliffs, 2295 Harrison St'],
  [1, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [1, 11, 50, 'Dentist', 'Personal', '450 Sutter St, Suite 1504'],
  [1, 15, 60, 'Sprint planning', 'Work', 'Room 4B · https://meet.google.com/xyz-uvwx-rst'],
  [2, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [2, 13, 30, 'Call with landlord', 'Personal', 'tel:+14155550142'],
  [2, 19, 120, 'Mom’s birthday dinner', 'Family', 'Nopa, 560 Divisadero St'],
  [3, 10, 45, 'Quarterly review', 'Work', 'https://zoom.us/j/81122334455'],
  [4, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [4, 17, 120, 'Team holiday party', 'Work', 'The Interval at Long Now'],
  [5, 10, 180, 'Farmers market + brunch', 'Personal', 'Ferry Building'],
  [-1, 15, 60, 'Interview: frontend candidate', 'Work', 'https://meet.google.com/qrs-tuvw-xyz'],
];
const ALLDAY: [dayOff: number, days: number, title: string, cal: keyof typeof CAL][] = [
  [0, 1, 'Recycling pickup', 'Personal'],
  [3, 1, 'Mom’s birthday', 'Family'],
  [6, 3, 'Tahoe trip', 'Personal'],
  [15, 1, 'Christmas Day', 'Holidays'],
];
function calendarTopic(): CalendarTopic {
  const d0 = new Date();
  d0.setHours(0, 0, 0, 0);
  const base = d0.getTime();
  const ymd = (ms: number) => iso(ms).slice(0, 10);
  const events: CalendarEvent[] = [
    ...ALLDAY.map(([o, n, title, cal], i): CalendarEvent => {
      const s = base + o * DAY;
      const e = s + n * DAY;
      return { id: `ad${i}`, title, start: ymd(s), end: ymd(e), all_day: true, calendar: cal, color: CAL[cal], start_ms: s, end_ms: e };
    }),
    ...EVENTS.map(([o, h, dur, title, cal, location, url], i): CalendarEvent => {
      const s = base + o * DAY + h * HOUR;
      const e = s + dur * MIN;
      return { id: `ev${i}`, title, start: new Date(s).toISOString(), end: new Date(e).toISOString(), all_day: false, location, url, calendar: cal, color: CAL[cal], start_ms: s, end_ms: e };
    }),
  ].sort((a, b) => a.start_ms - b.start_ms);
  return {
    events,
    next: events.find((e) => !e.all_day && e.end_ms > now()) ?? null,
    sources: [
      { name: 'Work (Google)', kind: 'ics', ok: true, count: events.filter((e) => e.calendar === 'Work').length },
      { name: 'Personal (iCloud)', kind: 'ics', ok: true, count: events.filter((e) => e.calendar !== 'Work').length },
    ],
    range: { from_ms: base - DAY, to_ms: base + 21 * DAY },
    updated_ms: now() - 4 * MIN,
  };
}

// ============================================================================================= vpn

const FLAG_CH =
  'iVBORw0KGgoAAAANSUhEUgAAACEAAAAYCAIAAAD78wNdAAAALklEQVR42mO4pSlDa8Qwagct7PiPCkbtGI52/CcFjNoxasdoHhy1Y7SuHTR2AACQGn2N3mRB+wAAAABJRU5ErkJggg==';
const V = {
  country: 'Switzerland', code: 'CH', server: 'zrh-c03', protocol: 'wireguard' as const, since: now() - 2 * HOUR - 14 * MIN,
  busy: false,
  ras: { Work: false } as Record<string, boolean>,
};
function vpnTopic(): VpnTopic & { since_ms?: number | null } {
  const on = S.vpn;
  const ras = Object.entries(V.ras).find(([, c]) => c)?.[0] ?? null;
  return {
    connected: on || !!ras,
    name: on ? 'IPVanish' : ras,
    ipvanish: { installed: true, connected: on, protocol: V.protocol, country: on ? V.country : undefined, country_code: on ? V.code : undefined, server: on ? `${V.server}.ipvanish.com` : undefined, flag_png_base64: on ? FLAG_CH : null, requires_windows_dialog: false, can_reconnect: true, can_disconnect: true },
    profiles: [
      { name: 'IPVanish', server: 'zrh-c03.ipvanish.com', tunnel: 'IKEv2', status: on ? 'Connected' : 'Disconnected', remember_credential: true },
      { name: 'Work', server: 'vpn.acme-corp.com', tunnel: 'IKEv2', status: V.ras.Work ? 'Connected' : 'Disconnected', remember_credential: true },
    ],
    updated_ms: now(),
    since_ms: on ? V.since : null,
  };
}
const vpnRoutes: MockRoute[] = [
  ['GET', /^\/vpn$/, () => vpnTopic()],
  [
    'POST',
    /^\/vpn\/(connect|disconnect)$/,
    async (b, m) => {
      const name = (b.name as string | undefined) ?? 'IPVanish';
      await sleep(m[1] === 'connect' ? 1800 : 700);
      if (name === 'IPVanish') {
        S.vpn = m[1] === 'connect';
        if (S.vpn) V.since = now();
      } else V.ras[name] = m[1] === 'connect';
      publish('vpn', vpnTopic());
      return { ok: true, message: `${name} ${m[1] === 'connect' ? 'connected' : 'disconnected'}` };
    },
  ],
  ['POST', /^\/vpn\/open$/, async () => (await sleep(300), { ok: true })],
  ['POST', /^\/vpn\/refresh$/, async () => (await sleep(500), publish('vpn', vpnTopic()), { ok: true })],
  ['GET', /^\/vpn\/tailscale$/, () => tailscale()],
  [
    'POST',
    /^\/vpn\/tailscale\/(up|down)$/,
    async (_b, m) => {
      await sleep(m[1] === 'up' ? 1400 : 600);
      T.running = m[1] === 'up';
      if (!T.running) T.exit = null;
      return tailscale();
    },
  ],
  [
    'POST',
    /^\/vpn\/tailscale\/exit-node$/,
    async (b) => {
      await sleep(900);
      const id = (b.id as string | null | undefined) ?? null;
      if (id && !T.peers.some((p) => p.id === id && p.exit_node_option && p.online)) fail(409, 'That device can’t be used as an exit node right now');
      if (!T.running) fail(409, 'Turn Tailscale on first');
      T.exit = id;
      return tailscale();
    },
  ],
];

// Tailscale: shaped like a trimmed `tailscale status --json` (no agent endpoint yet — see report).
const T = {
  running: true,
  exit: null as string | null,
  peers: [
    { id: 'n1', name: 'tobins-iphone', os: 'iOS', ip: '100.88.12.4', online: true, last_seen_ms: 0, relay: null, exit_node_option: false, rx: 182e6, tx: 41e6 },
    { id: 'n2', name: 'macbook-air', os: 'macOS', ip: '100.101.7.33', online: true, last_seen_ms: 0, relay: 'sfo', exit_node_option: false, rx: 2.1e9, tx: 640e6 },
    { id: 'n3', name: 'homelab', os: 'linux', ip: '100.64.20.2', online: true, last_seen_ms: 0, relay: null, exit_node_option: true, rx: 9.4e9, tx: 3.3e9 },
    { id: 'n4', name: 'pixel-8', os: 'android', ip: '100.92.44.18', online: false, last_seen_ms: now() - 3 * HOUR - 20 * MIN, relay: null, exit_node_option: false, rx: 0, tx: 0 },
    { id: 'n5', name: 'nyc-vps', os: 'linux', ip: '100.70.3.91', online: true, last_seen_ms: 0, relay: 'nyc', exit_node_option: true, rx: 520e6, tx: 98e6 },
    { id: 'n6', name: 'moms-ipad', os: 'iOS', ip: '100.79.150.6', online: false, last_seen_ms: now() - 4 * 24 * HOUR, relay: null, exit_node_option: false, rx: 0, tx: 0 },
  ],
};
function tailscale() {
  return {
    installed: true,
    backend_state: T.running ? 'Running' : 'Stopped',
    tailnet: 'tobin.github',
    user: 'tobin@github',
    magic_dns: true,
    self: { name: 'zephyrus', os: 'windows', ip: '100.101.4.12', dns: 'zephyrus.tail4c2e.ts.net' },
    exit_node_id: T.exit,
    peers: T.peers.map(({ rx, tx, ...p }) => ({
      ...p,
      online: T.running && p.online,
      last_seen_ms: p.online && T.running ? now() : p.last_seen_ms || now() - 6 * MIN,
      is_exit_node: p.id === T.exit,
      rx_bytes: rx,
      tx_bytes: tx,
      dns: `${p.name}.tail4c2e.ts.net`,
    })),
  };
}

// ============================================================================= desktop (send to PC)

const desktopRoutes: MockRoute[] = [
  ['POST', /^\/notify$/, async (b) => (await sleep(250), b.title || b.body ? { ok: true } : fail(400, 'Add a title or message'))],
  ['POST', /^\/speak$/, async (b) => (await sleep(200), String(b.text ?? '').trim() ? { ok: true } : fail(400, 'Nothing to say'))],
  [
    'POST',
    /^\/open-url$/,
    async (b) => {
      await sleep(250);
      const url = String(b.url ?? '');
      if (!/^(https?|mailto|tel|spotify|steam|discord|ms-settings|zoommtg|msteams|slack|obsidian):/i.test(url)) fail(400, 'That kind of link can’t be opened on your PC');
      return { ok: true };
    },
  ],
  ['POST', /^\/clipboard$/, async () => (await sleep(150), { ok: true })],
  ['POST', /^\/weather\/refresh$/, async () => (await sleep(900), publish('weather', weatherTopic()), weatherTopic())],
  ['POST', /^\/calendar\/refresh$/, async () => (await sleep(900), publish('calendar', calendarTopic()), { ok: true })],
  ['GET', /^\/weather$/, () => weatherTopic()],
  ['GET', /^\/calendar$/, () => calendarTopic()],
];

export const routes: MockRoute[] = [...filesRoutes, ...packagesRoutes, ...vpnRoutes, ...desktopRoutes];
export const raw: MockRaw[] = [...filesRaw];
export const topics = { packages: packagesTopic, weather: weatherTopic, calendar: calendarTopic, vpn: vpnTopic };
export const cadence = { calendar: 30000, weather: 0 };

// ================================================================================== AI mock answers

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const ask: Record<string, (b: Body) => string> = {
  weather: (b) => {
    const q = String(b.question ?? '').toLowerCase();
    if (/wear/.test(q))
      return 'It’s **61° and partly cloudy** now, but rain arrives around **5 PM** and the wind picks up to 18 mph.\n\n- **Daytime:** a light knit or long-sleeve tee is plenty.\n- **After 4 PM:** bring a **waterproof shell** — it’s 52° with steady rain by the time you’d head home.\n- **Shoes:** skip the canvas sneakers; something that handles puddles.\n\nTomorrow is wetter and colder, so plan on the rain jacket all day.';
    if (/plan|day/.test(q))
      return 'Best window to be outside is **now until about 3 PM** — dry, 58–61°, light wind.\n\n1. Do errands or a walk **before lunch**.\n2. Rain starts **around 5 PM** and lasts into tomorrow, so move evening plans indoors — climbing at Mission Cliffs is a good call.\n3. **Thursday’s thunderstorm** is the roughest day this week; Saturday and Sunday clear up nicely and hit the mid-60s.';
    return 'Partly cloudy and mild through the afternoon, then a band of rain moves in this evening. A thunderstorm is likely on Thursday before a clear, sunny weekend in the mid-60s.';
  },
  calendar: () =>
    `Here’s your day:\n\n- **Design review — Files & Updates** is the big one. Skim the Files and Updates screens beforehand and bring the open questions about Windows Update.\n- **Lunch with Alex** at Tartine is a 15-minute walk from the office — leave by 12:15.\n- You have a clear **focus block at 4 PM**; protect it for the pairing flow.\n- **Climbing at 6:30** — rain is expected after 5, so take the bus rather than biking.\n\nTomorrow starts with the dentist at 11, so nothing to prep tonight.`,
  packages: (b) => {
    const d = b.data as { manager?: string; update?: { name?: string; current?: string; latest?: string } } | null;
    if (d?.update?.name)
      return `**${d.update.name} ${d.update.current} → ${d.update.latest}** is a routine maintenance release.\n\n- **What changed:** bug fixes and stability improvements, plus security patches bundled from upstream dependencies.\n- **Is it safe?** Yes — it’s a minor version bump from the official source, and there are no widely reported regressions.\n- **Heads-up:** close the app first, or the installer may ask to restart it.\n\nRecommendation: **update now**.`;
    return 'Most of these are routine and safe to install now.\n\n- **Windows cumulative update (KB5072033)** is the important one — it fixes security issues that are actively exploited. It needs a restart, so run it tonight.\n- **OpenSSL / libssl3 (apt)** are security fixes; install right away.\n- **Vercel 48 → 50** is a major version jump — check your deploy scripts before upgrading.\n- **OBS Studio** is pinned, so it’s skipped by “Update All”; update it individually when you’re not streaming.';
  },
  'packages.job': () =>
    '**Discord failed with exit code 1603** because Discord was running while the installer tried to replace it (`Discord.exe, pid 18244`).\n\n**Fix:** quit Discord from the system tray on your PC, then tap **Retry**. Everything else in the job installed successfully.',
  file: (b) => {
    const d = b.data as { name?: string; text?: string } | null;
    const name = d?.name ?? 'this file';
    if (/notes|meeting|ideas/i.test(name))
      return `**${name}** is a meeting summary for the AlwaysOn roadmap.\n\n- **Decision:** ship the PWA redesign before the holidays; feature freeze on **Dec 19**.\n- **Action items:** Tobin finishes the Files page, Priya writes pairing copy, Sam benchmarks reconnects on LTE.\n- **Open question:** whether Windows Update should be installable from the phone.`;
    if (/budget|csv/i.test(name)) return `**${name}** is a monthly budget with 8 categories totalling **$5,064/month**. Rent is the largest line (48%), and **$1,500** goes to savings on the 1st.`;
    if (/log/i.test(name)) return `**${name}** is the AlwaysOn agent log for this morning.\n\n- Everything started cleanly at 8:02.\n- **Fan 2** briefly reported 0 rpm and recovered after 6 seconds — worth watching.\n- The **Work calendar** timed out once at 10:12 and recovered 30 seconds later.`;
    return `**${name}** looks like a short text file. ${d?.text ? `It starts with “${d.text.slice(0, 80).trim()}…”.` : ''} Nothing in it needs your attention.`;
  },
  notify: (b) => {
    const d = b.data as { text?: string; mode?: string; style?: string } | null;
    const t = (d?.text ?? '').trim() || 'Dinner is ready';
    const bare = t.replace(/[.!?\s]*$/, '');
    if (d?.style === 'fix')
      return t
        .replace(/\bi\b/g, 'I')
        .replace(/\b(teh|hte)\b/gi, 'the')
        .replace(/\bdont\b/gi, 'don’t')
        .replace(/\bim\b/gi, 'I’m')
        .replace(/\bredy\b/gi, 'ready')
        .replace(/\bpls\b/gi, 'please')
        .replace(/\bur\b/gi, 'your')
        .replace(/\s+/g, ' ')
        .replace(/^./, (c) => c.toUpperCase())
        .replace(/([^.!?])$/, '$1.');
    if (d?.style === 'shorter') {
      const words = bare.split(/\s+/);
      return words.length > 6 ? words.slice(0, 6).join(' ').replace(/[,;:]$/, '') + '.' : `${bare}!`;
    }
    if (d?.mode === 'speak') return `Hey! Quick heads-up: ${bare}. Come take a look when you get a sec.`;
    return t.length < 40 ? `${t.replace(/[.!]*$/, '')} — come down when you can!` : t.replace(/\s+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  },
  vpn: (b) => {
    const q = String(b.question ?? '').toLowerCase();
    const d = b.data as { connected?: boolean; tailscale?: { exit_node?: string | null } | null } | null;
    if (/tailscale|exit/.test(q))
      return `**Tailscale** is a private network between your own devices — it doesn’t hide your traffic from websites by itself.\n\n- **homelab** and **macbook-air** are reachable from this PC right now; homelab is a **direct** connection, so it’s fast.\n- ${d?.tailscale?.exit_node ? `All internet traffic is going out through **${d.tailscale.exit_node}**, so sites see that device’s IP.` : 'No **exit node** is set, so normal internet traffic goes out your own connection (or IPVanish when it’s on).'}\n- Using an exit node **and** IPVanish together usually breaks one of them — pick one.`;
    if (d && d.connected === false)
      return 'You’re **not connected** to a VPN right now, so websites and your ISP can see your real IP address.\n\nThat’s fine at home. On public Wi-Fi (cafés, airports, hotels), turn **IPVanish** on first.';
    return 'You’re connected to **IPVanish in Zürich** over **WireGuard**, which is the fastest and most modern protocol IPVanish offers. Your traffic leaves from a Swiss IP, so sites see you in Switzerland.\n\nIf streaming sites block you, switch to a US server from the IPVanish app.';
  },
};
