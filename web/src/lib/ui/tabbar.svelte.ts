// Tab bar presentation API. Pages that need the bottom edge (composer, full-screen viewers, typing)
// ask the floating tab bar to get out of the way instead of styling `.tabbar` themselves:
//
//   import { tabbar } from '$lib/ui/tabbar.svelte.js';
//   $effect(() => tabbar.request('hidden'));        // hidden while this component is mounted
//   tabbar.setMode('minimized');                    // imperative (call setMode('visible') to restore)
//
// 'hidden'    slides the bar off-screen (not focusable, no pointer events)
// 'minimized' shrinks it to a compact icon-only capsule (labels fade out)
// 'visible'   default
//
// `request()` stacks: the most recent outstanding request wins and the bar returns to the base mode
// when every requester has released. The legacy `html[data-ao-tabs]` attribute (Assistant) keeps
// working alongside this.
//
// The app shell (App.svelte) requests 'hidden' on public / onboarding routes (routes.ts
// `public: true`) and resets the base mode to 'visible' on every navigation, so prefer `request()`
// from an `$effect` for anything that should persist while a page is on screen.

export type TabBarMode = 'visible' | 'minimized' | 'hidden';

class TabBarStore {
  #base = $state<TabBarMode>('visible');
  #stack = $state<{ id: number; mode: TabBarMode }[]>([]);
  #seq = 0;

  /** Effective mode (latest outstanding request, else the base mode). */
  get mode(): TabBarMode {
    return this.#stack.length ? this.#stack[this.#stack.length - 1].mode : this.#base;
  }

  /** Set the base mode imperatively. */
  setMode(mode: TabBarMode) {
    this.#base = mode;
  }

  /** Scoped request; returns a release function (perfect as an `$effect` return value). */
  request(mode: TabBarMode): () => void {
    const id = ++this.#seq;
    this.#stack = [...this.#stack, { id, mode }];
    return () => {
      this.#stack = this.#stack.filter((r) => r.id !== id);
    };
  }
}

export const tabbar = new TabBarStore();
