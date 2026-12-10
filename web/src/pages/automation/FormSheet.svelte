<!--
  Form sheet for the builders: iOS modal-sheet chrome (Cancel · Title · Done) over an
  inset-grouped background, so ListGroups and blocks read as cards inside the sheet.
  While `dirty`, swipe-to-dismiss is disabled and Cancel asks first with an iOS action sheet
  ("Discard Changes" / "Keep Editing") and a warning haptic.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';
  import EditorActionSheet from './EditorActionSheet.svelte';

  interface Props {
    open?: boolean;
    title: string;
    doneLabel?: string;
    doneDisabled?: boolean;
    busy?: boolean;
    dirty?: boolean;
    detents?: ('auto' | 'medium' | 'large')[];
    /** hide the Done button (pickers that commit on tap) */
    noDone?: boolean;
    ondone?: () => void;
    onclose?: () => void;
    /** text above the Discard Changes / Keep Editing choices */
    discardMessage?: string;
    footer?: Snippet;
    /** extra header button(s) before Done (e.g. a ⋯ overflow menu) */
    trailing?: Snippet;
    /** called when Done is tapped while `doneDisabled` (the button stays tappable so the form can explain why) */
    ondisabled?: () => void;
    children: Snippet;
  }
  let { open = $bindable(false), title, doneLabel = 'Done', doneDisabled = false, busy = false, dirty = false, detents = ['large'], noDone = false, ondone, onclose, discardMessage, footer, trailing, ondisabled, children }: Props = $props();

  let confirmDiscard = $state(false);
  /** content scrolled under the header: show the scroll-edge hairline + chrome material */
  let scrolled = $state(false);
  const stop = (e: PointerEvent) => e.stopPropagation();

  $effect(() => {
    if (!open) confirmDiscard = false;
  });

  function close() {
    open = false;
    onclose?.();
  }

  function cancel() {
    if (dirty) {
      haptic('warning');
      confirmDiscard = true;
      return;
    }
    haptic('light');
    close();
  }

  /** The sheet's scrolling area is the page-scroller while it's open (screenshots, scroll restoration). */
  function scroller(node: HTMLElement) {
    const host = node.parentElement;
    host?.setAttribute('data-page-scroller', '');
    const onScroll = () => {
      const s = (host?.scrollTop ?? 0) > 0;
      if (s !== scrolled) scrolled = s;
    };
    host?.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return {
      destroy() {
        host?.removeEventListener('scroll', onScroll);
        host?.removeAttribute('data-page-scroller');
        scrolled = false;
      },
    };
  }

  function done() {
    if (busy) return;
    if (doneDisabled) {
      ondisabled?.();
      return;
    }
    ondone?.();
  }
</script>

<Sheet bind:open {detents} dismissible={!dirty} class="ao-form-sheet{scrolled ? ' fs-scrolled' : ''}" {onclose} {footer}>
  {#snippet header()}
    <div class="fs-head">
      <button class="fs-btn left" onpointerdown={stop} onclick={cancel}>Cancel</button>
      <h2 class="t-headline fs-title">{title}</h2>
      <div class="fs-right">
        {#if trailing}{@render trailing()}{/if}
        {#if !noDone}
          <button
            class="fs-btn right"
            class:off={doneDisabled}
            onpointerdown={stop}
            onclick={done}
            disabled={busy || (doneDisabled && !ondisabled)}
            aria-disabled={doneDisabled || busy}
            aria-busy={busy}
          >
            {#if busy}<Spinner size={18} />{:else}{doneLabel}{/if}
          </button>
        {:else if !trailing}
          <span class="fs-btn" aria-hidden="true"></span>
        {/if}
      </div>
    </div>
  {/snippet}
  <div class="fs-body" use:scroller>
    {@render children()}
  </div>
</Sheet>

<EditorActionSheet
  bind:open={confirmDiscard}
  message={discardMessage ?? 'Are you sure you want to discard your changes?'}
  actions={[{ label: 'Discard Changes', destructive: true, onclick: close }]}
  cancelLabel="Keep Editing"
/>

<style>
  /* grouped background (grey sheet / white cards in light, lighter cards in dark) comes from Sheet */
  /* Scroll-edge appearance (iOS): once the body scrolls, the header zone (grabber + bar) picks up
     the chrome material and a bottom hairline, so content no longer clips hard under a flat header.
     Both layers fade with opacity only. */
  :global(.ao-form-sheet > .grab-zone) {
    position: relative;
    isolation: isolate;
  }
  :global(.ao-form-sheet > .grab-zone)::before,
  :global(.ao-form-sheet > .grab-zone)::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    pointer-events: none;
    opacity: 0;
    transition: opacity var(--dur-ui, 0.2s) var(--ease-out);
  }
  :global(.ao-form-sheet > .grab-zone)::before {
    inset: 0;
    z-index: -1;
    background: var(--material-chrome);
  }
  :global(.ao-form-sheet > .grab-zone)::after {
    bottom: 0;
    height: 0.5px;
    background: var(--separator);
  }
  :global(.ao-form-sheet.fs-scrolled > .grab-zone)::before,
  :global(.ao-form-sheet.fs-scrolled > .grab-zone)::after {
    opacity: 1;
  }
  @media (prefers-reduced-motion: reduce) {
    :global(.ao-form-sheet > .grab-zone)::before,
    :global(.ao-form-sheet > .grab-zone)::after {
      transition: none;
    }
  }
  .fs-head {
    display: grid;
    grid-template-columns: minmax(84px, 1fr) auto minmax(84px, 1fr);
    align-items: center;
    min-height: 52px;
    padding: 0 var(--sp-2) var(--sp-2);
  }
  .fs-title {
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 52vw;
  }
  .fs-btn {
    min-height: 44px;
    min-width: 44px;
    padding: 0 var(--sp-3);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-body);
    color: var(--accent);
    display: inline-flex;
    align-items: center;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-ui, 0.2s) var(--ease-out);
  }
  .fs-btn:active {
    opacity: 0.5;
  }
  .left {
    justify-self: start;
  }
  .fs-right {
    justify-self: end;
    display: flex;
    align-items: center;
  }
  .right {
    font-weight: var(--w-semibold);
  }
  .right:disabled,
  .right.off {
    color: var(--label-4);
    cursor: default;
  }
  .fs-body {
    padding-bottom: var(--sp-8);
  }
</style>
