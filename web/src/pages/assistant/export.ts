// Export a chat: as Markdown text (share sheet, else clipboard) or as a PDF (a print-styled document
// handed to the browser's print dialog, where "Save as PDF" lives on every platform). No dependencies.

import { api } from '$lib/core/api';
import { toast } from '$lib/core/toast.svelte.js';
import { haptic } from '$lib/core/haptics';
import type { AiThread } from '$lib/types/ai';
import { renderMarkdown } from './md';
import type { Thread } from './store.svelte.js';

interface Line {
  role: 'user' | 'assistant';
  text: string;
  ts?: number;
}

/** The whole conversation: the local copy when complete, else the PC's copy. */
async function linesOf(t: Thread): Promise<Line[]> {
  const local: Line[] = t.messages.filter((m) => m.text).map((m) => ({ role: m.role, text: m.text, ts: m.ts }));
  if ((t.full && local.length) || !t.synced) return local;
  try {
    const r = await api.get<AiThread>(`/ai/threads/${encodeURIComponent(t.id)}`);
    const remote = (r.messages ?? []).filter((m) => m.text).map((m) => ({ role: m.role, text: m.text, ts: m.ts }));
    return remote.length >= local.length ? remote : local;
  } catch {
    return local;
  }
}

const fileName = (title: string) => `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'Chat'}`;

export function toMarkdown(title: string, lines: Line[]): string {
  const when = lines[0]?.ts ? new Date(lines[0].ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  return [`# ${title}`, when ? `_${when}_` : '', '', ...lines.flatMap((l) => [`**${l.role === 'user' ? 'You' : 'Assistant'}:**`, '', l.text, ''])]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Share the chat as Markdown text; falls back to the clipboard. */
export async function exportMarkdown(t: Thread): Promise<void> {
  const md = toMarkdown(t.title, await linesOf(t));
  if (navigator.share) {
    try {
      await navigator.share({ title: t.title, text: md });
      haptic('success');
      return;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(md);
    haptic('success');
    toast.success('Copied as Markdown', { duration: 1800 });
  } catch {
    haptic('error');
    toast.error('Couldn’t share on this device');
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const PRINT_CSS = `
  @page { margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0 auto; max-width: 720px; padding: 24px; color: #1c1c1e; background: #fff;
    font: 11.5pt/1.5 -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, system-ui, sans-serif; }
  header { border-bottom: 0.5pt solid #d1d1d6; padding-bottom: 10pt; margin-bottom: 16pt; }
  h1.title { font-size: 20pt; line-height: 1.2; margin: 0 0 4pt; letter-spacing: -0.01em; }
  .sub { color: #6e6e73; font-size: 9.5pt; margin: 0; }
  .turn { break-inside: avoid-page; margin: 0 0 14pt; }
  .who { font-size: 8.5pt; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #6e6e73; margin: 0 0 3pt; }
  .turn.you .body { background: #f2f2f7; border-radius: 10pt; padding: 8pt 11pt; white-space: pre-wrap; }
  .body p { margin: 0 0 6pt; } .body p:last-child { margin-bottom: 0; }
  .body h1, .body h2, .body h3 { font-size: 12.5pt; margin: 10pt 0 4pt; }
  .body ul, .body ol { margin: 0 0 6pt; padding-left: 18pt; }
  .body code { font: 9.5pt/1.4 ui-monospace, 'SF Mono', Menlo, Consolas, monospace; background: #f2f2f7; border-radius: 4pt; padding: 0 3pt; }
  .body pre { background: #f2f2f7; border-radius: 8pt; padding: 8pt 10pt; overflow: hidden; white-space: pre-wrap; break-inside: avoid; }
  .body pre code { background: none; padding: 0; }
  .body table { border-collapse: collapse; margin: 4pt 0 8pt; font-size: 10pt; }
  .body th, .body td { border: 0.5pt solid #d1d1d6; padding: 3pt 7pt; text-align: left; }
  .body a { color: inherit; text-decoration: none; }
  .body button, .body [data-md-copy], .md-code-head { display: none !important; }
  footer { margin-top: 20pt; color: #8e8e93; font-size: 8.5pt; }
`;

/** Open a print-ready copy of the chat; the print dialog offers "Save as PDF". */
export async function exportPdf(t: Thread): Promise<void> {
  const lines = await linesOf(t);
  if (!lines.length) {
    toast.show('This chat is empty');
    return;
  }
  const first = lines[0].ts ? new Date(lines[0].ts).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }) : '';
  const body = lines
    .map(
      (l) =>
        `<section class="turn ${l.role === 'user' ? 'you' : 'bot'}"><p class="who">${l.role === 'user' ? 'You' : 'Assistant'}</p><div class="body">${
          l.role === 'user' ? esc(l.text) : renderMarkdown(l.text)
        }</div></section>`,
    )
    .join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(fileName(t.title))}</title><style>${PRINT_CSS}</style></head><body><header><h1 class="title">${esc(
    t.title,
  )}</h1><p class="sub">${esc([first, `${lines.length} messages`].filter(Boolean).join(' · '))}</p></header>${body}<footer>Exported from AlwaysOn</footer></body></html>`;

  // a hidden frame instead of a popup: no popup blocker, works in installed PWAs
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.title = 'Print preview';
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none';
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) {
    frame.remove();
    toast.error('Couldn’t open the print dialog');
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  haptic('light');
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup, { once: true });
  // give layout + fonts a beat before printing
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch {
      toast.error('Printing isn’t available here');
      cleanup();
    }
    // some browsers never fire afterprint for frames
    setTimeout(() => frame.isConnected && frame.remove(), 60_000);
  }, 120);
}
