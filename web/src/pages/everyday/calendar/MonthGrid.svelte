<!-- Month grid: 4–6 weeks × 7 days with up to three calendar-colour dots, swipe between months (pager action:
     spring + select haptic), pinch-in to go back to the week strip. -->
<script lang="ts">
  import type { CalendarEvent } from '$lib/types/extras';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { addDays } from '../cal';
  import { pager } from './pager';

  interface Props {
    /** local midnight of the 1st of the shown month */
    month: number;
    sel: number;
    today: number;
    forDay: (day: number) => CalendarEvent[];
    onpick: (day: number) => void;
    onpage: (delta: -1 | 1) => void;
    onpinch?: (dir: 'out' | 'in') => void;
    /** bind to call slideIn() from the parent */
    viewport?: HTMLDivElement;
  }
  let { month, sel, today, forDay, onpick, onpage, onpinch, viewport = $bindable() }: Props = $props();

  const shift = (ms: number, n: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth() + n, 1).getTime();
  };
  /** only the weeks that contain days of the month (4–6 rows, never a spare trailing week) */
  function grid(first: number) {
    const f = new Date(first);
    const lead = f.getDay();
    const len = new Date(f.getFullYear(), f.getMonth() + 1, 0).getDate();
    const start = addDays(first, -lead);
    return Array.from({ length: Math.ceil((lead + len) / 7) * 7 }, (_, i) => addDays(start, i));
  }
  /** cell 46px + 2px row gap; the viewport follows the shown month so neighbours don't stretch it */
  const ROW = 48;
  const pages = $derived([-1, 0, 1].map((n) => {
    const first = shift(month, n);
    return { first, days: grid(first), m: new Date(first).getMonth() };
  }));
  const dots = (day: number) => [...new Set(forDay(day).map((e) => e.color ?? 'var(--accent)'))].slice(0, 3);
  const long = (day: number) => new Date(day).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
</script>

<div class="vp" style="height:{(pages[1].days.length / 7) * ROW - 2}px" bind:this={viewport} use:pager={{ onpage, onpinch }}>
  <div class="track">
    {#each pages as p, i (p.first)}
      <div class="pg" role="grid" aria-label={new Date(p.first).toLocaleDateString([], { month: 'long', year: 'numeric' })} aria-hidden={i !== 1} inert={i !== 1}>
        {#each p.days as day (day)}
          {@const ds = dots(day)}
          {@const out = new Date(day).getMonth() !== p.m}
          <Pressable
            class="mc {day === sel && !out ? 'sel' : ''} {day === today ? 'today' : ''} {out ? 'out' : ''} {day < today ? 'past' : ''}"
            feedback="scale"
            haptic={false}
            role="tab"
            selected={day === sel}
            onclick={() => onpick(day)}
            label="{long(day)}{ds.length ? `, ${forDay(day).length} events` : ''}"
          >
            <span class="n num">{new Date(day).getDate()}</span>
            <span class="d">{#each ds as c (c)}<i style="background:{c}"></i>{/each}</span>
          </Pressable>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .vp {
    overflow: hidden;
    touch-action: pan-y;
    transition: height var(--dur-ui) var(--ease-out);
  }
  .track {
    display: flex;
    align-items: flex-start;
    transform: translate3d(-100%, 0, 0);
    will-change: transform;
  }
  .pg {
    flex: 0 0 100%;
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    padding: 0 8px;
    row-gap: 2px;
  }
  .pg :global(.mc) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 2px 0;
    min-height: 46px;
  }
  .n {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    font-size: var(--fs-callout);
    font-weight: var(--w-medium);
    color: var(--label);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .pg :global(.mc.past .n) {
    color: var(--label-2);
  }
  .pg :global(.mc.out .n) {
    color: var(--label-4, var(--label-3));
  }
  .pg :global(.mc.today .n) {
    color: var(--bad);
    font-weight: var(--w-bold);
  }
  .pg :global(.mc.sel .n) {
    background: var(--label);
    color: var(--bg);
    font-weight: var(--w-bold);
  }
  .pg :global(.mc.sel.today .n) {
    background: var(--bad);
    color: #fff;
  }
  .d {
    display: flex;
    gap: 3px;
    height: 5px;
  }
  .d i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
  }
  .pg :global(.mc.out .d) {
    opacity: 0.4;
  }
</style>
