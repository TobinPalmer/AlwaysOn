<!--
  The user's quick phrases as a horizontally scrolling chip row with soft edge fades (the right
  edge fades while there's more to see, the left once scrolled). Tap inserts; long-press (or
  right-click) a chip → Edit / Move Earlier / Move Later / Delete; the trailing "Add" chip adds one.
  Persisted through the `phrases` store (agent-side when available).
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { toast } from '$lib/core/toast.svelte.js';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { MAX_PHRASE, phrases, type PhraseKind } from './phrases.svelte.js';
  import type { Snippet } from 'svelte';

  interface Props {
    kind: PhraseKind;
    onpick: (text: string) => void;
    /** chips rendered before the phrases (e.g. the AI "Write It" chip); give them class="chip" */
    lead?: Snippet;
  }
  let { kind, onpick, lead }: Props = $props();

  const list = $derived(phrases.list[kind]);
  $effect(() => {
    phrases.sync();
  });

  // ---------------------------------------------------------------- edge fades
  let row = $state<HTMLDivElement>();
  let fadeL = $state(false);
  let fadeR = $state(true);
  function measure() {
    if (!row) return;
    fadeL = row.scrollLeft > 4;
    fadeR = row.scrollLeft + row.clientWidth < row.scrollWidth - 4;
  }
  $effect(() => {
    void list.length;
    if (!row) return;
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    requestAnimationFrame(measure);
    return () => ro.disconnect();
  });

  // ---------------------------------------------------------------- add / edit
  let open = $state(false);
  let editing = $state<string | null>(null);
  let value = $state('');
  let input = $state<HTMLInputElement>();

  async function startAdd() {
    editing = null;
    value = '';
    open = true;
    await tick();
    setTimeout(() => input?.focus(), 260);
  }
  async function startEdit(p: string) {
    editing = p;
    value = p;
    open = true;
    await tick();
    setTimeout(() => input?.select(), 260);
  }
  function save() {
    const t = value.trim();
    if (!t) return;
    if (editing !== null) phrases.edit(kind, editing, t);
    else phrases.add(kind, t);
    open = false;
    if (editing === null) requestAnimationFrame(() => row?.scrollTo({ left: 0, behavior: 'smooth' }));
  }
  function remove(p: string) {
    const prev = [...list];
    phrases.remove(kind, p);
    toast.undo('Phrase deleted', () => phrases.set(kind, prev));
  }

  const items = (p: string, i: number) => [
    { label: 'Edit', icon: 'edit' as const, run: () => startEdit(p) },
    { label: 'Move Earlier', icon: 'chevron-left' as const, disabled: i === 0, run: () => phrases.move(kind, p, -1) },
    { label: 'Move Later', icon: 'chevron-right' as const, disabled: i === list.length - 1, run: () => phrases.move(kind, p, 1) },
    { label: 'Delete', icon: 'trash' as const, destructive: true, run: () => remove(p) },
  ];
</script>

<div class="wrap" class:fl={fadeL} class:fr={fadeR}>
  <div class="chips" role="group" aria-label="Your phrases — long-press to edit" bind:this={row} onscroll={measure}>
    {@render lead?.()}
    {#each list as p, i (p)}
      <ContextMenu items={items(p, i)} title={p}>
        <Pressable class="chip" haptic="select" onclick={() => onpick(p)}>{p}</Pressable>
      </ContextMenu>
    {/each}
    <Pressable class="chip add" onclick={startAdd} label="Add a phrase">
      <Icon name="plus" size={15} stroke={2.4} /><span>{list.length ? 'Add' : 'Add a Phrase'}</span>
    </Pressable>
    <span class="tail" aria-hidden="true"></span>
  </div>
</div>

<Sheet bind:open title={editing !== null ? 'Edit Phrase' : 'New Phrase'} detents={['auto']}>
  <form
    class="pform"
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <label class="pfield surface">
      <span class="sr">Phrase</span>
      <input
        bind:this={input}
        bind:value
        maxlength={MAX_PHRASE}
        placeholder={kind === 'speak' ? 'e.g. Five minutes to bedtime!' : kind === 'attention' ? 'e.g. Look at your phone!' : 'e.g. Pick me up at the station'}
        enterkeyhint="done"
        autocomplete="off"
      />
      <span class="pcount t-footnote">{value.length}/{MAX_PHRASE}</span>
    </label>
    <p class="phint t-footnote">Tap a phrase to use it. Long-press to edit, reorder or delete.</p>
    <div class="pacts">
      {#if editing !== null}
        <Button variant="gray" size="lg" icon="trash" onclick={() => ((open = false), remove(editing!))}>Delete</Button>
      {/if}
      <Button full size="lg" icon="check" disabled={!value.trim() || value.trim() === editing} onclick={save}>
        {editing !== null ? 'Save' : 'Add Phrase'}
      </Button>
    </div>
  </form>
</Sheet>

<style>
  .wrap {
    --fl: 0px;
    --fr: 0px;
    margin: var(--sp-3) calc(-1 * var(--margin)) var(--sp-4);
    -webkit-mask-image: linear-gradient(90deg, transparent 0, black var(--fl), black calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, black var(--fl), black calc(100% - var(--fr)), transparent 100%);
  }
  .wrap.fl {
    --fl: 28px;
  }
  .wrap.fr {
    --fr: 40px;
  }
  .chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 6px var(--margin);
    scroll-padding-inline: var(--margin);
    overscroll-behavior-x: contain;
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips > :global(*) {
    flex-shrink: 0;
  }
  .tail {
    width: 8px;
  }
  .chips :global(.chip) {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  /* 44px hit area on a 36px chip */
  .chips :global(.chip)::before {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .chips :global(.chip:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .chips :global(.chip.add) {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--separator);
    color: var(--accent);
  }
  .chips :global(.chip.ai) {
    color: var(--accent);
  }
  .chips :global(.chip.ai.on) {
    background: var(--accent-soft);
  }
  :global([data-theme='light']) .chips :global(.chip:not(.add)) {
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
  }

  .pform {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .pfield {
    display: flex;
    align-items: center;
    gap: 8px;
    border-radius: var(--r-card);
    padding: 0 var(--card-pad);
    min-height: 52px;
  }
  /* keyboard / switch-control focus: ring the whole field (the input itself is borderless);
     browsers without :has() ring the input instead */
  .pfield {
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .pfield:has(input:focus-visible) {
    box-shadow: 0 0 0 2px var(--focus);
  }
  .pfield input:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 4px;
    border-radius: 6px;
  }
  /* transparent, not removed: forced-colors (High Contrast) still draws it */
  @supports selector(:has(*)) {
    .pfield input:focus-visible {
      outline-color: transparent;
    }
  }
  .pfield input {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    border: 0;
    background: transparent;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
  }
  .pfield input::placeholder {
    color: var(--label-3);
  }
  .pcount {
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .phint {
    margin: 0 var(--sp-2);
    color: var(--label-2);
  }
  .pacts {
    display: flex;
    gap: var(--sp-3);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
