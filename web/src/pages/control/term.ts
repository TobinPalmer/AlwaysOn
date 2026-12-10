// Terminal helpers: shell metadata, saved commands (kept on this phone), danger detection, AI parsing.
import type { ShellJob, ShellJobStatus, ShellKind } from '$lib/types/extras';

export const SHELLS: { value: ShellKind; label: string; short: string; name: string; prompt: string }[] = [
  { value: 'powershell', label: 'PowerShell', short: 'PS', name: 'Windows PowerShell', prompt: 'PS>' },
  { value: 'pwsh', label: 'PS 7', short: 'PS7', name: 'PowerShell 7', prompt: 'PS>' },
  { value: 'cmd', label: 'CMD', short: 'CMD', name: 'Command Prompt', prompt: '>' },
  { value: 'wsl', label: 'WSL', short: 'WSL', name: 'WSL (Linux)', prompt: '$' },
];
export const shellMeta = (s: ShellKind) => SHELLS.find((x) => x.value === s) ?? { value: s, label: s === 'bash' ? 'Bash' : s, short: s === 'bash' ? 'SH' : s, name: s === 'bash' ? 'Bash' : s, prompt: '$' };

export interface Saved {
  id: string;
  shell: ShellKind;
  command: string;
  label?: string;
  cwd?: string | null;
}

/** Join meta fragments with a spaced middle dot, skipping empty ones. */
export const joinMeta = (...parts: (string | number | null | undefined | false)[]) => parts.filter((p) => p !== null && p !== undefined && p !== false && p !== '').join(' · ');

// ------------------------------------------------------------------ parameters: `{name}` placeholders in saved commands
// Only `{word}` (letters, digits, - and _) counts, so PowerShell script blocks like `{ $_.WS }` or `@{n="MB"}` don't.
const PARAM_RE = /\{([A-Za-z][\w-]{0,23})\}/g;
export function paramsOf(cmd: string): string[] {
  return [...new Set([...cmd.matchAll(PARAM_RE)].map((m) => m[1]))];
}
export const fillParams = (cmd: string, vals: Record<string, string>) => cmd.replace(PARAM_RE, (all, k: string) => (vals[k]?.trim() ? vals[k].trim() : all));
const PKEY = 'ao.terminal.params';
export function loadParamValues(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(PKEY) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
export function storeParamValues(vals: Record<string, string>) {
  localStorage.setItem(PKEY, JSON.stringify({ ...loadParamValues(), ...vals }));
}

const KEY = 'ao.terminal.saved';
const DEFAULTS: Saved[] = [
  { id: 'd1', shell: 'powershell', command: 'nvidia-smi', label: 'GPU status' },
  { id: 'd2', shell: 'powershell', command: 'Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name, Id, CPU', label: 'Top memory' },
  { id: 'd3', shell: 'powershell', command: 'ping -n 4 {host}', label: 'Ping a host' },
  { id: 'd4', shell: 'cmd', command: 'ipconfig', label: 'IP config' },
  { id: 'd5', shell: 'powershell', command: 'winget upgrade', label: 'App updates' },
  { id: 'd6', shell: 'powershell', command: 'Get-PSDrive -PSProvider FileSystem', label: 'Disk space' },
  { id: 'd7', shell: 'wsl', command: 'du -sh {folder}/* | sort -rh | head -n 10', label: 'Biggest folders' },
];

export function loadSaved(): Saved[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(v)) return v.filter((s) => s && typeof s.command === 'string');
  } catch {
    /* ignore */
  }
  return DEFAULTS;
}
export const storeSaved = (list: Saved[]) => localStorage.setItem(KEY, JSON.stringify(list));

/** Short chip label: explicit label, else the first word(s) of the command. */
export function savedLabel(s: Saved): string {
  if (s.label) return s.label;
  const c = s.command.trim();
  return c.length > 22 ? c.slice(0, 21).trimEnd() + '…' : c;
}

/** What makes a command dangerous: the token to highlight (capture group 1 when present) and why, in one line. */
const DANGER: [RegExp, string][] = [
  [/Clear-RecycleBin/i, 'Permanently empties the Recycle Bin.'],
  [/\bwsl\s+--unregister\b/i, 'Deletes a Linux distro and every file in it.'],
  [/\brm\s+-[a-z]*(?:r[a-z]*f|f[a-z]*r)[a-z]*/i, 'Deletes files and folders recursively, without asking.'],
  [/Remove-ItemProperty\b/i, 'Deletes values from the Windows registry.'],
  [/Remove-Item\b/i, 'Deletes files or folders. They skip the Recycle Bin.'],
  [/\bformat(?:\.com)?\s+[a-z]:/i, 'Erases an entire drive.'],
  [/\b(?:del|erase)\s/i, 'Deletes files. They skip the Recycle Bin.'],
  [/\b(?:rd|rmdir)\s+\/s/i, 'Deletes a folder and everything inside it.'],
  [/\bshutdown\b|Stop-Computer/i, 'Turns off or restarts the PC. Unsaved work is lost.'],
  [/Restart-Computer/i, 'Restarts the PC. Unsaved work is lost.'],
  [/\breg\s+delete/i, 'Deletes keys from the Windows registry.'],
  [/\bdiskpart\b/i, 'Edits disk partitions; mistakes can wipe a drive.'],
  [/\bmkfs\S*/i, 'Formats a drive, erasing what is on it.'],
  [/\bdd\s+if=/i, 'Writes raw data straight onto a disk.'],
  [/Clear-Disk|Format-Volume/i, 'Erases a disk or volume.'],
  [/Set-ExecutionPolicy/i, 'Changes which scripts Windows lets run.'],
  [/\bbcdedit\b/i, 'Changes how Windows boots.'],
  [/\bcipher\s+\/w/i, 'Overwrites all free space on a drive.'],
  [/(Stop-Process)\b.*-Force/i, 'Force-quits processes. Their unsaved work is lost.'],
  [/(taskkill)\b.*\/f/i, 'Force-quits processes. Their unsaved work is lost.'],
];
export interface Danger {
  start: number;
  end: number;
  token: string;
  why: string;
}
/** The first dangerous part of a command, or null when it looks safe. */
export function dangerInfo(cmd: string): Danger | null {
  let best: Danger | null = null;
  for (const [re, why] of DANGER) {
    const m = re.exec(cmd);
    if (!m) continue;
    const tok = (m[1] ?? m[0]).trimEnd();
    const start = m.index + (m[1] ? m[0].indexOf(m[1]) : 0);
    if (!best || start < best.start) best = { start, end: start + tok.length, token: tok, why };
  }
  return best;
}
export const isDangerous = (cmd: string) => !!dangerInfo(cmd);

/** Read-only commands we can name with confidence (for the "Read-only" hint next to Run). */
const SAFE =
  /^\s*(Get-[A-Za-z]+|nvidia-smi|ping|ipconfig|hostname|whoami|systeminfo|tasklist|netstat|nslookup|tracert|dir|ls|cat|type|echo|pwd|uname|df|free|uptime|top -bn1|ps|git (status|log|diff|branch)|winget (list|upgrade|search)$|Test-Connection|Select-String|wsl -l|nproc|lsblk|ip a)\b/i;
export const isReadOnly = (cmd: string) => !isDangerous(cmd) && SAFE.test(cmd) && !/[;&|]\s*(Set-|Remove-|Stop-|New-|rm\b|del\b|sudo\b)|>\s*\S/i.test(cmd);

/** Commands/output about processes → offer "Open Processes". */
export const isProcessRelated = (cmd: string, firstLines = '') =>
  /Get-Process|tasklist|Stop-Process|taskkill|\bps\s+aux|\btop\b|\bhtop\b|\bkill\b/i.test(cmd) || /ProcessName|\bPID\b.*\bCOMMAND\b|Image Name\s+PID/.test(firstLines);

// ------------------------------------------------------------------ per-shell history (this phone)
const HKEY = (s: ShellKind) => `ao.terminal.hist.${s}`;
export function loadHistory(s: ShellKind): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HKEY(s)) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function pushHistory(s: ShellKind, cmd: string) {
  const list = [cmd, ...loadHistory(s).filter((c) => c !== cmd)].slice(0, 60);
  localStorage.setItem(HKEY(s), JSON.stringify(list));
}

// ------------------------------------------------------------------ working directories (per shell)
const DKEY = (s: ShellKind) => `ao.terminal.dirs.${s === 'pwsh' ? 'powershell' : s}`;
export function loadDirs(s: ShellKind): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DKEY(s)) ?? 'null');
    if (Array.isArray(v)) return v.filter((x) => typeof x === 'string');
  } catch {
    /* ignore */
  }
  return s === 'wsl' || s === 'bash' ? ['/home/tobin', '/home/tobin/dev/alwayson'] : ['C:\\Users\\tobin\\dev\\alwayson', 'C:\\Users\\tobin\\Downloads'];
}
export function pushDir(s: ShellKind, dir: string) {
  const list = [dir, ...loadDirs(s).filter((d) => d !== dir)].slice(0, 8);
  localStorage.setItem(DKEY(s), JSON.stringify(list));
}
export const isLinuxShell = (s: ShellKind) => s === 'wsl' || s === 'bash';
/** Last path component for the chip ("alwayson", "~", "C:\"). */
export function dirLabel(p: string | null): string {
  if (!p) return '~';
  if (/^\/home\/[^/]+\/?$/.test(p) || /^[A-Z]:\\Users\\[^\\]+\\?$/i.test(p)) return '~';
  if (/^[A-Z]:\\?$/i.test(p)) return p.slice(0, 2) + '\\';
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}
/** Files API path → shell path: `\\wsl.localhost\Ubuntu\home\tobin` → `/home/tobin` for WSL. */
export function toShellPath(p: string, s: ShellKind): string {
  if (!isLinuxShell(s)) return p;
  const m = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(p);
  if (m) return (m[1] ?? '\\').replace(/\\/g, '/');
  const d = /^([A-Z]):\\?(.*)$/i.exec(p);
  if (d) return `/mnt/${d[1].toLowerCase()}/${d[2].replace(/\\/g, '/')}`.replace(/\/$/, '');
  return p;
}

/** Parse an AI reply: "```lang\ncommand\n```", a sentence, then optional "- `part`: meaning" lines (one per flag). */
export function parseAiCommand(text: string): { shell: ShellKind | null; command: string; note: string; parts: Record<string, string> } | null {
  const m = text.match(/```([a-z0-9]*)\s*\n([\s\S]*?)```/i);
  if (!m) return null;
  const lang = m[1].toLowerCase();
  const shell: ShellKind | null =
    lang === 'powershell' || lang === 'ps' || lang === 'ps1' ? 'powershell' : lang === 'pwsh' ? 'pwsh' : lang === 'cmd' || lang === 'bat' || lang === 'batch' ? 'cmd' : lang === 'wsl' || lang === 'bash' || lang === 'sh' || lang === 'shell' ? 'wsl' : null;
  const rest = text.slice(0, m.index ?? 0) + text.slice((m.index ?? 0) + m[0].length);
  const parts: Record<string, string> = {};
  const keep: string[] = [];
  for (const line of rest.split('\n')) {
    const p = /^\s*[-*•]\s*`([^`]+)`\s*[:—–-]\s*(.+?)\s*$/.exec(line);
    if (p) parts[p[1].trim()] = p[2];
    else if (!/^\s*(flags|parts|what each part does)\s*:?\s*$/i.test(line)) keep.push(line);
  }
  return { shell, command: m[2].trim(), note: keep.join('\n').trim(), parts };
}

export const STATUS: Record<ShellJobStatus, { label: string; tone: 'good' | 'bad' | 'warn' | 'accent' | 'neutral' }> = {
  running: { label: 'Running', tone: 'accent' },
  success: { label: 'Done', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  timeout: { label: 'Timed Out', tone: 'warn' },
  error: { label: 'Error', tone: 'bad' },
};

export function statusText(j: Pick<ShellJob, 'status' | 'code'>): string {
  if (j.status === 'success') return 'Exit 0';
  if (j.status === 'failed' && j.code != null) return `Exit ${j.code}`;
  return STATUS[j.status].label;
}

/** Run time in the control area's copy: "320 ms", "6.2 s", "45 s", "2 min 5 s", "15 min", "1 hr 30 min". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h) return m ? `${h} hr ${m} min` : `${h} hr`;
  return m < 10 && sec ? `${m} min ${sec} s` : `${m} min`;
}

/** How long a run took (or has been running). */
export const runTime = (j: Pick<ShellJob, 'started_ms' | 'ended_ms'>, now = Date.now()) => duration(Math.max(0, (j.ended_ms ?? now) - j.started_ms));

/** Shell families: PowerShell 5 and 7 share commands, WSL and Bash do too. */
export const shellFamily = (s: ShellKind) => (s === 'pwsh' ? 'powershell' : s === 'bash' ? 'wsl' : s);
