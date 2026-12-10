// Tiny, safe Markdown → HTML for assistant replies.
//
// Safety: every piece of source text is HTML-escaped before any markup is added, links are limited
// to http(s)/mailto, and no raw HTML passes through. Tolerant of half-streamed input: an unclosed
// ``` fence renders as a code block, a half-typed table row renders as text, unclosed ** stays literal.
//
// Supports: # headings, paragraphs (soft line breaks), **bold**, *italic*/_italic_, ~~strike~~,
// `code`, fenced code (with language label + copy button), - / * / 1. lists (nested by indent,
// [ ] / [x] task items), > quotes, | tables |, --- rules, [links](https://…) and bare URLs.
//
// Extras for chat replies (opt-in via MdOptions):
//  - `entities`: the first mention of each PC entity (GPU, miner, Silent mode, chrome.exe…) becomes an
//    in-app deep link `<a class="md-ent" data-route=… data-tab=… data-params=…>` with a chevron. Never
//    inside code, links or table header cells. The caller intercepts clicks (haptic + nav).
//  - comparison tables always get delta pills: a row "GPU temp | 74°C | about 78°C" renders "↑4°C" in
//    the third cell, coloured good/bad by what the row measures (higher temp = bad, higher hashrate = good).

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

// ------------------------------------------------------------------ entity deep links

interface Entity {
  key: string;
  re: RegExp;
  route: string;
  /** switch tab instead of pushing */
  tab?: boolean;
  params?: (match: string) => Record<string, string>;
  label: string;
}

// Order matters: longer phrases first ("Silent mode" before "fans"). One link per key per message.
const ENTITIES: Entity[] = [
  { key: 'proc', re: /\b[\w-]{2,40}\.exe\b/i, route: 'processes', params: (m) => ({ name: m }), label: 'Open in Processes' },
  { key: 'silent', re: /\bSilent(?: mode)?\b/, route: 'performance', label: 'Open Performance' },
  { key: 'turbo', re: /\bTurbo(?: mode)?\b/, route: 'performance', label: 'Open Performance' },
  { key: 'perfmode', re: /\b(?:Performance|Balanced) mode\b/i, route: 'performance', label: 'Open Performance' },
  { key: 'fans', re: /\b(?:fan curves?|fans|fan speed|fan noise)\b/i, route: 'performance', label: 'Open Performance' },
  { key: 'gpu', re: /\b(?:RTX \d{4}(?: Laptop)?(?: GPU)?|GPU)\b/, route: 'system', label: 'Open System' },
  { key: 'cpu', re: /\bCPU\b/, route: 'system', label: 'Open System' },
  { key: 'mem', re: /\b(?:RAM|[Mm]emory)\b/, route: 'system', label: 'Open System' },
  { key: 'miner', re: /\b(?:[Mm]iner|[Mm]ining|[Hh]ashrate)\b/, route: 'miner', tab: true, label: 'Open Miner' },
  { key: 'updates', re: /\b(?:[Uu]pdates|Windows Update)\b/, route: 'packages', label: 'Open Updates' },
  { key: 'battery', re: /\b(?:[Bb]attery|charge limit)\b/, route: 'battery', label: 'Open Battery' },
  { key: 'weather', re: /\b(?:[Ww]eather|forecast)\b/, route: 'weather', label: 'Open Weather' },
  { key: 'calendar', re: /\b(?:[Cc]alendar)\b/, route: 'calendar', label: 'Open Calendar' },
  { key: 'network', re: /\b(?:Wi-Fi|[Nn]etwork)\b/, route: 'network', label: 'Open Network' },
  { key: 'media', re: /\bNow Playing\b/i, route: 'media', label: 'Open Now Playing' },
];

const CHEVRON =
  '<svg class="md-ent-chev" viewBox="0 0 24 24" width="10" height="10" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>';

/** per-render state: which entities are already linked (null = linking off) */
let entSeen: Set<string> | null = null;
/** extra process names to link (e.g. live top processes) */
let entProcs: RegExp | null = null;
/** suppress linking (table header cells) */
let entMute = false;

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function entLink(text: string, e: Pick<Entity, 'route' | 'tab' | 'params' | 'label'>): string {
  const params = e.params?.(text);
  return (
    `<a class="md-ent" href="#/${e.route}" data-route="${e.route}"${e.tab ? ' data-tab' : ''}` +
    `${params ? ` data-params="${esc(JSON.stringify(params))}"` : ''} title="${esc(e.label)}">${text}${CHEVRON}</a>`
  );
}

/** Link first mentions in already-escaped HTML (text outside tags only). */
function linkEntities(html: string): string {
  if (!entSeen || entMute) return html;
  const seen = entSeen;
  return html
    .split(/(<[^>]+>)/)
    .map((part, i) => {
      if (i % 2 || !part) return part;
      let s = part;
      const cands: (Entity & { re: RegExp })[] = entProcs
        ? [{ key: 'proc2', re: entProcs, route: 'processes', params: (m) => ({ name: m }), label: 'Open in Processes' }, ...ENTITIES]
        : ENTITIES;
      for (const e of cands) {
        const key = e.key === 'proc2' ? 'proc' : e.key;
        if (seen.has(key)) continue;
        const m = e.re.exec(s);
        if (!m) continue;
        // never split an existing placeholder / earlier link we just inserted
        const before = s.slice(0, m.index);
        if (before.lastIndexOf('<a ') > before.lastIndexOf('</a>')) continue;
        if (/\u0000\d*$/.test(before)) continue;
        seen.add(key);
        s = before + entLink(m[0], e) + s.slice(m.index + m[0].length);
      }
      return s;
    })
    .join('');
}

/** Inline markup on one line of raw (unescaped) text. */
export function inline(src: string): string {
  const slots: string[] = [];
  const hold = (html: string) => `\u0000${slots.push(html) - 1}\u0000`;

  // code spans first: their contents are never formatted
  let s = src.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, code: string) => hold(`<code>${esc(code.trim() || code)}</code>`));

  // [text](url)
  s = s.replace(/\[([^\]\n]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (m, text: string, href: string) =>
    SAFE_URL.test(href) ? hold(`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inlineNoLinks(text)}</a>`) : m,
  );
  // bare URLs
  s = s.replace(/\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g, (url) => hold(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`));

  s = inlineNoLinks(s);
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => slots[Number(i)]);
}

function inlineNoLinks(src: string): string {
  // placeholders (\u0000n\u0000) survive escaping untouched
  let s = esc(src);
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  return linkEntities(s);
}

// ------------------------------------------------------------------ comparison table deltas

interface Qty {
  n: number;
  unit: string;
}
const NUM = /(?:^|[\s~≈(])\$?(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(°C|°F|°|%|[KMGT]?H\/s|[kKMG]?W\b|[KMGT]B\b|ms\b|fps\b|dB\b|RPM\b|rpm\b|GHz\b|MHz\b|s\b|min\b|h\b)?/;

function qty(cell: string): Qty | null {
  const c = ' ' + cell.replace(/\*\*|__|`/g, '').replace(/(\d),(\d{3})/g, '$1$2').trim();
  if (c.length > 34 || (c.match(/\d+(?:\.\d+)?/g)?.length ?? 0) !== 1) return null;
  const m = NUM.exec(c);
  if (!m) return null;
  return { n: parseFloat(m[1]), unit: (m[2] ?? (/\$/.test(c) ? '$' : '')).replace(/^°$/, '°C') };
}

// qualitative scales (low → high)
const ORDINAL = ['silent', 'very quiet', 'quiet', 'low', 'moderate', 'medium', 'normal', 'audible', 'high', 'loud', 'very loud', 'max'];
const ord = (cell: string) => ORDINAL.indexOf(cell.replace(/\*\*|__/g, '').trim().toLowerCase());

/** +1 = higher is better, -1 = lower is better, 0 = unknown */
function polarity(label: string, unit: string): number {
  const l = label.toLowerCase();
  if (/hash|earn|profit|revenue|fps|score|speed|throughput|download|upload|bandwidth|free|health|battery life|runtime|uptime|clock|boost/.test(l)) return 1;
  if (/temp|heat|noise|fan|loud|power|watt|draw|latency|ping|cost|price|load|usage|used|wear|time to|throttl|error|drop/.test(l)) return -1;
  if (/°/.test(unit)) return -1;
  if (/H\/s/.test(unit)) return 1;
  return 0;
}

const fmtN = (n: number) => (Math.abs(n) >= 10 || Number.isInteger(n) ? String(Math.round(n)) : n.toFixed(1));

/** Delta pill HTML for `cell` compared with the row's baseline cell, or ''. */
function delta(label: string, base: string, cell: string): string {
  let up: boolean;
  let text: string;
  let unit = '';
  const a = qty(base);
  const b = qty(cell);
  if (a && b && a.unit === b.unit) {
    const d = b.n - a.n;
    unit = a.unit;
    if (Math.abs(d) < 1e-9) return '';
    up = d > 0;
    if (/°|%/.test(unit) || a.n === 0) {
      const s = fmtN(Math.abs(d));
      if (s === '0') return '';
      text = `${s}${unit === '%' ? ' pts' : unit}`;
    } else {
      const p = Math.round((Math.abs(d) / Math.abs(a.n)) * 100);
      if (!p) return '';
      text = `${p}%`;
    }
  } else {
    const oa = ord(base);
    const ob = ord(cell);
    if (oa < 0 || ob < 0 || oa === ob) return '';
    up = ob > oa;
    text = '';
  }
  const pol = polarity(label, unit);
  const tone = pol === 0 ? 'neutral' : (pol > 0) === up ? 'good' : 'bad';
  const said = `${text ? text + ' ' : ''}${up ? 'higher' : 'lower'}${tone === 'neutral' ? '' : tone === 'good' ? ', better' : ', worse'}`;
  return `<span class="md-delta ${tone}" role="img" aria-label="${esc(said)}">${up ? '↑' : '↓'}${esc(text)}</span>`;
}

const FENCE = /^\s{0,3}(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

export interface MdOptions {
  /** label for the copy button in code blocks */
  copyLabel?: string;
  /** turn first mentions of PC entities into in-app deep links */
  entities?: boolean;
  /** extra process names to link (e.g. ['Discord', 'Code']) */
  processes?: string[];
}

/** Render Markdown to safe HTML. */
export function renderMarkdown(text: string, opts: MdOptions = {}): string {
  if (!opts.entities || entSeen) return render(text, opts);
  entSeen = new Set();
  const names = (opts.processes ?? []).filter((n) => n.length > 2).map(escRe);
  entProcs = names.length ? new RegExp(`\\b(?:${names.join('|')})\\b`) : null;
  try {
    return render(text, opts);
  } finally {
    entSeen = null;
    entProcs = null;
  }
}

function render(text: string, opts: MdOptions): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  // list stack: each level is [type, indent]
  const lists: { type: 'ul' | 'ol'; indent: number }[] = [];
  let liOpen = false;

  const flushPara = () => {
    if (!para.length) return;
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const closeLists = (toDepth = 0) => {
    while (lists.length > toDepth) {
      out.push('</li>');
      out.push(`</${lists.pop()!.type}>`);
    }
    liOpen = lists.length > 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // fenced code (unclosed fence = runs to the end; we're probably still streaming)
    const f = FENCE.exec(line);
    if (f) {
      flushPara();
      closeLists();
      const close = f[1];
      const lang = f[2] ?? '';
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        if (lines[j].trim().startsWith(close[0].repeat(3)) && lines[j].trim().replace(/[`~]/g, '') === '') break;
        body.push(lines[j]);
      }
      i = j;
      out.push(
        `<div class="md-code"><div class="md-code-bar"><span class="md-lang">${esc(lang || 'text')}</span>` +
          `<button type="button" class="md-copy" data-md-copy>${esc(opts.copyLabel ?? 'Copy')}</button></div>` +
          `<pre><code>${esc(body.join('\n'))}</code></pre></div>`,
      );
      continue;
    }

    if (!line.trim()) {
      flushPara();
      // a blank line inside a list keeps the list open if the next line continues it
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (!next || !(ITEM.test(next) || (lists.length && /^\s{2,}/.test(next)))) closeLists();
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      flushPara();
      closeLists();
      const level = Math.min(6, h[1].length + 2); // # → h3: chat replies don't need page-sized titles
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }

    if (HR.test(line) && !para.length) {
      closeLists();
      out.push('<hr>');
      continue;
    }

    // table: header row followed by a separator row
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flushPara();
      closeLists();
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      const rows: string[][] = [];
      let j = i + 2;
      for (; j < lines.length && lines[j].includes('|') && lines[j].trim(); j++) rows.push(cells(lines[j]));
      i = j - 1;
      // a value with a delta pill: the value stays on one line ("about 25.0" shortened to "~25.0") and the
      // pill always sits on its own line under it, so every row of the column lines up the same way
      const approx = (c: string) => c.replace(/^\s*(?:about|around|roughly|approx\.?)\s+(?=[\d~<>≈])/i, '~');
      const td = (tag: string, c: string, k: number, extra = '') => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${extra ? `<span class="md-v">${inline(approx(c))}</span>${extra}` : inline(c)}</${tag}>`;
      entMute = true;
      const thead = head.map((c, k) => td('th', c, k)).join('');
      entMute = false;
      // comparison table: label column + ≥2 value columns → deltas against the first value column
      const compare = head.length >= 3;
      out.push(
        `<div class="md-table"><table><thead><tr>${thead}</tr></thead><tbody>` +
          rows
            .map((r) => `<tr>${head.map((_, k) => td('td', r[k] ?? '', k, compare && k >= 2 && r[1] && r[k] ? delta(r[0] ?? '', r[1], r[k]) : '')).join('')}</tr>`)
            .join('') +
          '</tbody></table></div>',
      );
      continue;
    }

    const q = QUOTE.exec(line);
    if (q) {
      flushPara();
      closeLists();
      const body = [q[1]];
      while (i + 1 < lines.length && QUOTE.test(lines[i + 1])) body.push(QUOTE.exec(lines[++i])![1]);
      out.push(`<blockquote>${render(body.join('\n'), opts)}</blockquote>`);
      continue;
    }

    const it = ITEM.exec(line);
    if (it) {
      flushPara();
      const indent = it[1].replace(/\t/g, '    ').length;
      const type = /\d/.test(it[2]) ? 'ol' : 'ul';
      // pop deeper levels
      while (lists.length && indent < lists[lists.length - 1].indent) {
        out.push('</li>');
        out.push(`</${lists.pop()!.type}>`);
      }
      const top = lists[lists.length - 1];
      if (!top || indent > top.indent + 1) {
        const start = type === 'ol' ? parseInt(it[2], 10) : 1;
        out.push(`<${type}${type === 'ol' && start !== 1 ? ` start="${start}"` : ''}>`);
        lists.push({ type, indent });
      } else {
        if (top.type !== type) {
          out.push('</li>');
          out.push(`</${lists.pop()!.type}>`);
          out.push(`<${type}>`);
          lists.push({ type, indent });
        } else if (liOpen) out.push('</li>');
      }
      let body = it[3];
      const task = /^\[( |x|X)\]\s+(.*)$/.exec(body);
      if (task) {
        body = task[2];
        out.push(`<li class="md-task${task[1] !== ' ' ? ' done' : ''}"><span class="md-box" aria-hidden="true"></span>${inline(body)}`);
      } else out.push(`<li>${inline(body)}`);
      liOpen = true;
      continue;
    }

    // continuation line of a list item
    if (lists.length && liOpen && /^\s{2,}\S/.test(line)) {
      out.push(`<br>${inline(line.trim())}`);
      continue;
    }

    closeLists();
    para.push(line.trim());
  }
  flushPara();
  closeLists();
  return out.join('');
}

/**
 * One-line plain text for list previews (Chats sheet, search snippets): code blocks are dropped
 * (fence language and all), inline code / emphasis / headings / list markers / table pipes go, and
 * the remaining lines are joined with " · " so "VS Code with routes.ts open" and "Spotify playing"
 * don't run together. Safe on half-streamed or already-flattened text (agent previews).
 */
export function previewText(text: string, max = 160): string {
  if (!text) return '';
  const src = text
    .replace(/\r\n?/g, '\n')
    // whole fenced blocks (closed or not) → nothing
    .replace(/(^|\n)\s{0,3}(```|~~~)[^\n]*\n[\s\S]*?(\n\s{0,3}\2[^\n]*|$)/g, '$1')
    // a fence the agent already flattened onto one line ("…days: ```powershell $cutoff = …")
    .replace(/(```|~~~)[\w+#.-]*[\s\S]*?(\1|$)/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const lines = src
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s{0,3}>\s?/, '')
        .replace(/^\s*([-*+•]|\d{1,3}[.)])\s+(\[[ xX]\]\s+)?/, '')
        .replace(/^\s*\|?\s*:?-{2,}[-:|\s]*$/, '')
        .replace(/^\s*([-*_])(\s*\1){2,}\s*$/, '')
        .replace(/\s*\|\s*/g, ' ')
        .replace(/`+([^`]*)`+/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
        .replace(/(^|[^\w*])[*_](\S[^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
        .replace(/[*_]{2,}/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((l) => l && !/^[·•\-–—:|]+$/.test(l));
  // "Here’s a snippet:" followed by a dropped code block reads better without the dangling colon
  let out = lines.join(' · ');
  out = out.replace(/:\s·\s/g, ': ').replace(/\s{2,}/g, ' ').replace(/:$/, '').trim();
  if (out.length > max) out = out.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return out;
}

/** Strip Markdown to plain text (for speech, previews and share sheets). */
export function plainText(text: string): string {
  return text
    .replace(/```[\w+#.-]*\n?([\s\S]*?)(```|$)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, '$1$2')
    .replace(/^\s*[-*+•]\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
