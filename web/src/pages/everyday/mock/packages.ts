// Mock data for the Updates (packages) page (merged by lib/mock/ext/everyday.ts).
import { publish, sleep, fail, type Body, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash, rnd, fmtTime, iso } from './util';
import type { PackageJob, PackageManagerStatus, PackageUpdate, PackagesTopic } from '$lib/types/packages';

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


export const ext: MockExt = {
  routes: packagesRoutes,
  topics: { packages: packagesTopic },
  ask: {
  packages: (b) => {
    const d = b.data as { manager?: string; update?: { name?: string; current?: string; latest?: string } } | null;
    if (d?.update?.name)
      return `**${d.update.name} ${d.update.current} → ${d.update.latest}** is a routine maintenance release.\n\n- **What changed:** bug fixes and stability improvements, plus security patches bundled from upstream dependencies.\n- **Is it safe?** Yes — it’s a minor version bump from the official source, and there are no widely reported regressions.\n- **Heads-up:** close the app first, or the installer may ask to restart it.\n\nRecommendation: **update now**.`;
    return 'Most of these are routine and safe to install now.\n\n- **Windows cumulative update (KB5072033)** is the important one — it fixes security issues that are actively exploited. It needs a restart, so run it tonight.\n- **OpenSSL / libssl3 (apt)** are security fixes; install right away.\n- **Vercel 48 → 50** is a major version jump — check your deploy scripts before upgrading.\n- **OBS Studio** is pinned, so it’s skipped by “Update All”; update it individually when you’re not streaming.';
  },
  'packages.job': () =>
    '**Discord failed with exit code 1603** because Discord was running while the installer tried to replace it (`Discord.exe, pid 18244`).\n\n**Fix:** quit Discord from the system tray on your PC, then tap **Retry**. Everything else in the job installed successfully.',
  },
};
