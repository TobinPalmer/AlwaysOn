// "What each part does": split a command into parts (respecting quotes), and give each part we can
// name a one-line meaning — from the assistant's own list first, then a small built-in dictionary.
// The dangerous part (term.ts dangerInfo) is flagged so the UI can colour it.
import type { ShellKind } from '$lib/types/extras';
import { dangerInfo, isLinuxShell } from '../term';

export interface Part {
  text: string;
  start: number;
  end: number;
  meaning: string | null;
  danger: boolean;
}

/** Split on whitespace outside quotes / braces; `|` and `;` become parts of their own. */
export function tokenize(cmd: string): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  let i = 0;
  while (i < cmd.length) {
    if (/\s/.test(cmd[i])) {
      i++;
      continue;
    }
    if (cmd[i] === '|' || cmd[i] === ';') {
      const two = cmd.slice(i, i + 2);
      const t = two === '||' || two === '&&' ? two : cmd[i];
      out.push({ text: t, start: i, end: i + t.length });
      i += t.length;
      continue;
    }
    const start = i;
    let quote: string | null = null;
    let depth = 0;
    while (i < cmd.length) {
      const ch = cmd[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{' || ch === '(') depth++;
      else if ((ch === '}' || ch === ')') && depth > 0) depth--;
      else if (depth === 0 && (/\s/.test(ch) || ch === '|' || ch === ';')) break;
      i++;
    }
    out.push({ text: cmd.slice(start, i), start, end: i });
  }
  return out;
}

const PS: Record<string, string> = {
  '|': 'Sends the output into the next command',
  ';': 'Then runs the next command',
  '&&': 'Runs the next command only if this one worked',
  'get-process': 'Lists running programs',
  'stop-process': 'Quits a running program',
  'sort-object': 'Sorts the results',
  ws: 'Working set: the memory each one uses',
  length: 'File size in bytes',
  lastwritetime: 'When it last changed',
  '-descending': 'Largest first',
  'select-object': 'Keeps only some rows and columns',
  '-first': 'Takes only the first few',
  'where-object': 'Keeps only the rows that match',
  'select-string': 'Keeps lines that contain this text',
  'get-psdrive': 'Lists drives and their space',
  '-psprovider': 'Only this kind of drive',
  filesystem: 'Real disks, not the registry',
  'get-childitem': 'Lists what is in a folder',
  '-path': 'Which folder',
  '-recurse': 'Includes every subfolder',
  '-force': 'Skips the safety prompt',
  '-file': 'Files only, no folders',
  'clear-recyclebin': 'Empties the Recycle Bin',
  '-driveletter': 'Which drive',
  'remove-item': 'Deletes files or folders',
  'new-item': 'Creates a file or folder',
  '-itemtype': 'What to create',
  directory: 'A folder',
  '-name': 'Its name',
  '-id': 'Which process, by its number',
  'read-host': 'Asks you to type something',
  'get-date': 'Prints the date and time',
  'test-connection': 'Pings another computer',
  'restart-computer': 'Restarts the PC',
  'stop-computer': 'Turns off the PC',
  '$home': 'Your user folder',
  'nvidia-smi': 'NVIDIA’s GPU status tool',
  '--query-gpu': 'Which GPU readings to print',
  '--format': 'How to print them',
  ping: 'Checks a computer answers, and how fast',
  winget: 'Windows’ app installer',
  upgrade: 'Updates apps (lists them when alone)',
  list: 'Shows installed apps',
  '--all': 'Every app that has an update',
  '--silent': 'No installer windows',
  ipconfig: 'Shows network addresses',
  '/all': 'Every adapter, in detail',
  shutdown: 'Turns off or restarts the PC',
  '/s': 'Shut down',
  '/r': 'Restart',
  '/t': 'Wait this many seconds first',
  '/f': 'Force: closes apps without asking',
  taskkill: 'Quits a program',
  '/im': 'By program name',
  tasklist: 'Lists running programs',
  dir: 'Lists what is in a folder',
};
const SH: Record<string, string> = {
  '|': 'Sends the output into the next command',
  ';': 'Then runs the next command',
  '&&': 'Runs the next command only if this one worked',
  sudo: 'Runs as administrator; asks your password',
  apt: 'Ubuntu’s package manager',
  update: 'Refreshes the list of available updates',
  upgrade: 'Installs the available updates',
  install: 'Installs a package',
  '-y': 'Answers “yes” for you',
  ls: 'Lists files',
  '-l': 'One per line, with details',
  '-a': 'Includes hidden files',
  '-h': 'Sizes like 4.2G instead of bytes',
  '-sh': 'Total size of each, human-readable',
  du: 'Measures folder sizes',
  sort: 'Sorts the lines',
  '-rh': 'Largest first, understanding 4G vs 900M',
  head: 'Keeps only the first lines',
  '-n': 'How many',
  grep: 'Finds lines that match',
  cat: 'Prints a file',
  rm: 'Deletes files',
  '-rf': 'Recursively, without asking',
  git: 'Version control',
  status: 'What changed',
  curl: 'Downloads from the internet',
  '-fssl': 'Quietly, following redirects, failing on errors',
  gpg: 'Encryption and signing keys',
  '--dearmor': 'Converts the key to binary',
  '-o': 'Save to this file',
  df: 'Free space on each drive',
  free: 'Memory in use',
  top: 'Live list of busy processes',
  pytest: 'Runs the Python tests',
  '-q': 'Quiet: only the summary',
};

/** Meaning for one part, or null. `-n` style flags are looked up as-is; `--a=b` by `--a`. */
function lookup(t: string, shell: ShellKind): string | null {
  const dict = isLinuxShell(shell) ? SH : PS;
  const k = t.toLowerCase();
  if (dict[k]) return dict[k];
  const eq = k.indexOf('=');
  if (eq > 0 && dict[k.slice(0, eq)]) return dict[k.slice(0, eq)];
  if (/^-a\d+$/.test(k)) return `Also shows ${k.slice(2)} lines after each match`;
  if (k === '-n' && !isLinuxShell(shell)) return 'How many times';
  if (/^\{[A-Za-z][\w-]*\}$/.test(t)) return 'You fill this in before it runs';
  return null;
}

/** Parts with meanings (and the dangerous one), in command order. */
export function explain(cmd: string, shell: ShellKind, ai: Record<string, string> = {}): Part[] {
  const d = dangerInfo(cmd);
  const aiL = Object.fromEntries(Object.entries(ai).map(([k, v]) => [k.toLowerCase(), v]));
  const toks = tokenize(cmd);
  const out: Part[] = [];
  toks.forEach((t) => {
    const danger = !!d && t.start < d.end && t.end > d.start;
    const meaning = aiL[t.text.toLowerCase()] ?? lookup(t.text, shell) ?? (danger ? d!.why : null);
    if (meaning || danger) out.push({ ...t, meaning, danger });
  });
  return out;
}
