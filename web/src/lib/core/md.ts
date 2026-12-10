// Tiny, safe markdown subset for AI text: paragraphs, "-"/"•"/"1." lists, #-headings, **bold**,
// *italic* / _italic_, `code`. Returns HTML with everything else escaped.
//
//   md(text)                 finished text
//   mdStream(text, done)     typewriter / SSE text: holds back half-arrived tokens until `done`
//   holdBack(text)           the trimming step on its own (pure)
//
// Render with {@html md(t)} / {@html mdStream(t, done)}.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(s: string): string {
  // code spans first, parked behind placeholders so emphasis never fires inside them
  const codes: string[] = [];
  let out = esc(s).replace(/`([^`]+)`/g, (_m, c: string) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    // bold may wrap a balanced *italic* run: "**Fan *very* loud**", "**b *c***"
    .replace(/\*\*((?:[^*]|\*[^*\s][^*]*\*)+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    // _italic_ only at word boundaries, so snake_case_names stay intact
    .replace(/(^|[^\w])_([^_\s](?:[^_]*[^_\s])?)_(?!\w)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${codes[Number(i)]}</code>`);
}

export function md(text: string): string {
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const ul = /^[-•*]\s+(.*)$/.exec(line);
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (!line) {
      flushPara();
      closeList();
    } else if (ul || ol) {
      flushPara();
      const kind = ul ? 'ul' : 'ol';
      if (list !== kind) {
        closeList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inline((ul ?? ol)![1])}</li>`);
    } else if (h) {
      flushPara();
      closeList();
      out.push(`<h4>${inline(h[1])}</h4>`);
    } else {
      closeList();
      para.push(line);
    }
  }
  flushPara();
  closeList();
  return out.join('');
}

/**
 * Trim incomplete markdown at the end of a partial (still-streaming) string. Pure.
 *
 * While text is still arriving, the tail often holds half a token: `You're in *`, `**Camera*`, a bare
 * `-` list marker, an unclosed `` ` `` or `[[m17`. Rendering that through `md()` shows the raw
 * markers for a frame or two. This trims those incomplete trailing tokens and closes an emphasis run
 * that is open mid-sentence, so only well-formed markdown reaches the renderer.
 */
export function holdBack(text: string): string {
  let t = text;
  // unclosed [[event-id]] reference or [link]( at the tail
  t = t.replace(/\[\[[^\]]*$/, '').replace(/\[[^\]]*\]?\([^)]*$/, '').replace(/\[[^\]\n]*$/, '');
  // a trailing line that is only a list/heading marker: "-", "- ", "*", "1.", "#"
  t = t.replace(/(^|\n)[ \t]*(?:[-*+•]|\d+[.)]|#{1,6})[ \t]*$/, '$1');
  // trailing run of emphasis/code markers with nothing after them ("in *", "**Camera*", "_")
  t = t.replace(/[ \t]*[*_`~]+$/, '');
  // unbalanced emphasis on the last line: close it so it renders as styled text, not a raw marker
  const nl = t.lastIndexOf('\n');
  const last = t.slice(nl + 1);
  const body = last.replace(/^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+/, ''); // list bullets aren't emphasis
  const count = (re: RegExp) => (body.match(re) ?? []).length;
  const code = count(/`/g);
  // emphasis inside an open code span isn't emphasis
  const plain = code % 2 ? body.slice(0, body.lastIndexOf('`')) : body;
  const countP = (re: RegExp) => (plain.match(re) ?? []).length;
  const bold = countP(/\*\*/g);
  const ital = countP(/(?<!\*)\*(?!\*)/g);
  // `_` only counts at word boundaries (an opener after a non-word char, a closer before one)
  const uOpen = countP(/(?<![\w])_(?=[^\s_])/g);
  const uClose = countP(/(?<=[^\s_])_(?![\w])/g);
  let close = '';
  if (code % 2) close += '`';
  if (uOpen > uClose) close += '_';
  if (ital % 2) close += '*';
  if (bold % 2) close += '**';
  return close ? t + close : t;
}

/** `md()` for streamed text: holds back incomplete tokens until `done`. */
export function mdStream(text: string, done: boolean): string {
  return md(done ? text : holdBack(text));
}
