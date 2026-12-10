// Mock for Terminal: shell jobs (streamed output with ANSI colour, prompts that wait for stdin),
// NL → command, log doctor, and the multi-step "Fix it" plan (/ai/ask topic `shell.plan`).
//
// Backend gaps mocked here (see the Terminal report):
//   POST   /shell/jobs/{id}/stdin {line, secret?}  → {ok}; echoes non-secret input as a `stdin` line
//   DELETE /shell/jobs/{id}                         → {ok}
//   job summaries carry `preview` (first output line), `tail` (last line), `waiting` (blocked on stdin) and `session`
//   Persistent sessions (tabs), each with its own cwd that `cd` updates:
//   GET    /shell/sessions                          → {sessions: Session[]}
//   POST   /shell/sessions {shell, cwd?, name?}     → Session
//   PUT    /shell/sessions/{id} {cwd?, name?}       → Session
//   DELETE /shell/sessions/{id}                     → {ok}
//   POST   /shell/sessions/{id}/run {command, confirm: true, cwd?, timeout_s?} → {job, cwd}
//   topic `shell` also carries `sessions`
import type { ShellJob, ShellJobStatus, ShellKind, ShellTopic } from '$lib/types/extras';
import { EXT, fail, publish, sseText, type Body, type MockAction, type MockRaw, type MockRoute } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';

type Stream = 'stdout' | 'stderr' | 'stdin';
type Line = { stream: Stream; line: string };
type Session = { id: string; name: string; shell: ShellKind; cwd: string | null; created_ms: number; last_used_ms: number | null };
type Job = ShellJob & {
  session: string | null;
  preview: string | null;
  tail: string | null;
  lines: Line[];
  pending?: { resolve: (v: string) => void; secret: boolean } | null;
  cancelled?: boolean;
  /** seeding: run without delays or events, answering prompts from `auto` */
  instant?: boolean;
  auto?: string[];
  dur?: number;
};
type IO = {
  out: (line: string, ms?: number) => Promise<void>;
  err: (line: string, ms?: number) => Promise<void>;
  ask: (prompt: string, secret?: boolean) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
};
type Script = (io: IO) => Promise<number>;

const T0 = Date.now();
const E = '\x1b[';
const c = (code: string, s: string) => `${E}${code}m${s}${E}0m`;
// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;:]*m/g, '');
class Cancelled extends Error {}

let jobSeq = 36;
const jobs: Job[] = [];
let dockerKeyFixed = false;
/** Fix It demo state: the plan's change makes the original command pass when it re-runs */
let curveFixed = false;
let spoolerFixed = false;

// ------------------------------------------------------------------ runner
function emit(job: Job, stream: Stream, line: string) {
  job.lines.push({ stream, line });
  if (job.lines.length > 2000) job.lines.splice(0, job.lines.length - 2000);
  job.line_count++;
  const plain = strip(line).trim();
  if (stream !== 'stdin' && plain) {
    job.preview ??= plain;
    job.tail = plain;
  }
  if (!job.instant) publish('shell.output', { job: job.id, line, stream });
}

function io(job: Job): IO {
  const wait = (ms: number) =>
    new Promise<void>((res, rej) => {
      if (job.cancelled) return rej(new Cancelled());
      if (job.instant) return res();
      setTimeout(() => (job.cancelled ? rej(new Cancelled()) : res()), ms);
    });
  return {
    out: async (line, ms = 90 + Math.random() * 180) => (await wait(ms), emit(job, 'stdout', line)),
    err: async (line, ms = 90 + Math.random() * 180) => (await wait(ms), emit(job, 'stderr', line)),
    sleep: wait,
    ask: async (prompt, secret = false) => {
      await wait(160);
      emit(job, 'stdout', prompt);
      if (job.instant && job.auto?.length) return job.auto.shift()!;
      job.instant = false;
      publish('shell');
      return new Promise<string>((resolve) => (job.pending = { resolve, secret }));
    },
  };
}

function start(job: Job, script: Script) {
  jobs.unshift(job);
  if (jobs.length > 30) jobs.pop();
  script(io(job))
    .then((code) => finish(job, code === 0 ? 'success' : 'failed', code))
    .catch((e) => {
      if (!(e instanceof Cancelled)) finish(job, 'error', null);
    });
}
function finish(job: Job, status: ShellJobStatus, code: number | null) {
  if (job.status !== 'running') return;
  Object.assign(job, { status, code, ended_ms: job.instant ? job.started_ms + (job.dur ?? 500) : Date.now(), pending: null });
  if (job.instant) return;
  publish('shell.output', { job: job.id, done: true, status, code });
  publish('shell');
}

function newJob(shell: ShellKind, command: string, cwd: string | null, started = Date.now(), session: string | null = null): Job {
  return { id: 'j' + jobSeq++, shell, command, cwd, session: session ?? sessionFor(shell), status: 'running', code: null, started_ms: started, ended_ms: null, line_count: 0, preview: null, tail: null, lines: [] };
}

// ------------------------------------------------------------------ sessions
let sessSeq = 4;
const sessions: Session[] = [
  { id: 's1', name: 'PowerShell', shell: 'powershell', cwd: 'C:\\Users\\tobin\\dev\\alwayson', created_ms: T0 - 2 * 86400e3, last_used_ms: T0 - 20 * 60e3 },
  { id: 's2', name: 'Ubuntu', shell: 'wsl', cwd: '/home/tobin/dev/alwayson', created_ms: T0 - 86400e3, last_used_ms: T0 - 70e3 },
  { id: 's3', name: 'Command Prompt', shell: 'cmd', cwd: 'C:\\Users\\tobin\\Downloads', created_ms: T0 - 3 * 3600e3, last_used_ms: T0 - 2 * 3600e3 },
];
function sessionFor(shell: ShellKind): string | null {
  const fam = (s: ShellKind) => (s === 'pwsh' ? 'powershell' : s === 'bash' ? 'wsl' : s);
  return sessions.find((x) => fam(x.shell) === fam(shell))?.id ?? null;
}
const findSession = (id: string) => sessions.find((x) => x.id === id) ?? fail(404, 'That session was closed');
const SHELL_NAMES: Record<string, string> = { powershell: 'PowerShell', pwsh: 'PowerShell 7', cmd: 'Command Prompt', wsl: 'Ubuntu', bash: 'Bash' };
function newSession(b: Body): Session {
  const shell = (b.shell as ShellKind) || 'powershell';
  if (!SHELL_NAMES[shell]) fail(400, 'Unknown shell');
  const base = String(b.name ?? '').trim() || SHELL_NAMES[shell];
  const taken = new Set(sessions.map((x) => x.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  const linux = shell === 'wsl' || shell === 'bash';
  const sess: Session = { id: 's' + sessSeq++, name, shell, cwd: (b.cwd as string) || (linux ? '/home/tobin' : 'C:\\Users\\tobin'), created_ms: Date.now(), last_used_ms: null };
  sessions.push(sess);
  setTimeout(() => publish('shell'), 30);
  return sess;
}
function editSession(id: string, b: Body): Session {
  const sess = findSession(id);
  if (typeof b.name === 'string' && b.name.trim()) sess.name = b.name.trim().slice(0, 32);
  if ('cwd' in b) sess.cwd = (b.cwd as string) || null;
  setTimeout(() => publish('shell'), 30);
  return sess;
}
function closeSession(id: string) {
  const i = sessions.findIndex((x) => x.id === id);
  if (i < 0) fail(404, 'That session was closed');
  if (jobs.some((j) => j.session === id && j.status === 'running')) fail(409, 'A command is still running in this tab');
  sessions.splice(i, 1);
  setTimeout(() => publish('shell'), 30);
  return { ok: true };
}
/** `cd x` / `Set-Location x` inside a session: resolve against its cwd. */
function resolveDir(sess: Session, arg: string): string {
  const linux = sess.shell === 'wsl' || sess.shell === 'bash';
  const a = arg.trim().replace(/^["']|["']$/g, '');
  const home = linux ? '/home/tobin' : 'C:\\Users\\tobin';
  const sep = linux ? '/' : '\\';
  if (!a || a === '~') return home;
  if (linux ? a.startsWith('/') : /^[A-Z]:/i.test(a)) return a.replace(/[\\/]$/, '') || a;
  const parts = (sess.cwd ?? home).split(/[\\/]+/).filter(Boolean);
  for (const seg of a.replace(/^~[\\/]?/, '').split(/[\\/]+/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.length > 1 && parts.pop();
    else parts.push(seg);
  }
  return (linux ? '/' : '') + parts.join(sep);
}
function runInSession(id: string, b: Body) {
  const sess = findSession(id);
  if (b.confirm !== true) fail(400, 'confirm: true is required');
  const command = String(b.command ?? '').trim();
  if (!command) fail(400, 'Type a command first');
  const cwd = (b.cwd as string) || sess.cwd;
  sess.last_used_ms = Date.now();
  const cd = /^\s*(?:cd|chdir|Set-Location|sl|pushd)(?:\s+(.+))?$/i.exec(command);
  const job = newJob(sess.shell, command, cwd, Date.now(), sess.id);
  if (cd) {
    const dir = resolveDir({ ...sess, cwd }, cd[1] ?? '');
    sess.cwd = dir;
    start(job, async (x) => (await x.sleep(120), 0));
  } else start(job, async (x) => (await x.sleep(320), scriptFor(command)(x)));
  setTimeout(() => publish('shell'), 60);
  return { job: job.id, cwd: sess.cwd };
}

// ------------------------------------------------------------------ scripts
const sudoPw = async (x: IO) => {
  for (let i = 0; i < 3; i++) {
    const pw = await x.ask('[sudo] password for tobin:', true);
    if (pw.trim()) return true;
    await x.err('Sorry, try again.', 400);
  }
  await x.err('sudo: 3 incorrect password attempts', 200);
  return false;
};

const APT_HITS = ['Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease', 'Hit:2 http://archive.ubuntu.com/ubuntu noble-updates InRelease', 'Hit:3 http://security.ubuntu.com/ubuntu noble-security InRelease'];

const aptUpdate: Script = async (x) => {
  if (!(await sudoPw(x))) return 1;
  for (const l of APT_HITS) await x.out(l, 220);
  if (!dockerKeyFixed) {
    await x.err('Err:4 https://download.docker.com/linux/ubuntu noble InRelease', 380);
    await x.err("  The following signatures couldn't be verified because the public key is not available: NO_PUBKEY 7EA0A9C3F273FCD8");
    await x.out('Reading package lists... Done', 300);
    await x.err(`${c('1;31', 'E:')} The repository 'https://download.docker.com/linux/ubuntu noble InRelease' is not signed.`);
    await x.err(`${c('1;33', 'N:')} Updating from such a repository can't be done securely, and is therefore disabled by default.`);
    return 100;
  }
  await x.out('Get:4 https://download.docker.com/linux/ubuntu noble InRelease [48.8 kB]', 380);
  await x.out('Get:5 https://download.docker.com/linux/ubuntu noble/stable amd64 Packages [24.1 kB]');
  await x.out('Fetched 72.9 kB in 1s (88.4 kB/s)', 300);
  await x.out('Reading package lists... Done');
  await x.out('Building dependency tree... Done');
  await x.out(c('32', '3 packages can be upgraded.') + " Run 'apt list --upgradable' to see them.");
  return 0;
};

const aptUpgrade: Script = async (x) => {
  if (!(await sudoPw(x))) return 1;
  await x.out('Reading package lists... Done', 300);
  await x.out('Building dependency tree... Done');
  await x.out('Reading state information... Done');
  await x.out('Calculating upgrade... Done');
  await x.out('The following packages will be upgraded:');
  await x.out(`  ${c('1', 'libssl3t64')} ${c('1', 'openssl')} ${c('1', 'docker-ce-cli')}`);
  await x.out(`${c('1', '3 upgraded')}, 0 newly installed, 0 to remove and 0 not upgraded.`);
  await x.out('Need to get 42.6 MB of archives.');
  await x.out('After this operation, 1,204 kB of additional disk space will be used.');
  const a = (await x.ask('Do you want to continue? [Y/n]')).trim().toLowerCase();
  if (a && a !== 'y' && a !== 'yes') {
    await x.out('Abort.', 200);
    return 1;
  }
  const pk = [['libssl3t64', '3.0.13-0ubuntu3.5', '1,940 kB'], ['openssl', '3.0.13-0ubuntu3.5', '1,003 kB'], ['docker-ce-cli', '5:27.4.0-1~ubuntu.24.04~noble', '39.7 MB']];
  for (const [i, [n, v, s]] of pk.entries()) await x.out(`${c('32', `Get:${i + 1}`)} http://archive.ubuntu.com/ubuntu noble-updates/main amd64 ${n} amd64 ${v} [${s}]`, 260);
  await x.out(`Fetched 42.6 MB in 4s (${c('1', '10.9 MB/s')})`, 500);
  for (const [n, v] of pk) {
    await x.out(`Preparing to unpack .../${n}_${v}_amd64.deb ...`, 200);
    await x.out(`Unpacking ${n} (${v}) ...`, 260);
  }
  for (const [n, v] of pk) await x.out(`${c('36', 'Setting up')} ${n} (${v}) ...`, 220);
  await x.out('Processing triggers for libc-bin (2.39-0ubuntu8.3) ...', 300);
  await x.out(c('1;32', '✓ 3 packages upgraded'), 200);
  return 0;
};

function readHost(cmd: string): Script {
  const prompt = /Read-Host\s+(?:-Prompt\s+)?['"]([^'"]+)['"]/i.exec(cmd)?.[1] ?? 'Input';
  const secret = /-AsSecureString|-MaskInput/i.test(cmd);
  return async (x) => {
    const v = (await x.ask(`${prompt}: `, secret)).trim();
    if (/New-Item/i.test(cmd)) {
      const name = v || 'New folder';
      await x.out('', 200);
      await x.out('    Directory: C:\\Users\\tobin');
      await x.out('');
      await x.out(c('32;1', 'Mode                 LastWriteTime         Length Name'));
      await x.out(c('32;1', '----                 -------------         ------ ----'));
      await x.out(`d----          ${new Date().toLocaleDateString('en-US')}   ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}                ${c('44;37;1', name)}`);
      return 0;
    }
    await x.out(secret ? 'Got it (hidden).' : `You typed: ${v}`, 200);
    return 0;
  };
}

const gitStatus: Script = async (x) => {
  for (const l of [
    `On branch ${c('1', 'main')}`,
    `Your branch is ahead of '${c('31', 'origin/main')}' by ${c('1', '2')} commits.`,
    '  (use "git push" to publish your local commits)',
    '',
    'Changes to be committed:',
    `\t${c('32', 'modified:   web/src/pages/control/term.ts')}`,
    `\t${c('32', 'new file:   web/src/pages/control/terminal/ansi.ts')}`,
    '',
    'Changes not staged for commit:',
    `\t${c('31', 'modified:   web/src/pages/Terminal.svelte')}`,
    `\t${c('31', 'modified:   web/src/pages/control/mock/shell.ts')}`,
    '',
    'Untracked files:',
    `\t${c('31', 'web/src/pages/control/terminal/Output.svelte')}`,
  ])
    await x.out(l, 40);
  return 0;
};

const pytest: Script = async (x) => {
  await x.out(c('1', '=================== test session starts ==================='), 200);
  await x.out('platform linux -- Python 3.12.3, pytest-8.3.4, pluggy-1.5.0');
  await x.out('rootdir: /home/tobin/dev/alwayson/tools/sensors');
  await x.out(`collected ${c('1', '42 items')}`, 260);
  await x.out('', 60);
  if (curveFixed) {
    await x.out(`tests/test_curve.py ${c('32', '..........')}           ${c('32', '[ 23%]')}`, 420);
    await x.out(`tests/test_sensors.py ${c('32', '...............')}   ${c('32', '[ 59%]')}`, 520);
    await x.out(`tests/test_bridge.py ${c('32', '.................')}${c('32', '[100%]')}`, 480);
    await x.out('', 60);
    await x.out(`${c('32', '==============')} ${c('1;32', '42 passed')}${c('32', ' in 3.71s ===============')}`, 200);
    return 0;
  }
  await x.out(`tests/test_curve.py ${c('32', '..........')}           ${c('32', '[ 23%]')}`, 420);
  await x.out(`tests/test_sensors.py ${c('32', '.......')}${c('31', 'F')}${c('32', '.......')}   ${c('31', '[ 59%]')}`, 520);
  await x.out(`tests/test_bridge.py ${c('32', '.................')}${c('31', '[100%]')}`, 480);
  await x.out('', 60);
  await x.out(c('31', '======================== FAILURES ========================='), 200);
  await x.out(c('1;31', '__________________ test_fan_curve_clamp ___________________'));
  await x.out('');
  await x.out('    def test_fan_curve_clamp():');
  await x.out('        curve = FanCurve([(30, 20), (70, 60), (90, 100)])');
  await x.out(c('1;31', '>       assert curve.at(95) == 100'));
  await x.out(c('1;31', 'E       assert 104.0 == 100'));
  await x.out(c('1;31', 'E        +  where 104.0 = <FanCurve 3 points>.at(95)'));
  await x.out('');
  await x.out(`${c('1;34', 'tests/test_sensors.py')}:${c('1', '48')}: AssertionError`);
  await x.out(c('36', '================ short test summary info =================='));
  await x.out(`${c('31', 'FAILED')} tests/test_sensors.py::${c('1', 'test_fan_curve_clamp')}`);
  await x.out(`${c('31', '============= ')}${c('1;31', '1 failed')}, ${c('32', '41 passed')}${c('31', ' in 3.84s ==============')}`, 200);
  return 1;
};

const winget: Script = async (x) => {
  await x.out(`${c('1', 'Name                 Id                       Version      Available')}`, 400);
  await x.out(c('2', '----------------------------------------------------------------------'));
  for (const [n, id, v, a] of [
    ['Google Chrome', 'Google.Chrome', '131.0.6778', '131.0.6778.86'],
    ['Discord', 'Discord.Discord', '1.0.9172', '1.0.9175'],
    ['Microsoft PowerToys', 'Microsoft.PowerToys', '0.86.0', '0.87.0'],
    ['NVIDIA App', 'Nvidia.NvidiaApp', '11.0.1.163', '11.0.2.312'],
  ])
    await x.out(`${n.padEnd(21)}${c('36', id.padEnd(25))}${v.padEnd(13)}${c('32', a)}`, 120);
  await x.out(`${c('1;33', '4 upgrades')} available.`, 200);
  return 0;
};

const fastfetch: Script = async (x) => {
  const o = (s: string) => c('38;2;233;84;32', s);
  const w = (s: string) => c('1;37', s);
  const k = (s: string) => c('1;38;5;209', s);
  const rows: [string, string][] = [
    [o('         .-/+oossoo+/-.    '), `${k('tobin')}@${k('DESKTOP-4070')}`],
    [o('     `:+ssssssssssssss+:`  '), c('2', '--------------------')],
    [o('   -+ssssssssssss') + w('yy') + o('ssss+- '), `${k('OS')}: Ubuntu 24.04.1 LTS (WSL2)`],
    [o(' .osssssssssss') + w('dMMMNy') + o('ssso.'), `${k('Kernel')}: 5.15.167.4-microsoft`],
    [o(' /sssss') + w('hdmmNNmmyNMMMh') + o('sss/'), `${k('Uptime')}: 1 day, 2 hours`],
    [o('+sssss') + w('hmydMMMMMMMNddy') + o('ss+'), `${k('Packages')}: 1012 (dpkg)`],
    [o('/ssss') + w('hNMMMyhhyyyhmNMNh') + o('s/'), `${k('Shell')}: bash 5.2.21`],
    [o('.sss') + w('dMMMNh') + o('ssssss') + w('hNMMMd') + o('.'), `${k('CPU')}: Ryzen 9 7940HS (16)`],
    [o('+ss') + w('hhhyNMMNy') + o('sssss') + w('yNMMMy') + o('+'), `${k('GPU')}: RTX 4070 Laptop`],
    [o('ossyNMMMNy') + w('MMh') + o('sssss') + w('hmmmh') + o('o'), `${k('Memory')}: ${c('32', '5.84')} / 15.5 GiB`],
    [o('+ss') + w('hhhyNMMNy') + o('sssss') + w('yNMMMy') + o('+'), `${k('Disk')}: ${c('33', '61 GiB')} / 1 TiB`],
    [o('.sss') + w('dMMMNh') + o('ssssss') + w('hNMMMd') + o('.'), ''],
    [o('/ssss') + w('hNMMMyhhyyyhdNMNh') + o('s/'), [40, 41, 42, 43, 44, 45, 46, 47].map((n) => `${E}${n}m  `).join('') + `${E}0m`],
    [o('+sssss') + w('dmydMMMMMMMMddy') + o('ss+'), [100, 101, 102, 103, 104, 105, 106, 107].map((n) => `${E}${n}m  `).join('') + `${E}0m`],
  ];
  for (const [l, r] of rows) await x.out(`${l}  ${r}`, 50);
  return 0;
};

const dockerKeyring: Script = async (x) => {
  await x.out('total 4', 200);
  await x.out(`-rw-r--r-- 1 root root 2794 Mar 14  2025 ${c('1;32', 'microsoft.gpg')}`);
  await x.out('deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu noble stable', 160);
  return 0;
};
const dockerCurl: Script = async (x) => {
  if (!(await sudoPw(x))) return 1;
  await x.sleep(900);
  dockerKeyFixed = true;
  await x.out(`${c('2', 'gpg: keybox')} '/etc/apt/keyrings/docker.gpg' ${c('2', 'created')}`, 200);
  return 0;
};

const clearBin: Script = async (x) => {
  await x.out('', 100);
  await x.out(c('1', 'Confirm'));
  await x.out('Are you sure you want to perform this action?');
  await x.out('Performing the operation "Clear-RecycleBin" on target "All of the contents of the Recycle Bin".');
  const a = (await x.ask('[Y] Yes  [A] Yes to All  [N] No  [L] No to All  [S] Suspend  [?] Help (default is "Y"):')).trim().toUpperCase();
  if (a === '' || a === 'Y' || a === 'A') await x.out('', 700);
  return 0;
};

const lines = (out: [Stream, string][], code = 0): Script => async (x) => {
  for (const [s, l] of out) await (s === 'stderr' ? x.err(l) : x.out(l));
  return code;
};

function scriptFor(cmd: string): Script {
  const c0 = cmd.toLowerCase();
  if (/read-host/.test(c0)) return readHost(cmd);
  if (/clear-recyclebin/.test(c0)) return clearBin;
  if (/download\.docker\.com.*gpg|gpg --dearmor/.test(c0)) return dockerCurl;
  if (/keyrings|sources\.list\.d\/docker/.test(c0)) return dockerKeyring;
  if (/apt(-get)? (full-)?upgrade/.test(c0)) return aptUpgrade;
  if (/apt(-get)? update/.test(c0)) return aptUpdate;
  if (/^git status/.test(c0)) return gitStatus;
  if (/pytest/.test(c0)) return pytest;
  if (/fastfetch|neofetch/.test(c0)) return fastfetch;
  if (/winget/.test(c0)) return winget;
  if (/nvidia-smi/.test(c0)) return lines([['stdout', 'name, temperature.gpu, utilization.gpu [%], power.draw [W]'], ['stdout', `NVIDIA GeForce RTX 4070 Laptop GPU, ${Math.round(S.gpuTemp)}, 97 %, 68.12 W`]]);
  if (/get-process|ps aux|\btop\b|tasklist/.test(c0))
    return lines([
      ['stdout', 'Name            Id      CPU     MB'],
      ['stdout', '----            --      ---     --'],
      ['stdout', 'bzminer       9912  2840.31   3889'],
      ['stdout', 'chrome       14220   912.55   2742'],
      ['stdout', 'vmmem         4410   611.20   2316'],
      ['stdout', 'Code          7720   418.09   1118'],
      ['stdout', 'Discord       5104   122.71    681'],
      ['stdout', 'Spotify      11032    88.40    512'],
      ['stdout', 'explorer      6180    74.02    301'],
      ['stdout', 'MsMpEng       3920    61.88    288'],
    ]);
  if (/^get-service/.test(c0)) return lines([['stdout', ''], ['stdout', c('32;1', ' Status StartType')], ['stdout', c('32;1', ' ------ ---------')], ['stdout', 'Running Automatic']]);
  if (/start-process .*runas/.test(c0)) {
    spoolerFixed = true;
    return lines([['stdout', 'Opened an elevated PowerShell window on the PC and granted your account permission to restart the Print Spooler.']]);
  }
  if (/^sed -i .*curve\.py/.test(c0)) {
    curveFixed = true;
    return lines([]);
  }
  if (/(re)?start-service|stop-service/.test(c0) && spoolerFixed) return lines([['stdout', "WARNING: Waiting for service 'Print Spooler (Spooler)' to stop..."], ['stdout', 'Print Spooler restarted.']]);
  if (/(re)?start-service|stop-service/.test(c0))
    return lines(
      [
        ['stderr', "Restart-Service : Service 'Print Spooler (Spooler)' cannot be stopped due to the following error: Cannot open Spooler service on computer '.'."],
        ['stderr', 'At line:1 char:1'],
        ['stderr', '+ Restart-Service Spooler'],
        ['stderr', '+ ~~~~~~~~~~~~~~~~~~~~~~~'],
        ['stderr', '    + CategoryInfo          : CloseError: (System.ServiceProcess.ServiceController:ServiceController) [Restart-Service], ServiceCommandException'],
        ['stderr', '    + FullyQualifiedErrorId : CouldNotStopService,Microsoft.PowerShell.Commands.RestartServiceCommand'],
      ],
      1,
    );
  if (/^get-date/.test(c0)) return lines([['stdout', new Date().toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }).replace(' at ', ' ')]]);
  if (/ping/.test(c0)) {
    const host = cmd.split(/\s+/).find((w, i) => i > 0 && !w.startsWith('-') && !/^\d+$/.test(w)) ?? '1.1.1.1';
    return lines([['stdout', `Pinging ${host} with 32 bytes of data:`], ...[11, 9, 14, 10].map((ms) => ['stdout', `Reply from ${host}: bytes=32 time=${ms}ms TTL=57`] as [Stream, string]), ['stdout', ''], ['stdout', `Ping statistics for ${host}:`], ['stdout', '    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),'], ['stdout', 'Approximate round trip times in milli-seconds:'], ['stdout', '    Minimum = 9ms, Maximum = 14ms, Average = 11ms']]);
  }
  if (/ipconfig|ip a/.test(c0)) return lines([['stdout', 'Wireless LAN adapter Wi-Fi:'], ['stdout', ''], ['stdout', '   Connection-specific DNS Suffix  . : lan'], ['stdout', '   IPv4 Address. . . . . . . . . . . : 192.168.1.42'], ['stdout', '   Subnet Mask . . . . . . . . . . . : 255.255.255.0'], ['stdout', '   Default Gateway . . . . . . . . . : 192.168.1.1']]);
  if (/get-psdrive|df -h|disk/.test(c0)) return lines([['stdout', 'Name   Used (GB)   Free (GB) Root'], ['stdout', '----   ---------   --------- ----'], ['stdout', 'C         612.40      341.18 C:\\'], ['stdout', 'D         844.02     1018.55 D:\\']]);
  if (/^echo\s+/.test(c0)) return lines([['stdout', cmd.replace(/^echo\s+/i, '').replace(/^["']|["']$/g, '')]]);
  if (/^grep -n "def at"/.test(c0)) return lines([['stdout', `${c('32', '31')}:    ${c('1;31', 'def at')}(self, t: float) -> float:`], ['stdout', '32-        pts = self.points'], ['stdout', '33-        for (t0, p0), (t1, p1) in zip(pts, pts[1:]):'], ['stdout', '34-            if t <= t1:'], ['stdout', '35-                return p0 + (p1 - p0) * (t - t0) / (t1 - t0)'], ['stdout', '36-        (t0, p0), (t1, p1) = pts[-2], pts[-1]'], ['stdout', '37-        return p1 + (p1 - p0) * (t - t1) / (t1 - t0)']]);
  if (/^sudo /.test(c0)) return async (x) => ((await sudoPw(x)) ? (await x.out('Done.', 300), 0) : 1);
  return lines([['stdout', `Ran “${cmd}”.`], ['stdout', 'Done in 0.42 s.']]);
}

// ------------------------------------------------------------------ seed history (oldest first)
function seed(shell: ShellKind, command: string, cwd: string | null, agoMs: number, durMs: number, auto: string[] = []) {
  const job = newJob(shell, command, cwd, T0 - agoMs);
  Object.assign(job, { instant: true, auto, dur: durMs });
  start(job, scriptFor(command));
}
seed('powershell', 'winget upgrade', null, 26 * 3600e3, 4200);
seed('wsl', 'fastfetch', '/home/tobin', 25 * 3600e3, 640);
seed('wsl', 'sudo apt update', null, 3 * 3600e3, 6200, ['hunter2']);
seed('powershell', 'nvidia-smi --query-gpu=name,temperature.gpu,utilization.gpu,power.draw --format=csv', null, 42 * 60e3, 900);
jobSeq = 42;
seed('wsl', 'pytest -q --color=yes', '/home/tobin/dev/alwayson/tools/sensors', 25 * 60e3, 3840);
seed('wsl', 'git status', '/home/tobin/dev/alwayson', 12 * 60e3, 120);
// answered its sudo prompt already; now waits at "Do you want to continue? [Y/n]"
seed('wsl', 'sudo apt upgrade', null, 70e3, 0, ['hunter2']);
seed('powershell', 'Get-PSDrive -PSProvider FileSystem', 'C:\\Users\\tobin', 5 * 3600e3, 380);
seed('powershell', 'Restart-Service Spooler', 'C:\\Users\\tobin\\dev\\alwayson', 34 * 60e3, 1200);
seed('powershell', 'Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name, Id, CPU', 'C:\\Users\\tobin\\dev\\alwayson', 18 * 60e3, 610);

const summary = ({ lines: _l, pending, cancelled: _c, instant: _i, auto: _a, dur: _d, ...j }: Job): ShellJob & { preview: string | null; tail: string | null; waiting: boolean } => ({ ...j, waiting: !!pending });
const newest = () => [...jobs].sort((a, b) => b.started_ms - a.started_ms).map(summary);
const shellTopic = (): ShellTopic & { sessions: Session[] } => ({ jobs: newest(), running: jobs.filter((j) => j.status === 'running').length, sessions: sessions.map((x) => ({ ...x })) });

function runShell(b: Body) {
  if (b.confirm !== true) fail(400, 'confirm: true is required');
  const command = String(b.command ?? '').trim();
  if (!command) fail(400, 'Type a command first');
  const job = newJob((b.shell as ShellKind) ?? 'powershell', command, (b.cwd as string) || null, Date.now(), null);
  job.session = null;
  start(job, async (x) => (await x.sleep(320), scriptFor(command)(x)));
  setTimeout(() => publish('shell'), 60);
  return { job: job.id };
}
function cancelJob(id: string) {
  const j = jobs.find((x) => x.id === id) ?? fail(404, 'No such job');
  if (j.status === 'running') {
    j.cancelled = true;
    j.pending = null;
    Object.assign(j, { status: 'cancelled', code: null, ended_ms: Date.now() });
    publish('shell.output', { job: j.id, done: true, status: 'cancelled', code: null });
    setTimeout(() => publish('shell'), 60);
  }
  return summary(j);
}
function stdin(id: string, b: Body) {
  const j = jobs.find((x) => x.id === id) ?? fail(404, 'No such job');
  if (j.status !== 'running') fail(409, 'That command already finished');
  if (!j.pending) fail(409, 'The command isn’t waiting for input');
  const p = j.pending!;
  const line = String(b.line ?? '');
  j.pending = null;
  if (!p.secret && !b.secret) emit(j, 'stdin', line);
  setTimeout(() => p.resolve(line), 120);
  setTimeout(() => publish('shell'), 60);
  return { ok: true };
}
function removeJob(id: string) {
  const i = jobs.findIndex((x) => x.id === id);
  if (i < 0) fail(404, 'No such job');
  if (jobs[i].status === 'running') fail(409, 'Cancel it first');
  jobs.splice(i, 1);
  setTimeout(() => publish('shell'), 30);
  return { ok: true };
}

// ------------------------------------------------------------------ AI
const NL: [RegExp, ShellKind, string, string, string][] = [
  [/gpu|nvidia|graphics/, 'powershell', 'nvidia-smi --query-gpu=name,temperature.gpu,utilization.gpu,power.draw --format=csv', 'Prints the GPU’s name, temperature, load and power draw as one CSV line.', 'nvidia'],
  [/process|memory|ram|using|hog/, 'powershell', 'Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name, Id, CPU, @{n="MB";e={[int]($_.WS/1MB)}}', 'Lists the 8 processes using the most memory, with their CPU time and size in MB. Nothing is changed.', 'process'],
  [/disk|space|storage|drive/, 'powershell', 'Get-PSDrive -PSProvider FileSystem | Select-Object Name, @{n="Used (GB)";e={[math]::Round($_.Used/1GB,2)}}, @{n="Free (GB)";e={[math]::Round($_.Free/1GB,2)}}', 'Shows used and free space on every drive in GB.', 'disk'],
  [/update|upgrade|outdated/, 'powershell', 'winget upgrade', 'Lists apps that have updates available through winget (nothing is installed).', 'update'],
  [/recycle|trash|bin/, 'powershell', 'Clear-RecycleBin -DriveLetter C', 'Empties the Recycle Bin on drive C. PowerShell asks you to confirm first.', 'recycle'],
  [/folder|directory|mkdir/, 'powershell', '$name = Read-Host "Name of the new folder"; New-Item -ItemType Directory -Path $HOME -Name $name', 'Asks you for a name, then creates that folder in your user folder.', 'folder'],
  [/ip|network|address|wifi/, 'powershell', 'ipconfig | Select-String "IPv4|Gateway"', 'Shows this PC’s local IP address and default gateway.', 'ip'],
  [/ping|internet|latency|online/, 'powershell', 'ping -n 4 1.1.1.1', 'Sends 4 pings to Cloudflare to check that the internet connection is up and how fast it responds.', 'ping'],
];
/** The assistant's own "what each part does" list for the parts the app's dictionary doesn't know. */
const NL_PARTS: Record<string, Record<string, string>> = {
  nvidia: { 'utilization.gpu': 'How busy the GPU is, in %', 'power.draw': 'Watts it is drawing now' },
  process: { '@{n="MB";e={[int]($_.WS/1MB)}}': 'Adds an MB column: memory ÷ 1 MB' },
  disk: { 'Name,': 'The drive letter' },
  recycle: { C: 'Only drive C:' },
  folder: { '$name': 'Remembers what you typed', 'Directory': 'A folder, not a file' },
  ip: { '"IPv4|Gateway"': 'Lines with your address or router' },
  ping: { '1.1.1.1': 'Cloudflare’s DNS: always up, nearby' },
  downloads: { '$HOME\\Downloads': 'Your Downloads folder', '-First': 'Only the 10 newest' },
};
function nlCommand(q: string): string {
  const s = q.toLowerCase();
  const hit = NL.find(([re]) => re.test(s)) ?? [/downloads/, 'powershell', `Get-ChildItem -Path $HOME\\Downloads | Sort-Object LastWriteTime -Descending | Select-Object -First 10 Name, Length, LastWriteTime`, 'Lists the 10 most recently changed files in your Downloads folder.', 'downloads'];
  const parts = Object.entries(NL_PARTS[hit[4]] ?? {}).map(([k, v]) => `- \`${k}\`: ${v}`).join('\n');
  return `\`\`\`${hit[1]}\n${hit[2]}\n\`\`\`\n${hit[3]}${parts ? `\n\n${parts}` : ''}`;
}

type Step = { command: string; code: number | null; tail: string[]; skipped?: boolean; verify?: boolean };
/** Multi-step fix plan: one message per step — what we learned, then the next command (or DONE).
 *  After DONE the app re-runs the original command itself (a `verify` step); the scripts above make
 *  that pass once the plan's change ran (`curveFixed`, `spoolerFixed`, `dockerKeyFixed`). */
function planStep(b: Body): string {
  const d = (b.data ?? {}) as { failed?: Step; history?: Step[]; shell?: ShellKind };
  const failed = d.failed ?? { command: '', code: null, tail: [] };
  const h = d.history ?? [];
  const last = h[h.length - 1];
  const text = failed.tail.join('\n');
  // the app's re-run still failed: a fresh look at the new output
  if (last?.verify && last.code !== 0)
    return `Your command still exits with code ${last.code ?? '?'} after that change, so something else is in the way. The rest needs a closer look than one-line steps — open its output and ask about it.\n\nDONE`;
  if (/apt/.test(failed.command) && /NO_PUBKEY|not signed/i.test(text)) {
    const n = h.filter((s) => !s.skipped).length;
    if (last && !last.skipped && last.code !== 0)
      return `That step exited with code ${last.code ?? '?'}. If sudo rejected the password, run it again:\n\n\`\`\`wsl\n${last.command}\n\`\`\``;
    if (n === 0)
      return 'Apt refused the **Docker repository** because its signing key is missing (`NO_PUBKEY 7EA0A9C3F273FCD8`). Everything else updated fine.\n\nFirst, let’s see where apt expects that key — this only reads two files:\n\n```wsl\nls -l /etc/apt/keyrings; cat /etc/apt/sources.list.d/docker.list\n```';
    if (n === 1)
      return '`docker.list` expects the key at **/etc/apt/keyrings/docker.gpg**, but only `microsoft.gpg` is there.\n\nNext, download Docker’s official key into that exact path. It asks for your **sudo password**:\n\n```wsl\ncurl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg\n```';
    if (n === 2) return 'The key is installed (`docker.gpg` was created). Last step — retry the update to confirm apt trusts the repository again:\n\n```wsl\nsudo apt update\n```';
    return '**Fixed.** `apt update` now reads the Docker repository without errors, and 3 packages are ready to upgrade.\n\nDONE';
  }
  if (/restart-service/i.test(failed.command)) {
    if (!h.length) return 'Windows refused to stop the **Print Spooler** because this PowerShell isn’t running as administrator.\n\nFirst, a read-only check of the service’s current state:\n\n```powershell\nGet-Service Spooler | Select-Object Status, StartType\n```';
    if (h.length === 1) return 'The Spooler is **running** and starts automatically, so only the permission is missing. Fix it from an elevated window — approve the UAC prompt on the PC:\n\n```powershell\nStart-Process powershell -Verb RunAs -ArgumentList \'-Command Restart-Service Spooler -Force\'\n```';
    return 'The elevated window restarted the Spooler and your account can restart it from now on. I’ll run your command again to check.\n\nDONE';
  }
  if (/pytest/.test(failed.command)) {
    const n = h.filter((s) => !s.skipped && !s.verify).length;
    if (!n) return '**One test failed:** `test_fan_curve_clamp` expects the fan curve to cap at 100 %, but `FanCurve.at(95)` extrapolates to **104 %**.\n\nLet’s look at how `at()` handles values past the last point:\n\n```wsl\ngrep -n "def at" -A6 src/sensors/curve.py\n```';
    if (n === 1)
      return 'Line 37 extrapolates past the last point and never clamps. Cap it at 100 % — this edits that one line of `curve.py`:\n\n```wsl\nsed -i \'37s/return p1 + \\(.*\\)$/return min(100.0, p1 + \\1)/\' src/sensors/curve.py\n```';
    return '**Clamped.** `at()` now tops out at 100 % past the last point. I’ll run the tests again to check.\n\nDONE';
  }
  if (!h.length)
    return `It exited with code ${failed.code ?? '?'}. Let’s re-run it with more detail to see what went wrong:\n\n\`\`\`${d.shell ?? 'powershell'}\n${failed.command}${/^(Get-|Set-|New-)/i.test(failed.command) ? ' -Verbose' : ''}\n\`\`\``;
  return 'Nothing else stands out in that output. If it still fails, open the new job and ask about it — I’ll dig further.\n\nDONE';
}

const DOCTOR = `**The Docker apt repository is missing its signing key**, so \`apt update\` refuses to trust it and exits with code 100. Everything else updated fine.\n\n**Fix:** re-import Docker’s GPG key into \`/etc/apt/keyrings/docker.gpg\`, then update again. Tap **Fix It** and I’ll walk you through it one confirmed command at a time.`;
const DOCTOR_PY = `**1 of 42 tests failed.** \`test_fan_curve_clamp\` expects the curve to top out at 100 %, but \`FanCurve.at(95)\` returns **104.0** — the curve keeps rising past its last point instead of clamping.\n\nThe fix is a one-liner in \`curve.py\`: clamp the result with \`min(100, …)\`.`;
const DOCTOR_SVC = `**Access denied.** \`Restart-Service\` has to stop the Print Spooler first, and Windows only lets an **administrator** do that — this PowerShell runs as you, without elevation.\n\n**Fix:** run it from an elevated PowerShell (Run as administrator). Tap **Fix It** and I’ll check the service, then open an elevated window for you.`;
const DOCTOR_OK = `**Nothing is wrong here** — the command finished with exit code 0 and there are no errors or warnings in the output.\n\nIf something still looks off, run it again with more detail (for PowerShell add \`-Verbose\`) and ask me about that output.`;

export const topics = { shell: shellTopic };
export const cadence = { shell: 0 };
export const routes: MockRoute[] = [
  ['POST', /^\/shell\/run$/, (b) => runShell(b)],
  ['GET', /^\/shell\/jobs$/, () => ({ jobs: newest() })],
  ['GET', /^\/shell\/sessions$/, () => ({ sessions })],
  ['POST', /^\/shell\/sessions$/, (b) => newSession(b)],
  ['PUT', /^\/shell\/sessions\/([^/]+)$/, (b, m) => editSession(m[1], b)],
  ['DELETE', /^\/shell\/sessions\/([^/]+)$/, (_b, m) => closeSession(m[1])],
  ['POST', /^\/shell\/sessions\/([^/]+)\/run$/, (b, m) => runInSession(m[1], b)],
  [
    'GET',
    /^\/shell\/jobs\/([^/]+)$/,
    (_b, m) => {
      const j = jobs.find((x) => x.id === m[1]) ?? fail(404, 'No such job');
      return { ...summary(j), lines: j.lines };
    },
  ],
  ['DELETE', /^\/shell\/jobs\/([^/]+)$/, (_b, m) => removeJob(m[1])],
  ['POST', /^\/shell\/jobs\/([^/]+)\/cancel$/, (_b, m) => cancelJob(m[1])],
  ['POST', /^\/shell\/jobs\/([^/]+)\/stdin$/, (b, m) => stdin(m[1], b)],
];
export const raw: MockRaw[] = [
  [
    'POST',
    /^\/ai\/log-doctor$/,
    function shellDoctor(b, init, m, q) {
      // Shared endpoint: the Terminal sends the command as `source`; defer other sources (e.g. 'miner') to their own mock.
      if (b.source === 'miner') {
        const next = EXT.raw.find(([meth, re, h]) => h !== shellDoctor && meth === 'POST' && re.test('/ai/log-doctor'));
        if (next) return next[2](b, init, m, q);
      }
      const text = Array.isArray(b.lines) ? b.lines.join('\n') : String(b.lines ?? '');
      const reply = /pytest|FAILED tests/i.test(text) ? DOCTOR_PY : /Spooler|Restart-Service/i.test(text) ? DOCTOR_SVC : /E:|error|err:|fail|denied|not found|exception/i.test(text) ? DOCTOR : DOCTOR_OK;
      return sseText(reply, init.signal, { feature: 'log-doctor', source: b.source });
    },
  ],
];
export const ask = {
  'shell.command': (b: Body) => nlCommand(String(b.question ?? '')),
  'shell.plan': (b: Body) => planStep(b),
};
export const actions: MockAction[] = [
  { id: 'shell.run', title: 'Run shell command', args: { shell: 'string?', command: 'string', cwd: 'string?' }, dangerous: true, run: (a) => runShell({ ...a, confirm: true }) },
];
