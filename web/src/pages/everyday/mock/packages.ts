// Mock data for the Updates (packages) page (merged by lib/mock/ext/everyday.ts).
// Scenarios for screenshots: `#/packages?demo=running` starts an update, `#/packages?demo=restart` leaves a
// Windows Update waiting for a restart, `#/packages?demo=restart_tonight` also schedules that restart for 3 AM
// through the real power API (POST /power/restart {delay_s}, served by the control power mock).
// Last night's window (3 AM, 12 installed, Discord failed) is always seeded; `?demo=lastweek` moves it a week back,
// `?demo=nightoff` switches the window off, `?demo=checkfail` fails the first check.
import { publish, sleep, fail, EXT, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY } from './util';
import type { PackageJob, PackagesTopic } from '$lib/types/packages';
import type { Proposal } from '$lib/types/ai';
import type { Ignored, InstalledApp, Maintenance, MaintenanceStep, MgrKind, MgrX, PkgX, RestartRequired, TopicX, VersionEntry } from '../packages/model';
import { bucketsOf, hourLabel, needsRestart, overnightItems, pauseSecs, secondsUntil } from '../packages/model';
import { iconSvg } from '../packages/mock-icons';

// ======================================================================================== data

type Mgr = { id: string; name: string; side: 'host' | 'linux'; version: string; check: boolean; selected: boolean; kind?: MgrKind; blurb?: string; updates: PkgX[]; error?: string };
const u = (id: string, name: string, current: string, latest: string, extra: Partial<PkgX> = {}): PkgX => ({ id, name, current, latest, ...extra });
const MB = 1024 * 1024;
const MGRS: Mgr[] = [
  {
    id: 'winget', name: 'winget', side: 'host', version: '1.12.350', check: true, selected: true, kind: 'apps',
    updates: [
      u('Microsoft.VisualStudioCode', 'Microsoft Visual Studio Code', '1.106.2', '1.107.0', { source: 'winget', notes_url: 'https://code.visualstudio.com/updates/v1_107', size_bytes: 108 * MB }),
      u('Google.Chrome', 'Google Chrome', '143.0.7499.41', '143.0.7499.110', { source: 'winget', security: true, cves: [{ id: 'CVE-2025-13223', severity: 'high', title: 'Type confusion in V8', exploited: true }, { id: 'CVE-2025-13224', severity: 'high', title: 'Type confusion in V8' }], notes_url: 'https://chromereleases.googleblog.com/2025/12/stable-channel-update-for-desktop.html', size_bytes: 118 * MB }),
      u('Discord.Discord', 'Discord', '1.0.9213', '1.0.9218', { source: 'winget', size_bytes: 96 * MB }),
      u('Microsoft.PowerToys', 'PowerToys', '0.95.1', '0.96.0', { source: 'winget', notes_url: 'https://github.com/microsoft/PowerToys/releases/tag/v0.96.0', size_bytes: 254 * MB }),
      u('Git.Git', 'Git', '2.51.2', '2.52.0', { source: 'winget', notes_url: 'https://github.com/git/git/blob/master/Documentation/RelNotes/2.52.0.adoc', size_bytes: 64 * MB }),
      u('OpenJS.NodeJS.LTS', 'Node.js LTS', '22.21.1', '24.12.0', { source: 'winget', notes_url: 'https://nodejs.org/en/blog/release/v24.12.0', size_bytes: 31 * MB, risk: 'Node 22 → 24 is a major release: global npm packages and native addons may need reinstalling.' }),
      u('OBSProject.OBSStudio', 'OBS Studio', '32.0.2', '32.0.3', { source: 'winget', explicit: true, notes_url: 'https://github.com/obsproject/obs-studio/releases/tag/32.0.3', size_bytes: 152 * MB, risk: 'Pinned on purpose: update it yourself when you’re not streaming.' }),
      u('9NKSQGP7F2NH', 'WhatsApp', '2.2547.4.0', '2.2549.2.0', { source: 'msstore', size_bytes: 212 * MB }),
      u('Microsoft.WindowsAppRuntime.1…', 'Windows App Runtime', '1.7.4', '1.8.2', { source: 'winget', truncated: true, notes_url: 'https://learn.microsoft.com/windows/apps/windows-app-sdk/stable-channel' }),
      u('Zoom.Zoom', 'Zoom Workplace', '6.6.7', '6.6.11', { source: 'winget' }),
      u('Microsoft.Teams.Classic', 'Microsoft Teams (classic)', '1.7.00.13456', '1.8.00.2020', { source: 'winget' }),
    ],
  },
  {
    id: 'winupdate', name: 'Windows Update', side: 'host', version: '26200.7309', check: true, selected: true, kind: 'system',
    updates: [
      u('KB5072033', '2026-12 Cumulative Update for Windows 11, version 25H2', '26200.7309', '26200.7462', { detail: 'KB5072033 · 812 MB · restart required', reboot: true, security: true, size_bytes: 812 * MB, cves: [{ id: 'CVE-2025-62221', severity: 'high', title: 'Cloud Files Mini Filter elevation of privilege', exploited: true }, { id: 'CVE-2025-62554', severity: 'critical', title: 'Office remote code execution' }, { id: 'CVE-2025-62549', severity: 'high', title: 'Routing and Remote Access remote code execution' }, { id: 'CVE-2025-64671', severity: 'medium', title: 'Copilot for JetBrains command injection' }] }),
      u('KB2267602', 'Microsoft Defender Antivirus – Security Intelligence Update', '1.441.188.0', '1.441.207.0', { detail: 'KB2267602 · 98 MB', security: true, size_bytes: 98 * MB }),
      u('KB5071542', '.NET 8.0.22 Security Update for x64', '8.0.21', '8.0.22', { detail: 'KB5071542 · 61 MB', security: true, size_bytes: 61 * MB, cves: [{ id: 'CVE-2025-55315', severity: 'critical', title: 'ASP.NET Core request smuggling' }] }),
    ],
  },
  {
    id: 'nvidia', name: 'NVIDIA App', side: 'host', version: '11.0.5.420', check: true, selected: true, kind: 'driver', blurb: 'Game Ready driver for the RTX 5080 Laptop GPU',
    updates: [u('NVIDIA.GameReadyDriver', 'GeForce Game Ready Driver', '581.80', '591.44', { detail: 'Game Ready · 812 MB · screen flickers while installing', stops_miner: true, pause_s: 220, rollback: true, regression: 'Stutter in some DX12 games until NVIDIA ships its promised hotfix', notes_url: 'https://www.nvidia.com/en-us/geforce/news/geforce-game-ready-driver-591-44/', size_bytes: 812 * MB })],
  },
  {
    id: 'asus', name: 'Armoury Crate', side: 'host', version: '6.1.18', check: true, selected: true, kind: 'firmware', blurb: 'ASUS apps and BIOS for this Zephyrus',
    updates: [
      u('ASUS.ArmouryCrate', 'Armoury Crate', '6.1.18', '6.2.7', { reboot: true, detail: 'Service update · restart required', notes_url: 'https://rog.asus.com/armoury-crate/', size_bytes: 412 * MB }),
      u('ASUS.BIOS.GU605MY', 'BIOS for ROG Zephyrus G16', '314', '317', { firmware: true, explicit: true, reboot: true, detail: 'GU605MY · improves fan control, fixes wake from sleep · plug in power', notes_url: 'https://rog.asus.com/laptops/rog-zephyrus/rog-zephyrus-g16-2024-gu605/helpdesk_bios/', size_bytes: 12 * MB, risk: 'BIOS flash: needs AC power and a restart, and must not be interrupted.' }),
    ],
  },
  {
    id: 'bzminer', name: 'BzMiner', side: 'linux', version: '23.0.2', check: true, selected: true, kind: 'miner', blurb: 'The miner binary used for Pearl',
    updates: [u('bzminer', 'BzMiner', '23.0.2', '23.0.4', { detail: 'Fixes rare share rejects on Pearl · mining pauses ~20 s', stops_miner: true, pause_s: 20, notes_url: 'https://github.com/bzminer/bzminer/releases/tag/v23.0.4', size_bytes: 54 * MB })],
  },
  {
    id: 'npm', name: 'npm (global)', side: 'host', version: '11.6.2', check: true, selected: true, kind: 'dev',
    updates: [
      u('npm', 'npm', '11.6.2', '11.7.0', { source: 'npmjs', notes_url: 'https://github.com/npm/cli/releases/tag/v11.7.0' }),
      u('typescript', 'typescript', '5.9.2', '5.9.3', { source: 'npmjs', notes_url: 'https://github.com/microsoft/TypeScript/releases/tag/v5.9.3' }),
      u('vercel', 'vercel', '48.10.2', '50.1.0', { source: 'npmjs', notes_url: 'https://github.com/vercel/vercel/releases?q=vercel%4050', regression: 'vercel dev hangs on Windows in 50.1.0', risk: 'Two majors at once: v49 dropped now.json and v50 changes the build output. Check deploy scripts first.' }),
    ],
  },
  { id: 'pnpm', name: 'pnpm', side: 'host', version: '10.24.0', check: true, selected: true, kind: 'dev', updates: [u('pnpm', 'pnpm', '10.24.0', '10.25.1', { source: 'npmjs', notes_url: 'https://github.com/pnpm/pnpm/releases/tag/v10.25.1' })] },
  { id: 'agy', name: 'Antigravity CLI', side: 'host', version: '2.3.1', check: false, selected: false, kind: 'dev', updates: [] },
  {
    id: 'apt', name: 'apt (Ubuntu 24.04)', side: 'linux', version: '2.8.3', check: true, selected: true, kind: 'system',
    updates: [
      u('openssl', 'openssl', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', { source: 'noble-security', cves: [{ id: 'CVE-2025-9230', severity: 'medium', title: 'Out-of-bounds read/write in CMS decryption' }, { id: 'CVE-2025-9232', severity: 'low', title: 'Out-of-bounds read in the HTTP client' }] }),
      u('libssl3t64', 'libssl3t64', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', { source: 'noble-security', cves: [{ id: 'CVE-2025-9230', severity: 'medium', title: 'Out-of-bounds read/write in CMS decryption' }] }),
      u('curl', 'curl', '8.5.0-2ubuntu10.6', '8.5.0-2ubuntu10.7', { source: 'noble-updates' }),
      u('git', 'git', '1:2.43.0-1ubuntu7.3', '1:2.43.0-1ubuntu7.4', { source: 'noble-updates' }),
      u('tzdata', 'tzdata', '2025b-0ubuntu0.24.04.1', '2025c-0ubuntu0.24.04', { source: 'noble-updates' }),
    ],
  },
  { id: 'cargo', name: 'cargo', side: 'linux', version: '1.91.1', check: true, selected: true, kind: 'dev', updates: [u('ripgrep', 'ripgrep', '15.0.0', '15.1.0', { source: 'crates.io', notes_url: 'https://github.com/BurntSushi/ripgrep/releases/tag/15.1.0' }), u('bat', 'bat', '0.25.0', '0.26.0', { source: 'crates.io', notes_url: 'https://github.com/sharkdp/bat/releases/tag/v0.26.0' })] },
  { id: 'rustup', name: 'rustup', side: 'linux', version: '1.28.2', check: true, selected: false, kind: 'dev', updates: [u('stable-x86_64-unknown-linux-gnu', 'Rust stable toolchain', '1.91.1', '1.92.0', { detail: 'rustc 1.92.0 (ded5c06cf 2025-12-08)', notes_url: 'https://blog.rust-lang.org/2025/12/11/Rust-1.92.0/' })] },
];

const hashQ = () => new URLSearchParams((typeof location !== 'undefined' ? location.hash : '').split('?')[1] ?? '');
const DEMO = hashQ().get('demo');
/** last overnight window: ended at 3:41 AM last night (`?demo=lastweek` puts it a week back, so no "Last night" row) */
const NIGHT_AGO = (() => {
  const d = new Date(now());
  d.setHours(3, 0, 0, 0);
  if (d.getTime() > now() - 45 * MIN) d.setDate(d.getDate() - 1);
  return now() - d.getTime() + (DEMO === 'lastweek' ? 6 * DAY : 0);
})();
const NIGHT_FAILED = [{ id: 'Discord.Discord', name: 'Discord', reason: 'Discord was running (exit code 1603)' }];

const P = {
  lastCheck: now() - 47 * MIN,
  checking: new Set<string>(),
  jobs: [] as PackageJob[],
  history: [] as PackageJob[],
  cancel: new Set<string>(),
  queue: [] as string[],
  all: false,
  allCancelled: false,
  ignored: [
    { manager: 'winget', id: 'Zoom.Zoom', name: 'Zoom Workplace', version: '6.6.11', latest: '6.6.11', since_ms: now() - 4 * DAY },
    { manager: 'winget', id: 'Microsoft.Teams.Classic', name: 'Microsoft Teams (classic)', version: null, latest: '1.8.00.2020', since_ms: now() - 31 * DAY },
  ] as Ignored[],
  restart: null as RestartRequired | null,
  // `?demo=nightoff`: the window is switched off (dimmed controls in the sheet)
  maint: { enabled: DEMO !== 'nightoff', at: '03:00', idle_min: 15, scope: 'safe', pause_miner: true, restart: 'if_needed', policy: 'no_major', skip_gaming: true, skip_mining: false, notify_done: true, last_run: { ts: now() - NIGHT_AGO + 41 * MIN, ok: false, summary: '12 updated, 1 failed · restarted once · mining paused 11 min', job: 'j-night', count: 13, installed: 12, failed: NIGHT_FAILED, restarted: true, paused_min: 11 } } as Omit<Maintenance, 'steps' | 'next_ms' | 'count' | 'pause_min'>,
  restorePoint: now() - 9 * DAY,
  discordQuit: false,
  wuPausedUntil: null as number | null,
  driverHistory: [
    { version: '581.80', installed_ms: now() - 24 * DAY, current: true },
    { version: '581.57', installed_ms: now() - 51 * DAY },
    { version: '576.88', installed_ms: now() - 88 * DAY },
  ] as VersionEntry[],
};
const logs = new Map<string, string[]>();

const ignoredFor = (mid: string, x: PkgX) => P.ignored.find((g) => g.manager === mid && g.id === x.id && (g.version === null || g.version === x.latest));
const visible = (m: Mgr) => m.updates.filter((x) => !ignoredFor(m.id, x));

const NIGHT_IDS = ['Discord.Discord', 'Spotify.Spotify', 'Mozilla.Firefox', 'Valve.Steam', 'Microsoft.Edge', '7zip.7zip', 'Microsoft.WindowsTerminal', 'Obsidian.Obsidian', 'VideoLAN.VLC', 'Python.Python.3.13', 'Notepad++.Notepad++', 'Microsoft.PowerShell', 'Brave.Brave'];
function seedHistory() {
  const h = (id: string, manager: string, ids: string[], status: PackageJob['status'], ago: number, dur: number, log: string[]): PackageJob => {
    logs.set(id, log);
    return { id, manager, kind: 'upgrade', ids, status, started_ms: now() - ago, finished_ms: now() - ago + dur, steps_total: ids.length || 1, steps_done: ids.length || 1, current: null, results: (ids.length ? ids : [manager]).map((p, i) => ({ label: p, pkgs: [p], ok: status === 'success' || (status === 'partial' && i > 0), code: status === 'success' || (status === 'partial' && i > 0) ? 0 : 1603 })), log_tail: log };
  };
  P.history = [
    h('j-h4', 'winget', ['Microsoft.Teams', 'Adobe.Acrobat.Reader.64-bit', 'Logitech.GHUB', 'Microsoft.OneDrive'], 'success', 30 * HOUR, 4 * MIN + 12e3, ['Microsoft.Teams', 'Adobe.Acrobat.Reader.64-bit', 'Logitech.GHUB', 'Microsoft.OneDrive'].flatMap((id) => [`▶ winget upgrade ${id}`, 'Successfully installed', '✓ exit code 0'])),
    h('j-h3', 'apt', [], 'success', 3 * DAY, 2 * MIN + 40e3, ['▶ sudo apt-get upgrade -y', 'Reading package lists...', 'The following packages will be upgraded:', '  libc6 libc-bin locales', '3 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.', 'Setting up libc6:amd64 (2.39-0ubuntu8.6) ...', '✓ exit code 0']),
    h('j-h2', 'winget', ['NVIDIA.GeForceExperience', 'Microsoft.Edge'], 'partial', 5 * DAY, 6 * MIN, ['▶ winget upgrade NVIDIA.GeForceExperience', 'Downloading https://us.download.nvidia.com/GFE/GFEClient/3.28.0.417/GeForce_Experience_v3.28.0.417.exe', 'Installer failed with exit code: 1603', '✗ exit code 1603', '▶ winget upgrade Microsoft.Edge', 'Successfully installed', '✓ exit code 0']),
    h('j-h1', 'rustup', ['stable-x86_64-unknown-linux-gnu'], 'success', 9 * DAY, 58e3, ['▶ rustup update stable', "info: syncing channel updates for 'stable-x86_64-unknown-linux-gnu'", 'stable-x86_64-unknown-linux-gnu updated - rustc 1.91.1 (ed61e7d7e 2025-11-07)', '✓ exit code 0']),
    // the overnight window (opened from the morning summary notification / \"Last run\")
    // partial: the first id (Discord) fails, the other 12 install
    h('j-night', 'winget', NIGHT_IDS, 'partial', NIGHT_AGO, 41 * MIN, [
      '▶ Overnight updates · Safe only · started 3:00 AM (idle 15 min, on AC power)',
      '▶ pausing miner (miner.stop) · BzMiner stopped cleanly, GPU 41 °C',
      '▶ winget upgrade --id Discord.Discord --exact --silent',
      'Starting package install...',
      'Installer failed with exit code: 1603',
      'Another version of this product is already running (Discord.exe, pid 18244).',
      '✗ exit code 1603',
      ...NIGHT_IDS.slice(1).flatMap((id) => [`▶ winget upgrade --id ${id} --exact --silent`, 'Successfully installed', '✓ exit code 0']),
      '▶ restarting to finish (Windows Update asked for it) · 3:24 AM',
      '▶ agent back online · 3:39 AM',
      '▶ resuming miner (miner.start) · 3:41 AM · mining paused 11 min',
      `■ partial · ${NIGHT_IDS.length - 1}/${NIGHT_IDS.length} upgraded · restarted once`,
    ]),
  ].sort((a, b) => b.started_ms - a.started_ms);
}
seedHistory();

// ======================================================================================== topic

const brief = (j: PackageJob) => ({ id: j.id, manager: j.manager, kind: j.kind, status: j.status, started_ms: j.started_ms, finished_ms: j.finished_ms, steps_total: j.steps_total, steps_done: j.steps_done, current: j.current });

function managersX(): MgrX[] {
  return MGRS.map((m) => {
    const busy = P.jobs.find((j) => j.manager === m.id && j.status === 'running');
    return {
      id: m.id, name: m.name, side: m.side, available: true, checking: P.checking.has(m.id) || (S.checking && m.check), updates: visible(m), error: m.error, version: m.version,
      last_check_ms: m.check ? P.lastCheck : null,
      features: { check: m.check, upgrade_selected: m.selected, search: m.selected, install: m.selected, uninstall: m.selected },
      busy_job: busy?.id, kind: m.kind, blurb: m.blurb,
    };
  });
}

function nextAt(at: string) {
  const [h, mm] = at.split(':').map(Number);
  const d = new Date();
  d.setHours(h, mm, 0, 0);
  if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
function maintenance(): Maintenance {
  const mx = managersX();
  const pol = P.maint.policy ?? 'no_major';
  const scope = P.maint.scope;
  // the same buckets the page shows: safe + best tonight · all adds held apps · drivers adds the GPU driver. Never BIOS / pinned.
  const items = overnightItems(bucketsOf(mx), scope, pol);
  const count = items.length;
  const restarts = items.filter((i) => needsRestart(i.m, i.u)).length;
  // the miner stays off for the whole window: ~25 s per package, plus driver installs, plus a restart
  const pauseS = count * 25 + items.reduce((n, i) => n + (i.m.kind === 'driver' || i.m.kind === 'miner' ? pauseSecs(i.m, i.u) : 0), 0) + (restarts && P.maint.restart === 'if_needed' ? 150 : 0);
  const pause_min = P.maint.pause_miner && count ? Math.max(1, Math.round(pauseS / 60)) : 0;
  const steps: MaintenanceStep[] = [
    { id: 'wait', label: `After ${hourLabel(P.maint.at)}, once the PC is idle`, detail: `No keyboard or mouse for ${P.maint.idle_min} min, plugged in${P.maint.skip_gaming ? ', no game running' : ''}${P.maint.skip_mining ? ', miner stopped' : ''}` },
    ...(P.maint.pause_miner ? [{ id: 'pause' as const, label: 'Pause mining', detail: `BzMiner stops cleanly for about ${pause_min || 1} min` }] : []),
    { id: 'install', label: `Install ${count} ${count === 1 ? 'update' : 'updates'}`, detail: pol === 'security' ? 'Security fixes only. Everything else waits for you' : scope === 'safe' ? 'Low-risk only. Major versions, drivers, pinned apps and BIOS stay put' : scope === 'all' ? 'Every app update, majors included. Drivers, pinned apps and BIOS stay put' : 'Every app update plus the GPU driver. Pinned apps and BIOS stay put' },
    ...(P.maint.restart === 'if_needed' ? [{ id: 'restart' as const, label: 'Restart if needed', detail: restarts ? `${restarts} update${restarts === 1 ? '' : 's'} will need it` : 'Only when an update asks for it' }] : []),
    ...(P.maint.pause_miner ? [{ id: 'resume' as const, label: 'Resume mining', detail: P.maint.notify_done ? 'Then a summary notification is waiting in the morning' : 'Then the summary is in Recent activity' }] : []),
  ];
  return { ...P.maint, next_ms: P.maint.enabled ? nextAt(P.maint.at) : null, steps, count, pause_min };
}

function packagesTopic(): TopicX {
  const managers = managersX();
  const running = P.jobs.find((j) => j.status === 'running');
  const last = running ?? P.jobs[0] ?? null;
  return {
    managers, total_updates: managers.reduce((n, m) => n + m.updates.length, 0), last_check_ms: P.lastCheck, checking: P.checking.size > 0 || S.checking,
    job: last ? brief(last) : null, jobs: P.jobs.map((j) => ({ ...j, log_tail: [] })), upgrade_all_running: P.all,
    restart_required: P.restart, ignored: P.ignored, maintenance: maintenance(),
    restore_point: { supported: true, last_ms: P.restorePoint },
    disk: { drive: 'C:', free_bytes: 7.4 * 1024 * MB },
    winupdate_paused_until_ms: P.wuPausedUntil,
  };
}
const pub = () => publish('packages', packagesTopic() as PackagesTopic);

async function check(manager?: string) {
  const ids = manager ? [manager] : MGRS.filter((m) => m.check).map((m) => m.id);
  ids.forEach((i) => P.checking.add(i));
  pub();
  await sleep(2600);
  ids.forEach((i) => P.checking.delete(i));
  P.lastCheck = now();
  pub();
}

// ======================================================================================== jobs

function line(job: string, l: string, stream: 'stdout' | 'stderr' | 'meta' = 'stdout') {
  logs.get(job)?.push(l);
  publish('packages.log', { job, line: l, stream });
}

function cmdFor(m: Mgr, id: string) {
  switch (m.id) {
    case 'winget': return `winget upgrade --id ${id} --exact --silent --accept-package-agreements`;
    case 'npm': return `npm install -g ${id}@latest`;
    case 'pnpm': return `pnpm self-update`;
    case 'apt': return `sudo apt-get install --only-upgrade -y ${id}`;
    case 'cargo': return `cargo install ${id}`;
    case 'rustup': return `rustup update stable`;
    case 'agy': return `agy update`;
    case 'winupdate': return `IUpdateInstaller.Install (${id})`;
    case 'nvidia': return `NVIDIA App: install driver ${id} (clean, silent)`;
    case 'asus': return `ArmouryCrate.Service: update ${id}`;
    case 'bzminer': return `bzminer --update`;
    default: return `${m.id} upgrade ${id}`;
  }
}
function outputFor(m: Mgr, up: PkgX | undefined, id: string): [string, 'stdout' | 'stderr'][] {
  const v = up?.latest ?? 'latest';
  switch (m.id) {
    case 'winget': return [[`Found ${up?.name ?? id} [${id}] Version ${v}`, 'stdout'], ['This application is licensed to you by its owner.', 'stdout'], [`Downloading https://cdn.example.com/${id}/${v}/setup.exe`, 'stdout'], ['  ██████████████████████████████  100%', 'stdout'], ['Successfully verified installer hash', 'stdout'], ['Starting package install...', 'stdout'], ['Successfully installed', 'stdout']];
    case 'apt': return [['Reading package lists...', 'stdout'], ['Building dependency tree...', 'stdout'], [`The following packages will be upgraded:\n  ${id}`, 'stdout'], [`Get:1 http://archive.ubuntu.com/ubuntu noble-updates/main amd64 ${id} amd64 ${v} [1,204 kB]`, 'stdout'], [`Unpacking ${id} (${v}) over (${up?.current}) ...`, 'stdout'], [`Setting up ${id} (${v}) ...`, 'stdout']];
    case 'cargo': return [['    Updating crates.io index', 'stderr'], [`  Installing ${id} v${v}`, 'stderr'], ['   Compiling memchr v2.7.4', 'stderr'], [`   Compiling ${id} v${v}`, 'stderr'], ['    Finished `release` profile [optimized] target(s) in 41.07s', 'stderr'], [`   Replacing /home/tobin/.cargo/bin/${id}`, 'stderr']];
    case 'rustup': return [["info: syncing channel updates for 'stable-x86_64-unknown-linux-gnu'", 'stderr'], ['info: latest update on 2025-12-11, rust version 1.92.0', 'stderr'], ["info: downloading component 'rustc'", 'stderr'], [`  stable-x86_64-unknown-linux-gnu updated - rustc ${v}`, 'stdout']];
    case 'winupdate': return [['Downloading update… 34%', 'stdout'], ['Downloading update… 100%', 'stdout'], ['Installing update…', 'stdout'], [up?.reboot ? 'Installed. A restart is required to finish.' : 'Installed.', 'stdout']];
    case 'nvidia': return [['Downloading 591.44-notebook-win10-win11-64bit-international-dch-whql.exe… 100%', 'stdout'], ['Extracting driver package…', 'stdout'], ['Installing display driver (screen may flicker)…', 'stdout'], ['Installing PhysX system software…', 'stdout'], ['Driver 591.44 installed', 'stdout']];
    case 'bzminer': return [['Downloading bzminer_v23.0.4_linux.tar.gz… 100%', 'stdout'], ['Verifying sha256… ok', 'stdout'], ['Replacing /opt/bzminer/bzminer', 'stdout']];
    case 'asus': return [['Downloading package… 100%', 'stdout'], ['Installing ArmouryCrate service components…', 'stdout'], ['Done', 'stdout']];
    default: return [[`changed 1 package in 3s`, 'stdout']];
  }
}

async function runJob(job: PackageJob) {
  const m = MGRS.find((x) => x.id === job.manager)!;
  const targets = job.ids.length ? job.ids : visible(m).filter((x) => !x.explicit).map((x) => x.id);
  if (!targets.length) targets.push(m.id);
  job.steps_total = targets.length;
  const pauses = targets.some((id) => m.updates.find((x) => x.id === id)?.stops_miner) && S.minerOn;
  line(job.id, `▶ ${m.name}: upgrading ${targets.length} package${targets.length === 1 ? '' : 's'}`, 'meta');
  if (pauses) {
    line(job.id, '▶ pausing miner (miner.stop)', 'meta');
    S.minerOn = false;
    await sleep(600);
  }
  for (const id of targets) {
    if (P.cancel.has(job.id)) break;
    const up = m.updates.find((x) => x.id === id);
    job.current = up?.name ?? id;
    pub();
    line(job.id, `▶ ${cmdFor(m, id)}`, 'meta');
    const fails = id === 'Discord.Discord' && !DEMO && !P.discordQuit;
    const out = fails ? outputFor(m, up, id).slice(0, 4).concat([['Starting package install...', 'stdout'], ['Installer failed with exit code: 1603', 'stderr'], ['Another version of this product is already running (Discord.exe, pid 18244).', 'stderr']]) : outputFor(m, up, id);
    for (const [l, s] of out) {
      if (P.cancel.has(job.id)) break;
      await sleep(320 + Math.random() * 480);
      line(job.id, l, s);
    }
    if (P.cancel.has(job.id)) break;
    const code = fails ? 1603 : 0;
    line(job.id, code ? `✗ exit code ${code}` : '✓ exit code 0', 'meta');
    job.results.push({ label: up?.name ?? id, pkgs: [id], ok: !code, code });
    if (!code) {
      m.updates = m.updates.filter((x) => x.id !== id);
      if (up?.reboot) P.restart = { since_ms: now(), reason: m.name, items: [...(P.restart?.items ?? []), up.name] };
    }
    job.steps_done++;
    pub();
  }
  if (pauses) {
    line(job.id, '▶ resuming miner (miner.start)', 'meta');
    S.minerOn = true;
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
  if (P.jobs.some((j) => j.manager === manager && j.status === 'running')) fail(409, `${m!.name} is already updating`);
  const job: PackageJob = { id: 'j' + Math.random().toString(36).slice(2, 8), manager, kind: 'upgrade', ids, status: 'running', started_ms: now(), finished_ms: null, steps_total: ids.length || visible(m!).filter((x) => !x.explicit).length || 1, steps_done: 0, current: null, results: [], log_tail: [] };
  logs.set(job.id, []);
  P.jobs.unshift(job);
  P.jobs = P.jobs.slice(0, 12);
  pub();
  void runJob(job);
  return job;
}

const allManagers = () => MGRS.filter((m) => visible(m).some((x) => !x.explicit) && m.id !== 'winupdate').map((m) => m.id);
async function upgradeAll() {
  P.all = true;
  P.allCancelled = false;
  P.queue = allManagers();
  pub();
  for (const id of [...P.queue]) {
    if (P.allCancelled) break;
    const j = startJob(id);
    while (j.status === 'running') await sleep(400);
    P.queue = P.queue.filter((x) => x !== id);
    if (j.status === 'cancelled') break;
  }
  P.queue = [];
  P.all = false;
  pub();
}

// ======================================================================================== scenarios

if (DEMO === 'running') {
  setTimeout(() => {
    startJob('winget', ['Microsoft.VisualStudioCode', 'Google.Chrome', 'Discord.Discord', 'Microsoft.PowerToys', 'Git.Git', '9NKSQGP7F2NH']);
    startJob('npm', ['npm', 'typescript']);
  }, 300);
}
if (DEMO === 'restart' || DEMO === 'restart_tonight') {
  const wu = MGRS.find((m) => m.id === 'winupdate')!;
  wu.updates = wu.updates.filter((x) => x.id === 'KB5071542');
  P.restart = { since_ms: now() - 12 * MIN, reason: 'Windows Update', items: ['2026-12 Cumulative Update (KB5072033)', 'Defender Security Intelligence'] };
}
if (DEMO === 'restart_tonight') {
  // go through the power mock's own route so `power.scheduled` carries delay_s / scheduled_ms like the agent
  setTimeout(() => {
    const path = '/power/restart';
    const r = EXT.routes.find(([mth, re]) => mth === 'POST' && re.test(path));
    if (r) void r[2]({ delay_s: secondsUntil(3) }, path.match(r[1])!, new URLSearchParams());
  }, 200);
}

// ======================================================================================== routes

let checkFailed = false;

const packagesRoutes: MockRoute[] = [
  ['GET', /^\/packages$/, () => packagesTopic()],
  ['POST', /^\/packages\/check$/, (b) => {
    // `?demo=checkfail`: the first check fails (offline source) so the error toast + Retry can be seen
    if (DEMO === 'checkfail' && !checkFailed) {
      checkFailed = true;
      fail(503, 'Couldn’t reach the winget source. Check the PC’s internet connection.');
    }
    return (void check(b.manager as string | undefined), { ok: true, started: true });
  }],
  ['POST', /^\/packages\/upgrade$/, (b) => ({ job: startJob(String(b.manager), (b.ids as string[]) ?? []).id })],
  ['POST', /^\/packages\/upgrade_all$/, () => (void upgradeAll(), { ok: true, managers: allManagers() })],
  [
    'POST',
    /^\/packages\/upgrade_all\/cancel$/,
    () => {
      P.allCancelled = true;
      P.jobs.filter((j) => j.status === 'running').forEach((j) => P.cancel.add(j.id));
      return { ok: true };
    },
  ],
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
  // ---- ignore (backend gap)
  [
    'POST',
    /^\/packages\/ignore$/,
    (b) => {
      const m = MGRS.find((x) => x.id === b.manager);
      const up = m?.updates.find((x) => x.id === b.id);
      if (!m || !up) fail(404, 'No such update');
      P.ignored = P.ignored.filter((g) => !(g.manager === m!.id && g.id === up!.id));
      const g: Ignored = { manager: m!.id, id: up!.id, name: up!.name, version: b.version == null ? null : String(b.version), latest: up!.latest, since_ms: now() };
      P.ignored.unshift(g);
      pub();
      return { ok: true, ignored: g };
    },
  ],
  [
    'DELETE',
    /^\/packages\/ignore\/([^/]+)\/(.+)$/,
    (_b, mm) => {
      const [mid, id] = [decodeURIComponent(mm[1]), decodeURIComponent(mm[2])];
      P.ignored = P.ignored.filter((g) => !(g.manager === mid && g.id === id));
      pub();
      return { ok: true };
    },
  ],
  // ---- maintenance window (backend gap)
  ['GET', /^\/packages\/maintenance$/, () => maintenance()],
  [
    'PUT',
    /^\/packages\/maintenance$/,
    async (b) => {
      await sleep(350);
      const { enabled, at, idle_min, scope, pause_miner, restart, policy, skip_gaming, skip_mining, notify_done } = b as Partial<Maintenance>;
      if (at != null && !/^\d{2}:\d{2}$/.test(at)) fail(400, 'at must be HH:MM');
      P.maint = { ...P.maint, ...(enabled != null && { enabled }), ...(at && { at }), ...(idle_min != null && { idle_min }), ...(scope && { scope }), ...(pause_miner != null && { pause_miner }), ...(restart && { restart }), ...(policy && { policy }), ...(skip_gaming != null && { skip_gaming }), ...(skip_mining != null && { skip_mining }), ...(notify_done != null && { notify_done }) };
      pub();
      return maintenance();
    },
  ],
  ['DELETE', /^\/packages\/maintenance$/, () => ((P.maint = { ...P.maint, enabled: false }), pub(), maintenance())],
  // ---- search / install / uninstall (real endpoints, docs/API.md §Packages)
  ['GET', /^\/packages\/search$/, (_b, _m, q) => search(q.get('manager') ?? '', q.get('q') ?? '')],
  ['POST', /^\/packages\/install$/, (b) => ({ job: startInstall('install', String(b.manager), String(b.id)).id })],
  [
    'POST',
    /^\/packages\/uninstall$/,
    (b) => {
      if (b.confirm !== true) fail(400, 'Uninstall needs confirm: true');
      return { job: startInstall('uninstall', String(b.manager), String(b.id)).id };
    },
  ],
  // ---- installed apps (backend gap: GET /packages/installed?manager=)
  ['GET', /^\/packages\/installed$/, async (_b, _m, q) => (await sleep(300), installedFor(q.get('manager') ?? 'winget'))],
  // ---- restore point (backend gap: POST /packages/restore_point → {ok, ts})
  [
    'POST',
    /^\/packages\/restore_point$/,
    async () => {
      await sleep(1800);
      P.restorePoint = now();
      pub();
      return { ok: true, ts: P.restorePoint };
    },
  ],
  // ---- driver version history + rollback (backend gap)
  ['GET', /^\/packages\/versions$/, async (_b, _m, q) => (await sleep(250), q.get('manager') === 'nvidia' ? P.driverHistory : fail(404, 'No version history for this package'))],
  [
    'POST',
    /^\/packages\/rollback$/,
    (b) => {
      if (b.manager !== 'nvidia') fail(400, 'Only drivers can be rolled back');
      const v = P.driverHistory.find((x) => x.version === b.version && !x.current) ?? fail(404, 'That version isn’t available');
      return { job: startInstall('rollback', 'nvidia', 'NVIDIA.GameReadyDriver', v.version).id };
    },
  ],
  // ---- pause Windows Update (backend gap: POST /packages/winupdate/pause {days}; days 0 = resume)
  [
    'POST',
    /^\/packages\/winupdate\/pause$/,
    async (b) => {
      await sleep(300);
      const days = Number(b.days ?? 0);
      if (!(days >= 0 && days <= 35)) fail(400, 'days must be 0–35');
      P.wuPausedUntil = days ? now() + days * DAY : null;
      pub();
      return { ok: true, paused_until_ms: P.wuPausedUntil };
    },
  ],
  // ---- real endpoint (docs/API.md §Processes) used by “Quit the blocking app and retry”; no other mock serves it
  ['POST', /^\/processes\/kill-by-name$/, async (b) => {
    await sleep(400);
    const name = String(b.name ?? '');
    if (/discord/i.test(name)) P.discordQuit = true;
    return { ok: true, killed: 1, name };
  }],
];

// ======================================================================================== search / install

const CATALOG: Record<string, { id: string; name: string; version: string; source?: string; description?: string }[]> = {
  winget: [
    { id: 'VideoLAN.VLC', name: 'VLC media player', version: '3.0.21', source: 'winget', description: 'Plays almost any video or audio file' },
    { id: 'Mozilla.Firefox', name: 'Mozilla Firefox', version: '146.0', source: 'winget', description: 'Web browser' },
    { id: 'Valve.Steam', name: 'Steam', version: '2.10.91.91', source: 'winget', description: 'Game store and launcher' },
    { id: 'Spotify.Spotify', name: 'Spotify', version: '1.2.77.358', source: 'winget', description: 'Music streaming' },
    { id: '7zip.7zip', name: '7-Zip', version: '25.01', source: 'winget', description: 'File archiver' },
    { id: 'Obsidian.Obsidian', name: 'Obsidian', version: '1.10.6', source: 'winget', description: 'Markdown notes' },
    { id: 'Microsoft.WindowsTerminal', name: 'Windows Terminal', version: '1.23.12811.0', source: 'winget', description: 'Tabs, panes and profiles for every shell' },
    { id: 'Python.Python.3.13', name: 'Python 3.13', version: '3.13.9', source: 'winget', description: 'Python interpreter' },
    { id: 'Microsoft.VisualStudioCode', name: 'Microsoft Visual Studio Code', version: '1.107.0', source: 'winget', description: 'Code editor' },
    { id: 'Discord.Discord', name: 'Discord', version: '1.0.9218', source: 'winget', description: 'Voice and text chat' },
  ],
  npm: [
    { id: 'prettier', name: 'prettier', version: '3.7.4', source: 'npmjs', description: 'Opinionated code formatter' },
    { id: 'serve', name: 'serve', version: '14.2.5', source: 'npmjs', description: 'Static file serving' },
    { id: 'tsx', name: 'tsx', version: '4.21.0', source: 'npmjs', description: 'Run TypeScript directly' },
  ],
  apt: [
    { id: 'htop', name: 'htop', version: '3.3.0-4build1', source: 'noble', description: 'Interactive process viewer' },
    { id: 'ffmpeg', name: 'ffmpeg', version: '7:6.1.1-3ubuntu5', source: 'noble', description: 'Audio and video converter' },
    { id: 'jq', name: 'jq', version: '1.7.1-3build1', source: 'noble', description: 'Command-line JSON processor' },
  ],
  cargo: [
    { id: 'fd-find', name: 'fd-find', version: '10.3.0', source: 'crates.io', description: 'A simple, fast alternative to find' },
    { id: 'eza', name: 'eza', version: '0.23.4', source: 'crates.io', description: 'A modern ls' },
  ],
};
const INSTALLED: Record<string, InstalledApp[]> = {
  winget: [
    { id: 'Spotify.Spotify', name: 'Spotify', version: '1.2.77.358', source: 'winget' },
    { id: 'Mozilla.Firefox', name: 'Mozilla Firefox', version: '146.0', source: 'winget' },
    { id: 'Valve.Steam', name: 'Steam', version: '2.10.91.91', source: 'winget' },
    { id: 'Microsoft.Edge', name: 'Microsoft Edge', version: '143.0.3650.66', source: 'winget' },
    { id: '7zip.7zip', name: '7-Zip', version: '25.01', source: 'winget' },
    { id: 'NVIDIA.GeForceExperience', name: 'NVIDIA GeForce Experience', version: '3.28.0.417', source: 'winget' },
  ],
  npm: [{ id: 'pnpm', name: 'pnpm', version: '10.24.0', source: 'npmjs' }],
  apt: [
    { id: 'git', name: 'git', version: '1:2.43.0-1ubuntu7.3', source: 'noble-updates' },
    { id: 'curl', name: 'curl', version: '8.5.0-2ubuntu10.6', source: 'noble-updates' },
  ],
  cargo: [],
};
function installedFor(mid: string): InstalledApp[] {
  const m = MGRS.find((x) => x.id === mid) ?? fail(404, `Unknown package manager: ${mid}`);
  const fromUpdates = m.updates.map((x) => ({ id: x.id, name: x.name, version: x.current, source: x.source ?? null }));
  const extra = (INSTALLED[mid] ?? []).filter((a) => !fromUpdates.some((f) => f.id === a.id));
  return [...fromUpdates, ...extra].sort((a, b) => a.name.localeCompare(b.name));
}
async function search(mid: string, q: string) {
  const s = q.trim();
  if (!s || s.length > 100 || s.startsWith('-') || /["&|<>^%`$;]/.test(s)) fail(400, 'Invalid search query');
  const m = MGRS.find((x) => x.id === mid) ?? fail(404, `Unknown package manager: ${mid}`);
  if (!m.selected) fail(400, `${m.name} can’t search`);
  await sleep(700 + Math.random() * 500);
  const lc = s.toLowerCase();
  return (CATALOG[mid] ?? []).filter((x) => x.name.toLowerCase().includes(lc) || x.id.toLowerCase().includes(lc) || (x.description ?? '').toLowerCase().includes(lc));
}

function startInstall(kind: 'install' | 'uninstall' | 'rollback', manager: string, id: string, version?: string): PackageJob {
  const m = MGRS.find((x) => x.id === manager) ?? fail(404, `Unknown package manager: ${manager}`);
  if (P.jobs.some((j) => j.manager === manager && j.status === 'running')) fail(409, `${m.name} is busy`);
  const job: PackageJob = { id: 'j' + Math.random().toString(36).slice(2, 8), manager, kind: kind === 'rollback' ? 'install' : kind, ids: [id], status: 'running', started_ms: now(), finished_ms: null, steps_total: 1, steps_done: 0, current: null, results: [], log_tail: [] };
  logs.set(job.id, []);
  P.jobs.unshift(job);
  P.jobs = P.jobs.slice(0, 12);
  pub();
  void (async () => {
    const hit = (CATALOG[manager] ?? []).find((x) => x.id === id) ?? INSTALLED[manager]?.find((x) => x.id === id);
    const name = hit?.name ?? id;
    job.current = name;
    pub();
    const cmd = kind === 'uninstall' ? `winget uninstall --id ${id} --exact --silent` : kind === 'rollback' ? `NVIDIA App: install driver ${version} (clean, silent)` : `winget install --id ${id} --exact --silent --accept-package-agreements`;
    line(job.id, `▶ ${manager === 'winget' || kind === 'rollback' ? cmd : `${manager} ${kind} ${id}`}`, 'meta');
    for (const l of kind === 'uninstall' ? ['Starting package uninstall...', 'Successfully uninstalled'] : ['Downloading… 100%', 'Successfully verified installer hash', 'Starting package install...', 'Successfully installed']) {
      if (P.cancel.has(job.id)) break;
      await sleep(450 + Math.random() * 400);
      line(job.id, l);
    }
    const cancelled = P.cancel.has(job.id);
    job.results.push({ label: name, pkgs: [id], ok: !cancelled, code: cancelled ? -1 : 0 });
    job.steps_done = 1;
    job.status = cancelled ? 'cancelled' : 'success';
    job.finished_ms = now();
    job.current = null;
    if (!cancelled) {
      const list = (INSTALLED[manager] ??= []);
      if (kind === 'install' && hit && !list.some((x) => x.id === id)) list.push({ id, name: hit.name, version: hit.version, source: hit.source });
      if (kind === 'uninstall') {
        INSTALLED[manager] = list.filter((x) => x.id !== id);
        m.updates = m.updates.filter((x) => x.id !== id);
      }
      if (kind === 'rollback' && version) {
        P.driverHistory = P.driverHistory.map((x) => ({ ...x, current: x.version === version }));
        const drv = m.updates.find((x) => x.id === id);
        if (drv) drv.current = version;
      }
    }
    line(job.id, `■ ${job.status}`, 'meta');
    P.history.unshift({ ...job, log_tail: logs.get(job.id) ?? [] });
    pub();
  })();
  return job;
}

// The control power mock doesn't simulate a reboot. When an immediate restart is requested while one is
// pending, pretend the PC went down and came back: the agent republishes with `restart_required: null`.
setTimeout(() => {
  const path = '/power/restart';
  const r = EXT.routes.find(([mth, re]) => mth === 'POST' && re.test(path));
  if (!r) return;
  const orig = r[2];
  r[2] = (b, m, q) => {
    const res = orig(b, m, q);
    if (m[0] === path && P.restart && !Number(b.delay_s ?? 0)) {
      setTimeout(() => {
        P.restart = null;
        pub();
      }, 9000);
    }
    return res;
  };
}, 0);

const packagesRaw: MockRaw[] = [
  [
    'GET',
    /^\/packages\/icon$/,
    async (_b, init, _m, q) => {
      await sleep(60 + Math.random() * 220, init.signal);
      const svg = iconSvg(q.get('manager') ?? '', q.get('id') ?? '');
      if (!svg) return new Response(JSON.stringify({ error: 'No icon', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=604800' } });
    },
  ],
];

// ======================================================================================== AI

type PlanCtx = { run?: { name: string; security?: boolean }[]; hold?: { name: string; id: string; from: string; to: string; reason: string; why?: string }[]; later?: { name: string; reason: string }[] };
const WHY: Record<string, string> = {
  'OpenJS.NodeJS.LTS': 'a new major line. Native addons need a rebuild, and a few of your global tools still pin Node 22.',
  vercel: 'two majors at once: v49 removed legacy `now.json` support and v50 changes the default build output, and 50.1.0 has a known bug where `vercel dev` hangs on Windows. Wait for 50.1.1.',
  'OBSProject.OBSStudio': 'pinned on purpose. Update it yourself when you’re not streaming.',
  'ASUS.BIOS.GU605MY': 'firmware. It needs AC power and a restart and shouldn’t be interrupted, so run it from its detail sheet while you’re at the PC.',
  'Microsoft.WindowsAppRuntime.1…': 'winget shortened its ID, so it only installs as part of Update All.',
  'NVIDIA.GameReadyDriver': 'players report stutter in some DX12 games on 591.44 and NVIDIA has promised a hotfix. Wait for it unless you need the new Game Ready profiles.',
};

type SumCtx = { now?: { name: string; security?: boolean }[]; tonight?: { name: string; reason: string }[]; hold?: { name: string; id: string; reason: string; risk?: string | null }[] };
function summaryAnswer(g: SumCtx) {
  const now_ = g.now ?? [];
  const sec = now_.filter((x) => x.security).map((x) => x.name);
  const out = [`**Safe now (${now_.length}):** routine patch and minor releases${sec.length ? `. ${sec.length} carry security fixes (${sec.slice(0, 3).join(', ')}${sec.length > 3 ? '…' : ''}), so install those first` : ''}.`];
  if (g.tonight?.length) out.push('', `**Tonight (${g.tonight.length}):** ${g.tonight.map((x) => `${x.name} (${x.reason.toLowerCase()})`).join(', ')}. Let the overnight window handle them.`);
  if (g.hold?.length) {
    out.push('', `**Check first (${g.hold.length}):**`);
    for (const h of g.hold) out.push(`- **${h.name}**: ${h.risk ?? WHY[h.id] ?? h.reason.toLowerCase() + '.'}`);
  }
  return out.join('\n');
}

function safetyAnswer(p: PlanCtx) {
  const run = p.run ?? [];
  const sec = run.filter((r) => r.security).map((r) => r.name);
  const out = [`**Yes for ${run.length} of them.** They’re patch and minor releases from the official sources with no widely reported regressions${sec.length ? `, and ${sec.length} include security fixes (${sec.slice(0, 3).join(', ')}${sec.length > 3 ? '…' : ''}), so don’t wait on those` : ''}.`];
  if (p.hold?.length) {
    out.push('', '**Hold back for now:**');
    for (const h of p.hold) out.push(`- **${h.name} ${h.from} → ${h.to}**: ${WHY[h.id] ?? (h.why ? h.why.charAt(0).toLowerCase() + h.why.slice(1) + '.' : h.reason.toLowerCase() + '.')}`);
  }
  if (p.later?.length) out.push('', `**Tonight:** ${p.later.map((l) => l.name).join(', ')} ${p.later.length === 1 ? 'needs' : 'need'} a restart or a mining pause. Let the overnight window install ${p.later.length === 1 ? 'it' : 'them'} while you’re away.`);
  return out.join('\n');
}

// ---- \"What's new?\" / \"Security fixes\" (topic `packages.updates`): an answer that ends in up to 3 picks,
// returned as `packages.upgrade {manager, ids}` proposals the page renders as an \"Update these now\" card.
type UpdRow = { manager: string; manager_name?: string; name: string; id: string; from: string; to: string; security?: boolean; safe?: boolean };
type UpdCtx = { mode?: 'whatsnew' | 'security'; updates?: UpdRow[] };
const NEWS: Record<string, string> = {
  'Microsoft.VisualStudioCode': 'agent sessions in the sidebar, a faster terminal and inline diff previews',
  'Google.Chrome': 'fixes a high-severity V8 type-confusion bug that’s being exploited in the wild',
  'Microsoft.PowerToys': 'a new Command Palette dock and Light Switch scheduling',
  'Git.Git': '`git last-modified`, faster `git log -L` and stricter safe.directory checks',
  '9NKSQGP7F2NH': 'threaded replies in groups and smoother calls',
  'Discord.Discord': 'stream quality fixes and lower idle GPU use',
  KB2267602: 'today’s virus definitions for Defender',
  KB5071542: 'patches a remote-code-execution flaw in ASP.NET Core (CVE-2025-55315)',
  openssl: 'fixes a timing side-channel in RSA decryption (USN-7891-1)',
  libssl3t64: 'the shared library half of the same OpenSSL fix',
  npm: 'faster installs with the new lockfile resolver',
  pnpm: 'a fix for broken peer dependencies in workspaces',
};
const SEC_RANK = ['Google.Chrome', 'openssl', 'KB5071542', 'KB2267602', 'libssl3t64'];
const NEW_RANK = ['Microsoft.VisualStudioCode', 'Google.Chrome', 'Microsoft.PowerToys', 'Git.Git', '9NKSQGP7F2NH', 'Discord.Discord'];
function picksFor(c: UpdCtx): UpdRow[] {
  const safe = (c.updates ?? []).filter((x) => x.safe);
  const rank = c.mode === 'security' ? SEC_RANK : NEW_RANK;
  const pool = c.mode === 'security' ? safe.filter((x) => x.security) : safe;
  const at = (x: UpdRow) => (rank.indexOf(x.id) + 1 || 99);
  return [...pool].sort((a, b) => at(a) - at(b)).slice(0, 3);
}
const nameList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
function updatesAnswer(c: UpdCtx) {
  const all = c.updates ?? [];
  const picks = picksFor(c);
  const out: string[] = [];
  if (c.mode === 'security') {
    const sec = all.filter((x) => x.security);
    out.push(`**${sec.length} of your ${all.length} updates carry security fixes.** The ones worth doing today:`, '');
    for (const p of picks) out.push(`- **${p.name}**: ${NEWS[p.id] ?? 'patches a vulnerability reported upstream'}.`);
    const rest = sec.filter((x) => !picks.some((p) => p.id === x.id));
    if (rest.length) out.push('', `The rest (${nameList(rest.map((r) => r.name.replace(/ for Windows.*$/, '')))}) need a restart or come with Windows Update, so let tonight’s window take them.`);
  } else {
    out.push(`**Most of the ${all.length} are routine fixes.** The interesting ones:`, '');
    for (const p of picks) out.push(`- **${p.name} ${p.to}**: ${NEWS[p.id] ?? 'bug fixes and small improvements'}.`);
    out.push('', 'Node.js 24 and vercel 50 are major releases with breaking changes, so they stay on hold until you’ve checked them.');
  }
  if (picks.length) out.push('', `**Update ${picks.length === 1 ? 'this' : `these ${picks.length}`} now:** none need a restart or pause mining, and each takes under a minute.`);
  return out.join('\n');
}
function updatesActions(c: UpdCtx): Proposal[] {
  return picksFor(c).map((p, i) => ({
    proposal_id: `pk-${Date.now().toString(36)}-${i}`,
    action: 'packages.upgrade',
    title: `Update ${p.name}`,
    args: { manager: p.manager, ids: [p.id] },
    reason: `${p.from} → ${p.to}`,
    dangerous: false,
    status: 'proposed',
    source: 'ask',
    created_ms: Date.now(),
  }));
}

// ---- one security update (topic `packages.item`, `security: true`): lead with the CVEs it fixes and how bad they are
type CveCtx = { id: string; severity: string; title?: string; exploited?: boolean };
function securityItemAnswer(u: { name: string; current: string; latest: string; cves?: CveCtx[] }) {
  const cves = u.cves ?? [];
  const rank = ['critical', 'high', 'medium', 'low'];
  const sorted = [...cves].sort((a, b) => rank.indexOf(a.severity) - rank.indexOf(b.severity));
  const worst = sorted[0]?.severity;
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const exploited = cves.filter((c) => c.exploited);
  const out: string[] = [];
  if (cves.length) {
    out.push(`**Fixes ${cves.length} ${cves.length === 1 ? 'vulnerability' : 'vulnerabilities'}, worst rated ${cap(worst!)}.**${exploited.length ? ` ${exploited.length === 1 ? 'One is' : `${exploited.length} are`} already being exploited in the wild.` : ''}`, '');
    for (const c of sorted.slice(0, 4)) out.push(`- **${c.id}** (${cap(c.severity)}${c.exploited ? ', exploited' : ''}): ${c.title ?? 'details withheld until most users have updated'}.`);
    if (sorted.length > 4) out.push(`- plus ${sorted.length - 4} more.`);
  } else {
    out.push(`**A security release.** The vendor hasn’t published CVE details yet, which usually means the fix is still rolling out.`);
  }
  out.push('', `- **Is it safe?** Yes. ${u.name} ${u.current} → ${u.latest} is a patch release from the official source with no reported regressions.`);
  out.push('', `Recommendation: **install it today**${exploited.length ? ', before anything else' : ''}.`);
  return out.join('\n');
}

export const ext: MockExt = {
  routes: packagesRoutes,
  raw: packagesRaw,
  topics: { packages: () => packagesTopic() as PackagesTopic },
  askActions: {
    'packages.updates': (b) => updatesActions((b.data as UpdCtx | null) ?? {}),
  },
  ask: {
    'packages.updates': (b) => updatesAnswer((b.data as UpdCtx | null) ?? {}),
    packages: (b) => {
      const d = b.data as { manager?: string; update?: { name?: string; current?: string; latest?: string; security?: boolean; cves?: { id: string; severity: string; title?: string; exploited?: boolean }[] }; groups?: SumCtx } | null;
      if (d?.update?.name && d.update.security) return securityItemAnswer({ name: d.update.name, current: d.update.current ?? '', latest: d.update.latest ?? '', cves: d.update.cves });
      if (d?.update?.name)
        return `**${d.update.name} ${d.update.current} → ${d.update.latest}** is a routine maintenance release.\n\n- **What changed:** bug fixes and stability improvements, plus security patches bundled from upstream dependencies.\n- **Is it safe?** Yes. It’s from the official source, and there are no widely reported regressions.\n- **Heads-up:** close the app first, or the installer may ask to restart it.\n\nRecommendation: **update now**.`;
      if (d?.groups) return summaryAnswer(d.groups);
      return 'Most of these are routine and safe to install now.';
    },
    'packages.safety': (b) => safetyAnswer(((b.data as { plan?: PlanCtx } | null)?.plan) ?? {}),
    'packages.job': (b) => {
      const d = b.data as { failed?: { label: string }[]; blocker?: string | null } | null;
      const what = d?.failed?.[0]?.label ?? 'The update';
      if (!d?.blocker)
        return `**${what} failed with exit code 1603**, Windows Installer\u2019s generic \u201cfatal error\u201d. It usually means the app or its background helper was open, or another install was still finishing.\n\n**Fix:** close it on the PC and use **Retry failed** below. Everything else in the job installed successfully.`;
      const app = d.blocker;
      return `**${what} failed with exit code 1603** because ${app} was running while the installer tried to replace it.\n\n**Fix:** quit ${app} and retry. Use **Quit ${app} and retry** below, or quit it from the system tray yourself and use **Retry failed**. Everything else in the job installed successfully.`;
    },
  },
};
