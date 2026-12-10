// "Is this page actually on screen?" — the top layer of the active tab, the document visible and
// (optionally) the window focused. Streams that touch cameras / microphones / the screen must only
// run while this is true.

import { getLayer } from '$lib/router/layer';

export function usePageVisible(opts: { focus?: boolean } = {}) {
  const layer = getLayer();
  let doc = $state(typeof document === 'undefined' || document.visibilityState === 'visible');
  let focused = $state(true);

  $effect(() => {
    const vis = () => (doc = document.visibilityState === 'visible');
    const hide = () => (doc = false);
    const show = () => vis();
    const blur = () => (focused = false);
    const focus = () => (focused = true);
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
    };
  });

  return {
    get value() {
      return (layer?.active ?? true) && doc && (!opts.focus || focused);
    },
    /** why it's hidden, for the paused overlay */
    get reason(): 'tab' | 'background' | 'blur' | null {
      if (!(layer?.active ?? true)) return 'tab';
      if (!doc) return 'background';
      if (opts.focus && !focused) return 'blur';
      return null;
    },
  };
}
