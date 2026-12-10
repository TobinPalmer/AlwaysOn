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
}

const KEY = 'ao.terminal.saved';
const DEFAULTS: Saved[] = [
  { id: 'd1', shell: 'powershell', command: 'nvidia-smi', label: 'GPU status' },
  { id: 'd2', shell: 'powershell', command: 'Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name, Id, CPU', label: 'Top memory' },
  { id: 'd3', shell: 'powershell', command: 'ping -n 4 1.1.1.1', label: 'Ping' },
  { id: 'd4', shell: 'cmd', command: 'ipconfig', label: 'IP config' },
  { id: 'd5', shell: 'powershell', command: 'winget upgrade', label: 'App updates' },
  { id: 'd6', shell: 'powershell', command: 'Get-PSDrive -PSProvider FileSystem', label: 'Disk space' },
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

const DANGER =
  /Clear-RecycleBin|\bwsl\s+--unregister|\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|Remove-Item\b|\bformat(\.com)?\s+[a-z]:|\bdel\s|\berase\s|\brd\s+\/s|\brmdir\s+\/s|shutdown\b|Stop-Computer|Restart-Computer|reg\s+delete|Remove-ItemProperty|diskpart|\bmkfs|\bdd\s+if=|Clear-Disk|Format-Volume|Set-ExecutionPolicy|bcdedit|cipher\s+\/w|Stop-Process\b.*-Force|taskkill\b.*\/f/i;
export const isDangerous = (cmd: string) => DANGER.test(cmd);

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

/** Parse an AI reply of the form "```lang\ncommand\n```\nexplanation". */
export function parseAiCommand(text: string): { shell: ShellKind | null; command: string; note: string } | null {
  const m = text.match(/```([a-z0-9]*)\s*\n([\s\S]*?)```/i);
  if (!m) return null;
  const lang = m[1].toLowerCase();
  const shell: ShellKind | null =
    lang === 'powershell' || lang === 'ps' || lang === 'ps1' ? 'powershell' : lang === 'pwsh' ? 'pwsh' : lang === 'cmd' || lang === 'bat' || lang === 'batch' ? 'cmd' : lang === 'wsl' || lang === 'bash' || lang === 'sh' || lang === 'shell' ? 'wsl' : null;
  const note = (text.slice(0, m.index ?? 0) + text.slice((m.index ?? 0) + m[0].length)).trim();
  return { shell, command: m[2].trim(), note };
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

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}
