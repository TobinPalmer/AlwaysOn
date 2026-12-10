<!--
  Time-of-use electricity rates: peak / off-peak windows with their own price, shown on a 24-hour
  strip. Outside every window the standard rate applies; the first matching window wins.
  Backend gap: the agent has no `[miner] tou_rates` yet — the mock stores it with the config.
    <TouSheet bind:open rates={cfg.tou_rates ?? []} standard={cfg.electricity_usd_per_kwh} onchange={(r) => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { TouRate } from './configStore.svelte.js';
  import PriceField from './PriceField.svelte';
  import { hmText, hmToMin } from './shared';

  interface Props {
    open?: boolean;
    rates: TouRate[];
    standard: number;
    onchange: (rates: TouRate[]) => void;
  }
  let { open = $bindable(false), rates, standard, onchange }: Props = $props();

  const PRESET: TouRate[] = [
    { from: '16:00', to: '21:00', price: 0.32 },
    { from: '00:00', to: '07:00', price: 0.09 },
  ];
  const on = $derived(rates.length > 0);
  const copy = () => rates.map((r) => ({ ...r }));

  function toggle(v: boolean) {
    if (v) onchange(PRESET.map((r) => ({ ...r })));
    else {
      const prev = copy();
      onchange([]);
      toast.undo('Time-of-use rates off', () => onchange(prev));
    }
  }
  function patch(i: number, p: Partial<TouRate>) {
    const next = copy();
    next[i] = { ...next[i], ...p };
    onchange(next);
  }
  function add() {
    haptic('light');
    const last = rates[rates.length - 1];
    onchange([...copy(), { from: last?.to ?? '07:00', to: '12:00', price: standard }]);
  }
  function remove(i: number) {
    haptic('light');
    const prev = copy();
    const next = copy();
    next.splice(i, 1);
    onchange(next);
    toast.undo('Rate removed', () => onchange(prev));
  }

  // ----- 24 h strip
  const tone = (p: number) => (p > standard * 1.05 ? 'warn' : p < standard * 0.95 ? 'good' : 'neutral');
  const segs = $derived(
    rates.flatMap((r, i) => {
      const a = hmToMin(r.from);
      const b = hmToMin(r.to);
      const t = tone(r.price);
      if (a === b) return [];
      return a < b ? [{ i, a, b, t }] : [{ i, a, b: 1440, t }, { i, a: 0, b, t }];
    }),
  );
  const contains = (r: TouRate, m: number) => {
    const a = hmToMin(r.from);
    const b = hmToMin(r.to);
    return a <= b ? m >= a && m < b : m >= a || m < b;
  };
  const nowMin = (() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  })();
  const current = $derived(rates.find((r) => contains(r, nowMin)) ?? null);
  const label = (r: TouRate) => (tone(r.price) === 'warn' ? 'Peak' : tone(r.price) === 'good' ? 'Off-Peak' : 'Rate');
  const money = (v: number) => `$${Math.round(v * 1000) % 10 ? v.toFixed(3) : v.toFixed(2)}`;
</script>

<Sheet bind:open title="Time-of-Use Rates" subtitle="Different prices at different times of day">
  <div class="sheet">
    <ListGroup footer={on ? undefined : 'Turn on if your utility charges more at peak times. Mining cost and the after-electricity numbers then follow the clock.'}>
      <ListRow title="Time-of-Use Rates" icon="clock" iconTint="good" chevron={false}>
        {#snippet accessory()}<Switch checked={on} label="Time-of-use rates" onchange={toggle} />{/snippet}
      </ListRow>
    </ListGroup>

    {#if on}
      <div class="strip" aria-hidden="true">
        <div class="bar">
          {#each segs as s, k (k)}
            <span class="seg t-{s.t}" style="left:{(s.a / 1440) * 100}%;width:{((s.b - s.a) / 1440) * 100}%"></span>
          {/each}
          <span class="now" style="left:{(nowMin / 1440) * 100}%"></span>
        </div>
        <div class="ticks"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>
      </div>

      <ListGroup header="Rates" footer={`Outside these windows: ${money(standard)}/kWh (your standard rate). If windows overlap, the first one wins.`}>
        {#each rates as r, i (i)}
          <div class="rate">
            <span class="dot t-{tone(r.price)}" title={label(r)}></span>
            <input type="time" value={r.from} aria-label="Rate {i + 1} starts" onchange={(e) => (e.currentTarget as HTMLInputElement).value && patch(i, { from: (e.currentTarget as HTMLInputElement).value })} />
            <span class="dash">–</span>
            <input type="time" value={r.to} aria-label="Rate {i + 1} ends" onchange={(e) => (e.currentTarget as HTMLInputElement).value && patch(i, { to: (e.currentTarget as HTMLInputElement).value })} />
            <span class="grow"></span>
            <PriceField value={r.price} label="Rate {i + 1} price" unit={false} onchange={(v) => patch(i, { price: v })} />
            <button class="rm" aria-label="Remove rate {i + 1}" onclick={() => remove(i)}><span><Icon name="minus" size={14} stroke={3} /></span></button>
          </div>
        {/each}
        <ListRow title="Add Rate" icon="plus" iconTint="good" chevron={false} onclick={add} />
      </ListGroup>

      <p class="nowline">
        <Icon name="bolt" size={14} />
        {#if current}Now {label(current).toLowerCase()}: <b>{money(current.price)}/kWh</b> until {hmText(current.to)}{:else}Now: <b>{money(standard)}/kWh</b> standard rate{/if}
      </p>
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-5);
  }
  .strip {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: var(--sp-4) var(--card-pad) var(--sp-3);
  }
  .bar {
    position: relative;
    height: 14px;
    border-radius: 7px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .seg {
    position: absolute;
    top: 0;
    bottom: 0;
  }
  .t-warn {
    background: var(--warn);
  }
  .t-good {
    background: var(--good);
  }
  .t-neutral {
    background: var(--label-3);
  }
  .now {
    position: absolute;
    top: -2px;
    bottom: -2px;
    width: 2px;
    margin-left: -1px;
    background: var(--label);
    border-radius: 1px;
  }
  .ticks {
    display: flex;
    justify-content: space-between;
    margin-top: 6px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .rate {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 52px;
    padding: 0 4px 0 var(--card-pad);
    border-bottom: 0.5px solid var(--separator);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
    margin-right: 4px;
  }
  .rate input[type='time'] {
    border: 0;
    background: var(--fill-3);
    border-radius: var(--r-sm);
    height: 34px;
    padding: 0 6px;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    font-variant-numeric: tabular-nums;
    color-scheme: light dark;
    min-width: 0;
  }
  .dash {
    color: var(--label-3);
  }
  .grow {
    flex: 1;
  }
  .rm {
    width: 44px;
    height: 44px;
    flex: none;
    border: 0;
    background: none;
    display: grid;
    place-items: center;
    cursor: pointer;
    padding: 0;
  }
  .rm span {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--bad);
    color: #fff;
  }
  .nowline {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .nowline b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
</style>
