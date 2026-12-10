// Horizontal scrollers: a trailing fade that only shows while there's more to the right.
// `use:fadeEnd` toggles `data-more` on the node (scrollable and not scrolled to the end); the CSS
// pairs it with `mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent)`.

/** Svelte action: `data-more` is present while the node can scroll further right. */
export function fadeEnd(node: HTMLElement) {
  let raf = 0;
  const check = () => {
    raf = 0;
    node.toggleAttribute('data-more', node.scrollWidth - node.clientWidth - Math.abs(node.scrollLeft) > 2);
  };
  const queue = () => {
    if (!raf) raf = requestAnimationFrame(check);
  };
  node.addEventListener('scroll', queue, { passive: true });
  const ro = new ResizeObserver(queue);
  ro.observe(node);
  // content changes (new output lines, chips added, the Wrap class toggled) change scrollWidth
  const mo = new MutationObserver(queue);
  mo.observe(node, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  check();
  return {
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      node.removeEventListener('scroll', queue);
      ro.disconnect();
      mo.disconnect();
    },
  };
}

/**
 * Split a command into segments that each end right after a natural break point (`/`, `;`, `|`, `,`),
 * so the UI can put a `<wbr>` between them: long paths wrap at a slash instead of mid-word.
 */
export function softBreaks(s: string): string[] {
  return s.match(/[^/;|,]*[/;|,]+|[^/;|,]+$/g) ?? [s];
}
