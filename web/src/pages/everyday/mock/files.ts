// Mock data for the Files page (merged by lib/mock/ext/everyday.ts).
//
// Real agent endpoints mirrored here: /files/roots, /recent, /list, /stat, /search, /download, /upload, /mkdir,
// /delete, /rename, /open, /thumb. Endpoints the agent does NOT have yet (backend gaps, see the Files report):
//   POST /files/restore {paths}            → {ok, restored, entries}
//   POST /files/move    {paths, dest}      → {ok, moved:[Entry]}
//   POST /files/copy    {paths, dest}      → {ok, copied:[Entry]}
//   POST /files/share   {path, ttl_s}      → {url, expires_ms, path}
//   POST /files/share-zip {paths, ttl_s}   → {url, expires_ms, name, size, count}   (several items as one .zip link)
//   GET  /files/preview?path=&size=        → image (HEIC → JPEG, PDF first page, video poster); `x-page-count` for PDFs
//   GET  /files/semantic?q=&limit=&summary= → {query, answer, results:[{entry, snippet, score, reason, matches, inside}], indexed, sources, elapsed_ms}
//                                             reason: short "why it matched" line; matches: phrases to highlight in snippet;
//                                             inside: query words found in the file's contents (vs. only its name);
//                                             sources: kinds of file the index reads; summary=1 → write `answer` (else "")
//   GET  /files/duplicates?path=&min_size= → {path, groups:[{size, keep, entries:[Entry]}], wasted, scanned, elapsed_ms}
//                                             path omitted = every fixed drive; keep = the copy we suggest keeping
//   GET  /files/usage?path=                → {path, total, free, used, categories:[{id,label,size}], folders:[{name,path,size,items}], scanned_ms}
import { sleep, fail, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { now, MIN, DAY, hash } from './util';
import type { FileEntry, FileRoot } from '$lib/types/system';

// ============================================================================================ tree

const SEP = '\\';
const HOME = 'C:\\Users\\tobin';
const WSL = '\\\\wsl.localhost\\Ubuntu\\home\\tobin';
const DL = HOME + '\\Downloads';
const join = (dir: string, name: string) => (dir.endsWith(SEP) ? dir + name : dir + SEP + name);
const parentOf = (p: string): string | null => {
  if (/^[A-Z]:\\?$/i.test(p) || p === WSL) return null;
  const i = p.lastIndexOf(SEP);
  if (i < 0) return null;
  const par = p.slice(0, i);
  return /^[A-Z]:$/i.test(par) ? par + SEP : par;
};
const baseOf = (p: string) => p.slice(p.lastIndexOf(SEP) + 1) || p;

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', dng: 'image/x-adobe-dng',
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
    size: kind === 'dir' ? null : Math.round(size ?? 0),
    modified_ms: Math.round(now() - ageMin * MIN),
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
const D = 1440; // minutes per day

/** Minutes since March 14 (this year if March has passed, else last year) at 4:20 PM. */
const sinceMarch = () => {
  const n = new Date(now());
  const y = n.getMonth() >= 3 ? n.getFullYear() : n.getFullYear() - 1;
  return (now() - new Date(y, 2, 14, 16, 20).getTime()) / MIN;
};
const leaseYear = () => new Date(now() - sinceMarch() * MIN).getFullYear();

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

const LEASE_NAME = 'Lease - 482 Valencia St (signed).pdf';

/** Installers older than 30 days in Downloads (~14 GB): what the AI cleanup proposes. */
const OLD_INSTALLERS: Spec[] = [
  ['Win11_24H2_English_x64.iso', 5.84 * GB, D * 64],
  ['DaVinci_Resolve_19.1_Windows.zip', 3.3 * GB, D * 75],
  ['Fedora-Workstation-Live-x86_64-41.iso', 2.6 * GB, D * 95],
  ['NVIDIA-566.36-desktop-win11-64bit-dch-whql.exe', 690 * MB, D * 40],
  ['Docker Desktop Installer.exe', 612 * MB, D * 48],
  ['blender-4.2.3-windows-x64.msi', 341 * MB, D * 110],
  ['PowerToysSetup-0.94.1-x64.exe', 290 * MB, D * 88],
  ['OBS-Studio-31.1.2-Windows-Installer.exe', 146 * MB, D * 70],
  ['DiscordSetup.exe', 98 * MB, D * 140],
  ['node-v22.11.0-x64.msi', 30 * MB, D * 60],
  ['python-3.13.0-amd64.exe', 27 * MB, D * 90],
  ['rustup-init.exe', 9.1 * MB, D * 150],
  ['VisualStudioSetup.exe', 4.2 * MB, D * 120],
  ['SteamSetup.exe', 2.3 * MB, D * 200],
];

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
  dir(DL, [
    ['IMG_4821.jpg', 3.4 * MB, 12], ['IMG_4820.jpg', 3.1 * MB, 14], ['IMG_4818.HEIC', 2.6 * MB, 58], ['IMG_4817.HEIC', 2.2 * MB, 61],
    ['Boarding pass - SFO to NRT.pdf', 212 * KB, 180], ['meeting-notes.md', 1.1 * KB, 240, NOTES], ['OBS-Studio-32.0.3-Windows-Installer.exe', 148 * MB, D + 300],
    ['ubuntu-24.04.3-desktop-amd64.iso', 6.1 * GB, D * 3], ['Invoice_2026-11.pdf', 88 * KB, D * 8], ['budget-2026.csv', 312, D * 9, BUDGET],
    ['agent.log', 18 * KB, D * 2, LOG], ['wallpapers.zip', 412 * MB, D * 12], ['Hard Fork - Ep 112.mp3', 54 * MB, D * 5],
    ['Lease renewal.docx', 46 * KB, D * 20], ['PowerToysSetup-0.96.0-x64.exe', 312 * MB, D * 22], [LEASE_NAME, 1.4 * MB, sinceMarch()],
    // duplicate copies of files that also live elsewhere (what /files/duplicates finds)
    ['japan-highlights (1).mp4', 1.4 * GB, D * 54], ['Lo-fi set (live).wav', 412 * MB, D * 31], ['IMG_4702.HEIC', 2.9 * MB, D * 18],
    ...OLD_INSTALLERS,
  ]);
  dir(join(HOME, 'Documents'), [
    ['Taxes 2025', 'dir', D * 40], ['Notes', 'dir', 200], ['Resumes', 'dir', D * 90], ['Budget 2026.xlsx', 38 * KB, D * 6],
    ['Lease agreement.pdf', 1.2 * MB, sinceMarch() + D * 365], ['README.txt', 512, D * 30, README], ['Q4 review.pptx', 9.8 * MB, D * 14],
  ]);
  dir(join(HOME, 'Documents\\Notes'), [['meeting-notes.md', 1.1 * KB, 200, NOTES], ['groceries.txt', 120, D, 'oat milk\neggs\nsourdough\nspinach\nlemons\ncoffee beans (light roast)\n']]);
  dir(join(HOME, 'Documents\\Taxes 2025'), [['W-2 2025.pdf', 180 * KB, D * 40], ['1099-INT.pdf', 96 * KB, D * 41], ['Renter insurance 2025.pdf', 240 * KB, D * 44]]);
  dir(join(HOME, 'Documents\\Resumes'), [['Tobin - Resume 2026.pdf', 140 * KB, D * 90], ['Tobin - Resume 2026.docx', 64 * KB, D * 90]]);
  dir(join(HOME, 'Pictures'), [
    ['Camera Roll', 'dir', 30], ['Screenshots', 'dir', 95], ['Japan 2025', 'dir', D * 60],
    ['sunset-ocean-beach.jpg', 4.8 * MB, D * 2], ['golden-gate-fog.jpg', 5.2 * MB, D * 5], ['twin-peaks-night.jpg', 3.9 * MB, D * 9], ['yosemite-valley.jpg', 6.4 * MB, D * 33],
    ['dolores-park.jpg', 4.1 * MB, D * 40], ['big-sur.jpg', 5.6 * MB, D * 52], ['IMG_4702.HEIC', 2.9 * MB, D * 18], ['tahoe-raw.dng', 24 * MB, D * 70],
  ]);
  dir(join(HOME, 'Pictures\\Japan 2025'), [
    ...Array.from({ length: 14 }, (_, i): Spec => [`DSC_${String(1180 + i * 7).padStart(4, '0')}.jpg`, (5 + (i % 4)) * MB, D * 60 + i * 30]),
    ['Kyoto night walk.mov', 2.1 * GB, D * 57],
  ]);
  dir(join(HOME, 'Pictures\\Camera Roll'), Array.from({ length: 9 }, (_, i): Spec => [`IMG_${4790 + i * 3}.jpg`, (2.6 + (i % 3) * 0.4) * MB, 30 + i * 400]));
  dir(join(HOME, 'Pictures\\Screenshots'), [['Screenshot 2026-12-09 094112.png', 1.8 * MB, 95], ['Screenshot 2026-12-07 160233.png', 1.1 * MB, 2900]]);
  dir(join(HOME, 'Videos'), [
    ['Captures', 'dir', D * 4], ['japan-highlights.mp4', 1.4 * GB, D * 55], ['screen-recording.mp4', 86 * MB, 300], ['Kyoto night walk.mov', 2.1 * GB, D * 58],
    ['Pixel tour 4K.mp4', 640 * MB, D * 26],
  ]);
  dir(join(HOME, 'Videos\\Captures'), [['Elden Ring 2026-12-05 22-14-08.mp4', 1.8 * GB, D * 4], ['Cyberpunk 2077 2026-11-29 20-41-55.mp4', 920 * MB, D * 10]]);
  dir(join(HOME, 'Music'), [['Burial - Untrue', 'dir', D * 300], ['voice-memo-ideas.m4a', 4.6 * MB, 140], ['Lo-fi set (live).wav', 412 * MB, D * 31]]);
  dir(join(HOME, 'Music\\Burial - Untrue'), ['Archangel', 'Near Dark', 'Ghost Hardware', 'Endorphin', 'Etched Headplate', 'In McDonalds', 'Untrue', 'Shell of Light'].map((t, i): Spec => [`${String(i + 1).padStart(2, '0')} ${t}.flac`, (24 + (i * 7) % 18) * MB, D * 300]));
  dir(join(HOME, 'dev'), [['alwayson', 'dir', 60], ['dotfiles', 'dir', D * 30], ['notes.md', 2 * KB, 600, NOTES]]);
  dir(join(HOME, 'dev\\alwayson'), [['crates', 'dir', 60], ['web', 'dir', 15], ['docs', 'dir', 300], ['Cargo.toml', 1.6 * KB, D, '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n'], ['README.md', 3.2 * KB, D, README], ['.gitignore', 120, 9000, 'target/\nnode_modules/\nweb/dist/\n']]);
  dir('C:\\', [['Program Files', 'dir', D * 2], ['Program Files (x86)', 'dir', D * 8], ['Users', 'dir', D * 100], ['Windows', 'dir', D], ['dev', 'dir', D * 3], ['pagefile.sys', 24 * GB, 30]]);
  dir('C:\\Users', [['tobin', 'dir', 12], ['Public', 'dir', D * 300]]);
  dir('D:\\', [['Games', 'dir', D * 2], ['Backups', 'dir', D * 7], ['Media', 'dir', D * 30], ['Photos archive', 'dir', D * 90]]);
  dir('D:\\Games', [['SteamLibrary', 'dir', D * 2], ['Epic Games', 'dir', D * 40]]);
  dir('D:\\Backups', [['phone-backup-2026-11.zip', 38 * GB, D * 20], ['laptop-2026-12-02.7z', 112 * GB, D * 7]]);
  dir('E:\\', [['Photos to sort', 'dir', D * 3], ['Firmware', 'dir', D * 30], ['IMG_0091.jpg', 3.2 * MB, D * 3], ['IMG_0092.jpg', 3.4 * MB, D * 3]]);
  dir(WSL, [['projects', 'dir', 200], ['.bashrc', 3.9 * KB, D * 50, '# ~/.bashrc\nexport PATH="$HOME/.cargo/bin:$PATH"\nalias ll="ls -alF"\n'], ['.profile', 807, D * 200], ['notes.txt', 640, 300, 'wsl: remember to run `sudo apt upgrade` after the 24.04.3 point release.\n'], ['setup.sh', 2.2 * KB, D * 12, '#!/usr/bin/env bash\nset -euo pipefail\nsudo apt update && sudo apt install -y build-essential pkg-config libssl-dev\ncurl https://sh.rustup.rs -sSf | sh -s -- -y\n']]);
  dir(join(WSL, 'projects'), [['ao-agent-linux', 'dir', 200], ['scratch', 'dir', D * 4]]);
}
seedFiles();

const DRIVES: FileRoot[] = [
  { id: 'drive:C:\\', name: 'Windows (C:)', path: 'C:\\', kind: 'drive', total: 1000 * GB, free: 118 * GB },
  { id: 'drive:D:\\', name: 'Data (D:)', path: 'D:\\', kind: 'drive', total: 2000 * GB, free: 724 * GB },
  { id: 'drive:E:\\', name: 'SanDisk (E:)', path: 'E:\\', kind: 'removable', total: 64 * GB, free: 41 * GB },
];
const roots = () => ({
  quick: [
    { id: 'recent', name: 'Recent', path: null, kind: 'recent', total: null, free: null },
    { id: 'desktop', name: 'Desktop', path: join(HOME, 'Desktop'), kind: 'folder', total: null, free: null },
    { id: 'downloads', name: 'Downloads', path: DL, kind: 'folder', total: null, free: null },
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
const norm = (p: string) => {
  const t = p.replace(/[\\/]+$/, '');
  return /^[A-Z]:$/i.test(t) ? t.toUpperCase() + SEP : t || p;
};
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
function uniqueName(dirPath: string, name: string) {
  const names = new Set((tree.get(dirPath) ?? []).map((e) => e.name.toLowerCase()));
  if (!names.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; ; i++) if (!names.has(`${base} (${i})${ext}`.toLowerCase())) return `${base} (${i})${ext}`;
}

/** Re-root a subtree (tree keys, entry paths, text content) from `from` to `to`; copy keeps the original. */
function reroot(from: string, to: string, copy: boolean) {
  for (const [k, v] of [...tree]) {
    if (k === from || k.startsWith(from + SEP)) {
      if (!copy) tree.delete(k);
      tree.set(to + k.slice(from.length), v.map((e) => ({ ...e, path: to + e.path.slice(from.length) })));
    }
  }
  for (const [k, t] of [...content]) {
    if (k === from || k.startsWith(from + SEP)) {
      if (!copy) content.delete(k);
      content.set(to + k.slice(from.length), t);
    }
  }
}

// ---------------------------------------------------------------- recycle bin (for /files/restore)
const bin = new Map<string, { entry: FileEntry; parent: string; subtree: [string, FileEntry[]][]; text: [string, string][] }>();
function trash(p: string) {
  const par = parentOf(p);
  if (!par) return;
  const entry = tree.get(par)?.find((e) => e.path === p);
  if (!entry) return;
  const subtree = [...tree].filter(([k]) => k === p || k.startsWith(p + SEP));
  const text = [...content].filter(([k]) => k === p || k.startsWith(p + SEP));
  bin.set(p, { entry, parent: par, subtree, text });
  tree.set(par, (tree.get(par) ?? []).filter((e) => e.path !== p));
  for (const [k] of subtree) tree.delete(k);
}
function restore(p: string): FileEntry | null {
  const b = bin.get(p);
  if (!b) return null;
  bin.delete(p);
  const entries = tree.get(b.parent);
  if (!entries) return null;
  const name = uniqueName(b.parent, b.entry.name);
  const e = name === b.entry.name ? b.entry : { ...b.entry, name, path: join(b.parent, name) };
  entries.push(e);
  for (const [k, v] of b.subtree) tree.set(e.path + k.slice(p.length), v.map((x) => ({ ...x, path: e.path + x.path.slice(p.length) })));
  for (const [k, t] of b.text) content.set(e.path + k.slice(p.length), t);
  return e;
}

// ============================================================================================ renders

/** A small generated landscape "photo" for any image path (stable per path). */
function photoSvg(path: string, size = 256, w = 256, h = 256): string {
  let x = hash(path);
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d);
  x = (x ^ (x >>> 12)) >>> 0;
  const hue = x % 360;
  const night = x % 7 === 0;
  const sky1 = night ? `hsl(${(hue + 200) % 360} 45% 12%)` : `hsl(${(hue + 190) % 360} 70% ${55 + (x % 15)}%)`;
  const sky2 = night ? `hsl(${(hue + 230) % 360} 40% 28%)` : `hsl(${(hue + 20) % 360} 85% ${72 + (x % 10)}%)`;
  const sunY = 40 + (x % 50);
  const sunX = 30 + ((x >> 3) % 180);
  const m = (o: number, a: number, light: number) => {
    let d = `M0 ${o}`;
    for (let i = 0; i <= 256; i += 32) d += ` L${i} ${o - Math.abs(Math.sin((i + (x >> 5) * a) / 37)) * a}`;
    return `<path d="${d} L256 256 L0 256Z" fill="hsl(${(hue + 140) % 360} ${night ? 20 : 30}% ${light}%)"/>`;
  };
  const sw = Math.round((size * w) / Math.max(w, h));
  const sh = Math.round((size * h) / Math.max(w, h));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sw}" height="${sh}" viewBox="0 ${(256 - (256 * h) / w) / 2} 256 ${(256 * h) / w}" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky1}"/><stop offset="1" stop-color="${sky2}"/></linearGradient></defs><rect width="256" height="256" fill="url(#s)"/><circle cx="${sunX}" cy="${sunY}" r="${night ? 12 : 22}" fill="${night ? '#f4f1e1' : '#fff6d8'}" opacity="0.92"/>${m(170, 50, night ? 18 : 48)}${m(200, 34, night ? 12 : 36)}${m(232, 20, night ? 8 : 24)}</svg>`;
}
const screenshotSvg = (path: string) => {
  const h = hash(path);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="160" viewBox="0 0 256 160"><rect width="256" height="160" fill="#1e1f24"/><rect x="0" y="0" width="256" height="14" fill="#2b2d34"/><circle cx="9" cy="7" r="3" fill="#ff5f57"/><circle cx="19" cy="7" r="3" fill="#febc2e"/><circle cx="29" cy="7" r="3" fill="#28c840"/><rect x="0" y="14" width="56" height="146" fill="#25262c"/>${Array.from({ length: 9 }, (_, i) => `<rect x="70" y="${26 + i * 14}" width="${60 + ((h >> i) % 120)}" height="6" rx="3" fill="hsl(${(h + i * 40) % 360} 60% 65%)" opacity="0.8"/>`).join('')}${Array.from({ length: 6 }, (_, i) => `<rect x="10" y="${26 + i * 14}" width="36" height="6" rx="3" fill="#4a4c55"/>`).join('')}</svg>`;
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** First page of a PDF, rendered like a printed document (title, body lines, a table or signature). */
function pdfPageSvg(e: FileEntry): { svg: string; pages: number } {
  const n = e.name.replace(/\.pdf$/i, '');
  const h = hash(e.path);
  const lease = /lease/i.test(n);
  const title = lease ? 'RESIDENTIAL LEASE AGREEMENT' : /boarding/i.test(n) ? 'BOARDING PASS' : /invoice/i.test(n) ? 'INVOICE' : /w-2/i.test(n) ? 'Form W-2  Wage and Tax Statement' : /resume/i.test(n) ? 'TOBIN' : n.toUpperCase().slice(0, 30);
  const sub = lease
    ? `482 Valencia St, Apt 3 · San Francisco, CA · Term Apr 1, ${leaseYear()} – Mar 31, ${leaseYear() + 1}`
    : /boarding/i.test(n)
      ? 'SFO → NRT · UA 837 · Seat 34K · Gate G93 · Boards 10:35'
      : /invoice/i.test(n)
        ? 'Invoice #2026-11 · Due Dec 15 · Sonic.net, Inc.'
        : 'Prepared for Tobin';
  const lines = Array.from({ length: 13 }, (_, i) => {
    const w = 300 - ((h >> (i % 16)) % 110);
    return `<rect x="44" y="${132 + i * 17}" width="${i % 5 === 4 ? w * 0.55 : w}" height="6" rx="3" fill="#c9cbd2"/>`;
  }).join('');
  const box = lease
    ? `<rect x="44" y="370" width="344" height="58" rx="6" fill="#f3f4f7" stroke="#dadce3"/><text x="58" y="392" font-size="11" fill="#5b5f6b" font-family="Helvetica,Arial">Monthly rent</text><text x="58" y="416" font-size="18" font-weight="700" fill="#1c1d22" font-family="Helvetica,Arial">$2,450.00</text><text x="230" y="392" font-size="11" fill="#5b5f6b" font-family="Helvetica,Arial">Security deposit</text><text x="230" y="416" font-size="18" font-weight="700" fill="#1c1d22" font-family="Helvetica,Arial">$3,675.00</text><path d="M60 500c20-18 34 10 52-6s30-14 44 4" stroke="#2a4bd7" stroke-width="2" fill="none"/><rect x="44" y="508" width="150" height="1" fill="#9aa0ad"/><text x="44" y="524" font-size="10" fill="#5b5f6b" font-family="Helvetica,Arial">Tenant · Signed Mar 14, ${leaseYear()}</text>`
    : `<rect x="44" y="370" width="344" height="120" rx="6" fill="#f3f4f7" stroke="#dadce3"/>${Array.from({ length: 5 }, (_, i) => `<rect x="58" y="${386 + i * 20}" width="${150 + ((h >> i) % 80)}" height="6" rx="3" fill="#c3c6cf"/><rect x="${330 - ((h >> (i + 3)) % 30)}" y="${386 + i * 20}" width="${36 + ((h >> (i + 3)) % 30)}" height="6" rx="3" fill="#a9adb8"/>`).join('')}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="560" viewBox="0 0 432 560"><rect width="432" height="560" fill="#ffffff"/><rect x="44" y="40" width="40" height="40" rx="8" fill="hsl(${h % 360} 55% 46%)"/><text x="98" y="66" font-size="${title.length > 24 ? 14 : 17}" font-weight="800" fill="#16171b" font-family="Helvetica,Arial" letter-spacing="0.5">${esc(title)}</text><text x="44" y="108" font-size="10.5" fill="#5b5f6b" font-family="Helvetica,Arial">${esc(sub)}</text><rect x="44" y="118" width="344" height="1" fill="#e2e4ea"/>${lines}${box}<text x="388" y="540" font-size="9" fill="#9aa0ad" text-anchor="end" font-family="Helvetica,Arial">Page 1</text></svg>`;
  return { svg, pages: lease ? 14 : /boarding|invoice/i.test(n) ? 1 : 2 + (h % 9) };
}

/** A video poster frame: a photo with a cinematic letterbox. */
function posterSvg(e: FileEntry, size: number) {
  const capture = /captures|elden|cyberpunk/i.test(e.path);
  if (capture) {
    const h = hash(e.path);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${Math.round(size * 0.5625)}" viewBox="0 0 256 144"><defs><radialGradient id="g" cx="0.5" cy="0.6" r="0.8"><stop offset="0" stop-color="hsl(${h % 360} 70% 45%)"/><stop offset="1" stop-color="#0b0b10"/></radialGradient></defs><rect width="256" height="144" fill="url(#g)"/><path d="M0 120 L60 84 L110 104 L170 64 L256 110 L256 144 L0 144Z" fill="#0c0d12" opacity="0.85"/><circle cx="180" cy="40" r="10" fill="#ffe7a8" opacity="0.8"/><rect x="10" y="10" width="54" height="5" rx="2.5" fill="#fff" opacity="0.55"/><rect x="10" y="19" width="36" height="5" rx="2.5" fill="#fff" opacity="0.35"/></svg>`;
  }
  return photoSvg(e.path + '#poster', size, 256, 144);
}

function textFor(e: FileEntry): string {
  const t = content.get(e.path);
  if (t) return t;
  return `${e.name}\n\nGenerated demo content for ${e.path}.\nThis file is ${e.size ?? 0} bytes on your PC.\n`;
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const svgRes = (svg: string, extra: Record<string, string> = {}) => new Response(svg, { headers: { 'content-type': 'image/svg+xml', ...extra } });

// ============================================================================================ search + semantic

function* walk(root: string): Generator<FileEntry> {
  const stack = [norm(root)];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of tree.get(d) ?? []) {
      yield e;
      if (e.kind === 'dir' && !/node_modules|\.git$|AppData/.test(e.name)) stack.push(e.path);
    }
  }
}

/** What the agent's (proposed) semantic index "knows" about a file's contents. */
const ABOUT: [RegExp, string][] = [
  [/Lease - 482 Valencia/i, `Residential lease agreement · 482 Valencia St, Apt 3 · Term Apr 1 – Mar 31 · Rent $2,450/mo · Signed by you on Mar 14`],
  [/Lease agreement\.pdf/i, `Previous lease (2025) · 482 Valencia St · Rent $2,350/mo · Expired Mar 31`],
  [/Lease renewal\.docx/i, `Draft renewal letter to Mission Property Mgmt asking to keep rent at $2,450`],
  [/Renter insurance/i, `Lemonade renters policy · $30k personal property · Covers 482 Valencia St`],
  [/Boarding pass/i, `United UA 837 SFO → NRT · Seat 34K · Departs 11:05 AM`],
  [/Invoice_2026-11/i, `Sonic gigabit internet · November · $70.00 · Paid`],
  [/W-2 2025/i, `2025 W-2 from Northwind Labs · Box 1 wages $148,200`],
  [/1099-INT/i, `2025 1099-INT · Ally Bank · Interest $612.40`],
  [/Budget 2026\.xlsx|budget-2026\.csv/i, `Monthly budget · Rent $2,450 · Savings $1,500 · 8 categories`],
  [/Resume 2026/i, `Résumé · Senior software engineer · Rust, TypeScript, distributed systems`],
  [/Q4 review/i, `Q4 business review deck · 24 slides · Revenue +18% QoQ`],
  [/wireframes\.pdf/i, `AlwaysOn app wireframes · Home, Files, Control tabs · 12 pages`],
  [/DSC_/i, `Photo from Japan 2025 · Kyoto / Tokyo · Sony A7 IV`],
  [/japan-highlights|Kyoto night walk/i, `Video from the Japan 2025 trip · Kyoto, Fushimi Inari, Shibuya at night`],
  [/meeting-notes|Project ideas|notes\.md/i, `AlwaysOn roadmap meeting · Ship PWA redesign before the holidays · Feature freeze Dec 19`],
  [/voice-memo/i, `Voice memo · 3 min · Ideas for the Files page and the miner auto-pause`],
  [/Hard Fork/i, `Podcast episode · 54 min · AI agents, the phone as a remote control`],
  [/Win11|Fedora|ubuntu.*iso/i, `Operating system installer disk image`],
  [/Setup|Installer|\.msi$|rustup-init/i, `Application installer`],
];
const about = (e: FileEntry) => ABOUT.find(([re]) => re.test(e.name))?.[1] ?? null;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const KIND_WORDS: [RegExp, (e: FileEntry) => boolean][] = [
  [/\bpdfs?\b/, (e) => e.ext === 'pdf'],
  [/\b(photos?|pictures?|images?|pics?)\b/, (e) => /^(jpg|jpeg|png|heic|dng|webp)$/.test(e.ext ?? '')],
  [/\b(videos?|movies?|clips?|recordings?)\b/, (e) => /^(mp4|mov|mkv)$/.test(e.ext ?? '')],
  [/\b(spreadsheets?|excel|sheets?)\b/, (e) => /^(xlsx|csv)$/.test(e.ext ?? '')],
  [/\b(installers?|setup)\b/, (e) => /^(exe|msi|iso)$/.test(e.ext ?? '')],
  [/\b(audio|songs?|music|podcasts?|memos?)\b/, (e) => /^(mp3|m4a|flac|wav)$/.test(e.ext ?? '')],
];
const STOP = new Set(['the', 'a', 'an', 'from', 'my', 'of', 'in', 'on', 'find', 'show', 'me', 'that', 'with', 'for', 'i', 'to', 'where', 'is', 'file', 'files', 'and', 'last', 'this', 'year', 'haven', 't', 'opened', 'big']);

function semantic(q: string, limit = 6, summary = true) {
  const ql = q.toLowerCase();
  const month = MONTHS.findIndex((m) => ql.includes(m) || new RegExp(`\\b${m.slice(0, 3)}\\b`).test(ql));
  const kinds = KIND_WORDS.filter(([re]) => re.test(ql)).map(([, f]) => f);
  const terms = ql.split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP.has(t) && !MONTHS.includes(t) && !KIND_WORDS.some(([re]) => re.test(t)));
  const out: { entry: FileEntry; snippet: string; score: number; reason: string; matches: string[]; inside: string[] }[] = [];
  const seen = new Set<string>();
  const quote = (ts: string[]) => ts.map((t) => `“${t}”`).reduce((a, t, i, all) => (i === 0 ? t : i === all.length - 1 ? `${a} and ${t}` : `${a}, ${t}`), '');
  const kindName = (e: FileEntry) => (e.ext === 'pdf' ? 'PDF' : /^(jpg|jpeg|png|heic|dng|webp)$/.test(e.ext ?? '') ? 'Photo' : /^(mp4|mov|mkv)$/.test(e.ext ?? '') ? 'Video' : /^(xlsx|csv)$/.test(e.ext ?? '') ? 'Spreadsheet' : /^(mp3|m4a|flac|wav)$/.test(e.ext ?? '') ? 'Audio' : 'Installer');
  for (const e of walk(HOME)) {
    if (e.kind === 'dir' || e.hidden || seen.has(e.name)) continue;
    const ab = about(e);
    const hay = `${e.name} ${ab ?? ''} ${e.path}`.toLowerCase();
    let s = 0;
    for (const t of terms) if (hay.includes(t)) s += e.name.toLowerCase().includes(t) ? 2 : 1.4;
    if (!s && !kinds.length) continue;
    if (kinds.length && !kinds.some((f) => f(e))) continue;
    if (kinds.length) s += 1;
    const monthHit = month >= 0 && !!e.modified_ms && new Date(e.modified_ms).getMonth() === month;
    if (monthHit) s += 2.5;
    const trip = /japan/.test(ql) && /DSC_|japan|kyoto/i.test(e.name);
    if (trip) s += 2;
    if (!s) continue;
    if (ab) s += 0.4;
    seen.add(e.name);
    // why it matched: words found inside the file, words in its name, the month, the kind
    const nl = e.name.toLowerCase();
    const inside = terms.filter((t) => (ab ?? '').toLowerCase().includes(t));
    const inName = terms.filter((t) => nl.includes(t) && !inside.includes(t));
    const mon = monthHit ? new Date(e.modified_ms!).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : null;
    const reason = [
      inside.length ? `Mentions ${quote(inside)}` : '',
      inName.length ? `${quote(inName)} in the name` : '',
      trip ? 'From your Japan 2025 trip' : '',
      mon ? `Modified ${mon}` : '',
      kinds.length && !inside.length && !inName.length ? kindName(e) : '',
    ].filter(Boolean).join(' · ');
    const snippet = ab ?? `${e.name} in ${baseOf(parentOf(e.path) ?? '')}`;
    const matches = [...inside, ...inName, ...(mon && snippet.includes(mon.slice(0, 3)) ? [mon.slice(0, 3)] : [])];
    out.push({ entry: e, snippet, score: s, reason: reason || 'Similar topic', matches, inside });
  }
  out.sort((a, b) => b.score - a.score || (b.entry.modified_ms ?? 0) - (a.entry.modified_ms ?? 0));
  const top = out.slice(0, limit);
  const max = top[0]?.score ?? 1;
  const results = top.map((r, i) => ({ ...r, score: Math.round(Math.min(0.98, (r.score / max) * (0.97 - i * 0.035)) * 100) / 100 }));
  const best = results[0];
  const answer = !summary
    ? ''
    : !best
    ? `I couldn’t find anything on your PC that matches “${q}”. Try different words, or search by name instead.`
    : /lease/i.test(ql) && /Valencia/.test(best.entry.name)
      ? `The lease you signed in March is **${best.entry.name}** in Downloads — 14 pages, rent **$2,450/mo**, term through March 31, ${leaseYear() + 1}.`
      : `Best match: **${best.entry.name}** in ${baseOf(parentOf(best.entry.path) ?? '')}${results.length > 1 ? `, plus ${results.length - 1} more that look related` : ''}.`;
  return { query: q, answer, results, indexed: 48210, sources: ['PDFs', 'Office', 'text'], elapsed_ms: 640 + (hash(q) % 500) };
}

// ============================================================================================ duplicates

/** Same size + same name once " (1)" / " - Copy" / "(live)"-style copy suffixes are stripped. */
const stem = (name: string) =>
  name
    .toLowerCase()
    .replace(/\s*(\(\d+\)|- copy|copy)(?=\.[^.]+$|$)/, '')
    .trim();
const isCopyName = (name: string) => /\s*(\(\d+\)|- copy)(?=\.[^.]+$|$)/i.test(name);

function duplicates(path: string | null, minSize: number) {
  const rootsToScan = path ? [norm(path)] : [HOME];
  const by = new Map<string, FileEntry[]>();
  let scanned = 0;
  for (const r of rootsToScan)
    for (const e of walk(r)) {
      scanned++;
      if (e.kind === 'dir' || e.hidden || (e.size ?? 0) < minSize) continue;
      const k = `${e.size}:${stem(e.name)}`;
      by.set(k, [...(by.get(k) ?? []), e]);
    }
  // keep the copy in a "real" library folder over Downloads/Desktop, the original name over "(1)", then the oldest
  const rank = (e: FileEntry) => (/\\(Downloads|Desktop)\\/i.test(e.path) ? 1 : 0) + (isCopyName(e.name) ? 2 : 0);
  const groups = [...by.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const sorted = [...g].sort((a, b) => rank(a) - rank(b) || (a.modified_ms ?? 0) - (b.modified_ms ?? 0));
      return { size: sorted[0].size ?? 0, keep: sorted[0].path, entries: sorted };
    })
    .sort((a, b) => b.size * (b.entries.length - 1) - a.size * (a.entries.length - 1));
  const wasted = groups.reduce((n, g) => n + g.size * (g.entries.length - 1), 0);
  return { path: path ? norm(path) : null, groups, wasted, scanned: scanned * 41 + 18_204, elapsed_ms: 900 + (hash(path ?? '*') % 700) };
}

// ============================================================================================ usage

/** Size of a folder from the mock tree, padding empty system folders with a stable synthetic size. */
function folderSize(p: string): { size: number; items: number } {
  let size = 0;
  let items = 0;
  for (const e of walk(p)) {
    items++;
    if (e.kind !== 'dir') size += e.size ?? 0;
    else if (!(tree.get(e.path) ?? []).length) size += (0.4 + (hash(e.path) % 900) / 100) * GB;
  }
  if (!size) size = (1 + (hash(p) % 3000) / 100) * GB;
  return { size, items };
}
const USAGE_C = {
  categories: [
    { id: 'games', label: 'Games', size: 268 * GB },
    { id: 'apps', label: 'Apps', size: 214 * GB },
    { id: 'media', label: 'Photos & Videos', size: 148 * GB },
    { id: 'system', label: 'System', size: 92 * GB },
    { id: 'docs', label: 'Documents & Downloads', size: 44 * GB },
    { id: 'other', label: 'Other', size: 116 * GB },
  ],
  folders: [
    { name: 'Program Files (x86)', path: 'C:\\Program Files (x86)', size: 248 * GB, items: 182_410, note: 'Steam games' },
    { name: 'Program Files', path: 'C:\\Program Files', size: 186 * GB, items: 241_002 },
    { name: 'AppData', path: HOME + '\\AppData', size: 96 * GB, items: 512_880, note: 'App caches' },
    { name: 'Videos', path: HOME + '\\Videos', size: 64 * GB, items: 312 },
    { name: 'Pictures', path: HOME + '\\Pictures', size: 52 * GB, items: 9_804 },
    { name: 'Windows', path: 'C:\\Windows', size: 41 * GB, items: 318_550 },
    { name: 'Downloads', path: DL, size: 0, items: 0 },
    { name: 'pagefile.sys', path: 'C:\\pagefile.sys', size: 24 * GB, items: 1 },
    { name: 'dev', path: HOME + '\\dev', size: 18 * GB, items: 88_230 },
    { name: 'Documents', path: HOME + '\\Documents', size: 6.2 * GB, items: 1_420 },
  ],
};
const USAGE_D = {
  categories: [
    { id: 'games', label: 'Games', size: 780 * GB },
    { id: 'backups', label: 'Backups', size: 150 * GB },
    { id: 'media', label: 'Photos & Videos', size: 312 * GB },
    { id: 'other', label: 'Other', size: 34 * GB },
  ],
  folders: [
    { name: 'SteamLibrary', path: 'D:\\Games\\SteamLibrary', size: 612 * GB, items: 98_120, note: 'Games' },
    { name: 'Media', path: 'D:\\Media', size: 228 * GB, items: 4_812 },
    { name: 'Epic Games', path: 'D:\\Games\\Epic Games', size: 168 * GB, items: 40_221 },
    { name: 'laptop-2026-12-02.7z', path: 'D:\\Backups\\laptop-2026-12-02.7z', size: 112 * GB, items: 1 },
    { name: 'Photos archive', path: 'D:\\Photos archive', size: 84 * GB, items: 21_402 },
    { name: 'phone-backup-2026-11.zip', path: 'D:\\Backups\\phone-backup-2026-11.zip', size: 38 * GB, items: 1 },
  ],
};
/** Folders the mock tree doesn't model (Program Files, AppData…): stable made-up children whose sizes add up
 *  to what the drive-level scan reported, so the storage treemap can drill into them. */
const SYNTH: Record<string, string[]> = {
  'C:\\Program Files (x86)': ['Steam', 'Microsoft', 'Ubisoft', 'Common Files', 'Battle.net', 'Google', 'Windows Kits', 'NVIDIA Corporation', 'Razer', 'Microsoft.NET', 'Windows Defender', 'Internet Explorer'],
  'C:\\Program Files (x86)\\Steam': ['steamapps', 'appcache', 'package', 'logs', 'bin', 'config', 'dumps', 'userdata'],
  'C:\\Program Files': ['WindowsApps', 'NVIDIA Corporation', 'Adobe', 'Microsoft Office', 'JetBrains', 'Docker', 'ASUS', 'Mozilla Firefox', 'Git', 'PowerShell', 'Zoom', 'VideoLAN'],
  [HOME + '\\AppData']: ['Local', 'Roaming', 'LocalLow'],
  [HOME + '\\AppData\\Local']: ['Docker', 'NVIDIA', 'Google', 'Microsoft', 'Packages', 'Temp', 'pnpm', 'Discord', 'Spotify', 'D3DSCache', 'CrashDumps', 'npm-cache'],
  'C:\\Windows': ['WinSxS', 'System32', 'SysWOW64', 'Installer', 'SoftwareDistribution', 'assembly', 'Fonts', 'Logs', 'Temp', 'servicing'],
  'D:\\Games\\SteamLibrary': ['Cyberpunk 2077', 'Baldur’s Gate 3', 'Call of Duty', 'Starfield', 'Red Dead Redemption 2', 'Forza Horizon 5', 'Elden Ring', 'Counter-Strike 2', 'Hades II', 'Stardew Valley'],
  'D:\\Games\\Epic Games': ['Fortnite', 'Alan Wake 2', 'Hogwarts Legacy', 'Rocket League', 'Launcher'],
  'D:\\Media': ['Movies', 'TV', 'Music', 'Recordings'],
};
const scanned = (p: string) => [...USAGE_C.folders, ...USAGE_D.folders].find((f) => f.path === p)?.size;
function synthKids(p: string): { name: string; path: string; size: number; items: number }[] {
  const names = SYNTH[p] ?? ['Data', 'Cache', 'Logs', 'Backup', 'Temp', 'Config'].slice(0, 3 + (hash(p) % 4));
  const total = scanned(p) ?? synthSize.get(p) ?? folderSize(p).size;
  // a steep, stable power-law split: a couple of big folders and a long tail of small ones
  const w = names.map((n, i) => 1 / Math.pow(i + 1, 1.35) * (0.8 + (hash(p + n) % 40) / 100));
  const sum = w.reduce((a, b) => a + b, 0);
  return names.map((n, i) => {
    const path = join(p, n);
    const size = Math.round((w[i] / sum) * total);
    synthSize.set(path, size);
    return { name: n, path, size, items: Math.max(2, Math.round(size / (3 * 1024 * 1024))) };
  });
}
const synthSize = new Map<string, number>();
function usage(path: string) {
  const p = norm(path);
  const root = [...DRIVES, ...roots().other].find((r) => r.path && norm(r.path) === p);
  if (root && p === 'C:\\') {
    const dl = folderSize(DL);
    const folders = USAGE_C.folders.map((f) => (f.path === DL ? { ...f, size: dl.size, items: dl.items } : f)).sort((a, b) => b.size - a.size);
    return { path: p, total: root.total, free: root.free, used: root.total! - root.free!, categories: USAGE_C.categories, folders, scanned_ms: now() - 4 * MIN };
  }
  if (root && p === 'D:\\') return { path: p, total: root.total, free: root.free, used: root.total! - root.free!, ...USAGE_D, scanned_ms: now() - 22 * MIN };
  const kids = (tree.get(p) ?? []).map((e) => (e.kind === 'dir' ? { name: e.name, path: e.path, ...folderSize(e.path) } : { name: e.name, path: e.path, size: e.size ?? 0, items: 1 }));
  if (!kids.length) kids.push(...synthKids(p));
  kids.sort((a, b) => b.size - a.size);
  const used = kids.reduce((n, k) => n + k.size, 0);
  const media = kids.filter((k) => /\.(jpg|png|heic|mp4|mov|dng)$/i.test(k.name) || /pictures|videos|photos|camera/i.test(k.name)).reduce((n, k) => n + k.size, 0);
  return {
    path: p,
    total: root?.total ?? null,
    free: root?.free ?? null,
    used: root ? root.total! - root.free! : used,
    categories: [
      { id: 'media', label: 'Photos & Videos', size: media },
      { id: 'other', label: 'Other', size: Math.max(0, (root ? root.total! - root.free! : used) - media) },
    ].filter((c) => c.size > 0),
    folders: kids.slice(0, 10),
    scanned_ms: now() - MIN,
  };
}

// ============================================================================================ routes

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
    'GET',
    /^\/files\/search$/,
    async (_b, _m, q) => {
      const p = norm(q.get('path') ?? HOME);
      const query = (q.get('q') ?? '').trim();
      if (query.length < 2) fail(400, 'Query must be at least 2 characters');
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const limit = Math.min(500, Number(q.get('limit') ?? 100));
      const hidden = q.get('hidden') === 'true';
      await sleep(220 + Math.random() * 380);
      let scanned = 0;
      const hits: { e: FileEntry; rank: number }[] = [];
      for (const e of walk(p)) {
        scanned++;
        if (e.hidden && !hidden) continue;
        const n = e.name.toLowerCase();
        if (!terms.every((t) => n.includes(t))) continue;
        const stem = n.replace(/\.[^.]+$/, '');
        hits.push({ e, rank: stem === query.toLowerCase() ? 0 : n.startsWith(terms[0]) ? 1 : 2 });
      }
      hits.sort((a, b) => a.rank - b.rank || (b.e.modified_ms ?? 0) - (a.e.modified_ms ?? 0));
      return { path: p, query, results: hits.slice(0, limit).map((h) => h.e), scanned: scanned * 37 + (hash(p) % 900), truncated: hits.length > limit, elapsed_ms: 180 + (hash(query) % 600) };
    },
  ],
  [
    'GET',
    /^\/files\/semantic$/,
    async (_b, _m, q) => {
      const query = (q.get('q') ?? '').trim();
      if (query.length < 3) fail(400, 'Describe the file in a few words');
      await sleep(700 + Math.random() * 500);
      return semantic(query, Number(q.get('limit') ?? 6), q.get('summary') === '1');
    },
  ],
  ['GET', /^\/files\/usage$/, async (_b, _m, q) => (await sleep(380), usage(q.get('path') ?? 'C:\\'))],
  // backend gap: content-identical copies (size bucket → hash), with the copy we suggest keeping
  ['GET', /^\/files\/duplicates$/, async (_b, _m, q) => (await sleep(520 + Math.random() * 300), duplicates(q.get('path'), Number(q.get('min_size') ?? MB)))],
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
      reroot(path, ne.path, false);
      return ne;
    },
  ],
  [
    'POST',
    /^\/files\/delete$/,
    async (b) => {
      const paths = (b.paths as string[]) ?? [];
      for (const p of paths) if (PROTECTED.has(p)) fail(403, `${baseOf(p)} is a protected folder`);
      await sleep(160 + paths.length * 25);
      for (const p of paths) {
        if (b.permanent) {
          const par = parentOf(p);
          if (par) tree.set(par, (tree.get(par) ?? []).filter((e) => e.path !== p));
          for (const k of [...tree.keys()]) if (k === p || k.startsWith(p + SEP)) tree.delete(k);
        } else trash(p);
      }
      return { ok: true, deleted: paths.length, permanent: !!b.permanent };
    },
  ],
  [
    // backend gap: put items back from the Recycle Bin (Undo after a delete)
    'POST',
    /^\/files\/restore$/,
    async (b) => {
      const paths = (b.paths as string[]) ?? [];
      await sleep(180);
      const entries = paths.map(restore).filter((e): e is FileEntry => !!e);
      if (!entries.length) fail(404, 'Those items are no longer in the Recycle Bin');
      return { ok: true, restored: entries.length, entries };
    },
  ],
  ...(['move', 'copy'] as const).map(
    (op): MockRoute => [
      // backend gap: move / copy items into another folder (name conflicts get " (1)")
      'POST',
      new RegExp(`^/files/${op}$`),
      async (b) => {
        const paths = (b.paths as string[]) ?? [];
        const dest = norm(String(b.dest ?? ''));
        const target = list(dest);
        if (op === 'move') for (const p of paths) if (PROTECTED.has(p)) fail(403, `${baseOf(p)} can’t be moved`);
        for (const p of paths) if (dest === p || dest.startsWith(p + SEP)) fail(400, `Can’t ${op} “${baseOf(p)}” into itself`);
        await sleep(260 + paths.length * 60);
        const out: FileEntry[] = [];
        for (const p of paths) {
          const src = findEntry(p);
          const par = parentOf(p);
          if (!src || !par) continue;
          if (op === 'move' && norm(par) === dest) {
            out.push(src);
            continue;
          }
          const name = uniqueName(dest, src.name);
          const e: FileEntry = { ...src, name, path: join(dest, name), ...(op === 'copy' ? { modified_ms: now() } : {}) };
          if (op === 'move') tree.set(par, (tree.get(par) ?? []).filter((x) => x.path !== p));
          target.push(e);
          reroot(p, e.path, op === 'copy');
          out.push(e);
        }
        return op === 'move' ? { ok: true, moved: out } : { ok: true, copied: out };
      },
    ],
  ),
  [
    // backend gap: time-limited public link through the agent's tunnel (Tailscale Funnel / Cloudflare)
    'POST',
    /^\/files\/share$/,
    async (b) => {
      const path = String(b.path ?? '');
      if (!findEntry(path)) fail(404, 'Not found');
      const ttl = Math.min(30 * DAY, Math.max(300_000, Number(b.ttl_s ?? 86400) * 1000));
      await sleep(420);
      const id = (hash(path + now()) >>> 0).toString(36).slice(0, 6) + Math.random().toString(36).slice(2, 6);
      return { url: `https://tobin-pc.tail3c9a.ts.net/s/${id}`, expires_ms: now() + ttl, path };
    },
  ],
  [
    // backend gap: one link for several items, zipped on the PC as it streams
    'POST',
    /^\/files\/share-zip$/,
    async (b) => {
      const paths = Array.isArray(b.paths) ? b.paths.map(String) : [];
      if (!paths.length) fail(400, 'Nothing to share');
      const entries = paths.map((p) => findEntry(p) ?? fail(404, `${baseOf(p)} wasn’t found`));
      const ttl = Math.min(30 * DAY, Math.max(300_000, Number(b.ttl_s ?? 86400) * 1000));
      await sleep(520);
      const size = entries.reduce((n, e) => n + (e.kind === 'dir' ? folderSize(e.path).size : (e.size ?? 0)), 0);
      const par = parentOf(paths[0]);
      const id = (hash(paths.join('|') + now()) >>> 0).toString(36).slice(0, 6) + Math.random().toString(36).slice(2, 6);
      return { url: `https://tobin-pc.tail3c9a.ts.net/s/${id}`, expires_ms: now() + ttl, name: `${par ? baseOf(par) : 'Files'} (${paths.length} items).zip`, size, count: paths.length };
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
      // like the real agent: only formats its decoder reads (no HEIC/RAW, no non-images)
      if (!/\.(jpe?g|png|gif|webp|bmp|tiff?|avif|svg)$/i.test(p)) return json({ error: 'Unsupported image format', code: 'unsupported' }, 415);
      const svg = /screenshot/i.test(p) ? screenshotSvg(p) : photoSvg(p, Number(q.get('size') ?? 256));
      return svgRes(svg);
    },
  ],
  [
    // backend gap: server-side preview (HEIC/RAW → JPEG, PDF first page, video poster frame)
    'GET',
    /^\/files\/preview$/,
    async (_b, init, _m, q) => {
      const p = q.get('path') ?? '';
      const size = Number(q.get('size') ?? 512);
      const e = findEntry(p);
      await sleep(160 + Math.random() * 320, init.signal);
      if (!e) return json({ error: 'Not found', code: 'not_found' }, 404);
      if (e.ext === 'pdf') {
        const { svg, pages } = pdfPageSvg(e);
        return svgRes(svg, { 'x-page-count': String(pages) });
      }
      if (/^(mp4|mov|mkv|webm|m4v)$/.test(e.ext ?? '')) return svgRes(posterSvg(e, size), { 'x-duration-s': String(60 + (hash(p) % 1800)) });
      if (/^(heic|heif|dng|raw|cr2|nef|arw)$/.test(e.ext ?? '')) return svgRes(photoSvg(p, size, 256, 320));
      return json({ error: 'No preview for this type', code: 'unsupported' }, 415);
    },
  ],
  [
    'GET',
    /^\/files\/download$/,
    async (_b, init, _m, q) => {
      const p = q.get('path') ?? '';
      const e = findEntry(p);
      await sleep(200, init.signal);
      if (!e) return json({ error: 'Not found', code: 'not_found' }, 404);
      if (e.mime?.startsWith('image/')) return svgRes(/screenshot/i.test(p) ? screenshotSvg(p) : photoSvg(p, 1024));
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
      const d = norm(q.get('dir') ?? DL);
      const entries = tree.get(d);
      if (!entries) return json({ error: 'Folder not found', code: 'not_found' }, 404);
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
      return json({ uploaded });
    },
  ],
];

const gb = (n: number) => `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB`;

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
    'files.selection': (b) => {
      const d = b.data as { files?: { name: string; size?: number | null; kind?: string; text?: string }[] } | null;
      const fs = d?.files ?? [];
      const texts = fs.filter((f) => f.text);
      const lines = fs.slice(0, 6).map((f) => `- **${f.name}** — ${f.text ? (/notes|meeting|ideas/i.test(f.name) ? 'roadmap meeting: PWA redesign ships before the holidays, freeze Dec 19' : /budget|csv/i.test(f.name) ? 'monthly budget, $5,064/mo with $1,500 to savings' : /log/i.test(f.name) ? 'agent log, a brief fan 2 dropout and one calendar timeout' : `starts “${f.text.slice(0, 48).trim()}…”`) : `${f.kind ?? 'file'}${f.size ? `, ${f.size > GB ? gb(f.size) : `${Math.max(1, Math.round(f.size / MB))} MB`}` : ''}`}`);
      return `You picked **${fs.length} items**${texts.length ? `; I read the ${texts.length} text ${texts.length === 1 ? 'file' : 'files'}` : ''}.\n\n${lines.join('\n')}${fs.length > 6 ? `\n- …and ${fs.length - 6} more` : ''}\n\n${texts.some((f) => /notes|meeting/i.test(f.name)) ? 'The one thing to act on: the **Dec 19 feature freeze**.' : 'Nothing here needs action.'}`;
    },
    'files.cleanup': (b) => {
      const d = b.data as { kind?: string; drive?: string; items?: { name: string; size: number; age_days: number; reason?: string }[]; total?: number } | null;
      const items = d?.items ?? [];
      const drive = d?.drive ?? 'Windows (C:)';
      if (d?.kind === 'duplicates') {
        const big = [...items].sort((a, x) => x.size - a.size).slice(0, 2);
        return `I found **${items.length} extra ${items.length === 1 ? 'copy' : 'copies'}** of files you already have — same size and same contents, byte for byte.\n\n- **${big.map((i) => i.name).join('** and **')}** are the biggest (${gb(big.reduce((n, i) => n + i.size, 0))}).\n- I keep the copy in your **Videos, Music and Pictures** libraries and remove the stray one in Downloads or on the Desktop.\n- Everything goes to the **Recycle Bin**, so nothing is lost until you empty it.\n\nThat frees **${gb(d?.total ?? 0)}** on ${drive}.`;
      }
      if (d?.kind === 'biggest') {
        const dups = items.filter((i) => /^Duplicate/i.test(i.reason ?? ''));
        const inst = items.filter((i) => /installer|disk image/i.test(i.reason ?? ''));
        const top = [...items].sort((a, x) => x.size - a.size).slice(0, 3);
        return `${drive} is nearly full, so I picked the **${items.length} files** that free the most space with the least risk.\n\n- **${top.map((i) => i.name).join('**, **')}** are ${gb(top.reduce((n, i) => n + i.size, 0))} on their own.\n${inst.length ? `- **${inst.length}** are old installers and disk images you can re-download any time.\n` : ''}${dups.length ? `- **${dups.length}** are duplicate copies — the original stays in its library folder.\n` : ''}- Everything goes to the **Recycle Bin**, so you can restore it until you empty it.\n\nThat frees **${gb(d?.total ?? 0)}**.`;
      }
      const iso = items.filter((i) => /\.iso$/i.test(i.name));
      const big = [...items].sort((a, x) => x.size - a.size).slice(0, 2);
      return `These are **${items.length} installers** you already ran — every one is older than 30 days, and the apps are installed or have newer versions (OBS 32 and PowerToys 0.96 are newer and staying).\n\n- **${big.map((i) => i.name).join('** and **')}** alone are ${gb(big.reduce((n, i) => n + i.size, 0))}.\n${iso.length ? `- The ${iso.length} disk images (${iso.map((i) => i.name.split(/[_-]/)[0]).join(', ')}) can be re-downloaded any time.\n` : ''}- Everything goes to the **Recycle Bin**, so you can restore it until you empty it.\n\nThat frees **${gb(d?.total ?? 0)}** on Windows (C:).`;
    },
    'files.storage': (b) => {
      const d = b.data as { drive?: string; free?: number; folders?: { name: string; size: number }[] } | null;
      const f = d?.folders ?? [];
      return `**${d?.drive ?? 'This drive'}** has ${gb(d?.free ?? 0)} free. The biggest wins:\n\n- **${f[0]?.name ?? 'Games'}** (${gb(f[0]?.size ?? 0)}): move rarely played games to Data (D:) from Steam’s Storage settings.\n- **AppData** caches (96 GB): browser and shader caches rebuild themselves; Disk Cleanup can reclaim ~20 GB.\n- **Downloads**: about 14 GB of old installers — tap *Free Up Space* to review them.`;
    },
  },
};
