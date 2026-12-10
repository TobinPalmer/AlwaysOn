// Content-aware clipboard: classify a clip (URL, one-time code, JSON, code, address, e-mail, prose)
// and pick the 2–3 actions that make sense for it, plus the local (no-AI) transforms.

import type { IconName } from '$lib/ui/icons';

export type ClipKind = 'otp' | 'url' | 'json' | 'code' | 'address' | 'email' | 'text';

/** a shared icon name, or one of the clipboard's own glyphs (drawn by Glyph.svelte) */
export type GlyphName = IconName | 'mail' | 'braces';

export interface Detected {
  kind: ClipKind;
  /** short label for the badge in the PC card ("Link", "Code · TypeScript", …) */
  label: string;
  icon: GlyphName;
  /** one-time code digits (otp) */
  otp?: string;
  /** parsed link (url) */
  url?: URL;
  /** guessed language (code) */
  lang?: string;
  /** parsed value (json) */
  json?: unknown;
}

const URL_RE = /^(?:https?:\/\/|www\.)[^\s<>"']+$/i;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i;
const OTP_ONLY = /^\s*(\d{3})[\s-]?(\d{3})\s*$/;
const OTP_HINT = /\b(code|verification|verify|passcode|one[- ]time|otp|2fa|pin|sign[- ]in|login)\b/i;
const STREET =
  /\b\d{1,6}[a-z]?\s+(?:[A-Za-zÀ-ÿ0-9.'-]+\s){0,4}(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|pkwy|parkway|hwy|highway|ter|terrace|cir|circle|sq|square|calle|rue|straße|strasse|weg)\b\.?/i;
const POSTAL = /\b(?:[A-Z]{2}\s+\d{5}(?:-\d{4})?|\d{5}\s+[A-ZÀ-ÿ][a-zà-ÿ]+|[A-Z]\d[A-Z]\s?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/;

// PowerShell: approved Verb-Noun cmdlets, pipes into the object cmdlets, and the `$_` pipeline variable
const PS_VERBS =
  'Get|Set|New|Remove|Add|Clear|Start|Stop|Restart|Invoke|Test|Enable|Disable|Import|Export|Select|Where|ForEach|Sort|Format|Out|Write|Read|Measure|Copy|Move|Rename|Resolve|Update|Install|Uninstall|Find|Wait|Show|Join|Split|ConvertTo|ConvertFrom|Convert|Register|Unregister|Push|Pop|Group|Compare|Expand|Mount|Dismount|Suspend|Resume|Connect|Disconnect|Reset|Repair|Unblock|Tee|Receive|Send';
const PS_CMDLET = new RegExp(`\\b(?:${PS_VERBS})-[A-Z][A-Za-z]+\\b`);
const PS_PIPE = /\|\s*(?:Where-Object|Select-Object|Format-Table|Format-List|Sort-Object|ForEach-Object|Group-Object|Measure-Object|Out-File|Out-GridView|Export-Csv)\b/i;
/** a line that starts with a cmdlet followed by a -Parameter, a pipe or nothing ("Get-Process") */
const PS_LINE = new RegExp(`^\\s*(?:${PS_VERBS})-[A-Z][A-Za-z]+(?:\\s+-[A-Za-z]|\\s*\\||\\s*$)`, 'm');

/** one unambiguous PowerShell signal is enough (prose never pipes into Where-Object or uses `$_`) */
const isPowerShell = (t: string) => PS_PIPE.test(t) || /\$_\b|\$PSItem\b/.test(t) || PS_LINE.test(t);

const CODE_LANGS: [string, RegExp[]][] = [
  ['Rust', [/\bfn\s+\w+\s*\(/, /\blet\s+mut\b/, /\bimpl\b/, /::\w+/, /->\s*[A-Z&]/, /\bpub\s+(fn|struct|enum)\b/]],
  ['TypeScript', [/\binterface\s+\w+/, /:\s*(string|number|boolean)\b/, /\bexport\s+(const|function|type)\b/, /\bas\s+const\b/]],
  ['JavaScript', [/\bconst\s+\w+\s*=/, /=>\s*[{(]?/, /\bfunction\s*\w*\s*\(/, /\bimport\s+.+\s+from\s+['"]/, /\bconsole\.\w+\(/, /\bawait\s+\w+/]],
  ['Python', [/^\s*def\s+\w+\s*\(.*\)\s*:/m, /^\s*(from\s+\w+\s+)?import\s+\w+/m, /\bself\.\w+/, /^\s*elif\b/m, /\bprint\(/, /:\s*$/m]],
  ['Shell', [/^\s*\$\s+\w+/m, /\bsudo\s+\w+/, /\|\s*(grep|awk|sed|xargs)\b/, /\s&&\s/, /^\s*(cd|ls|export|echo)\s/m]],
  ['PowerShell', [/\$\w+\s*=/, PS_CMDLET, PS_PIPE, /\$_\b|\$PSItem\b/, /\s-(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|in)\s/i, /-ErrorAction\b/]],
  ['SQL', [/\bSELECT\b[\s\S]+\bFROM\b/i, /\bINSERT\s+INTO\b/i, /\bWHERE\b/i, /\bJOIN\b/i]],
  // selector words must be separated by whitespace or a combinator/punctuation, so the engine can't
  // split one long word run 2^n ways (the old `([\w-]+)*` form froze the page on ordinary prose)
  ['CSS', [/^[.#]?[\w-]+(?:(?:\s+|\s*[.#:>+~,]\s*)[\w-]+)*\s*\{/m, /^\s*[\w-]+\s*:[^;\n]+;\s*$/m]],
  ['HTML', [/<\/?(div|span|a|p|section|head|body|script|ul|li)\b[^>]*>/i]],
];

export function guessCode(t: string): string | null {
  if (isPowerShell(t)) return 'PowerShell';
  const lines = t.split(/\r?\n/);
  let best: [string, number] = ['', 0];
  for (const [lang, res] of CODE_LANGS) {
    const s = res.reduce((n, re) => n + (re.test(t) ? 1 : 0), 0);
    if (s > best[1]) best = [lang, s];
  }
  const punct = (t.match(/[{};=()[\]<>]/g) ?? []).length / Math.max(1, t.length);
  const indented = lines.filter((l) => /^(\s{2,}|\t)\S/.test(l)).length;
  const score = best[1] * 2 + (punct > 0.04 ? 2 : 0) + (indented >= 2 ? 1 : 0) + (lines.length >= 3 ? 1 : 0);
  if (best[1] >= 2 && score >= 5) return best[0];
  if (best[1] >= 1 && punct > 0.06 && lines.length >= 2) return best[0];
  return null;
}

/** The 6-digit one-time code in a clip, if it is one (bare "482 913", or a short SMS-style message). */
export function findOtp(t: string): string | null {
  const m = t.match(OTP_ONLY);
  if (m) return m[1] + m[2];
  if (t.length > 220 || !OTP_HINT.test(t)) return null;
  // exactly six digits, not part of a longer number, date, time or decimal ("12.482913", "482913/7"),
  // but a sentence's own punctuation around the code is fine ("…code is 482913. It expires…")
  const all = t.match(/(?<!\d|\d[.,:/-])\d{6}(?!\d|[.,:/-]\d)/g);
  return all && all.length === 1 ? all[0] : null;
}

export function detect(text: string): Detected {
  const t = text.trim();
  const otp = findOtp(t);
  if (otp) return { kind: 'otp', label: 'One-time code', icon: 'key', otp };
  if (URL_RE.test(t)) {
    try {
      const url = new URL(/^www\./i.test(t) ? `https://${t}` : t);
      return { kind: 'url', label: 'Link', icon: 'link', url };
    } catch {
      /* fall through */
    }
  }
  if (EMAIL_RE.test(t)) return { kind: 'email', label: 'E-mail address', icon: 'mail' };
  if (/^[[{]/.test(t) && /[\]}]$/.test(t) && t.length > 2) {
    try {
      const json = JSON.parse(t);
      if (json && typeof json === 'object') return { kind: 'json', label: 'JSON', icon: 'braces', json };
    } catch {
      /* not JSON */
    }
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length <= 4 && t.length <= 180 && STREET.test(t) && (lines.length > 1 || POSTAL.test(t) || /,/.test(t))) {
    return { kind: 'address', label: 'Address', icon: 'location' };
  }
  const lang = guessCode(t);
  if (lang) return { kind: 'code', label: `Code · ${lang}`, icon: 'terminal', lang };
  return { kind: 'text', label: 'Text', icon: 'text' };
}

// ------------------------------------------------------------------ actions

export type ActId =
  | 'copy-code'
  | 'open-phone'
  | 'open-pc'
  | 'clean-link'
  | 'explain-code'
  | 'format-code'
  | 'find-bugs'
  | 'maps'
  | 'directions'
  | 'pretty-json'
  | 'minify-json'
  | 'explain-json'
  | 'compose'
  | 'cleanup'
  | 'translate'
  | 'summarize'
  | 'ocr'
  | 'describe';

/** how an action runs: streamed AI text, instant local transform, vision (image) or a side effect */
export type ActMode = 'ai' | 'local' | 'vision' | 'effect';

export interface SmartAction {
  id: ActId;
  label: string;
  sub: string;
  icon: GlyphName;
  mode: ActMode;
  /** result is code-like (render monospaced) */
  mono?: boolean;
}

const A = (id: ActId, label: string, sub: string, icon: GlyphName, mode: ActMode, mono = false): SmartAction => ({ id, label, sub, icon, mode, mono });

export const GENERIC = (lang: string): SmartAction[] => [
  A('cleanup', 'Clean Up', 'Fixes spelling, spacing & punctuation — keeps your words', 'wand', 'ai'),
  A('translate', `Translate to ${lang}`, 'Line breaks kept', 'translate', 'ai'),
  A('summarize', 'Summarize', 'Boils it down to a few key points', 'filter', 'ai'),
];

/**
 * The suggested actions for a clip: `primary` (2–3, shown as tiles, most useful first) and `more`
 * (generic AI helpers shown as a compact row after them, only where they make sense).
 */
export function actionsFor(d: Detected, lang: string, opts: { ai: boolean; openPc: boolean }): { primary: SmartAction[]; more: SmartAction[] } {
  const gen = opts.ai ? GENERIC(lang) : [];
  const ai = <T>(x: T) => (opts.ai ? [x] : []);
  const pick = (...xs: (SmartAction | SmartAction[])[]) => xs.flat();
  switch (d.kind) {
    case 'otp':
      return { primary: [A('copy-code', 'Copy Code', 'To this iPhone', 'copy', 'effect')], more: [] };
    case 'url':
      return {
        primary: pick(
          A('open-phone', 'Open on Phone', d.url?.hostname.replace(/^www\./, '') ?? 'In Safari', 'globe', 'effect'),
          opts.openPc ? [A('open-pc', 'Open on PC', 'Default browser', 'laptop', 'effect')] : [],
          hasTracking(d.url) ? [A('clean-link', 'Clean Link', 'Strip tracking tags', 'wand', 'local', true)] : [],
        ),
        more: [],
      };
    case 'code':
      return {
        primary: pick(ai(A('explain-code', 'Explain', `What this ${d.lang ?? ''} does`.replace('  ', ' '), 'info', 'ai')), ai(A('format-code', 'Format', 'Tidy indentation & style', 'wand', 'ai', true)), ai(A('find-bugs', 'Find Bugs', 'Spot likely mistakes', 'search', 'ai'))),
        more: [],
      };
    case 'json':
      return {
        primary: pick(A('pretty-json', 'Format', 'Pretty-print, then send it back to the PC or copy it', 'braces', 'local', true), A('minify-json', 'Minify', 'One compact line', 'minimize', 'local', true), ai(A('explain-json', 'Explain', 'What’s in this data', 'info', 'ai'))),
        more: [],
      };
    case 'address':
      return {
        primary: [A('maps', 'Open in Maps', 'Show this place', 'location', 'effect'), A('directions', 'Directions', 'From where you are', 'arrow-up-circle', 'effect')],
        more: gen.filter((g) => g.id === 'translate' || g.id === 'cleanup'),
      };
    case 'email':
      return { primary: [A('compose', 'New E-mail', 'In Mail on this phone', 'mail', 'effect')], more: [] };
    default:
      return { primary: gen, more: [] };
  }
}

export const IMAGE_ACTIONS: SmartAction[] = [
  A('ocr', 'Extract Text', 'Read the words in it', 'text', 'vision'),
  A('describe', 'Describe', 'What’s in the picture', 'eye', 'vision'),
];

// ------------------------------------------------------------------ prompts

export const PROMPTS: Partial<Record<ActId, (lang: string, d?: Detected) => string>> = {
  cleanup: () => 'Clean up this text: fix spelling, grammar, spacing and punctuation, keep the meaning, tone and structure. Reply with only the cleaned text.',
  translate: (lang) => `Translate this text into ${lang}. Keep formatting and line breaks. Reply with only the translation.`,
  summarize: () => 'Summarize this text in a few short bullet points. Reply with only the summary.',
  'explain-code': (_l, d) => `Explain what this ${d?.lang ?? ''} code does in plain English: a one-line summary, then the key steps as short bullets. Mention anything surprising.`,
  'format-code': (_l, d) => `Reformat this ${d?.lang ?? ''} code with idiomatic indentation and style. Do not change behaviour. Reply with only the code, no fences.`,
  'find-bugs': (_l, d) => `Review this ${d?.lang ?? ''} code for likely bugs or risky patterns. List each as a short bullet with the fix. If it looks fine, say so.`,
  'explain-json': () => 'Explain what this JSON describes in plain English: what kind of object it is and the most important fields and values, as short bullets.',
  ocr: () => 'Extract all readable text from this image exactly as written, preserving line breaks. Reply with only the text. If there is no text, reply "No text found."',
  describe: () => 'Describe this image in two or three sentences for someone who cannot see it. Mention any important text, numbers or people.',
};

// ------------------------------------------------------------------ local transforms

const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_eid|mc_cid|igshid|igsh|si|_hsenc|_hsmi|mkt_tok|yclid|ref_src|ref_url|spm|trk|s_cid|vero_id|oly_\w+)$/i;

export function hasTracking(u?: URL): boolean {
  if (!u) return false;
  for (const k of u.searchParams.keys()) if (TRACKING.test(k)) return true;
  return false;
}

export function cleanLink(u: URL): string {
  const c = new URL(u.href);
  for (const k of [...c.searchParams.keys()]) if (TRACKING.test(k)) c.searchParams.delete(k);
  return c.href.replace(/\?$/, '');
}

export function prettyJson(v: unknown): string {
  return JSON.stringify(v, null, 2);
}
export function minifyJson(v: unknown): string {
  return JSON.stringify(v);
}

export interface JsonStats {
  type: 'object' | 'array';
  /** keys of the top-level object, or items of the top-level array */
  top: number;
  /** keys of every object at any depth (objects inside arrays included) */
  keys: number;
}

/** Shape of a parsed JSON value: top-level size and the total number of object keys at any depth. */
export function jsonStats(v: unknown): JsonStats {
  let keys = 0;
  const seen = (x: unknown, depth: number) => {
    if (!x || typeof x !== 'object' || depth > 64) return;
    if (Array.isArray(x)) for (const i of x) seen(i, depth + 1);
    else
      for (const k of Object.keys(x)) {
        keys++;
        seen((x as Record<string, unknown>)[k], depth + 1);
      }
  };
  seen(v, 0);
  const arr = Array.isArray(v);
  return { type: arr ? 'array' : 'object', top: arr ? (v as unknown[]).length : v && typeof v === 'object' ? Object.keys(v).length : 0, keys };
}

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

/**
 * "8 top-level keys · 10 in total" / "Array · 3 items" (`short`: "8 keys" / "3 items").
 * Keys are counted at the top level; nested keys are added as "in total" when there are any.
 */
export function jsonSummary(v: unknown, short = false): string {
  const s = jsonStats(v);
  if (s.type === 'array') return short ? plural(s.top, 'item') : `Array · ${plural(s.top, 'item')}`;
  if (short) return plural(s.top, 'key');
  return s.keys > s.top ? `${plural(s.top, 'top-level key')} · ${s.keys.toLocaleString()} in total` : plural(s.top, 'top-level key');
}

// ------------------------------------------------------------------ sensitive clips

const PASSWORD_HINT = /\b(password|passwd|pwd|passphrase|passcode|clave|contraseña|kennwort|mot de passe|wi-?fi key)\b\s*(?:is|:|=|—|-)?\s*\S{4,}/i;
const SECRET_TOKEN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\w\s])\S{12,64}$/;
const API_KEY = /^(sk|pk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{16,}$/;

/** One-time codes and passwords: hidden in Recent by default and dropped after `SENSITIVE_TTL`. */
export function sensitive(text: string): 'otp' | 'password' | null {
  const t = text.trim();
  if (!t || t.length > 400) return null;
  if (findOtp(t)) return 'otp';
  if (PASSWORD_HINT.test(t) || SECRET_TOKEN.test(t) || API_KEY.test(t)) return 'password';
  return null;
}
export const SENSITIVE_TTL = 120_000;

/** "482913" → "482 913" */
export const spaced = (otp: string) => otp.replace(/^(\d{3})(\d{3})$/, '$1 $2');

/** Apple Maps links (open Google Maps on non-Apple browsers via the same universal URL). */
export const mapsUrl = (q: string, directions = false) => `https://maps.apple.com/?${directions ? 'daddr' : 'q'}=${encodeURIComponent(q.replace(/\s*\n\s*/g, ', '))}`;
