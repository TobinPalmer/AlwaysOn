<!--
  Add / edit a quick phrase. Saved on this device (localStorage ao.talkback.phrases).
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { Phrases } from './stores.svelte.js';

  interface Props {
    open: boolean;
    phrases: Phrases;
    /** index being edited, or null to add */
    index: number | null;
    /** starting text */
    text: string;
  }
  let { open = $bindable(), phrases, index, text }: Props = $props();

  let value = $state('');
  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (!open) return;
    value = text;
    void tick().then(() => setTimeout(() => input?.focus({ preventScroll: true }), 280));
  });

  const editing = $derived(index != null);
  const valid = $derived(value.trim().length > 0 && (!editing || value.trim() !== phrases.list[index ?? -1]));

  function save(e?: Event) {
    e?.preventDefault();
    if (!valid) return;
    const ok = editing ? (phrases.update(index!, value), true) : phrases.add(value);
    if (!ok) return;
    haptic('success');
    open = false;
  }
  function remove() {
    if (index == null) return;
    open = false;
    phrases.remove(index);
  }
</script>

<Sheet bind:open title={editing ? 'Edit phrase' : 'New phrase'} subtitle="Tap it any time to say it on your PC">
  <form class="body" onsubmit={save}>
    <input bind:this={input} bind:value placeholder="e.g. Dinner’s ready!" maxlength="120" enterkeyhint="done" autocomplete="off" aria-label="Phrase" />
    <p class="count">{value.length}/120</p>
    <Button variant="filled" size="lg" full disabled={!valid} onclick={() => save()}>{editing ? 'Save' : 'Add phrase'}</Button>
    {#if editing}
      <Button variant="plain" full icon="trash" class="del" onclick={remove}>Delete phrase</Button>
    {:else if phrases.list.length < 3}
      <Button variant="plain" full onclick={() => (phrases.reset(), (open = false))}>Restore the suggested phrases</Button>
    {/if}
  </form>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-5);
  }
  input {
    height: 52px;
    padding: 0 var(--sp-4);
    border: 0;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    outline: none;
    box-shadow: var(--shadow-card);
  }
  input:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .count {
    margin: -4px var(--sp-2) 0;
    text-align: right;
    font-size: var(--fs-caption1);
    font-variant-numeric: tabular-nums;
    color: var(--label-3);
  }
  .body :global(.del) {
    color: var(--bad);
  }
</style>
