<!--
  One process / app-group row with fixed value columns (CPU · Memory · GPU or Disk) whose digits
  roll in place. Swipe left to reveal a red "Hold to end" action (the red layer is only mounted
  while the row is pulled, so it can't bleed through the card's rounded corner); long-press for a
  context menu; tap for details. App groups get an in-place disclosure ("11 processes ⌄").
  An amber "Unusual" badge marks a process running above its own baseline; tapping it explains.
  A bold pause badge marks a process the user suspended; Store apps Windows parks on its own (Start,
  Search…) just read "Suspended by Windows" in tertiary text. Idle values show a quiet "0%".
  The parent owns `open` (one row at a time) and `peek` (first-visit swipe hint).
  `glyph` is re-exported for other monitor pages (Network's per-app list).
-->
<script lang="ts" module>
  import { glyph as glyphOf } from './processes/model';
  export const glyph = glyphOf;
  export type ValueCol = 'cpu' | 'mem' | 'gpu' | 'disk';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';
  import { load } from './util';
  import AppIcon from './processes/AppIcon.svelte';
  import { memShort, pctShort, rateShort, type Anomaly, type Row, type SortKey } from './processes/model';
  import { friendlyName, shortPublisher, signatureFor } from './processes/signatures';

  interface Props {
    row: Row;
    cols: ValueCol[];
    sort: SortKey;
    open: boolean;
    busy?: boolean;
    /** one-time swipe hint: nudge left to reveal End, then settle back */
    peek?: boolean;
    anomaly?: Anomaly | null;
    expanded?: boolean;
    menu: MenuItem[];
    onopenchange: (open: boolean) => void;
    onselect: () => void;
    /** the hold on the swipe action completed */
    onkill: () => void;
    /** assistive-tech / keyboard path to ending (opens the confirmation sheet) */
    onaskend?: () => void;
    onexpand?: () => void;
    onanomaly?: () => void;
  }
  let { row, cols, sort, open, busy = false, peek = false, anomaly = null, expanded = false, menu, onopenchange, onselect, onkill, onaskend, onexpand, onanomaly }: Props = $props();

  const ACT = 104;
  /** matches the app-wide hold-to-confirm duration (HoldButton) */
  const HOLD_MS = 1300;

  let x = $state(0);
  let dragging = $state(false);
  let peeking = $state(false);
  $effect(() => {
    if (!dragging && !peeking) x = open ? -ACT : 0;
  });

  // mount the red layer only while the row is pulled (plus the settle-back spring)
  let showAct = $state(false);
  $effect(() => {
    if (x < 0 || dragging) {
      showAct = true;
      return;
    }
    const t = setTimeout(() => (showAct = false), 460);
    return () => clearTimeout(t);
  });

  $effect(() => {
    // row objects are replaced on every poll; only `peek` itself should (re)start the hint
    if (!peek || untrack(() => row.prot)) return;
    if (settings.reducedMotion) return;
    peeking = true;
    x = -60;
    const t1 = setTimeout(() => (x = 0), 720);
    const t2 = setTimeout(() => (peeking = false), 1250);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      peeking = false;
    };
  });

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
  }
  function move(e: PointerEvent) {
    if (!(e.buttons & 1) && e.pointerType === 'mouse') return;
    if (sx === 0 && sy === 0) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
    }
    if (axis !== 'x') return;
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0) nx = rubber(nx, 120);
    else if (nx < -ACT) nx = -ACT - rubber(-ACT - nx, 160);
    x = nx;
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
    dragging = false;
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
  }
  function click() {
    if (suppress) return;
    if (open) onopenchange(false);
    else {
      haptic('tick');
      onselect();
    }
  }
  function key(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && !row.prot) {
      e.preventDefault();
      onaskend?.();
    } else if (row.children && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      if ((e.key === 'ArrowRight') !== expanded) onexpand?.();
    }
  }

  // ------------------------------------------------------------------ hold to end
  let holding = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  function holdStart(e: PointerEvent) {
    if (busy || row.prot) return;
    e.stopPropagation();
    holding = true;
    haptic('light');
    timer = setTimeout(() => {
      holding = false;
      timer = null;
      haptic('heavy');
      onkill();
    }, HOLD_MS);
  }
  function holdEnd() {
    if (timer) clearTimeout(timer);
    timer = null;
    holding = false;
  }

  function stop(e: Event) {
    e.stopPropagation();
  }

  const child = $derived(row.depth === 1);
  /** single-line display name: the curated short form ("VS Code") when there is one; the full
      title stays in the aria label, context menu and detail sheet */
  const shown = $derived(friendlyName(row.name, { description: row.desc, short: true }) || row.title);
  /** one consistent subtitle for a single process: its publisher, else its exe name (PIDs live in
      the detail sheet only). Groups show "N processes" instead. */
  const exe = $derived.by(() => {
    const pub = shortPublisher(signatureFor(row.name)?.publisher);
    if (pub) return pub;
    return row.name.toLowerCase().endsWith('.exe') ? row.name : row.label;
  });
  const val = (c: ValueCol) => (c === 'cpu' ? row.cpu : c === 'mem' ? row.mem : c === 'gpu' ? row.gpu : row.disk);
  const fmt = (c: ValueCol) => (c === 'cpu' || c === 'gpu' ? pctShort : c === 'mem' ? memShort : rateShort);
  /** idle values read as a quiet tertiary "0%" instead of a column of "0.0%" (a dash before the
      memory column would read as a minus sign); unknown values (null) get a dash */
  const idle = (c: ValueCol) => {
    const v = val(c);
    if (v == null) return true;
    return c === 'cpu' || c === 'gpu' ? v < 0.05 : c === 'disk' ? v < 1024 : false;
  };
  const zero = (c: ValueCol) => (val(c) == null ? '–' : c === 'disk' ? '0' : '0%');
  const colour = (c: ValueCol) => {
    const v = val(c);
    if (v == null) return '';
    if (c === 'cpu' && v >= 25) return `color:${load(v, 25, 50)}`;
    if (c === 'gpu' && v >= 50) return 'color:var(--warn)';
    return '';
  };
  const NAMES: Record<ValueCol, string> = { cpu: 'CPU', mem: 'memory', gpu: 'GPU', disk: 'disk' };
  const aria = $derived(
    [
      child ? `${row.title}, ${row.main ? 'main process' : 'helper process'}` : row.title,
      exe && !child && !row.children ? exe : null,
      row.count > 1 && !child ? `${row.count} processes` : null,
      ...cols.map((c) => (idle(c) ? null : `${fmt(c)(val(c)!)} ${NAMES[c]}`)),
      row.eco ? 'efficiency mode' : null,
      row.winSuspended ? 'suspended by Windows' : row.suspended ? 'suspended' : null,
      anomaly ? `unusual, ${anomaly.usual}` : null,
      row.prot ? 'protected' : null,
    ]
      .filter(Boolean)
      .join(', '),
  );
</script>

<ContextMenu items={menu} title={row.count > 1 ? `${row.title} · ${row.count} processes` : child ? `${row.title} · ${row.main ? 'main process' : 'helper process'}` : row.title}>
  <div class="swipe" class:busy class:child>
    {#if showAct}
      <div class="act" style="width:{ACT}px" aria-hidden={!open}>
        {#if row.prot}
          <div class="locked">
            <Icon name="lock" size={18} stroke={2.2} />
            <span>Protected</span>
          </div>
        {:else}
          <button
            class="end"
            class:holding
            tabindex={open ? 0 : -1}
            aria-label="Hold to end {row.title}"
            onpointerdown={holdStart}
            onpointerup={holdEnd}
            onpointercancel={holdEnd}
            onpointerleave={holdEnd}
            oncontextmenu={(e) => e.preventDefault()}
            style="--hold:{HOLD_MS}ms"
          >
            <span class="hfill" aria-hidden="true"></span>
            <Icon name="trash" size={19} stroke={2.2} />
            <span>{busy ? 'Ending…' : holding ? 'Keep holding' : 'Hold to end'}</span>
          </button>
        {/if}
      </div>
    {/if}
    <div
      class="front"
      class:dragging
      class:suspended={row.suspended && !row.winSuspended}
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label={aria}
      aria-expanded={row.children ? expanded : undefined}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
      onkeydown={key}
    >
      {#if child}
        <span class="branch" aria-hidden="true"></span>
      {:else}
        <AppIcon name={row.name} title={row.title} inline={row.icon} />
      {/if}
      <span class="main">
        <span class="text">
          <span class="name">
            {#if child}
              <span class="nm">{row.main ? 'Main process' : 'Helper process'}</span>
            {:else}
              <span class="nm title">{shown}</span>
            {/if}
            {#if row.eco}<span class="eco" title="Efficiency mode"><Icon name="leaf" size={12} stroke={2.4} /></span>{/if}
            {#if row.prot}<span class="lock" title="Protected"><Icon name="lock" size={12} stroke={2.4} /></span>{/if}
          </span>
          {#if !child || row.suspended || anomaly}
            <span class="sub">
              {#if row.children}
                <button class="disc" class:expanded aria-expanded={expanded} aria-label="{expanded ? 'Hide' : 'Show'} {row.count} {row.title} processes" onpointerdown={stop} onclick={(e) => { stop(e); haptic('select'); onexpand?.(); }}>
                  <span class="num">{row.count} processes</span>
                  <Icon name="chevron-down" size={13} stroke={2.6} />
                </button>
              {/if}
              {#if row.winSuspended}<span class="subt winsus">Suspended by Windows</span>{:else if row.suspended}<span class="tag paused"><Icon name="pause" size={10} stroke={3} />Suspended</span>{/if}
              {#if anomaly}
                <button class="tag unusual" class:compact={!!row.children} aria-label="Unusual: {anomaly.usual}. Explain" onpointerdown={stop} onclick={(e) => { stop(e); haptic('light'); onanomaly?.(); }}>
                  <span class="adot" aria-hidden="true"></span>{#if !row.children}Unusual{/if}
                </button>
              {/if}
              {#if !child && !row.children && !row.winSuspended}<span class="subt exe">{#if anomaly || row.suspended}<span class="sep" aria-hidden="true">·</span>{/if}{exe}</span>{/if}
            </span>
          {/if}
        </span>
        <span class="cells">
          {#each cols as c (c)}
            <span class="cell c-{c}" class:on={sort === c} style={colour(c)}>
              {#if idle(c)}
                <span class="zero" aria-hidden="true">{zero(c)}</span>
              {:else}
                <NumberRoll value={val(c)} format={fmt(c)} />
              {/if}
            </span>
          {/each}
        </span>
      </span>
    </div>
    {#if onaskend && !row.prot}
      <button class="sr" onclick={onaskend}>End {row.title}</button>
    {/if}
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
    transition: opacity 200ms;
  }
  .swipe.busy {
    opacity: 0.5;
  }
  .act {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
  }
  .end,
  .locked {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    overflow: hidden;
  }
  .end {
    background: var(--bad);
    color: var(--on-accent);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .end > :global(:not(.hfill)) {
    position: relative;
  }
  .hfill {
    position: absolute;
    inset: 0;
    background: var(--label);
    opacity: 0.22;
    transform: scaleX(0);
    transform-origin: right center;
    transition: transform 220ms var(--ease-out);
  }
  .end.holding .hfill {
    transform: scaleX(1);
    transition: transform var(--hold) linear;
  }
  .locked {
    background: var(--fill);
    color: var(--label-3);
  }
  .front {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding-left: var(--sp-4);
    min-height: 60px;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition:
      transform 420ms var(--spring-snappy),
      background-color 250ms;
    -webkit-tap-highlight-color: transparent;
  }
  .child .front {
    min-height: 48px;
    padding-left: calc(var(--sp-4) + 22px);
  }
  .front.dragging {
    transition: none;
  }
  .front:active:not(.dragging) {
    background: var(--surface-2);
    transition:
      transform 420ms var(--spring-snappy),
      background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .front.suspended :global(.chip),
  .front.suspended .nm {
    opacity: 0.55;
  }
  .branch {
    width: 12px;
    height: 12px;
    flex-shrink: 0;
    margin-right: -2px;
    border-left: 1.5px solid var(--label-4);
    border-bottom: 1.5px solid var(--label-4);
    border-bottom-left-radius: 5px;
    transform: translateY(-4px);
  }
  /* grid: the title shares a line with the value columns; the subtitle ("11 processes · chrome.exe")
     runs the full width underneath so it's never squeezed into the narrow name column */
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-content: center;
    align-items: center;
    column-gap: 6px;
    row-gap: 1px;
    padding: 9px var(--sp-4) 9px 0;
  }
  /* fixed-width, right-aligned columns 12 px apart (mirrored by the header in Processes.svelte) */
  .cells {
    grid-column: 2;
    grid-row: 1;
    display: flex;
    gap: 12px;
  }
  :global(.pitem + .pitem) .main::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    display: contents;
  }
  .name {
    grid-column: 1;
    grid-row: 1;
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: var(--fs-body);
  }
  .child .name {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .nm {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  /* one line, always: long names use their curated short form ("WebView2") and anything unknown
     ellipsizes, so every row keeps the same rhythm */
  .title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lock,
  .eco {
    display: inline-grid;
    flex-shrink: 0;
    color: var(--label-3);
  }
  .eco {
    color: var(--good);
  }
  .sub {
    grid-column: 1 / -1;
    grid-row: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
  }
  .subt {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .sep {
    margin-right: 5px;
  }
  .disc {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    /* tall invisible hit area without changing the row's rhythm */
    padding: 12px 0;
    margin: -12px 0;
    color: var(--accent);
    font: inherit;
    flex-shrink: 0;
  }
  .disc :global(svg) {
    transition: transform 280ms var(--spring-snappy);
    transform: rotate(-90deg);
  }
  .disc.expanded :global(svg) {
    transform: rotate(0deg);
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    flex-shrink: 0;
  }
  .paused {
    color: var(--label-2);
  }
  .winsus {
    color: var(--label-3);
  }
  .unusual {
    color: var(--warn);
    padding: 12px 6px;
    /* keep the dot's halo inside the name column's left edge */
    margin: -12px -6px -12px -3px;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .unusual.compact {
    padding: 12px 10px;
    margin: -12px -10px -12px -6px;
  }
  .adot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--warn);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--warn) 22%, transparent);
  }
  .cell {
    flex-shrink: 0;
    display: flex;
    justify-content: flex-end;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .cell.on {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .zero {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  /* fixed tabular widths, mirrored by the column header in Processes.svelte */
  .c-cpu,
  .c-gpu {
    width: 38px;
  }
  .c-mem {
    width: 52px;
  }
  .c-disk {
    width: 54px;
  }
  .child .cell {
    font-size: var(--fs-footnote);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
</style>
