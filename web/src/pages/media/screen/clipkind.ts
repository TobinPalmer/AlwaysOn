// What a PC clipboard entry is (Screen page: the "PC Clipboard" row subtitle; mock source apps): the
// one-tap action, and whether it's a secret (one-time code / password / key) that is masked until
// tapped and dropped from the list two minutes after it was copied — like iOS "From Messages" codes.

import type { IconName } from '$lib/ui/icons';

export type ClipKind = 'otp' | 'password' | 'key' | 'url' | 'email' | 'code' | 'text';

export interface ClipInfo {
  kind: ClipKind;
  icon: IconName;
  /** short type label for screen readers / the subtitle ("Link", "Code", …) */
  label: string;
  secret: boolean;
  /** the code itself (otp) — what "Copy Code" puts on the phone */
  otp?: string;
  /** parsed link (url) */
  url?: string;
  /** the secret part of a password clip (copied instead of the whole sentence) */
  value?: string;
}

/** secrets disappear from the list this long after they were copied */
export const SECRET_TTL = 120_000;

const URL_RE = /^(?:https?:\/\/|www\.)[^\s<>"']+$/i;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i;
const OTP_ONLY = /^\s*(\d{3,4})[\s-]?(\d{3,4})\s*$|^\s*(\d{4,8})\s*$/;
const OTP_HINT = /\b(code|verification|verify|passcode|one[- ]time|otp|2fa|pin|sign[- ]in|login|security code)\b/i;
const PASSWORD = /\b(password|passwd|pwd|passphrase|clave|contraseña|kennwort|mot de passe|wi-?fi key|network key)\b\s*(?:is|:|=|—|-)?\s*(\S{4,})/i;
const STRONG = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\w\s])\S{12,64}$/;
const API_KEY = /^(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abpr]|AKIA|AIza|glpat)[-_A-Za-z0-9]{16,}$/;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const CODE_HINTS = [/[{};]\s*$/m, /\b(fn|let|const|function|def|class|import|return|pub|impl|async|await)\b/, /=>|->|::|\$\w+\s*=/, /^\s{2,}\S/m, /\b(Get|Set|New|Remove)-[A-Z]\w+/, /\|\s*(grep|awk|sed|Where-Object|Format-Table)\b/];

/** the single 4–8 digit code in a clip, if it is one */
export function findOtp(t: string): string | null {
  const m = t.match(OTP_ONLY);
  if (m) return m[3] ?? m[1] + m[2];
  if (t.length > 240 || !OTP_HINT.test(t)) return null;
  const all = t.match(/(?<![\d.,:/€$£-])\d{4,8}(?![\d,:/%-]|\.\d)/g);
  return all && all.length === 1 ? all[0] : null;
}

export function classify(raw: string): ClipInfo {
  const t = raw.trim();
  const otp = t.length <= 240 ? findOtp(t) : null;
  if (otp) return { kind: 'otp', icon: 'shield', label: 'Verification code', secret: true, otp };
  if (PRIVATE_KEY.test(t) || API_KEY.test(t)) return { kind: 'key', icon: 'key', label: 'Key', secret: true, value: t };
  if (t.length <= 400) {
    const pw = t.match(PASSWORD);
    if (pw) return { kind: 'password', icon: 'lock', label: 'Password', secret: true, value: pw[2].replace(/[.,;)]+$/, '') };
    if (STRONG.test(t)) return { kind: 'password', icon: 'lock', label: 'Password', secret: true, value: t };
  }
  if (URL_RE.test(t)) {
    try {
      const u = new URL(/^www\./i.test(t) ? `https://${t}` : t);
      return { kind: 'url', icon: 'link', label: 'Link', secret: false, url: u.href };
    } catch {
      /* not a URL after all */
    }
  }
  if (EMAIL_RE.test(t)) return { kind: 'email', icon: 'send', label: 'E-mail address', secret: false };
  if (/^[[{]/.test(t) && /[\]}]$/.test(t) && t.length > 2) {
    try {
      if (typeof JSON.parse(t) === 'object') return { kind: 'code', icon: 'terminal', label: 'JSON', secret: false };
    } catch {
      /* not JSON */
    }
  }
  const hits = CODE_HINTS.reduce((n, re) => n + (re.test(t) ? 1 : 0), 0);
  const punct = (t.match(/[{};=()[\]<>|$]/g) ?? []).length / Math.max(1, t.length);
  if (hits >= 3 || (hits >= 2 && punct > 0.03)) return { kind: 'code', icon: 'terminal', label: 'Code', secret: false };
  return { kind: 'text', icon: 'text', label: 'Text', secret: false };
}

/** "https://www.theverge.com/2026/12/…" → "theverge.com" */
export function host(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
}

/** "482913" → "482 913" */
export const spaced = (otp: string) => (otp.length === 6 ? `${otp.slice(0, 3)} ${otp.slice(3)}` : otp);

/** "chrome.exe" / "Google Chrome" → "Chrome" (the agent reports the owner's exe name) */
const APPS: Record<string, string> = {
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  code: 'VS Code',
  windowsterminal: 'Terminal',
  powershell: 'PowerShell',
  outlook: 'Outlook',
  olk: 'Outlook',
  explorer: 'File Explorer',
  notepad: 'Notepad',
  slack: 'Slack',
  discord: 'Discord',
  '1password': '1Password',
  bitwarden: 'Bitwarden',
  stickynotes: 'Sticky Notes',
  onenote: 'OneNote',
  winword: 'Word',
  excel: 'Excel',
  spotify: 'Spotify',
  snippingtool: 'Snipping Tool',
  screenclippinghost: 'Snipping Tool',
};
export function appName(src: string | null | undefined): string | null {
  if (!src) return null;
  const base = src.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
  return APPS[base.toLowerCase().replace(/[\s.]/g, '')] ?? base.replace(/^Google |^Microsoft /, '');
}
