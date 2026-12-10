// ANSI SGR → styled tokens for the Terminal output (16 / 256 / truecolor, bold, dim, italic,
// underline, strike, inverse). Colours map to theme tokens (see `--ansi-*` in Output.svelte), so
// red is `--bad`, green `--good`, cyan `--cool`… and stay legible in both light and dark themes.
// Non-SGR escapes (cursor moves, OSC titles/links, charset switches) are dropped; a carriage return
// keeps only the text after it (progress bars that redraw a line).

export interface SgrState {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  inverse: boolean;
}
export interface Tok {
  text: string;
  /** inline style (colours) — '' when default */
  style: string;
  /** space-separated classes: b d i u s */
  cls: string;
  /** global search-hit index when the token is a match */
  hit?: number;
}

export const freshState = (): SgrState => ({ fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, strike: false, inverse: false });

// eslint-disable-next-line no-control-regex
const ESC = /\x1b\[([0-9;:?]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[()*+][0-9A-Za-z]|\x1b[=>78DEHMNOc]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

const basic = (n: number) => `var(--ansi-${n})`;
function cube(n: number): string {
  if (n < 16) return basic(n);
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return rgb(v, v, v);
  }
  const i = n - 16;
  const c = (x: number) => (x === 0 ? 0 : 55 + x * 40);
  return rgb(c(Math.floor(i / 36)), c(Math.floor(i / 6) % 6), c(i % 6));
}
// arbitrary colours are pulled 18% toward the label colour so pale/dark picks stay readable in both themes
const rgb = (r: number, g: number, b: number) => `color-mix(in oklch, rgb(${r} ${g} ${b}) 82%, var(--label))`;

function extended(p: number[], i: number): [string | null, number] {
  if (p[i + 1] === 5 && p[i + 2] != null) return [cube(p[i + 2] & 255), i + 2];
  if (p[i + 1] === 2 && p[i + 4] != null) return [rgb(p[i + 2] & 255, p[i + 3] & 255, p[i + 4] & 255), i + 4];
  return [null, i];
}

function applySgr(s: SgrState, raw: string) {
  const p = raw === '' ? [0] : raw.split(/[;:]/).map((x) => (x === '' ? 0 : Number(x)));
  for (let i = 0; i < p.length; i++) {
    const n = p[i];
    if (n === 0) Object.assign(s, freshState());
    else if (n === 1) s.bold = true;
    else if (n === 2) s.dim = true;
    else if (n === 3) s.italic = true;
    else if (n === 4) s.underline = true;
    else if (n === 7) s.inverse = true;
    else if (n === 9) s.strike = true;
    else if (n === 21 || n === 22) s.bold = s.dim = false;
    else if (n === 23) s.italic = false;
    else if (n === 24) s.underline = false;
    else if (n === 27) s.inverse = false;
    else if (n === 29) s.strike = false;
    else if (n >= 30 && n <= 37) s.fg = basic(n - 30);
    else if (n === 38) [s.fg, i] = extended(p, i);
    else if (n === 39) s.fg = null;
    else if (n >= 40 && n <= 47) s.bg = basic(n - 40);
    else if (n === 48) [s.bg, i] = extended(p, i);
    else if (n === 49) s.bg = null;
    else if (n >= 90 && n <= 97) s.fg = basic(n - 90 + 8);
    else if (n >= 100 && n <= 107) s.bg = basic(n - 100 + 8);
  }
}

function styleOf(s: SgrState): { style: string; cls: string } {
  let fg = s.fg;
  let bg = s.bg;
  if (s.inverse) [fg, bg] = [bg ?? 'var(--term-bg)', fg ?? 'var(--label)'];
  let style = '';
  if (fg) style += `color:${fg};`;
  if (bg) style += `background:color-mix(in oklch, ${bg} ${s.inverse ? 88 : 30}%, transparent);`;
  const cls = `${s.bold ? 'b ' : ''}${s.dim ? 'd ' : ''}${s.italic ? 'i ' : ''}${s.underline ? 'u ' : ''}${s.strike ? 's' : ''}`.trim();
  return { style, cls };
}

/** Parse one line. `state` carries SGR across lines (mutated). */
export function parseLine(line: string, state: SgrState = freshState()): Tok[] {
  const cr = line.lastIndexOf('\r');
  if (cr >= 0 && cr < line.length - 1) line = line.slice(cr + 1);
  const out: Tok[] = [];
  let last = 0;
  let cur = styleOf(state);
  const push = (text: string) => {
    if (!text) return;
    const prev = out[out.length - 1];
    if (prev && prev.style === cur.style && prev.cls === cur.cls) prev.text += text;
    else out.push({ text, style: cur.style, cls: cur.cls });
  };
  ESC.lastIndex = 0;
  for (let m = ESC.exec(line); m; m = ESC.exec(line)) {
    push(line.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] === 'm' && !m[1].startsWith('?')) {
      applySgr(state, m[1]);
      cur = styleOf(state);
    }
  }
  push(line.slice(last));
  return out;
}

/** Plain text of a line (escapes removed). */
export function stripAnsi(line: string): string {
  const cr = line.lastIndexOf('\r');
  if (cr >= 0 && cr < line.length - 1) line = line.slice(cr + 1);
  return line.replace(ESC, '');
}

export const hasAnsi = (line: string) => line.includes('\x1b[');

/**
 * Split tokens at search matches. `start` is the global index of the first match in this line;
 * returns the tokens (matches carry `hit`) and how many matches the line had.
 */
export function highlight(toks: Tok[], q: string, start: number): { toks: Tok[]; count: number } {
  if (!q) return { toks, count: 0 };
  const plain = toks.map((t) => t.text).join('');
  const lower = plain.toLowerCase();
  const ranges: [number, number][] = [];
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + Math.max(1, q.length))) ranges.push([i, i + q.length]);
  if (!ranges.length) return { toks, count: 0 };
  const out: Tok[] = [];
  let pos = 0;
  let r = 0;
  for (const t of toks) {
    let i = 0;
    while (i < t.text.length) {
      const abs = pos + i;
      while (r < ranges.length && ranges[r][1] <= abs) r++;
      const range = ranges[r];
      if (!range || range[0] >= pos + t.text.length) {
        out.push({ ...t, text: t.text.slice(i) });
        break;
      }
      if (abs < range[0]) {
        const cut = range[0] - pos;
        out.push({ ...t, text: t.text.slice(i, cut) });
        i = cut;
        continue;
      }
      const end = Math.min(range[1] - pos, t.text.length);
      out.push({ ...t, text: t.text.slice(i, end), hit: start + r });
      i = end;
    }
    pos += t.text.length;
  }
  return { toks: out, count: ranges.length };
}
