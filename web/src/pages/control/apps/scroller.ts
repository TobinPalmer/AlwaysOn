// Horizontal chip scrollers: toggles `fade-l` / `fade-r` on the node while there is more content
// past that edge, so a CSS mask can fade only the edge that hides something. Pair with a trailing
// spacer (::after) and scroll-padding-inline-end so the last chip can scroll fully clear of the fade.
export function edgeFade(node: HTMLElement) {
  const update = () => {
    node.classList.toggle('fade-l', node.scrollLeft > 4);
    node.classList.toggle('fade-r', node.scrollLeft + node.clientWidth < node.scrollWidth - 4);
  };
  update();
  node.addEventListener('scroll', update, { passive: true });
  const ro = new ResizeObserver(update);
  ro.observe(node);
  const mo = new MutationObserver(update);
  mo.observe(node, { childList: true, subtree: true });
  return {
    destroy() {
      node.removeEventListener('scroll', update);
      ro.disconnect();
      mo.disconnect();
    },
  };
}
