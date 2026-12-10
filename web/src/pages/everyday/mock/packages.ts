// Mock data for the Updates (packages) page (merged by lib/mock/ext/everyday.ts).
// Scenarios for screenshots: `#/packages?demo=running` starts an update, `#/packages?demo=restart` leaves a
// Windows Update waiting for a restart, `#/packages?demo=restart_tonight` also schedules that restart for 3 AM
// through the real power API (POST /power/restart {delay_s}, served by the control power mock).
import { publish, sleep, fail, EXT, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY } from './util';
import type { PackageJob, PackagesTopic } from '$lib/types/packages';
import type { Ignored, Maintenance, MaintenanceStep, MgrKind, MgrX, PkgX, RestartRequired, TopicX } from '../packages/model';
import { buildPlan, hourLabel, secondsUntil } from '../packages/model';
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
      u('Google.Chrome', 'Google Chrome', '143.0.7499.41', '143.0.7499.110', { source: 'winget', security: true, notes_url: 'https://chromereleases.googleblog.com/2025/12/stable-channel-update-for-desktop.html', size_bytes: 118 * MB }),
      u('Discord.Discord', 'Discord', '1.0.9213', '1.0.9218', { source: 'winget', size_bytes: 96 * MB }),
      u('Microsoft.PowerToys', 'PowerToys', '0.95.1', '0.96.0', { source: 'winget', notes_url: 'https://github.com/microsoft/PowerToys/releases/tag/v0.96.0', size_bytes: 254 * MB }),
      u('Git.Git', 'Git', '2.51.2', '2.52.0', { source: 'winget', notes_url: 'https://github.com/git/git/blob/master/Documentation/RelNotes/2.52.0.adoc', size_bytes: 64 * MB }),
      u('OpenJS.NodeJS.LTS', 'Node.js LTS', '22.21.1', '24.12.0', { source: 'winget', notes_url: 'https://nodejs.org/en/blog/release/v24.12.0', size_bytes: 31 * MB }),
      u('OBSProject.OBSStudio', 'OBS Studio', '32.0.2', '32.0.3', { source: 'winget', explicit: true, notes_url: 'https://github.com/obsproject/obs-studio/releases/tag/32.0.3', size_bytes: 152 * MB }),
      u('9NKSQGP7F2NH', 'WhatsApp', '2.2547.4.0', '2.2549.2.0', { source: 'msstore', size_bytes: 212 * MB }),
      u('Microsoft.WindowsAppRuntime.1…', 'Windows App Runtime', '1.7.4', '1.8.2', { source: 'winget', truncated: true, notes_url: 'https://learn.microsoft.com/windows/apps/windows-app-sdk/stable-channel' }),
      u('Zoom.Zoom', 'Zoom Workplace', '6.6.7', '6.6.11', { source: 'winget' }),
      u('Microsoft.Teams.Classic', 'Microsoft Teams (classic)', '1.7.00.13456', '1.8.00.2020', { source: 'winget' }),
    ],
  },
  {
    id: 'winupdate', name: 'Windows Update', side: 'host', version: '26200.7309', check: true, selected: true, kind: 'system',
    updates: [
      u('KB5072033', '2026-12 Cumulative Update for Windows 11, version 25H2', '26200.7309', '26200.7462', { detail: 'KB5072033 · 812 MB · restart required', reboot: true, security: true, size_bytes: 812 * MB }),
      u('KB2267602', 'Microsoft Defender Antivirus – Security Intelligence Update', '1.441.188.0', '1.441.207.0', { detail: 'KB2267602 · 98 MB', security: true, size_bytes: 98 * MB }),
      u('KB5071542', '.NET 8.0.22 Security Update for x64', '8.0.21', '8.0.22', { detail: 'KB5071542 · 61 MB', security: true, size_bytes: 61 * MB }),
    ],
  },
  {
    id: 'nvidia', name: 'NVIDIA App', side: 'host', version: '11.0.5.420', check: true, selected: true, kind: 'driver', blurb: 'Game Ready driver for the RTX 5080 Laptop GPU',
    updates: [u('NVIDIA.GameReadyDriver', 'GeForce Game Ready Driver', '581.80', '591.44', { detail: 'Game Ready · 812 MB · screen flickers while installing', stops_miner: true, notes_url: 'https://www.nvidia.com/en-us/geforce/news/geforce-game-ready-driver-591-44/', size_bytes: 812 * MB })],
  },
  {
    id: 'asus', name: 'Armoury Crate', side: 'host', version: '6.1.18', check: true, selected: true, kind: 'firmware', blurb: 'ASUS apps and BIOS for this Zephyrus',
    updates: [
      u('ASUS.ArmouryCrate', 'Armoury Crate', '6.1.18', '6.2.7', { notes_url: 'https://rog.asus.com/armoury-crate/', size_bytes: 412 * MB }),
      u('ASUS.BIOS.GU605MY', 'BIOS for ROG Zephyrus G16', '314', '317', { firmware: true, explicit: true, reboot: true, detail: 'GU605MY · improves fan control, fixes wake from sleep · plug in power', notes_url: 'https://rog.asus.com/laptops/rog-zephyrus/rog-zephyrus-g16-2024-gu605/helpdesk_bios/', size_bytes: 12 * MB }),
    ],
  },
  {
    id: 'bzminer', name: 'BzMiner', side: 'linux', version: '23.0.2', check: true, selected: true, kind: 'miner', blurb: 'The miner binary used for Pearl',
    updates: [u('bzminer', 'BzMiner', '23.0.2', '23.0.4', { detail: 'Fixes rare share rejects on Pearl · mining pauses ~20 s', stops_miner: true, notes_url: 'https://github.com/bzminer/bzminer/releases/tag/v23.0.4', size_bytes: 54 * MB })],
  },
  {
    id: 'npm', name: 'npm (global)', side: 'host', version: '11.6.2', check: true, selected: true, kind: 'dev',
    updates: [
      u('npm', 'npm', '11.6.2', '11.7.0', { source: 'npmjs', notes_url: 'https://github.com/npm/cli/releases/tag/v11.7.0' }),
      u('typescript', 'typescript', '5.9.2', '5.9.3', { source: 'npmjs', notes_url: 'https://github.com/microsoft/TypeScript/releases/tag/v5.9.3' }),
      u('vercel', 'vercel', '48.10.2', '50.1.0', { source: 'npmjs', notes_url: 'https://github.com/vercel/vercel/releases?q=vercel%4050' }),
    ],
  },
  { id: 'pnpm', name: 'pnpm', side: 'host', version: '10.24.0', check: true, selected: true, kind: 'dev', updates: [u('pnpm', 'pnpm', '10.24.0', '10.25.1', { source: 'npmjs', notes_url: 'https://github.com/pnpm/pnpm/releases/tag/v10.25.1' })] },
  { id: 'agy', name: 'Antigravity CLI', side: 'host', version: '2.3.1', check: false, selected: false, kind: 'dev', updates: [] },
  {
    id: 'apt', name: 'apt (Ubuntu 24.04)', side: 'linux', version: '2.8.3', check: true, selected: true, kind: 'system',
    updates: [
      u('openssl', 'openssl', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', { source: 'noble-security' }),
      u('libssl3t64', 'libssl3t64', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', { source: 'noble-security' }),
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
  maint: { enabled: false, at: '03:00', idle_min: 15, scope: 'safe', pause_miner: true, restart: 'if_needed', last_run: { ts: now() - 6 * DAY - 21 * HOUR, ok: true, summary: '14 updates · restarted once · mining resumed at 3:41 AM' } } as Omit<Maintenance, 'steps' | 'next_ms' | 'count'>,
};
const logs = new Map<string, string[]>();

const ignoredFor = (mid: string, x: PkgX) => P.ignored.find((g) => g.manager === mid && g.id === x.id && (g.version === null || g.version === x.latest));
const visible = (m: Mgr) => m.updates.filter((x) => !ignoredFor(m.id, x));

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
  const plan = buildPlan(mx);
  const count = P.maint.scope === 'safe' ? plan.run.length + plan.later.length : mx.reduce((n, m) => n + m.updates.filter((x) => !x.firmware).length, 0);
  const restarts = plan.later.filter((i) => i.reason === 'Needs a restart').length;
  const steps: MaintenanceStep[] = [
    { id: 'wait', label: `After ${hourLabel(P.maint.at)}, once the PC is idle`, detail: `No keyboard or mouse for ${P.maint.idle_min} min, plugged in` },
    ...(P.maint.pause_miner ? [{ id: 'pause' as const, label: 'Pause mining', detail: 'BzMiner stops cleanly and the GPU cools down' }] : []),
    { id: 'install', label: `Install ${count} ${count === 1 ? 'update' : 'updates'}`, detail: P.maint.scope === 'safe' ? 'Low-risk only. Major versions, pinned apps and BIOS stay put' : 'Everything except BIOS and ignored versions' },
    ...(P.maint.restart === 'if_needed' ? [{ id: 'restart' as const, label: 'Restart if needed', detail: restarts ? `${restarts} update${restarts === 1 ? '' : 's'} will need it` : 'Only when an update asks for it' }] : []),
    ...(P.maint.pause_miner ? [{ id: 'resume' as const, label: 'Resume mining', detail: 'Then a summary is waiting for you in the morning' }] : []),
  ];
  return { ...P.maint, next_ms: P.maint.enabled ? nextAt(P.maint.at) : null, steps, count };
}

function packagesTopic(): TopicX {
  const managers = managersX();
  const running = P.jobs.find((j) => j.status === 'running');
  const last = running ?? P.jobs[0] ?? null;
  return {
    managers, total_updates: managers.reduce((n, m) => n + m.updates.length, 0), last_check_ms: P.lastCheck, checking: P.checking.size > 0 || S.checking,
    job: last ? brief(last) : null, jobs: P.jobs.map((j) => ({ ...j, log_tail: [] })), upgrade_all_running: P.all,
    restart_required: P.restart, ignored: P.ignored, maintenance: maintenance(),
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
    const fails = id === 'Discord.Discord' && !DEMO;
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

const packagesRoutes: MockRoute[] = [
  ['GET', /^\/packages$/, () => packagesTopic()],
  ['POST', /^\/packages\/check$/, (b) => (void check(b.manager as string | undefined), { ok: true, started: true })],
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
      const { enabled, at, idle_min, scope, pause_miner, restart } = b as Partial<Maintenance>;
      if (at != null && !/^\d{2}:\d{2}$/.test(at)) fail(400, 'at must be HH:MM');
      P.maint = { ...P.maint, ...(enabled != null && { enabled }), ...(at && { at }), ...(idle_min != null && { idle_min }), ...(scope && { scope }), ...(pause_miner != null && { pause_miner }), ...(restart && { restart }) };
      pub();
      return maintenance();
    },
  ],
  ['DELETE', /^\/packages\/maintenance$/, () => ((P.maint = { ...P.maint, enabled: false }), pub(), maintenance())],
];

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

type PlanCtx = { run?: { name: string; security?: boolean }[]; hold?: { name: string; id: string; from: string; to: string; reason: string }[]; later?: { name: string; reason: string }[] };
const WHY: Record<string, string> = {
  'OpenJS.NodeJS.LTS': 'a new major line. Native addons need a rebuild, and a few of your global tools still pin Node 22.',
  vercel: 'two majors at once: v49 removed legacy `now.json` support and v50 changes the default build output. Check your deploy scripts first.',
  'OBSProject.OBSStudio': 'pinned on purpose. Update it yourself when you’re not streaming.',
  'ASUS.BIOS.GU605MY': 'firmware. It needs AC power and a restart and shouldn’t be interrupted, so run it from its detail sheet while you’re at the PC.',
  'Microsoft.WindowsAppRuntime.1…': 'winget shortened its ID, so it only installs as part of Update All.',
};

function safetyAnswer(p: PlanCtx) {
  const run = p.run ?? [];
  const sec = run.filter((r) => r.security).map((r) => r.name);
  const out = [`**Yes for ${run.length} of them.** They’re patch and minor releases from the official sources with no widely reported regressions${sec.length ? `, and ${sec.length} include security fixes (${sec.slice(0, 3).join(', ')}${sec.length > 3 ? '…' : ''}), so don’t wait on those` : ''}.`];
  if (p.hold?.length) {
    out.push('', '**Hold back for now:**');
    for (const h of p.hold) out.push(`- **${h.name} ${h.from} → ${h.to}**: ${WHY[h.id] ?? h.reason.toLowerCase() + '.'}`);
  }
  if (p.later?.length) out.push('', `**Tonight:** ${p.later.map((l) => l.name).join(', ')} ${p.later.length === 1 ? 'needs' : 'need'} a restart or a mining pause. Let the overnight window install ${p.later.length === 1 ? 'it' : 'them'} while you’re away.`);
  return out.join('\n');
}

export const ext: MockExt = {
  routes: packagesRoutes,
  raw: packagesRaw,
  topics: { packages: () => packagesTopic() as PackagesTopic },
  ask: {
    packages: (b) => {
      const d = b.data as { manager?: string; update?: { name?: string; current?: string; latest?: string } } | null;
      if (d?.update?.name)
        return `**${d.update.name} ${d.update.current} → ${d.update.latest}** is a routine maintenance release.\n\n- **What changed:** bug fixes and stability improvements, plus security patches bundled from upstream dependencies.\n- **Is it safe?** Yes. It’s from the official source, and there are no widely reported regressions.\n- **Heads-up:** close the app first, or the installer may ask to restart it.\n\nRecommendation: **update now**.`;
      return 'Most of these are routine and safe to install now.\n\n- **Windows cumulative update (KB5072033)** fixes actively exploited issues. It needs a restart, so let tonight’s window handle it.\n- **OpenSSL / libssl3 (apt)** and **Chrome** are security fixes; install them right away.\n- **Node.js 22 → 24** and **vercel 48 → 50** are major versions. Check your tooling before upgrading.\n- **OBS Studio** is pinned, so Update All skips it.';
    },
    'packages.safety': (b) => safetyAnswer(((b.data as { plan?: PlanCtx } | null)?.plan) ?? {}),
    'packages.job': () =>
      '**Discord failed with exit code 1603** because Discord was running while the installer tried to replace it (`Discord.exe, pid 18244`).\n\n**Fix:** quit Discord from the system tray on your PC, then tap **Retry**. Everything else in the job installed successfully.',
  },
};
