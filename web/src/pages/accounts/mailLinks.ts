import DOMPurify from 'dompurify';
import { LinkifyIt } from 'linkify-it';

export type Message = {
  id: string;
  subject?: string;
  from?: string | { name?: string; address?: string };
  received_at?: string;
  html?: string;
  text?: string;
  verification_link?: string;
};

// Read visible text only. HTML attributes can contain unrelated four-digit IDs.
export function emailCode(message: Message): string | undefined {
  const body = message.html ? DOMPurify.sanitize(message.html, {
    RETURN_DOM: true, FORBID_TAGS: ['style', 'script', 'template'],
  }) : null;
  // Table cells and line breaks frequently separate the digits in HTML mail.
  body?.querySelectorAll('br,div,p,td,tr').forEach(el => el.after(' '));
  const text = [message.subject, message.text, body?.textContent].join(' ')
    .replace(/(?:©|copyright)\s*\d{4}/gi, '');
  const explicit = text.match(/(?:code|otp|pin)\b[^\d]{0,64}\b(\d(?:\s*\d){3})\b/i)
    ?? text.match(/\b(\d{4})\b\s+is (?:your|the)\b/i);
  if (explicit) return explicit[1].replace(/\s/g, '');
  return text.match(/\b\d{4}\b/)?.[0];
}

export type MailLink = { href: string; label: string; host: string; pattern: string };
const linkify = new LinkifyIt();

export function senderKey(row: Message) {
  const from = typeof row.from === 'string' ? row.from : row.from?.address || row.from?.name;
  return (from?.match(/<([^>]+)>/)?.[1] ?? from ?? ('subject:' + (row.subject ?? ''))).trim().toLowerCase();
}

// Match recurring paths and parameter names without storing full URLs or query tokens.
function route(url: URL, depth = 0): string {
  if (url.protocol === 'mailto:' || url.protocol === 'tel:') return url.protocol + url.pathname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  const path = parts.map((part, i) => {
    const afterAction = /^(verify|verification|confirm|magic-link|activate|reset|redeem|token|auth)$/i.test(parts[i - 1] ?? '');
    if ((afterAction && i === parts.length - 1) || /\d{4}|%|^[0-9]+$/.test(part) || part.length >= 24) return '*';
    return part;
  });
  const params = new Set<string>();
  url.searchParams.forEach((value, name) => {
    if (/^(utm_|gclid$|fbclid$|mc_)/i.test(name)) return;
    if (depth === 0 && /^https?:\/\//i.test(value)) {
      try { params.add(name + '=' + route(new URL(value), 1)); return; } catch { /* malformed redirect */ }
    }
    if (/^(action|type|mode|purpose)$/i.test(name) && /^[a-z_-]{1,24}$/i.test(value)) params.add(name + '=' + value);
    else params.add(name);
  });
  return url.origin + '/' + path.join('/') + '?' + [...params].sort().join('&');
}

function asLink(raw: string, label: string): MailLink | null {
  try {
    const url = new URL(raw.startsWith('//') ? 'https:' + raw : raw);
    if (!['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.host || (url.protocol === 'mailto:' ? 'Email' : 'Phone');
    const title = label.trim().replace(/\s+/g, ' ');
    const readable = title && title.length <= 65 && !linkify.test(title);
    return { href: url.href, host, label: readable ? title : host, pattern: route(url) };
  } catch { return null; }
}

function linkText(body: Element) {
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement?.closest('a,style,title,textarea')) texts.push(walker.currentNode as Text);
  }
  for (const node of texts) {
    const matches = linkify.match(node.data);
    if (!matches) continue;
    const fragment = doc.createDocumentFragment();
    let start = 0;
    for (const match of matches) {
      const link = doc.createElement('a');
      link.href = match.schema === '' ? 'https://' + match.raw : match.url;
      link.textContent = match.raw;
      fragment.append(node.data.slice(start, match.index), link);
      start = match.lastIndex;
    }
    fragment.append(node.data.slice(start));
    node.replaceWith(fragment);
  }
}

export function prepareMail(message: Message) {
  // Parse in an inert document so looking for inbox shortcuts never requests email images.
  const body = DOMPurify.sanitize(message.html || '<pre></pre>', {
    USE_PROFILES: { html: true }, RETURN_DOM: true,
    FORBID_TAGS: ['form','input','button','textarea','select','video','audio','source','base','meta','link'],
    FORBID_ATTR: ['srcset','ping','download','autofocus','data-mail-index']
  });
  const links: MailLink[] = [];
  if (!body) return { links, html: 'Unable to display this email.' };
  if (!message.html) body.textContent = message.text || 'This message has no readable body.';
  linkText(body);
  const byHref = new Map<string, number>();
  for (const anchor of body.querySelectorAll('a,area')) {
    const raw = anchor.getAttribute('href')?.trim() ?? '';
    const link = asLink(raw, anchor.textContent?.trim() || anchor.querySelector('img')?.alt || anchor.getAttribute('title') || '');
    if (!link) { anchor.removeAttribute('href'); continue; }
    let index = byHref.get(link.href);
    if (index === undefined) {
      index = links.push(link) - 1;
      byHref.set(link.href, index);
    }
    anchor.setAttribute('href', link.href);
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
    anchor.setAttribute('data-mail-index', String(index));
  }
  if (message.verification_link && !byHref.has(message.verification_link)) {
    const verification = asLink(message.verification_link, 'Open verification link');
    if (verification) links.push(verification);
  }
  const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; img-src data: https:";
  const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}">
    <meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width">
    <style>body{font:16px/1.45 system-ui;overflow-wrap:anywhere;margin:12px;color:#222;background:#fff}
    img,table,div{max-width:100%!important}img{height:auto!important}pre{white-space:pre-wrap}
    a{-webkit-touch-callout:none}a[data-selected]{outline:3px solid #df9000!important;background:#ffeb94!important;color:#392200!important;border-radius:4px}</style>
    </head><body style="white-space:${message.html ? 'normal' : 'pre-wrap'}">${body.innerHTML}</body></html>`;
  return { links, html };
}

// Used both inside the script-free frame and on the native inbox shortcuts.
export function holdLink(node: Element, show: () => void) {
  const controller = new AbortController();
  const signal = controller.signal;
  let timer: ReturnType<typeof setTimeout>;
  let x = 0, y = 0, suppressUntil = 0;
  const cancel = () => clearTimeout(timer);
  function reveal() {
    cancel();
    suppressUntil = Date.now() + 1200;
    show();
  }
  node.addEventListener('pointerdown', e => {
    const p = e as PointerEvent;
    if (p.button !== 0) return;
    cancel();
    x = p.clientX; y = p.clientY;
    timer = setTimeout(reveal, 500);
  }, {signal});
  node.addEventListener('pointermove', e => {
    const p = e as PointerEvent;
    if (Math.hypot(p.clientX - x, p.clientY - y) > 10) cancel();
  }, {signal});
  for (const type of ['pointerup','pointerleave','pointercancel','dragstart']) node.addEventListener(type, cancel, {signal});
  node.addEventListener('contextmenu', e => { e.preventDefault(); reveal(); }, {signal});
  // A touch release can otherwise synthesize a tap on the newly opened menu backdrop.
  node.addEventListener('touchend', e => {
    if (Date.now() < suppressUntil && e.cancelable) e.preventDefault();
  }, {passive: false, signal});
  node.addEventListener('click', e => {
    if (Date.now() < suppressUntil) { e.preventDefault(); e.stopPropagation(); }
  }, {capture: true, signal});
  return { destroy() { cancel(); controller.abort(); } };
}
