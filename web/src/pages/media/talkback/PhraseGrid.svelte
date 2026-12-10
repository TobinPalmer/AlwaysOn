<!--
  Saved quick phrases as filled pills. Tap to speak; long-press for Speak / Edit / Rearrange /
  Delete. Edit mode (header "Edit" → "Done", or "Rearrange" in the menu): pills jiggle, show a red
  delete badge, drag to reorder (live reflow with FLIP), tap to edit the text. Keyboard: in edit
  mode, Alt+←/→ moves the focused phrase, Delete removes it, Enter edits it.
    <PhraseGrid {phrases} speaking={…} bind:editing onspeak={…} onedit={…} onadd={…} />
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { Phrases } from './stores.svelte.js';

  interface Props {
    phrases: Phrases;
    /** the phrase being spoken right now */
    speaking?: string | null;
    editing?: boolean;
    onspeak: (p: string) => void;
    onedit: (i: number, text: string) => void;
    onadd: () => void;
  }
  let { phrases, speaking = null, editing = $bindable(false), onspeak, onedit, onadd }: Props = $props();

  // ---------------------------------------------------------------- drag to reorder
  type Drag = { p: string; id: number; sx: number; sy: number; gx: number; gy: number; active: boolean; lastHit: string | null };
  let drag = $state<Drag | null>(null);
  let order = $state<string[]>([]);
  let tx = $state(0);
  let ty = $state(0);
  let grid = $state<HTMLDivElement>();
  const els: Record<string, HTMLElement> = {};
  const list = $derived(drag?.active ? order : phrases.list);
  const flipMs = $derived(settings.reducedMotion ? 0 : 220);

  function pdown(e: PointerEvent, p: string) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.del')) return;
    const el = els[p];
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    drag = { p, id: e.pointerId, sx: e.clientX, sy: e.clientY, gx: e.clientX - r.left, gy: e.clientY - r.top, active: false, lastHit: null };
  }

  function place(e: PointerEvent) {
    const d = drag;
    const el = d && els[d.p];
    if (!d || !el || !grid) return;
    const g = grid.getBoundingClientRect();
    tx = e.clientX - g.left - d.gx - el.offsetLeft;
    ty = e.clientY - g.top - d.gy - el.offsetTop;
  }

  async function pmove(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.id || !grid) return;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 6) return;
      order = [...phrases.list];
      d.active = true;
      haptic('medium');
    }
    place(e);
    // hit-test the dragged pill's centre against the other pills' layout boxes
    const el = els[d.p];
    const g = grid.getBoundingClientRect();
    const cx = e.clientX - g.left - d.gx + el.offsetWidth / 2;
    const cy = e.clientY - g.top - d.gy + el.offsetHeight / 2;
    let hit: string | null = null;
    for (const q of order) {
      const o = els[q];
      if (q === d.p || !o) continue;
      if (cx >= o.offsetLeft && cx <= o.offsetLeft + o.offsetWidth && cy >= o.offsetTop && cy <= o.offsetTop + o.offsetHeight) hit = q;
    }
    if (hit === d.lastHit) return;
    d.lastHit = hit;
    if (!hit) return;
    const from = order.indexOf(d.p);
    const to = order.indexOf(hit);
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, d.p);
    order = next;
    haptic('select');
    await tick();
    place(e);
  }

  function pup(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    drag = null;
    tx = ty = 0;
    if (d.active) {
      phrases.setOrder(order);
      haptic('light');
    } else if (e.type === 'pointerup') {
      const i = phrases.list.indexOf(d.p);
      if (i >= 0) onedit(i, d.p);
    }
  }

  function keys(e: KeyboardEvent, i: number) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onedit(i, phrases.list[i]);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(i);
    } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const p = phrases.list[i];
      phrases.move(i, e.key === 'ArrowLeft' ? -1 : 1);
      haptic('select');
      void tick().then(() => els[p]?.focus());
    }
  }

  function remove(i: number) {
    haptic('medium');
    phrases.remove(i);
    if (!phrases.list.length) editing = false;
  }

  function menu(i: number) {
    return [
      { label: 'Speak', icon: 'volume' as IconName, run: () => onspeak(phrases.list[i]) },
      { label: 'Edit…', icon: 'edit' as IconName, run: () => onedit(i, phrases.list[i]) },
      { label: 'Rearrange', icon: 'drag-handle' as IconName, disabled: phrases.list.length < 2, run: () => (editing = true) },
      { label: 'Delete', icon: 'trash' as IconName, destructive: true, run: () => phrases.remove(i) },
    ];
  }
</script>

<div class="quick" class:editing bind:this={grid} role="list" aria-label="Quick phrases">
  {#each list as p, i (p)}
    <div class="item" role="listitem" animate:flip={{ duration: drag?.active && drag.p === p ? 0 : flipMs }}>
      {#if editing}
        <div
          class="tb-phrase edit"
          class:dragging={drag?.active && drag.p === p}
          style:--d="{(i % 3) * -0.09}s"
          style:transform={drag?.active && drag.p === p ? `translate(${tx}px, ${ty}px) scale(1.06)` : undefined}
          bind:this={els[p]}
          role="button"
          tabindex="0"
          aria-roledescription="reorderable phrase"
          aria-label="{p}. Drag to reorder, tap to edit"
          onpointerdown={(e) => pdown(e, p)}
          onpointermove={pmove}
          onpointerup={pup}
          onpointercancel={pup}
          onkeydown={(e) => keys(e, i)}
        >
          {p}
          <button class="del" aria-label="Delete “{p}”" onclick={() => remove(i)} onpointerdown={(e) => e.stopPropagation()}>
            <Icon name="minus" size={13} stroke={3} />
          </button>
        </div>
      {:else}
        <ContextMenu items={menu(i)} title={p}>
          <Pressable class="tb-phrase {speaking === p ? 'busy' : ''}" label="Say “{p}”" onclick={() => onspeak(p)}>
            {#if speaking === p}<Icon name="speaker-wave" size={15} stroke={2} />{/if}{p}
          </Pressable>
        </ContextMenu>
      {/if}
    </div>
  {/each}
  {#if !drag?.active}
    <div class="item" role="listitem">
      <Pressable class="tb-phrase add" label="Add a phrase" onclick={onadd}>
        <Icon name="plus" size={16} stroke={2.4} />{phrases.list.length ? 'Add' : 'Add a phrase'}
      </Pressable>
    </div>
  {/if}
</div>

<style>
  .quick {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    pointer-events: auto;
  }
  .item {
    display: flex;
  }
  .quick .item :global(.tb-phrase) {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .quick .item :global(.tb-phrase.busy) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .quick .item :global(.tb-phrase.add) {
    padding: 0 16px 0 13px;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .edit {
    touch-action: none;
    cursor: grab;
    animation: jiggle 0.32s ease-in-out infinite alternate;
    animation-delay: var(--d, 0s);
    transition: box-shadow 160ms var(--ease-out);
  }
  .edit:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .edit.dragging {
    z-index: 5;
    cursor: grabbing;
    animation: none;
    background: var(--surface-2);
    box-shadow:
      0 10px 28px oklch(0 0 0 / 0.28),
      0 0 0 1px var(--separator);
  }
  @keyframes jiggle {
    from {
      transform: rotate(-1.2deg);
    }
    to {
      transform: rotate(1.2deg);
    }
  }
  .del {
    position: absolute;
    top: -6px;
    left: -6px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 2px solid var(--surface);
    border-radius: 50%;
    background: var(--bad);
    color: #fff;
    cursor: pointer;
    box-sizing: content-box;
  }
  .del::after {
    content: '';
    position: absolute;
    inset: -11px;
    border-radius: 50%;
  }
  @media (prefers-reduced-motion: reduce) {
    .edit {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .edit {
    animation: none;
  }
</style>
