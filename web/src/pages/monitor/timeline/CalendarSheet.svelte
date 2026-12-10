<!--
  Date jump: a month grid; days with events get a dot (GET /timeline/days — gap; no dots without it).
  Picking a day anchors the list at the end of that day (`before`), older pages load as you scroll.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { dayKey, startOfDay } from './model';

  interface Props {
    open: boolean;
    /** start of the anchored day, or null for "now" */
    value: number | null;
    now: number;
    onpick: (dayStart: number | null) => void;
  }
  let { open = $bindable(), value, now, onpick }: Props = $props();

  const first = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  };
  let month = $state(first(Date.now()));
  $effect(() => {
    if (open) month = first(value ?? now);
  });

  type Day = { date: string; count: number; attention: number };
  let counts = $state.raw<Map<string, Day>>(new Map());
  let supported = $state<boolean | null>(null);
  let loadedFor = 0;
  $effect(() => {
    const m = month;
    if (!open || loadedFor === m || supported === false) return;
    loadedFor = m;
    const d = new Date(m);
    const until = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    api
      .get<{ days: Day[] }>('/timeline/days', { query: { since: m - 1, until } })
      .then((r) => {
        supported = true;
        const next = new Map(counts);
        for (const x of r.days ?? []) next.set(x.date, x);
        counts = next;
      })
      .catch(() => (supported = false));
  });

  const label = $derived(new Date(month).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));
  const weekdays = $derived.by(() => {
    const base = new Date(2024, 0, 7); // a Sunday
    return Array.from({ length: 7 }, (_, i) => new Date(base.getTime() + i * 86_400_000).toLocaleDateString(undefined, { weekday: 'narrow' }));
  });
  const cells = $derived.by(() => {
    const d = new Date(month);
    const lead = d.getDay();
    const n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const out: (number | null)[] = Array(lead).fill(null);
    for (let i = 1; i <= n; i++) out.push(new Date(d.getFullYear(), d.getMonth(), i).getTime());
    return out;
  });
  const today = $derived(startOfDay(now));
  const canNext = $derived(first(now) > month);

  function shift(by: number) {
    haptic('tick');
    const d = new Date(month);
    month = new Date(d.getFullYear(), d.getMonth() + by, 1).getTime();
  }
  function pick(ms: number) {
    haptic('select');
    onpick(ms >= today ? null : ms);
    open = false;
  }
</script>

<Sheet bind:open title="Jump to a date" detents={['auto']}>
  <div class="cal surface">
    <div class="mh">
      <Button variant="plain" size="sm" round icon="chevron-left" label="Previous month" onclick={() => shift(-1)} />
      <span class="ml">{label}</span>
      <Button variant="plain" size="sm" round icon="chevron-right" label="Next month" disabled={!canNext} onclick={() => shift(1)} />
    </div>
    <div class="grid wd" aria-hidden="true">
      {#each weekdays as w, i (i)}<span>{w}</span>{/each}
    </div>
    <div class="grid" role="grid" aria-label={label}>
      {#each cells as c, i (i)}
        {#if c == null}
          <span></span>
        {:else}
          {@const info = counts.get(dayKey(c))}
          {@const future = c > today}
          <button
            class="day"
            class:today={c === today}
            class:sel={value != null ? c === value : c === today}
            class:empty={supported && !info && !future}
            disabled={future}
            aria-label="{new Date(c).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}{info ? `, ${info.count} events` : ''}"
            onclick={() => pick(c)}
          >
            <span class="dn num">{new Date(c).getDate()}</span>
            {#if info}<span class="dot" class:att={info.attention > 0} aria-hidden="true"></span>{/if}
          </button>
        {/if}
      {/each}
    </div>
  </div>
  {#if supported}
    <p class="legend t-tertiary"><span class="dot inl" aria-hidden="true"></span> events <span class="dot inl att" aria-hidden="true"></span> needs attention</p>
  {/if}
  <div class="foot">
    <Button variant="gray" full icon="history" disabled={value == null} onclick={() => pick(today)}>Back to now</Button>
  </div>
</Sheet>

<style>
  .cal {
    border-radius: var(--r-card, 14px);
    padding: var(--sp-2) var(--sp-3) var(--sp-3);
  }
  .mh {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--sp-1, 4px);
  }
  .ml {
    font-weight: var(--w-semibold);
    font-size: var(--fs-headline, 17px);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px;
  }
  .wd span {
    text-align: center;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    padding: 6px 0;
  }
  .day {
    position: relative;
    display: grid;
    place-items: center;
    height: 44px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  .dn {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    font-size: var(--fs-body);
    transition: transform 150ms var(--ease-out);
  }
  .day:active .dn {
    transform: scale(0.9);
  }
  .day.today .dn {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .day.sel .dn {
    background: var(--accent);
    color: var(--on-accent, #fff);
    font-weight: var(--w-semibold);
  }
  .day.empty {
    color: var(--label-3);
  }
  .day:disabled {
    color: var(--label-4, var(--label-3));
    opacity: 0.45;
  }
  .dot {
    position: absolute;
    bottom: 2px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .dot.att {
    background: var(--warn);
  }
  .legend {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
  }
  .dot.inl {
    position: static;
    display: inline-block;
  }
  .dot.inl.att {
    margin-left: var(--sp-2);
  }
  .foot {
    margin-top: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
</style>
