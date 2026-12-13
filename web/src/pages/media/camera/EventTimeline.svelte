<!--
  Camera activity timeline: filter chips (All / People / Pets / Motion) and day-grouped event rows,
  each with its keyframe thumbnail, duration, time and the AI one-line summary. Tap → event sheet.
    <EventTimeline {ev} onopen={(e) => (event = e)} />
-->
<script lang="ts">
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay, dayDate, clock } from '$lib/core/format';
  import KindIcon from './KindIcon.svelte';
  import SwipeDelete from './SwipeDelete.svelte';
  import type { CameraEvents } from './events.svelte.js';
  import type { CameraEvent, EventKind } from './types';

  interface Props {
    ev: CameraEvents;
    onopen: (e: CameraEvent) => void;
    onretry: () => void;
  }
  let { ev, onopen, onretry }: Props = $props();

  type F = 'all' | EventKind;
  let filter = $state<F>('all');
  const FILTERS: { v: F; l: string }[] = [
    { v: 'all', l: 'All' },
    { v: 'person', l: 'People' },
    { v: 'pet', l: 'Pets' },
    { v: 'motion', l: 'Motion' },
  ];
  const count = (f: F) => (f === 'all' ? ev.list.length : ev.list.filter((e) => e.kind === f).length);
  const shown = $derived(filter === 'all' ? ev.list : ev.list.filter((e) => e.kind === filter));

  const dayKey = (ts: number) => new Date(ts).toDateString();
  const groups = $derived.by(() => {
    const out: { key: string; label: string; items: CameraEvent[] }[] = [];
    const today = dayKey(Date.now());
    const yest = dayKey(Date.now() - 86_400_000);
    for (const e of shown) {
      const k = dayKey(e.ts);
      let g = out.find((x) => x.key === k);
      if (!g) out.push((g = { key: k, label: k === today ? 'Today' : k === yest ? 'Yesterday' : dayDate(e.ts), items: [] }));
      g.items.push(e);
    }
    return out;
  });

  // long days collapse to their most recent few; the footer row says what's hidden
  const COLLAPSED = 5;
  let expanded = $state<Record<string, boolean>>({});
  function toggleDay(k: string) {
    haptic('select');
    expanded = { ...expanded, [k]: !expanded[k] };
  }
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  /** "3 people · 2 pets · 2 other" for the hidden rows */
  function mix(items: CameraEvent[]) {
    const n = (k: EventKind) => items.filter((e) => e.kind === k).length;
    const parts: string[] = [];
    if (n('person')) parts.push(plural(n('person'), 'person', 'people'));
    if (n('pet')) parts.push(plural(n('pet'), 'pet', 'pets'));
    if (n('motion')) parts.push(`${n('motion')} motion`);
    return parts.join(', ');
  }
  const KINDS: EventKind[] = ['person', 'pet', 'motion'];
  const tally = (items: CameraEvent[]) =>
    KINDS.map((kind) => ({ kind, n: items.filter((e) => e.kind === kind).length })).filter((t) => t.n > 0);

  let swiped = $state<string | null>(null);

  // filter chips: fade whichever edge still has chips hidden behind it
  let fadeL = $state(false);
  let fadeR = $state(true);
  function edges(el: HTMLElement) {
    fadeL = el.scrollLeft > 4;
    fadeR = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }
  function chipsAction(el: HTMLElement) {
    const f = () => edges(el);
    f();
    // chips grow when their counts arrive, which doesn't resize the strip itself — watch them too
    const ro = new ResizeObserver(f);
    const watch = () => {
      ro.disconnect();
      ro.observe(el);
      for (const c of el.children) ro.observe(c);
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(el, { childList: true });
    el.addEventListener('scroll', f, { passive: true });
    return { destroy: () => (ro.disconnect(), mo.disconnect(), el.removeEventListener('scroll', f)) };
  }

  function pick(f: F) {
    if (f === filter) return;
    haptic('select');
    filter = f;
    // when the bar is stuck, bring the top of the (now shorter) list back up under it
    if (stuck && barEl) {
      const sc = barEl.closest<HTMLElement>('[data-page-scroller]');
      const nav = sc?.closest('.page')?.querySelector<HTMLElement>('header.nav') ?? sc?.querySelector<HTMLElement>('header.nav');
      const head = barEl.previousElementSibling as HTMLElement | null;
      if (sc && nav && head) {
        // the bar's natural (unstuck) top = just under the section heading
        const natural = head.getBoundingClientRect().bottom + parseFloat(getComputedStyle(head).marginBottom) + parseFloat(getComputedStyle(barEl).marginTop);
        const target = sc.scrollTop + natural - nav.getBoundingClientRect().bottom + 1;
        requestAnimationFrame(() => sc.scrollTo({ top: target, behavior: 'instant' }));
      }
    }
  }

  // sticky filter bar: its material only shows once it's pinned under the nav bar
  let stuck = $state(false);
  let barEl: HTMLElement | undefined;
  function stick(node: HTMLElement) {
    barEl = node;
    const sc = node.closest<HTMLElement>('[data-page-scroller]');
    const nav = sc?.closest('.page')?.querySelector<HTMLElement>('header.nav') ?? sc?.querySelector<HTMLElement>('header.nav');
    if (!sc || !nav) return;
    let raf = 0;
    const run = () => {
      raf = 0;
      stuck = node.getBoundingClientRect().top <= nav.getBoundingClientRect().bottom + 0.5;
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };
    sc.addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on);
    run();
    return {
      destroy() {
        sc.removeEventListener('scroll', on);
        removeEventListener('resize', on);
        cancelAnimationFrame(raf);
      },
    };
  }
  const dur = (s: number) => (s < 60 ? `0:${String(Math.round(s)).padStart(2, '0')}` : clock(s));
  const NONE: Record<F, string> = { all: 'No activity yet', person: 'No people', pet: 'No pets', motion: 'No other motion' };
</script>

<section class="tl" aria-label="Activity">
  <div class="head">
    <h2 class="t-title3">Activity</h2>
    {#if ev.list.length}<span class="n num">{ev.list.length} events</span>{/if}
  </div>
  <!-- filter chips stick right under the nav bar (with their own material once stuck), so they never
       slide underneath the translucent bar -->
  <div class="bar" class:stuck use:stick>
    <span class="bar-bg chrome-material" aria-hidden="true"></span>
    <div class="chips" class:fl={fadeL} class:fr={fadeR} role="tablist" aria-label="Filter activity" use:chipsAction>
      {#each FILTERS as f (f.v)}
        <button class="chip" class:on={filter === f.v} role="tab" aria-selected={filter === f.v} onclick={() => pick(f.v)}>
          {#if f.v !== 'all'}<KindIcon kind={f.v} size={14} stroke={2.2} />{/if}
          {f.l}
          {#if !ev.loading && ev.list.length}<span class="c num">{count(f.v)}</span>{/if}
        </button>
      {/each}
    </div>
  </div>


  {#if ev.loading && !ev.list.length}
    <div class="rows surface" aria-busy="true">
      {#each [0, 1, 2] as i (i)}
        <div class="row sk">
          <Skeleton w={104} h={58} r="8px" />
          <div class="sk-t"><Skeleton w="40%" h={14} /><Skeleton w="90%" h={12} /><Skeleton w="70%" h={12} /></div>
        </div>
      {/each}
    </div>
  {:else if ev.error && !ev.list.length}
    <div class="rows surface pad">
      <EmptyState compact icon="warning" tone="bad" title="Couldn't load activity" body={ev.error} action={{ label: 'Try Again', icon: 'refresh', onclick: onretry, variant: 'tinted' }} />
    </div>
  {:else if !shown.length}
    <div class="rows surface pad">
      <EmptyState compact icon={filter === 'person' ? 'user' : 'activity'} title={NONE[filter]} body={filter === 'all' ? 'Motion, people and pets this camera sees will show up here with a short AI summary.' : 'Nothing like that in the last two days.'} />
    </div>
  {:else}
    {#each groups as g (g.key)}
      {@const long = g.items.length > COLLAPSED + 1}
      {@const open = !long || !!expanded[g.key]}
      {@const items = open ? g.items : g.items.slice(0, COLLAPSED)}
      {@const hidden = g.items.slice(COLLAPSED)}
      <h3 class="t-eyebrow day">{g.label}{#if long}<span class="day-n num">{g.items.length}</span>{/if}</h3>
      <div class="rows surface">
        {#each items as e, i (e.id)}
          {@const src = ev.thumb(e)}
          <SwipeDelete
            open={swiped === e.id}
            onopenchange={(o) => (swiped = o ? e.id : null)}
            ondelete={() => ev.remove(e)}
            onselect={() => onopen(e)}
            label="{e.label ?? e.kind} at {timeOfDay(e.ts)}: {e.summary}"
          >
            <span class="row" class:sep={i > 0} class:fresh={ev.fresh === e.id} class:reveal={long && i >= COLLAPSED}>
              <span class="th">
                {#if src}<img {src} alt="" draggable="false" />{:else}<Skeleton class="fill" w="100%" h="100%" r="0" delay={0} />{/if}
                <span class="dur num">{dur(e.duration_s)}</span>
              </span>
              <span class="tx">
                <span class="l1">
                  <span class="k k-{e.kind}"><KindIcon kind={e.kind} size={13} stroke={2.4} /></span>
                  <span class="lab">{e.label ?? e.kind}</span>
                  {#if ev.fresh === e.id}<span class="new">New</span>{/if}
                  <span class="time num">{timeOfDay(e.ts)}</span>
                </span>
                <span class="sum">{e.summary}</span>
              </span>
              <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
            </span>
          </SwipeDelete>
        {/each}
        {#if long}
          <button class="more" class:less={open} onclick={() => toggleDay(g.key)} aria-expanded={open}>
            {#if open}
              <span class="more-l">Show Less</span>
              <span class="more-ic up"><Icon name="chevron-down" size={14} stroke={2.6} /></span>
            {:else}
              <span class="more-l">Show {hidden.length} More</span>
              <span class="sr">: {mix(hidden)}, {timeOfDay(hidden[hidden.length - 1].ts)} to {timeOfDay(hidden[0].ts)}</span>
              <!-- what's tucked away: kind glyph + count, never truncated -->
              <span class="tally" aria-hidden="true">
                {#each tally(hidden) as t (t.kind)}
                  <span class="tl-i"><span class="k k-{t.kind}"><KindIcon kind={t.kind} size={11} stroke={2.4} /></span><span class="num">{t.n}</span></span>
                {/each}
              </span>
              <span class="more-ic"><Icon name="chevron-down" size={14} stroke={2.6} /></span>
            {/if}
          </button>
        {/if}
      </div>
    {/each}
  {/if}
</section>

<style>
  .tl {
    display: flex;
    flex-direction: column;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 var(--sp-1);
    margin-bottom: var(--sp-2);
  }
  .head h2 {
    margin: 0;
    font-weight: var(--w-bold);
  }
  .n {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* sticks flush under the nav bar */
  .bar {
    position: sticky;
    top: 0;
    z-index: calc(var(--z-nav) + 1);
    margin: -6px calc(-1 * var(--margin)) calc(var(--sp-3) - 6px);
  }
  .bar-bg {
    position: absolute;
    inset: 0 calc(50% - 50vw);
    opacity: 0;
    box-shadow: 0 0.5px 0 var(--separator);
    transition: opacity var(--dur-ui) var(--ease-out);
    pointer-events: none;
  }
  .bar.stuck .bar-bg {
    opacity: 1;
  }
  .chips {
    position: relative;
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px var(--margin);
  }
  .chips {
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .chips.fl {
    --fl: 28px;
  }
  .chips.fr {
    --fr: 56px;
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chip {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    -webkit-tap-highlight-color: transparent;
    transition:
      background-color 160ms var(--ease-out),
      color 160ms var(--ease-out),
      transform 120ms var(--ease-out);
  }
  .chip:active {
    transform: scale(0.96);
  }
  .chip.on {
    background: var(--label);
    color: var(--bg, var(--surface));
  }
  .chip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .c {
    font-size: var(--fs-footnote);
    opacity: 0.6;
  }
  .day {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin: var(--sp-2) var(--sp-4) 7px;
    font-weight: var(--w-regular);
  }
  .day-n {
    color: var(--label-4);
  }
  .row.reveal {
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .more {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 48px;
    padding: 8px var(--sp-4) 8px 16px;
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
    color: var(--accent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 120ms var(--ease-out);
  }
  .more::before {
    content: '';
    position: absolute;
    top: 0;
    left: 12px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .more.less {
    justify-content: center;
    gap: 4px;
    min-height: 44px;
  }
  .more.less .more-l {
    flex: none;
  }
  .more.less .more-ic {
    color: var(--accent);
  }
  .more:active {
    background: var(--fill-4, var(--fill-3));
  }
  .more:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .more-l {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* kind glyph + count for each kind that's hidden */
  .tally {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .tl-i {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .more-ic {
    flex: none;
    display: grid;
    color: var(--label-3);
  }
  .more-ic.up {
    rotate: 180deg;
  }
  .rows {
    overflow: hidden;
    /* a stacking context so swiped (composited) rows clip to the rounded corners */
    isolation: isolate;
    border-radius: var(--r-card);
    margin-bottom: var(--sp-3);
  }
  .rows.pad {
    padding: var(--sp-4);
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 10px var(--sp-3) 10px 12px;
    text-align: left;
  }
  .row.sep::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(12px + 104px + var(--sp-3));
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .row.fresh {
    animation: fresh 520ms var(--spring-bouncy, var(--ease-out)) both;
  }
  @keyframes fresh {
    from {
      transform: translateY(-12px) scale(0.97);
      opacity: 0;
    }
  }
  .sk {
    pointer-events: none;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px var(--sp-3) 10px 12px;
  }

  .sk-t {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .th {
    position: relative;
    flex: none;
    width: 104px;
    aspect-ratio: 16 / 9;
    border-radius: 8px;
    overflow: hidden;
    background: var(--skeleton, var(--fill-2));
  }
  .th :global(.sk-wrap.fill) {
    position: absolute;
    inset: 0;
  }
  .th img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .dur {
    position: absolute;
    right: 4px;
    bottom: 4px;
    padding: 1px 5px;
    border-radius: 5px;
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .l1 {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .k {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    flex: none;
  }
  .k-person {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .k-pet {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .k-motion {
    background: var(--fill-2);
    color: var(--label-2);
  }
  .lab {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .new {
    padding: 1px 6px;
    border-radius: var(--r-pill);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
  }
  .time {
    margin-left: auto;
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sum {
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .chev {
    flex: none;
    color: var(--label-4);
    display: grid;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar-bg {
      transition: none;
    }
    .row.fresh,
    .row.reveal,
    .th img {
      animation: none;
    }
  }
</style>
