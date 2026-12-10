<!--
  iOS action sheet (UIAlertController .actionSheet): a short question, a stack of choices (one may be
  destructive or checked) and a separate Cancel. Used for "End chrome?" confirmations and quick
  choices such as priority. Slides up from the bottom (transform only), Esc / scrim cancels.
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  export interface SheetChoice {
    label: string;
    destructive?: boolean;
    checked?: boolean;
    icon?: IconName;
    disabled?: boolean;
    run: () => void;
  }
</script>

<script lang="ts">
  import { fade, fly } from 'svelte/transition';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    open?: boolean;
    title?: string;
    message?: string;
    choices: SheetChoice[];
    cancelLabel?: string;
  }
  let { open = $bindable(false), title, message, choices, cancelLabel = 'Cancel' }: Props = $props();

  const m = $derived(settings.reducedMotion ? 0 : 1);
  let panel = $state<HTMLDivElement>();
  $effect(() => {
    if (open) queueMicrotask(() => panel?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }));
  });

  function pick(c: SheetChoice) {
    if (c.disabled) return;
    haptic(c.destructive ? 'warning' : 'select');
    open = false;
    c.run();
  }
  function cancel() {
    haptic('light');
    open = false;
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }
</script>

<!-- capture phase so an Escape meant for this layer never also closes the sheet underneath -->
<svelte:window onkeydowncapture={open ? key : undefined} />

{#if open}
  <div class="as-layer" use:portal role="presentation">
    <button class="as-scrim" aria-label="Cancel" onclick={cancel} transition:fade={{ duration: 200 * m }}></button>
    <div class="as" role="dialog" aria-modal="true" aria-label={title ?? 'Choose an action'} bind:this={panel} transition:fly={{ y: 320, duration: 380 * m, opacity: 1 }}>
      <div class="group material">
        {#if title || message}
          <div class="head">
            {#if title}<p class="t">{title}</p>{/if}
            {#if message}<p class="m">{message}</p>{/if}
          </div>
        {/if}
        {#each choices as c (c.label)}
          <button class="opt" class:destructive={c.destructive} disabled={c.disabled} onclick={() => pick(c)} aria-pressed={c.checked}>
            {#if c.icon}<Icon name={c.icon} size={19} stroke={2} />{/if}
            <span>{c.label}</span>
            {#if c.checked}<span class="ck"><Icon name="check" size={17} stroke={2.6} /></span>{/if}
          </button>
        {/each}
      </div>
      <button class="cancel material" onclick={cancel}>{cancelLabel}</button>
    </div>
  </div>
{/if}

<style>
  .as-layer {
    position: fixed;
    inset: 0;
    z-index: var(--z-menu);
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .as-scrim {
    position: absolute;
    inset: 0;
    width: 100%;
    background: var(--scrim);
  }
  .as {
    position: relative;
    width: min(100%, 480px);
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 8px calc(8px + env(safe-area-inset-bottom));
  }
  .group,
  .cancel {
    border-radius: 14px;
    overflow: hidden;
  }
  /* thicker than the shared material: the busy, live-updating list underneath must not read
     through the title or the choices */
  .group.material {
    background: color-mix(in oklch, var(--surface) 90%, transparent);
    -webkit-backdrop-filter: blur(30px) saturate(1.8);
    backdrop-filter: blur(30px) saturate(1.8);
  }
  .cancel.material {
    background: var(--surface);
  }
  .head {
    padding: 14px 20px 12px;
    text-align: center;
    border-bottom: 0.5px solid var(--separator);
  }
  .t {
    margin: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .m {
    margin: 4px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .opt,
  .cancel {
    position: relative;
    width: 100%;
    min-height: 57px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font-size: var(--fs-title3);
    color: var(--accent);
  }
  .opt + .opt {
    border-top: 0.5px solid var(--separator);
  }
  .opt:active,
  .cancel:active,
  .opt:focus-visible,
  .cancel:focus-visible {
    background: var(--fill);
    outline: none;
  }
  .opt.destructive {
    color: var(--bad);
  }
  .opt:disabled {
    color: var(--label-4);
  }
  .ck {
    position: absolute;
    right: 20px;
    display: grid;
  }
  .cancel {
    font-weight: var(--w-semibold);
  }
</style>
