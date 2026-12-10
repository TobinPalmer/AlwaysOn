/**
 * Streaming-tolerant markdown for typewriter answers.
 *
 * While text is still arriving, the tail often holds half a token: `You're in *`, `**Camera*`,
 * a bare `-` list marker, an unclosed `` ` `` or `[[m17`. Rendering that through `md()` shows the
 * raw markers for a frame or two. `holdBack()` trims those incomplete trailing tokens (and closes
 * an emphasis run that is open mid-sentence) so only well-formed markdown reaches the renderer.
 * Once the stream is done the full text is rendered untouched.
 */
import { md } from '$lib/core/md';

/** Trim incomplete markdown at the end of a partial string. Pure; exported for tests. */
export function holdBack(text: string): string {
  let t = text;
  // unclosed [[event-id]] reference or [link]( at the tail
  t = t.replace(/\[\[[^\]]*$/, '').replace(/\[[^\]]*\]?\([^)]*$/, '').replace(/\[[^\]\n]*$/, '');
  // a trailing line that is only a list/heading marker: "-", "- ", "*", "1.", "#"
  t = t.replace(/(^|\n)[ \t]*(?:[-*+]|\d+[.)]|#{1,6})[ \t]*$/, '$1');
  // trailing run of emphasis/code markers with nothing after them ("in *", "**Camera*")
  t = t.replace(/[ \t]*[*_`~]+$/, '');
  // unbalanced emphasis on the last line: close it so it renders as styled text, not a raw marker
  const nl = t.lastIndexOf('\n');
  const last = t.slice(nl + 1);
  const body = last.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/, ''); // list bullets aren't emphasis
  const count = (re: RegExp) => (body.match(re) ?? []).length;
  const bold = count(/\*\*/g);
  const ital = count(/(?<!\*)\*(?!\*)/g);
  const code = count(/`/g);
  let close = '';
  if (code % 2) close += '`';
  if (ital % 2) close += '*';
  if (bold % 2) close += '**';
  return close ? t + close : t;
}

/** `md()` for a typewriter: hold back incomplete tokens until `done`. */
export function mdStream(text: string, done: boolean): string {
  return md(done ? text : holdBack(text));
}
