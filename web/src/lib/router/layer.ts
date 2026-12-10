// Per-layer context provided by <StackView> to the page it renders (consumed by <Page>).
import { getContext, setContext } from 'svelte';
import type { Entry } from './router.svelte.js';

export interface LayerCtx {
  readonly entry: Entry;
  /** title of the page underneath (back button label), null at a tab root */
  readonly prevTitle: string | null;
  /** this layer is the visible top of the active tab */
  readonly active: boolean;
}

const KEY = Symbol('ao:layer');

export function setLayer(ctx: LayerCtx) {
  setContext(KEY, ctx);
}

export function getLayer(): LayerCtx | undefined {
  return getContext<LayerCtx | undefined>(KEY);
}
