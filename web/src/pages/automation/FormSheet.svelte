<!--
  Form sheet for the builders: iOS modal-sheet chrome (Cancel · Title · Done) over an
  inset-grouped background, so ListGroups and blocks read as cards inside the sheet.
  While `dirty`, swipe-to-dismiss is disabled and Cancel asks once more ("Discard").
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { haptic } from '$lib/core/haptics';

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
    footer?: Snippet;
    children: Snippet;
  }
  let { open = $bindable(false), title, doneLabel = 'Done', doneDisabled = false, busy = false, dirty = false, detents = ['large'], noDone = false, ondone, onclose, footer, children }: Props = $props();

  let confirmDiscard = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (e: PointerEvent) => e.stopPropagation();

  $effect(() => {
    if (!open) confirmDiscard = false;
  });

  function cancel() {
    if (dirty && !confirmDiscard) {
      confirmDiscard = true;
      haptic('warning');
      clearTimeout(timer);
      timer = setTimeout(() => (confirmDiscard = false), 3200);
      return;
    }
    haptic('light');
    open = false;
    onclose?.();
  }

  function done() {
    if (doneDisabled || busy) return;
    ondone?.();
  }
</script>

<Sheet bind:open {detents} dismissible={!dirty} class="ao-form-sheet" {onclose} {footer}>
  {#snippet header()}
    <div class="fs-head">
      <button class="fs-btn left" class:discard={confirmDiscard} onpointerdown={stop} onclick={cancel}>
        {confirmDiscard ? 'Discard' : 'Cancel'}
      </button>
      <h2 class="t-headline fs-title">{title}</h2>
      {#if !noDone}
        <button class="fs-btn right" onpointerdown={stop} onclick={done} disabled={doneDisabled || busy} aria-busy={busy}>
          {#if busy}<Spinner size={18} />{:else}{doneLabel}{/if}
        </button>
      {:else}
        <span class="fs-btn" aria-hidden="true"></span>
      {/if}
    </div>
  {/snippet}
  <div class="fs-body">
    {@render children()}
  </div>
</Sheet>

<style>
  /* grouped background: light = grey sheet / white cards; dark = elevated sheet / lighter cards */
  :global(.sheet-root .panel.ao-form-sheet.ao-form-sheet) {
    background: var(--bg);
  }
  :global([data-theme='dark'] .sheet-root .panel.ao-form-sheet.ao-form-sheet),
  :global(:root:not([data-theme='light']) .sheet-root .panel.ao-form-sheet.ao-form-sheet) {
    background: var(--surface);
  }
  :global([data-theme='dark'] .ao-form-sheet .surface),
  :global(:root:not([data-theme='light']) .ao-form-sheet .surface) {
    background: var(--surface-2);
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
  .right {
    justify-self: end;
    font-weight: var(--w-semibold);
  }
  .right:disabled {
    color: var(--label-4);
    cursor: default;
  }
  .discard {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .fs-body {
    padding-bottom: var(--sp-8);
  }
</style>
