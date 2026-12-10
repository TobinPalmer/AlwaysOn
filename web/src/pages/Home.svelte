<!--
  Home: AI briefing on top, then a two-column widget grid (full + half widgets, dense packing).
  Long-press any widget (or tap Edit) → jiggle mode: drag to reorder, minus to hide, "Add widgets"
  list to bring them back. Layout persists in settings.widgets. Pull down opens the command bar.
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, scale } from 'svelte/transition';
  import { tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { WIDGETS, DEFAULT_ORDER, widgetById } from '$widgets/index';
  import { settings } from '$lib/core/settings.svelte';
  import { session, caps } from '$lib/core/session.svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { haptic } from '$lib/core/haptics';
  import { dayDate } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  // ------------------------------------------------------------------ layout model
  const saved = $derived(settings.current.widgets);
  const order = $derived.by(() => {
    const o = (saved?.order ?? DEFAULT_ORDER).filter((id) => widgetById.has(id));
    for (const id of DEFAULT_ORDER) if (!o.includes(id)) o.push(id);
    return o;
  });
  const hidden = $derived(new Set(saved?.hidden ?? []));
  const available = (id: string) => {
    const w = widgetById.get(id);
    return !!w && (!w.cap || !caps.known || caps.has(w.cap));
  };
  const visible = $derived(order.filter((id) => !hidden.has(id) && available(id)));
  const hiddenList = $derived(order.filter((id) => hidden.has(id) && available(id)));

  let dragOrder = $state<string[] | null>(null);
  const shown = $derived(dragOrder ?? visible);

  function save(nextVisible: string[], nextHidden: string[]) {
    const rest = order.filter((id) => !nextVisible.includes(id));
    settings.set('widgets', { order: [...nextVisible, ...rest], hidden: nextHidden });
  }

  // ------------------------------------------------------------------ edit mode
  let editing = $state(false);
  let entered = $state(false);
  $effect(() => {
    const t = setTimeout(() => (entered = true), 900);
    return () => clearTimeout(t);
  });

  function startEditing() {
    if (editing) return;
    haptic('medium');
    editing = true;
  }
  function stopEditing() {
    editing = false;
    haptic('light');
  }
  function hide(id: string) {
    haptic('light');
    save(
      visible.filter((v) => v !== id),
      [...(saved?.hidden ?? []), id],
    );
  }
  function unhide(id: string) {
    haptic('select');
    save(
      [...visible, id],
      (saved?.hidden ?? []).filter((h) => h !== id),
    );
  }

  // ------------------------------------------------------------------ long-press menu
  // "Ask about this" hands the widget's visible text to the Assistant as context.
  // textContent, not innerText: while the context menu is open the widget is visibility:hidden (lifted copy shown).
  function widgetText(id: string) {
    const t = (els[id]?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return t.length > 220 ? t.slice(0, 217).trimEnd() + '…' : t;
  }
  function widgetMenu(id: string, title: string): MenuItem[] {
    return [
      {
        label: 'Ask about this',
        icon: 'sparkle',
        run: () => {
          const shown = widgetText(id);
          const q = `What should I know about my ${title.toLowerCase()}?${shown ? ` My ${title} widget shows: “${shown}”` : ''}`;
          nav.push('assistant', { ask: q });
        },
      },
      { label: 'Explain', icon: 'info', run: () => overlays.openExplain({ title, topic: id, data: widgetText(id) || null }) },
      { label: 'Edit Home Screen', icon: 'edit', run: startEditing },
      { label: 'Remove Widget', icon: 'minus', destructive: true, run: () => hide(id) },
    ];
  }

  // ------------------------------------------------------------------ drag to reorder
  let grid = $state<HTMLDivElement>();
  const els: Record<string, HTMLElement> = {};
  let drag = $state<{ id: string; x: number; y: number } | null>(null);
  let ptr = { x: 0, y: 0, gx: 0, gy: 0, pid: -1, armed: false, sx: 0, sy: 0, id: '' };
  let raf = 0;
  let scroller: HTMLElement | null = null;

  function gridPoint(cx: number, cy: number) {
    const r = grid!.getBoundingClientRect();
    return { x: cx - r.left, y: cy - r.top };
  }

  function place() {
    if (!drag || !grid) return;
    const el = els[drag.id];
    if (!el) return;
    const p = gridPoint(ptr.x, ptr.y);
    drag = { id: drag.id, x: p.x - ptr.gx - el.offsetLeft, y: p.y - ptr.gy - el.offsetTop };
  }

  function down(e: PointerEvent, id: string) {
    if (!editing || e.button > 0) return;
    const el = els[id];
    if (!el || !grid) return;
    const p = gridPoint(e.clientX, e.clientY);
    ptr = { x: e.clientX, y: e.clientY, gx: p.x - el.offsetLeft, gy: p.y - el.offsetTop, pid: e.pointerId, armed: false, sx: e.clientX, sy: e.clientY, id };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scroller = grid.closest('[data-page-scroller]');
  }

  async function move(e: PointerEvent) {
    if (e.pointerId !== ptr.pid) return;
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    if (!ptr.armed) {
      if (Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) < 6) return;
      ptr.armed = true;
      dragOrder = [...visible];
      drag = { id: ptr.id, x: 0, y: 0 };
      haptic('light');
      loop();
    }
    await reorder();
  }

  async function reorder() {
    if (!drag || !dragOrder) return;
    const id = drag.id;
    for (const other of dragOrder) {
      if (other === id) continue;
      const r = els[other]?.getBoundingClientRect();
      if (!r) continue;
      // hit the middle 70% so neighbours of different sizes don't oscillate
      const ix = r.width * 0.15;
      const iy = r.height * 0.15;
      if (ptr.x > r.left + ix && ptr.x < r.right - ix && ptr.y > r.top + iy && ptr.y < r.bottom - iy) {
        const next = dragOrder.filter((v) => v !== id);
        next.splice(dragOrder.indexOf(other), 0, id);
        if (next.join() !== dragOrder.join()) {
          dragOrder = next;
          haptic('tick');
          await tick();
        }
        break;
      }
    }
    place();
  }

  function loop() {
    cancelAnimationFrame(raf);
    const stepFn = () => {
      if (!drag) return;
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const edge = 90;
        let v = 0;
        if (ptr.y < r.top + edge) v = -Math.ceil(((r.top + edge - ptr.y) / edge) * 14);
        else if (ptr.y > r.bottom - edge - 80) v = Math.ceil(((ptr.y - (r.bottom - edge - 80)) / edge) * 14);
        if (v) {
          scroller.scrollTop += v;
          void reorder();
        }
      }
      place();
      raf = requestAnimationFrame(stepFn);
    };
    raf = requestAnimationFrame(stepFn);
  }

  function up(e: PointerEvent) {
    if (e.pointerId !== ptr.pid) return;
    ptr.pid = -1;
    cancelAnimationFrame(raf);
    if (drag && dragOrder) {
      const final = dragOrder;
      save(final, saved?.hidden ?? []);
      haptic('select');
    }
    drag = null;
    dragOrder = null;
  }

  // ------------------------------------------------------------------ header
  const greeting = $derived.by(() => {
    const h = new Date().getHours();
    return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  });
  const subtitle = $derived(`${dayDate(Date.now())} · ${session.info?.name ?? 'Your PC'}`);
</script>

<Page title={greeting} {subtitle} onpull={() => overlays.openCommand('')} pullLabel="Pull to ask or search">
  {#snippet actions()}
    {#if editing}
      <Button variant="plain" onclick={stopEditing}><span class="done">Done</span></Button>
    {:else}
      <Button variant="plain" onclick={startEditing}>Edit</Button>
    {/if}
  {/snippet}

  <div
    class="grid"
    class:stagger={!entered}
    class:editing
    class:dragging={!!drag}
    bind:this={grid}
    role="list"
    aria-label="Widgets"
  >
    {#each shown as id, i (id)}
      {@const w = widgetById.get(id)!}
      <div
        class="w {w.size}"
        class:lifted={drag?.id === id}
        role="listitem"
        aria-label={w.title}
        bind:this={els[id]}
        style={drag?.id === id ? `transform: translate3d(${drag.x}px, ${drag.y}px, 0) scale(1.03)` : ''}
        animate:flip={{ duration: drag?.id === id ? 0 : 320, easing: (t) => 1 - Math.pow(1 - t, 3) }}
      >
        <div class="inner" style="--d: {(i % 4) * -0.11}s; --dir: {i % 2 ? -1 : 1}">
          <ContextMenu items={widgetMenu(id, w.title)} title={w.title} disabled={editing}>
            <w.component />
          </ContextMenu>
        </div>
        {#if editing}
          <div
            class="shield"
            role="button"
            tabindex="-1"
            aria-label="Drag {w.title}"
            onpointerdown={(e) => down(e, id)}
            onpointermove={move}
            onpointerup={up}
            onpointercancel={up}
            transition:fade={{ duration: 120 }}
          ></div>
          <button class="minus" aria-label="Remove {w.title}" onclick={() => hide(id)} transition:scale={{ duration: 220, start: 0.4 }}>
            <Icon name="minus" size={14} stroke={3} />
          </button>
        {/if}
      </div>
    {/each}
  </div>

  {#if editing}
    <div class="add" transition:fade={{ duration: 180 }}>
      {#if hiddenList.length}
        <ListGroup header="Add Widgets">
          {#each hiddenList as id (id)}
            {@const w = widgetById.get(id)!}
            <ListRow title={w.title} icon={w.icon} iconTint="neutral" onclick={() => unhide(id)} haptic={false}>
              {#snippet accessory()}<span class="plus"><Icon name="plus" size={14} stroke={3} /></span>{/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {:else}
        <p class="hint">Drag widgets to rearrange them. Tap <span class="mi"><Icon name="minus" size={9} stroke={3.5} /></span> to remove one.</p>
      {/if}
    </div>
  {/if}

  {#if !visible.length && !editing}
    <div class="empty">
      <p>Your Home is empty.</p>
      <Button variant="tinted" onclick={startEditing}>Add Widgets</Button>
    </div>
  {/if}
</Page>

<style>
  .grid {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-auto-flow: row dense;
    gap: var(--gap);
    padding-top: var(--sp-1);
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .w {
    position: relative;
    min-width: 0;
    grid-column: span 2;
  }
  .w.half {
    grid-column: span 1;
    aspect-ratio: 1;
  }
  .w.half .inner,
  .w.half .inner > :global(.card),
  .w.half .inner > :global(.cm-host > .card) {
    height: 100%;
  }
  .inner > :global(.cm-host) {
    height: 100%;
  }
  /* small widgets read like iOS widgets: the whole tile is the button, no chevron eating the title */
  .w.half :global(.card .chev) {
    display: none;
  }
  .inner {
    height: 100%;
  }
  .w.lifted {
    z-index: 10;
    transition: none;
  }
  .w.lifted .inner {
    animation: none !important;
    filter: drop-shadow(0 14px 28px oklch(0 0 0 / 0.28));
  }

  /* jiggle */
  .editing .inner {
    animation: jiggle 0.36s ease-in-out infinite alternate;
    animation-delay: var(--d);
  }
  .editing .w.half .inner {
    animation-name: jiggle-small;
  }
  @keyframes jiggle {
    from { transform: rotate(calc(var(--dir) * -0.35deg)); }
    to { transform: rotate(calc(var(--dir) * 0.35deg)); }
  }
  @keyframes jiggle-small {
    from { transform: rotate(calc(var(--dir) * -1deg)); }
    to { transform: rotate(calc(var(--dir) * 1deg)); }
  }
  :global([data-motion='reduce']) .editing .inner {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .editing .inner {
      animation: none;
    }
  }
  .editing.dragging {
    touch-action: none;
  }

  .shield {
    position: absolute;
    inset: 0;
    z-index: 5;
    border-radius: var(--r-card);
    touch-action: none;
    cursor: grab;
  }
  .lifted .shield {
    cursor: grabbing;
  }
  .minus {
    position: absolute;
    z-index: 6;
    top: -7px;
    left: -7px;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--surface-3, var(--fill));
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 8px oklch(0 0 0 / 0.22);
  }
  .minus::after {
    content: '';
    position: absolute;
    inset: -9px;
  }

  .add {
    margin-top: var(--sp-6);
  }
  .plus {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--good);
    color: oklch(0.99 0 0);
  }
  .hint {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    padding: 0 var(--sp-6);
  }
  .mi {
    display: inline-grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: var(--fill);
    color: var(--label);
    vertical-align: -2px;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-3);
    padding: 18vh 0 0;
    color: var(--label-2);
  }
  .done {
    font-weight: var(--w-semibold);
  }
</style>
