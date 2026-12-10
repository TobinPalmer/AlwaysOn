// Tiny, safe Markdown → HTML for assistant replies.
//
// Safety: every piece of source text is HTML-escaped before any markup is added, links are limited
// to http(s)/mailto, and no raw HTML passes through. Tolerant of half-streamed input: an unclosed
// ``` fence renders as a code block, a half-typed table row renders as text, unclosed ** stays literal.
//
// Supports: # headings, paragraphs (soft line breaks), **bold**, *italic*/_italic_, ~~strike~~,
// `code`, fenced code (with language label + copy button), - / * / 1. lists (nested by indent,
// [ ] / [x] task items), > quotes, | tables |, --- rules, [links](https://…) and bare URLs.

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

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
  return s;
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
}

/** Render Markdown to safe HTML. */
export function renderMarkdown(text: string, opts: MdOptions = {}): string {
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
      const td = (tag: string, c: string, k: number) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`;
      out.push(
        `<div class="md-table"><table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${head.map((_, k) => td('td', r[k] ?? '', k)).join('')}</tr>`).join('') +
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
      out.push(`<blockquote>${renderMarkdown(body.join('\n'), opts)}</blockquote>`);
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
