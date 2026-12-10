// Mock for Terminal: shell jobs, NL → command, log doctor.
import type { ShellJob, ShellJobStatus, ShellKind, ShellTopic } from '$lib/types/extras';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

const T0 = Date.now();
type Job = ShellJob & { lines: { stream: 'stdout' | 'stderr'; line: string }[]; timer?: ReturnType<typeof setTimeout> };
let jobSeq = 40;
const jobs: Job[] = [
  {
    id: 'j39', shell: 'powershell', command: 'nvidia-smi --query-gpu=name,temperature.gpu,power.draw --format=csv', cwd: null, status: 'success', code: 0,
    started_ms: T0 - 42 * 60e3, ended_ms: T0 - 42 * 60e3 + 900, line_count: 2,
    lines: [{ stream: 'stdout', line: 'name, temperature.gpu, power.draw [W]' }, { stream: 'stdout', line: 'NVIDIA GeForce RTX 4070 Laptop GPU, 66, 68.41 W' }],
  },
  {
    id: 'j38', shell: 'wsl', command: 'sudo apt update', cwd: null, status: 'failed', code: 100,
    started_ms: T0 - 3 * 3600e3, ended_ms: T0 - 3 * 3600e3 + 6200, line_count: 4,
    lines: [
      { stream: 'stdout', line: 'Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease' },
      { stream: 'stderr', line: 'Err:2 https://download.docker.com/linux/ubuntu noble InRelease' },
      { stream: 'stderr', line: '  The following signatures couldn\'t be verified because the public key is not available: NO_PUBKEY 7EA0A9C3F273FCD8' },
      { stream: 'stderr', line: 'E: The repository \'https://download.docker.com/linux/ubuntu noble InRelease\' is not signed.' },
    ],
  },
];
const strip = ({ lines: _l, timer: _t, ...j }: Job): ShellJob => j;
const shellTopic = (): ShellTopic => ({ jobs: jobs.map(strip), running: jobs.filter((j) => j.status === 'running').length });

function scriptFor(cmd: string): { out: [('stdout' | 'stderr'), string][]; code: number } {
  const c = cmd.toLowerCase();
  if (/nvidia-smi/.test(c))
    return { code: 0, out: [['stdout', 'name, temperature.gpu, utilization.gpu [%], power.draw [W]'], ['stdout', `NVIDIA GeForce RTX 4070 Laptop GPU, ${Math.round(S.gpuTemp)}, 97 %, 68.12 W`]] };
  if (/get-process|ps aux|top/.test(c))
    return {
      code: 0,
      out: [
        ['stdout', ''], ['stdout', 'Handles  NPM(K)    PM(K)      WS(K)     CPU(s)     Id  ProcessName'], ['stdout', '-------  ------    -----      -----     ------     --  -----------'],
        ['stdout', '   1284      92   412880     398204   2840.31   9912  bzminer'], ['stdout', '   2210     148   688120     702344    912.55  14220  chrome'],
        ['stdout', '    986      61   301224     286112    418.09   7720  Code'], ['stdout', '    744      48   198004     174320    122.71   5104  Discord'], ['stdout', '    512      33   142880     131016     88.40  11032  Spotify'],
      ],
    };
  if (/ping/.test(c)) {
    const host = cmd.split(/\s+/).find((w, i) => i > 0 && !w.startsWith('-')) ?? '1.1.1.1';
    return {
      code: 0,
      out: [['stdout', `Pinging ${host} with 32 bytes of data:`], ...[11, 9, 14, 10].map((ms) => ['stdout', `Reply from ${host}: bytes=32 time=${ms}ms TTL=57`] as ['stdout', string]), ['stdout', ''], ['stdout', `Ping statistics for ${host}: Sent = 4, Received = 4, Lost = 0 (0% loss)`], ['stdout', 'Minimum = 9ms, Maximum = 14ms, Average = 11ms']],
    };
  }
  if (/ipconfig|ip a/.test(c))
    return { code: 0, out: [['stdout', 'Wireless LAN adapter Wi-Fi:'], ['stdout', '   Connection-specific DNS Suffix  . : lan'], ['stdout', '   IPv4 Address. . . . . . . . . . . : 192.168.1.42'], ['stdout', '   Subnet Mask . . . . . . . . . . . : 255.255.255.0'], ['stdout', '   Default Gateway . . . . . . . . . : 192.168.1.1']] };
  if (/winget/.test(c))
    return {
      code: 0,
      out: [['stdout', 'Name                 Id                       Version      Available'], ['stdout', '--------------------------------------------------------------------'], ['stdout', 'Google Chrome        Google.Chrome            131.0.6778   131.0.6778.86'], ['stdout', 'Discord              Discord.Discord          1.0.9172     1.0.9175'], ['stdout', 'Microsoft PowerToys  Microsoft.PowerToys      0.86.0       0.87.0'], ['stdout', '3 upgrades available.']],
    };
  if (/get-psdrive|df -h|disk/.test(c))
    return { code: 0, out: [['stdout', 'Name   Used (GB)   Free (GB) Root'], ['stdout', '----   ---------   --------- ----'], ['stdout', 'C         612.40      341.18 C:\\'], ['stdout', 'D         844.02     1018.55 D:\\']] };
  if (/apt|sudo/.test(c))
    return { code: 100, out: [['stdout', 'Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease'], ['stderr', 'E: The repository \'https://download.docker.com/linux/ubuntu noble InRelease\' is not signed.']] };
  if (/^echo\s+/.test(c)) return { code: 0, out: [['stdout', cmd.replace(/^echo\s+/i, '').replace(/^["']|["']$/g, '')]] };
  return { code: 0, out: [['stdout', `Ran “${cmd}”.`], ['stdout', 'Done in 0.42 s.']] };
}

function runShell(b: Body) {
  if (b.confirm !== true) throw new Error('confirm: true is required');
  const command = String(b.command ?? '').trim();
  if (!command) throw new Error('Type a command first');
  const job: Job = { id: 'j' + jobSeq++, shell: (b.shell as ShellKind) ?? 'powershell', command, cwd: (b.cwd as string) ?? null, status: 'running', code: null, started_ms: Date.now(), ended_ms: null, line_count: 0, lines: [] };
  jobs.unshift(job);
  if (jobs.length > 30) jobs.pop();
  const { out, code } = scriptFor(command);
  let i = 0;
  const step = () => {
    if (job.status !== 'running') return;
    if (i < out.length) {
      const [stream, line] = out[i++];
      job.lines.push({ stream, line });
      job.line_count++;
      publish('shell.output', { job: job.id, line, stream });
      job.timer = setTimeout(step, 120 + Math.random() * 260);
      return;
    }
    const status: ShellJobStatus = code === 0 ? 'success' : 'failed';
    Object.assign(job, { status, code, ended_ms: Date.now() });
    publish('shell.output', { job: job.id, done: true, status, code });
    publish('shell');
  };
  job.timer = setTimeout(step, 380);
  later(() => publish('shell'));
  return { job: job.id };
}
function cancelJob(id: string) {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw new Error('No such job');
  if (j.status === 'running') {
    clearTimeout(j.timer);
    Object.assign(j, { status: 'cancelled', code: null, ended_ms: Date.now() });
    publish('shell.output', { job: j.id, done: true, status: 'cancelled', code: null });
    later(() => publish('shell'));
  }
  return strip(j);
}

const NL: [RegExp, ShellKind, string, string][] = [
  [/gpu|nvidia|graphics/, 'powershell', 'nvidia-smi --query-gpu=name,temperature.gpu,utilization.gpu,power.draw --format=csv', 'Prints the GPU’s name, temperature, load and power draw as one CSV line.'],
  [/process|memory|ram|using|hog/, 'powershell', 'Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name, Id, CPU, @{n="MB";e={[int]($_.WS/1MB)}}', 'Lists the 8 processes using the most memory, with their CPU time and size in MB.'],
  [/disk|space|storage|drive/, 'powershell', 'Get-PSDrive -PSProvider FileSystem | Select-Object Name, @{n="Used (GB)";e={[math]::Round($_.Used/1GB,2)}}, @{n="Free (GB)";e={[math]::Round($_.Free/1GB,2)}}', 'Shows used and free space on every drive in GB.'],
  [/update|upgrade|outdated/, 'powershell', 'winget upgrade', 'Lists apps that have updates available through winget (nothing is installed).'],
  [/ip|network|address|wifi/, 'powershell', 'ipconfig | Select-String "IPv4|Gateway"', 'Shows this PC’s local IP address and default gateway.'],
  [/ping|internet|latency|online/, 'powershell', 'ping -n 4 1.1.1.1', 'Sends 4 pings to Cloudflare to check that the internet connection is up and how fast it responds.'],
];
function nlCommand(q: string): string {
  const s = q.toLowerCase();
  const hit = NL.find(([re]) => re.test(s)) ?? [null, 'powershell', `Get-ChildItem -Path $HOME\\Downloads | Sort-Object LastWriteTime -Descending | Select-Object -First 10 Name, Length, LastWriteTime`, 'Lists the 10 most recently changed files in your Downloads folder.'];
  return `\`\`\`${hit[1]}\n${hit[2]}\n\`\`\`\n${hit[3]}`;
}

const DOCTOR = `**The Docker apt repository is missing its signing key**, so \`apt update\` refuses to trust it and exits with code 100. Everything else updated fine.\n\n**Fix:** re-import Docker’s GPG key, then update again:\n\n- \`sudo install -m 0755 -d /etc/apt/keyrings\`\n- \`curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg\`\n- \`sudo apt update\`\n\nIf you no longer use Docker in WSL, delete \`/etc/apt/sources.list.d/docker.list\` instead.`;
const DOCTOR_OK = `**Nothing is wrong here** — the command finished with exit code 0 and there are no errors or warnings in the output.\n\nIf something still looks off, run it again with more detail (for PowerShell add \`-Verbose\`) and ask me about that output.`;

export const topics = { shell: shellTopic };
export const cadence = { shell: 0 };
export const routes: MockRoute[] = [
  ['POST', /^\/shell\/run$/, (b) => runShell(b)],
  ['GET', /^\/shell\/jobs$/, () => ({ jobs: jobs.map(strip) })],
  ['GET', /^\/shell\/jobs\/([^/]+)$/, (_b, m) => {
    const j = jobs.find((x) => x.id === m[1]);
    if (!j) throw new Error('No such job');
    return { ...strip(j), lines: j.lines };
  }],
  ['POST', /^\/shell\/jobs\/([^/]+)\/cancel$/, (_b, m) => cancelJob(m[1])],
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
      const lines = Array.isArray(b.lines) ? b.lines.join('\n') : String(b.lines ?? '');
      return sseText(/E:|error|err:|fail|denied|not found|exception/i.test(lines) ? DOCTOR : DOCTOR_OK, init.signal, { feature: 'log-doctor', source: b.source });
    },
  ],
];
export const ask = {
  'shell.command': (b: Body) => nlCommand(String(b.question ?? '')),
};
export const actions: MockAction[] = [
  { id: 'shell.run', title: 'Run shell command', args: { shell: 'string?', command: 'string', cwd: 'string?' }, dangerous: true, run: (a) => runShell({ ...a, confirm: true }) },
];
