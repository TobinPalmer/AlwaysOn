<!--
  "Edit Controls" for Home's Quick Controls widget: pick which 4 (small) or 8 (medium) controls show,
  from the same catalogue as the Control tab (tiles.ts → QCS). Included controls can be reordered with
  the arrow buttons (keyboard/VoiceOver friendly) or removed with ⊖; "More Controls" adds with ⊕ while
  there's room. Saved per device (qc.svelte.ts → localStorage) as you go; Reset restores the default set.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { QC, QCS, QC_COUNT, type QcId, type QcSize } from './tiles';
  import { qcPrefs } from './qc.svelte.js';
  import { ctl } from './ctl.svelte.js';

  interface Props {
    open?: boolean;
    size: QcSize;
  }
  let { open = $bindable(false), size }: Props = $props();

  const max = $derived(QC_COUNT[size]);
  const ok = (id: QcId) => !QC[id].cap || ctl.has(QC[id].cap!);
  const picked = $derived(qcPrefs.get(size).filter(ok));
  const more = $derived(QCS.filter((q) => ok(q.id) && !picked.includes(q.id)));
  const full = $derived(picked.length >= max);
  let live = $state('');

  function remove(id: QcId) {
    haptic('light');
    qcPrefs.set(size, picked.filter((p) => p !== id));
    live = `${QC[id].title} removed`;
  }
  function add(id: QcId) {
    if (full) return;
    haptic('select');
    qcPrefs.set(size, [...picked, id]);
    live = `${QC[id].title} added`;
  }
  function move(id: QcId, d: -1 | 1) {
    const i = picked.indexOf(id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= picked.length) return;
    const next = [...picked];
    [next[i], next[j]] = [next[j], next[i]];
    haptic('tick');
    qcPrefs.set(size, next);
    live = `${QC[id].title} moved to position ${j + 1} of ${next.length}`;
  }
  function reset() {
    haptic('select');
    qcPrefs.reset(size);
    live = 'Default controls restored';
  }
</script>

<Sheet bind:open title="Quick Controls" subtitle="{size === 'small' ? 'Small' : 'Medium'} widget · {max} controls" detents={['large']} closeButton>
  <ListGroup header="Included · {picked.length} of {max}" footer={picked.length < max ? `Add ${max - picked.length} more to fill the widget.` : undefined}>
    {#each picked as id, i (id)}
      {@const q = QC[id]}
      <div class="row">
        <button class="pm minus" aria-label="Remove {q.title}" onclick={() => remove(id)}><Icon name="minus" size={13} stroke={3} /></button>
        <span class="chip" aria-hidden="true"><Icon name={q.icon} size={17} stroke={2} /></span>
        <span class="tx"><span class="t">{q.title}</span><span class="s">{q.blurb}</span></span>
        <span class="mv">
          <button aria-label="Move {q.title} earlier" disabled={i === 0} onclick={() => move(id, -1)}><Icon name="chevron-up" size={16} stroke={2.4} /></button>
          <button aria-label="Move {q.title} later" disabled={i === picked.length - 1} onclick={() => move(id, 1)}><Icon name="chevron-down" size={16} stroke={2.4} /></button>
        </span>
      </div>
    {:else}
      <p class="empty">No controls yet. Add some below.</p>
    {/each}
  </ListGroup>

  {#if more.length}
    <ListGroup header="More Controls" footer={full ? 'The widget is full. Remove one to add another.' : undefined}>
      {#each more as q (q.id)}
        <div class="row" class:dim={full}>
          <button class="pm plus" aria-label="Add {q.title}" disabled={full} onclick={() => add(q.id)}><Icon name="plus" size={13} stroke={3} /></button>
          <span class="chip" aria-hidden="true"><Icon name={q.icon} size={17} stroke={2} /></span>
          <span class="tx"><span class="t">{q.title}</span><span class="s">{q.blurb}</span></span>
        </div>
      {/each}
    </ListGroup>
  {/if}

  <div class="reset">
    <Button variant="plain" size="sm" disabled={qcPrefs.isDefault(size)} onclick={reset}>Reset to Default</Button>
  </div>
  <p class="sr-only" aria-live="polite">{live}</p>
</Sheet>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 6px 8px 6px 6px;
  }
  .row + .row {
    border-top: 0.5px solid var(--separator);
  }
  .row.dim .chip,
  .row.dim .tx {
    opacity: 0.5;
  }
  .pm {
    position: relative;
    flex: none;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border-radius: 50%;
  }
  .pm::before {
    content: '';
    position: absolute;
    inset: 11px;
    border-radius: 50%;
  }
  .pm :global(svg) {
    position: relative;
    color: oklch(0.99 0 0);
  }
  .minus::before {
    background: var(--bad);
  }
  .plus::before {
    background: var(--good);
  }
  .plus:disabled::before {
    background: var(--fill);
  }
  .plus:disabled :global(svg) {
    color: var(--label-3);
  }
  .chip {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .t {
    font-size: var(--fs-body);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mv {
    flex: none;
    display: flex;
  }
  .mv button {
    width: 40px;
    height: 44px;
    display: grid;
    place-items: center;
    color: var(--label-2);
    border-radius: 10px;
  }
  .mv button:disabled {
    color: var(--label-4);
  }
  .empty {
    padding: 16px;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .reset {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-2);
  }
</style>
