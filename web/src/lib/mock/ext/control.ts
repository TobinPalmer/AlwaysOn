// Mock data for the `control` area: Performance (fan curves, GPU mode), Power (scheduling,
// keep-awake), Apps & windows (+ GlazeWM), Input (fake /stream/input socket), Clipboard, Terminal.
import type { SocketLike } from '$lib/core/transport';
import type { CurvePoint, FanCurve, FanId, PerfMode, PerfState, PowerOp, PowerState } from '$lib/types/system';
import type { App, ClipboardContent, GlazeWorkspace, WindowInfo, WindowsState } from '$lib/types/desktop';
import type { ShellJob, ShellJobStatus, ShellKind, ShellTopic } from '$lib/types/extras';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

// ============================================================================ perf / fan curves

type Pair = [number, number];
const P = (pairs: Pair[]): CurvePoint[] => pairs.map(([temp, pct]) => ({ temp, pct }));
const DEFAULTS: Record<PerfMode, Record<FanId, CurvePoint[]>> = {
  silent: {
    cpu: P([[30, 0], [45, 0], [55, 8], [63, 16], [70, 26], [78, 38], [86, 52], [95, 72]]),
    gpu: P([[30, 0], [45, 0], [55, 10], [62, 18], [70, 28], [77, 40], [85, 55], [94, 75]]),
  },
  balanced: {
    cpu: P([[30, 0], [45, 10], [55, 22], [62, 33], [70, 45], [78, 58], [86, 72], [95, 90]]),
    gpu: P([[30, 0], [44, 12], [54, 24], [61, 35], [68, 47], [76, 60], [84, 75], [93, 92]]),
  },
  turbo: {
    cpu: P([[30, 12], [42, 24], [52, 36], [60, 48], [68, 61], [76, 74], [84, 88], [92, 100]]),
    gpu: P([[30, 15], [42, 26], [51, 38], [59, 50], [67, 63], [75, 77], [83, 90], [91, 100]]),
  },
};
const custom: Partial<Record<PerfMode, Partial<Record<FanId, CurvePoint[]>>>> = {
  // a tuned quiet-but-safe CPU curve for Balanced so the editor opens on a "custom" state
  balanced: { cpu: P([[35, 0], [48, 8], [56, 18], [63, 28], [70, 40], [78, 54], [86, 70], [95, 92]]) },
};

const fanCurve = (mode: PerfMode, fan: FanId): FanCurve => {
  const c = custom[mode]?.[fan];
  return { points: c ?? DEFAULTS[mode][fan], custom: !!c, default: DEFAULTS[mode][fan] };
};
const customModes = () => (Object.keys(custom) as PerfMode[]).filter((m) => custom[m]?.cpu || custom[m]?.gpu);
const LIMITS = { points: 8, min_temp: 20, max_temp: 100, min_last_pct: 50, hot_temp: 80, hot_min_pct: 40 };

function perf(): PerfState {
  return {
    ...sim.perf(),
    curves: { mode: S.perfMode, cpu: fanCurve(S.perfMode, 'cpu'), gpu: fanCurve(S.perfMode, 'gpu') },
    custom_curve_modes: customModes(),
  };
}

function parsePoints(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw) || raw.length !== 8) throw new Error('A fan curve needs exactly 8 points');
  const pts = raw.map((p) => (Array.isArray(p) ? { temp: Number(p[0]), pct: Number(p[1]) } : { temp: Number((p as CurvePoint).temp), pct: Number((p as CurvePoint).pct) }));
  pts.forEach((p, i) => {
    if (i && p.temp <= pts[i - 1].temp) throw new Error('Temperatures must increase');
    if (i && p.pct < pts[i - 1].pct) throw new Error('Fan speed can’t drop as it gets hotter');
    if (p.temp >= 80 && p.pct < 40) throw new Error('Fans must be at least 40% from 80°C');
  });
  if (pts[7].pct < 50) throw new Error('The last point must be at least 50%');
  return pts;
}

function setCurves(b: Body) {
  const mode = (b.mode as PerfMode) ?? S.perfMode;
  const slot = (custom[mode] ??= {});
  if (b.fan) slot[b.fan as FanId] = parsePoints(b.points);
  if (b.cpu) slot.cpu = parsePoints(b.cpu);
  if (b.gpu) slot.gpu = parsePoints(b.gpu);
  later(() => publish('perf'));
  return { ...perf(), applied: mode === S.perfMode };
}
function resetCurves(b: Body) {
  const mode = (b.mode as PerfMode) ?? S.perfMode;
  const fan = (b.fan as string) ?? 'all';
  if (fan === 'all') delete custom[mode];
  else if (custom[mode]) delete custom[mode]![fan as FanId];
  later(() => publish('perf'));
  return perf();
}

function aiCurve(goal: string) {
  const g = goal.toLowerCase();
  const quiet = /quiet|silent|night|sleep|library|meeting|call/.test(g);
  const cool = /cool|cold|max|game|gaming|render|turbo|aggressive|hot/.test(g);
  const cpu: Pair[] = quiet
    ? [[30, 0], [50, 0], [60, 10], [68, 20], [75, 32], [80, 42], [88, 60], [95, 82]]
    : cool
      ? [[30, 15], [40, 25], [50, 38], [58, 50], [65, 62], [72, 75], [80, 90], [88, 100]]
      : [[30, 0], [46, 8], [56, 20], [64, 32], [71, 44], [78, 56], [86, 72], [95, 92]];
  const gpu: Pair[] = cpu.map(([t, p], i) => [Math.min(100, t - (i > 3 ? 1 : 0)), Math.min(100, p + (i > 4 ? 3 : 0))]);
  const explanation = quiet
    ? 'Fans stay **off until 50°C** and below 20% through light work, so browsing and calls are near-silent. They still ramp hard past 80°C — at least 42% — so a sudden load can’t cook the chip.'
    : cool
      ? 'An aggressive curve: fans **start at 15%** and reach full speed by 88°C. Expect a louder machine, but sustained loads should hold **5–8°C cooler** than Balanced, which keeps boost clocks up.'
      : 'A gentle, balanced curve: off at idle, a smooth climb through the 60s, and **full protection above 80°C**. It should be quieter than the BIOS default in everyday use without running hotter under load.';
  return { curves: { cpu, gpu }, explanation, proposal: null, model: 'gemini-3-flash', latency_ms: 2140 };
}

// ============================================================================ power

let awakeDisplay = false;
function power(): PowerState {
  const base = sim.power();
  return {
    ...base,
    scheduled: S.scheduled ? { ...S.scheduled, in_s: Math.max(0, Math.round((S.scheduled.at_ms - Date.now()) / 1000)) } : null,
    keep_awake: { ...base.keep_awake, display: S.keepAwake && awakeDisplay },
  };
}
function powerOp(op: PowerOp, b: Body) {
  const delay = Number(b.delay_s ?? 0);
  if (delay > 0) {
    if (delay > 7 * 86400) throw new Error('Pick a time within 7 days');
    S.scheduled = { action: op, at_ms: Date.now() + delay * 1000, in_s: delay };
    later(() => publish('power'));
    return { ...power(), ok: true };
  }
  return { ok: true, action: op, scheduled: false };
}

// ============================================================================ apps & windows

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

// ============================================================================ clipboard

const SAMPLE = `hey — quick recap from today's call:\n\n- move the  miner to night-only (11pm -7am)\n-  fan curve feels too loud on balanced,try something quieter\n- order the 2tb ssd before friday ?? prices r going up\n\nalso the wifi keeps dropping when the gpu is under load, might be the 5ghz band. lmk`;
let clip: ClipboardContent = { kind: 'text', text: SAMPLE, truncated: false };

const CLEAN = `Hey — quick recap from today's call:\n\n- Move the miner to night-only (11 pm – 7 am).\n- The fan curve feels too loud on Balanced; try something quieter.\n- Order the 2 TB SSD before Friday — prices are going up.\n\nAlso, the Wi-Fi keeps dropping when the GPU is under load. It might be the 5 GHz band. Let me know.`;
const TRANSLATE = `Hola — resumen rápido de la llamada de hoy:\n\n- Pasar el minero a solo de noche (de 23:00 a 7:00).\n- La curva del ventilador suena demasiado en Equilibrado; prueba algo más silencioso.\n- Pedir el SSD de 2 TB antes del viernes: los precios están subiendo.\n\nAdemás, el Wi-Fi se cae cuando la GPU está bajo carga; podría ser la banda de 5 GHz. Avísame.`;
const SUMMARY = `**Three to-dos from the call:** switch the miner to nights only, make the Balanced fan curve quieter, and buy the 2 TB SSD before Friday.\n\nOne open issue: Wi-Fi drops under GPU load — possibly the 5 GHz band.`;
const clipText = (b: Body) => String((b.data as { text?: string } | null)?.text ?? '');
const generic = (kind: string, t: string) =>
  kind === 'summarize'
    ? `**In short:** ${t.split(/[.\n]/).find((s) => s.trim().length > 12)?.trim() ?? t.slice(0, 80)}.`
    : kind === 'translate'
      ? `(ES) ${t}`
      : t.replace(/\s+/g, ' ').replace(/\s([,.;!?])/g, '$1').replace(/^./, (c) => c.toUpperCase()).trim();

// ============================================================================ shell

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

// ============================================================================ input socket

class InputSocket implements SocketLike {
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.(new Event('open'));
    }, 160);
  }
  send(raw: string) {
    if (this.readyState !== 1) return;
    try {
      const m = JSON.parse(raw) as { type?: string };
      if (m.type === 'ping') queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: '{"type":"pong"}' })));
    } catch {
      /* ignore */
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code: 1000 }));
  }
}

// ============================================================================ exports

export const topics = { perf, power, windows, shell: shellTopic };
export const cadence = { windows: 0, shell: 0 };
export const caps = { glazewm: true };

export const routes: MockRoute[] = [
  // perf
  ['GET', /^\/perf$/, () => perf()],
  ['POST', /^\/perf\/mode$/, (b) => ((S.perfMode = b.mode as PerfMode), later(() => publish('perf')), perf())],
  ['GET', /^\/perf\/curves$/, (_b, _m, q) => {
    const mode = (q.get('mode') as PerfMode) || S.perfMode;
    return { mode, cpu: fanCurve(mode, 'cpu'), gpu: fanCurve(mode, 'gpu'), limits: LIMITS };
  }],
  ['POST', /^\/perf\/curves$/, (b) => setCurves(b)],
  ['POST', /^\/perf\/curves\/reset$/, (b) => resetCurves(b)],
  ['POST', /^\/ai\/fan-curve$/, async (b) => (await sleep(1600), aiCurve(String(b.goal ?? '')))],
  // power
  ['GET', /^\/power$/, () => power()],
  ['POST', /^\/power\/(lock|sleep|hibernate|display_off|restart|shutdown|logout)$/, (b, m) => powerOp(m[1] as PowerOp, b)],
  ['POST', /^\/power\/cancel$/, () => ((S.scheduled = null), later(() => publish('power')), power())],
  ['POST', /^\/power\/keep-awake$/, (b) => {
    S.keepAwake = !!b.enabled;
    S.keepAwakeSince = S.keepAwake ? Date.now() : null;
    S.keepAwakeUntil = S.keepAwake && b.minutes ? Date.now() + Number(b.minutes) * 60e3 : null;
    awakeDisplay = S.keepAwake && !!b.display;
    later(() => publish('power'));
    return power();
  }],
  // apps & windows
  ['GET', /^\/apps$/, async (_b, _m, q) => (q.get('refresh') ? await sleep(500) : undefined, { apps: APPS })],
  ['POST', /^\/apps\/launch$/, (b) => launch(b)],
  ['GET', /^\/windows$/, () => windows()],
  ['POST', /^\/windows\/(\d+)\/(focus|close|minimize|maximize|restore)$/, (_b, m) => winAction(Number(m[1]), m[2])],
  ['GET', /^\/glazewm$/, () => ({ workspaces: windows().workspaces })],
  ['POST', /^\/glazewm\/workspace$/, (b) => ((focusedWs = String(b.name)), later(() => publish('windows')), { ok: true })],
  // input
  ['GET', /^\/screen\/monitors$/, () => ({ monitors: [{ index: 0, name: 'Built-in Display', x: 0, y: 0, width: 2560, height: 1600, primary: true }, { index: 1, name: 'DELL U2723QE', x: 2560, y: 0, width: 3840, height: 2160, primary: false }] })],
  ['POST', /^\/input\/(text|key)$/, () => ({ ok: true })],
  ['POST', /^\/input$/, () => ({ ok: true })],
  // clipboard
  ['GET', /^\/clipboard$/, () => clip],
  ['POST', /^\/clipboard$/, (b) => {
    if (typeof b.text === 'string') clip = { kind: 'text', text: b.text, truncated: false };
    else if (typeof b.image === 'string') clip = { kind: 'image', image: b.image, width: 1170, height: 2532 };
    return { ok: true };
  }],
  // shell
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
    /^\/perf\/gpu-mode$/,
    async (b) => {
      await sleep(900);
      const mode = String(b.mode);
      if (mode === 'ultimate') return json({ error: 'Ultimate (MUX) mode needs a reboot; change it in Armoury Crate / G-Helper', code: 'bad_request' }, 400);
      if (mode === 'eco' && S.gpuMode !== 'eco' && !b.force && S.minerOn)
        return json({ error: 'apps are using the dGPU (bzminer.exe, Discord.exe); close them or pass force=true (they may crash)', code: 'conflict' }, 409);
      S.gpuMode = mode as typeof S.gpuMode;
      later(() => publish('perf'));
      return json(perf());
    },
  ],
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
  'clipboard.cleanup': (b: Body) => (clipText(b) === SAMPLE ? CLEAN : generic('cleanup', clipText(b))),
  'clipboard.translate': (b: Body) => {
    const lang = String((b.data as { language?: string } | null)?.language ?? 'Spanish');
    if (lang === 'English') return clipText(b) === SAMPLE ? CLEAN : generic('cleanup', clipText(b));
    return clipText(b) === SAMPLE && lang === 'Spanish' ? TRANSLATE : `(${lang.slice(0, 2).toUpperCase()}) ${clipText(b)}`;
  },
  'clipboard.summarize': (b: Body) => (clipText(b) === SAMPLE ? SUMMARY : generic('summarize', clipText(b))),
  'shell.command': (b: Body) => nlCommand(String(b.question ?? '')),
};

export const actions: MockAction[] = [
  { id: 'perf.set_fan_curve', title: 'Set fan curve', args: { fan: 'cpu|gpu?', points: '[[temp,pct]]×8?', cpu: '[[temp,pct]]×8?', gpu: '[[temp,pct]]×8?', mode: 'string?' }, dangerous: true, run: (a) => setCurves(a) },
  { id: 'perf.reset_fan_curve', title: 'Reset fan curve', args: { fan: 'cpu|gpu|all?', mode: 'string?' }, dangerous: false, run: (a) => resetCurves(a) },
  { id: 'clipboard.set', title: 'Set clipboard', args: { text: 'string' }, dangerous: false, run: (a) => ((clip = { kind: 'text', text: String(a.text ?? ''), truncated: false }), { ok: true }) },
  { id: 'clipboard.get', title: 'Read clipboard', args: null, dangerous: false, run: () => clip },
  { id: 'shell.run', title: 'Run shell command', args: { shell: 'string?', command: 'string', cwd: 'string?' }, dangerous: true, run: (a) => runShell({ ...a, confirm: true }) },
  { id: 'apps.launch', title: 'Open app', args: { name: 'string' }, dangerous: false, run: (a) => launch(a) },
];

export const sockets: MockSocketFactory[] = [[/\/stream\/input/, () => new InputSocket()]];
