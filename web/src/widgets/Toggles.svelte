<!--
  Quick Controls: the user's pick of Control-tab controls as Control-Center circles — 4 in a 2×2 at
  small (half column), 8 in a 4×2 at medium/large. Same catalogue, icons, tints and captions as the
  Control tab (core/control/tiles.ts → QCS, ctl.svelte.ts → qcItem), so Keep Awake is the cup there
  and here, Silent is the leaf, and every circle says its state underneath (On / Off / 42% / Until 10 PM).
  "Edit" in the header opens the picker sheet (QcEditSheet; saved per device). Sleep / Display Off go
  through the same hold-to-confirm PowerSheet as Control. Optimistic: flips now, rolls back with a toast.
  Demo/screenshot param: home?qcedit=1 opens the picker.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import PowerSheet from '$pages/core/control/PowerSheet.svelte';
  import QcEditSheet from '$pages/core/control/QcEditSheet.svelte';
  import { ctl, qcItem, runQc, type SheetOp } from '$pages/core/control/ctl.svelte.js';
  import { qcPrefs, qcEditor } from '$pages/core/control/qc.svelte.js';
  import { boost } from '$pages/core/control/boost.svelte.js';
  import { quick } from '$pages/core/control/quick.svelte.js';
  import { QC, QC_COUNT, type QcSize } from '$pages/core/control/tiles';
  import { caps } from '$lib/core/session.svelte.js';
  import type { WidgetProps } from './index';

  let { size = 'medium', params = {} }: WidgetProps = $props();

  const qsize = $derived<QcSize>(size === 'small' ? 'small' : 'medium');
  const ids = $derived(qcPrefs.get(qsize).filter((id) => !QC[id].cap || ctl.has(QC[id].cap!)).slice(0, QC_COUNT[qsize]));

  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });
  const items = $derived(ids.map((id) => qcItem(id, now)));

  // DND / Night Light / Fan Boost aren't live topics: fetch once when one of them is on the widget
  $effect(() => {
    if (ids.includes('dnd') || ids.includes('night')) void quick.load((c) => ctl.has(c));
    if (ids.includes('boost')) void boost.refresh();
  });

  let editOpen = $state(untrack(() => params.qcedit === '1'));
  // Home's long-press menu → "Edit Controls"
  const seen = untrack(() => qcEditor.requested);
  $effect(() => {
    if (qcEditor.requested > seen) editOpen = true;
  });
  let sheetOpen = $state(false);
  let sheetOp = $state<SheetOp>('sleep');
  function confirm(op: SheetOp) {
    if (ctl.busyOp) return;
    sheetOp = op;
    sheetOpen = true;
  }
</script>

<Card title="Quick Controls" icon="control" tint="accent" class={qsize === 'small' ? 'half' : ''}>
  {#snippet accessory()}
    <Button variant="plain" size="sm" label="Edit Quick Controls" onclick={() => (editOpen = true)}>Edit</Button>
  {/snippet}
  <div class="qc {qsize}" role="group" aria-label="Quick controls">
    {#each items as q (q.id)}
      <Pressable class="cq" label={q.label} pressed={q.toggle ? q.on : undefined} haptic={q.toggle ? 'select' : 'medium'} disabled={q.disabled} onclick={() => runQc(q.id, confirm)}>
        <span class="cb {q.on ? `on ${q.tint}` : ''}">
          {#if q.busy}<Spinner size={18} />{:else}<Icon name={q.icon} size={20} stroke={2} />{/if}
        </span>
        <span class="cap" aria-hidden="true"><b>{q.name}</b><span class="st num">{q.state}</span></span>
      </Pressable>
    {:else}
      <p class="empty">No controls. Tap Edit to add some.</p>
    {/each}
  </div>
</Card>

<QcEditSheet bind:open={editOpen} size={qsize} />
<PowerSheet
  bind:open={sheetOpen}
  op={sheetOp}
  awake={ctl.awake}
  wol={caps.known && caps.has('wol')}
  mining={ctl.minerRunning}
  scheduled={ctl.sched}
  onrun={(op, d) => ctl.runPower(op, d)}
  onkeepawake={() => ctl.setAwake(true)}
/>

<style>
  .qc {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    row-gap: 6px;
    margin: -4px -6px -6px;
  }
  .qc.small {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .qc :global(.cq) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    min-width: 0;
    padding: 6px 2px;
    border-radius: 14px;
  }
  .qc :global(.cq[aria-disabled='true']) {
    opacity: 0.45;
  }
  .cb {
    width: 48px;
    height: 48px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    flex: none;
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .cb.on.warn {
    background: var(--warn);
    color: oklch(0.22 0.04 70);
  }
  .cb.on.bad {
    background: var(--bad);
    color: oklch(0.99 0 0);
  }
  .cb.on.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .cb.on.good {
    background: var(--good);
    color: oklch(0.2 0.03 150);
  }
  .cb.on.cool {
    background: var(--cool);
    color: oklch(0.2 0.03 230);
  }
  .cap {
    display: flex;
    flex-direction: column;
    align-items: center;
    max-width: 100%;
    line-height: 1.2;
    font-size: var(--fs-caption2);
    text-align: center;
  }
  .cap b,
  .cap .st {
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cap b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .cap .st {
    color: var(--label-2);
  }
  .empty {
    grid-column: 1 / -1;
    padding: 12px 8px;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
</style>
