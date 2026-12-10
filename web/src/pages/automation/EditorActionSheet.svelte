<!--
  iOS action sheet: a grouped stack of choices that slides up over everything (sheets included),
  with a separate Cancel button. Used for "Discard Changes?" and "Delete Automation?".
    <EditorActionSheet bind:open message="…" actions={[{ label: 'Discard Changes', destructive: true, onclick: discard }]} cancelLabel="Keep Editing" />
  Tapping the scrim or pressing Escape cancels.
-->
<script lang="ts" module>
  export interface SheetAction {
    label: string;
    destructive?: boolean;
    onclick: () => void;
  }
</script>

<script lang="ts">
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    open?: boolean;
    title?: string;
    message?: string;
    actions: SheetAction[];
    cancelLabel?: string;
    oncancel?: () => void;
  }
  let { open = $bindable(false), title, message, actions, cancelLabel = 'Cancel', oncancel }: Props = $props();

  let mounted = $state(false);
  let shown = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelEl = $state<HTMLButtonElement>();

  $effect(() => {
    clearTimeout(timer);
    if (open) {
      mounted = true;
      requestAnimationFrame(() => requestAnimationFrame(() => (shown = true)));
      setTimeout(() => cancelEl?.focus({ preventScroll: true }), 60);
    } else if (mounted) {
      shown = false;
      timer = setTimeout(() => (mounted = false), 320);
    }
  });

  function cancel() {
    haptic('light');
    open = false;
    oncancel?.();
  }
  function choose(a: SheetAction) {
    haptic(a.destructive ? 'medium' : 'select');
    open = false;
    a.onclick();
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      cancel();
    }
  }
  // keep pointer events from reaching the sheet underneath (its drag handlers listen on window/document)
  const stop = (e: Event) => e.stopPropagation();
</script>

{#if mounted}
  <div class="as-root" class:shown use:portal role="presentation" onkeydown={onKey} onpointerdown={stop}>
    <button class="as-scrim" aria-label={cancelLabel} tabindex="-1" onclick={cancel}></button>
    <div class="as-panel" role="alertdialog" aria-modal="true" aria-label={title ?? message ?? 'Choose an action'}>
      <div class="as-group">
        {#if title || message}
          <div class="as-head">
            {#if title}<p class="as-title">{title}</p>{/if}
            {#if message}<p class="as-msg">{message}</p>{/if}
          </div>
        {/if}
        {#each actions as a (a.label)}
          <button class="as-btn" class:destructive={a.destructive} onclick={() => choose(a)}>{a.label}</button>
        {/each}
      </div>
      <button bind:this={cancelEl} class="as-btn as-cancel" onclick={cancel}>{cancelLabel}</button>
    </div>
  </div>
{/if}

<style>
  .as-root {
    position: fixed;
    inset: 0;
    z-index: var(--z-menu);
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
  }
  .as-scrim {
    position: absolute;
    inset: 0;
    border: 0;
    padding: 0;
    background: rgb(0 0 0 / 0.36);
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
    cursor: default;
    -webkit-tap-highlight-color: transparent;
  }
  .as-panel {
    position: relative;
    width: min(100%, 480px);
    padding: 0 var(--sp-2) calc(var(--sp-2) + env(safe-area-inset-bottom, 0px));
    display: grid;
    gap: var(--sp-2);
    transform: translateY(calc(110% * var(--dur-move)));
    opacity: 0;
    transition:
      transform var(--dur-sheet) var(--ease-sheet),
      opacity var(--dur-fast) var(--ease-out);
  }
  .shown .as-scrim {
    opacity: 1;
  }
  .shown .as-panel {
    transform: none;
    opacity: 1;
  }
  .as-group,
  .as-cancel {
    border-radius: 14px;
    overflow: hidden;
    background: color-mix(in oklab, var(--surface-2) 88%, transparent);
    -webkit-backdrop-filter: blur(30px) saturate(1.6);
    backdrop-filter: blur(30px) saturate(1.6);
  }
  .as-head {
    padding: var(--sp-3) var(--sp-4);
    text-align: center;
    display: grid;
    gap: 2px;
  }
  .as-title {
    margin: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .as-msg {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
  }
  .as-btn {
    display: block;
    width: 100%;
    min-height: 57px;
    border: 0;
    padding: 0 var(--sp-4);
    background: transparent;
    font: inherit;
    font-size: var(--fs-title3);
    font-weight: var(--w-regular);
    color: var(--accent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    position: relative;
  }
  .as-group > * + * {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .as-btn::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--label);
    opacity: 0;
    transition: opacity var(--dur-press, 0.12s) var(--ease-out);
    pointer-events: none;
  }
  .as-btn:active::after {
    opacity: 0.08;
  }
  .as-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
  .destructive {
    color: var(--bad);
  }
  /* Cancel is the bold one on iOS; its weight is fixed and never changes on press */
  .as-cancel {
    font-weight: var(--w-semibold);
  }
</style>
