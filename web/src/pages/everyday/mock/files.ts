// Mock data for the Files page (merged by lib/mock/ext/everyday.ts).
import { publish, sleep, fail, type Body, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash, rnd, fmtTime, iso } from './util';
import type { FileEntry, FileRoot } from '$lib/types/system';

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


export const ext: MockExt = {
  routes: filesRoutes,
  raw: filesRaw,
  ask: {
  file: (b) => {
    const d = b.data as { name?: string; text?: string } | null;
    const name = d?.name ?? 'this file';
    if (/notes|meeting|ideas/i.test(name))
      return `**${name}** is a meeting summary for the AlwaysOn roadmap.\n\n- **Decision:** ship the PWA redesign before the holidays; feature freeze on **Dec 19**.\n- **Action items:** Tobin finishes the Files page, Priya writes pairing copy, Sam benchmarks reconnects on LTE.\n- **Open question:** whether Windows Update should be installable from the phone.`;
    if (/budget|csv/i.test(name)) return `**${name}** is a monthly budget with 8 categories totalling **$5,064/month**. Rent is the largest line (48%), and **$1,500** goes to savings on the 1st.`;
    if (/log/i.test(name)) return `**${name}** is the AlwaysOn agent log for this morning.\n\n- Everything started cleanly at 8:02.\n- **Fan 2** briefly reported 0 rpm and recovered after 6 seconds — worth watching.\n- The **Work calendar** timed out once at 10:12 and recovered 30 seconds later.`;
    return `**${name}** looks like a short text file. ${d?.text ? `It starts with “${d.text.slice(0, 80).trim()}…”.` : ''} Nothing in it needs your attention.`;
  },
  },
};
