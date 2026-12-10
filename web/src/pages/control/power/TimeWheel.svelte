<!--
  iOS-style time picker wheel (hour · minute · AM/PM, or 24-hour by locale). Hour and minute spin endlessly.

    <TimeWheel bind:value={min} label="Shut down at" />     value = minutes after midnight
-->
<script lang="ts">
  import WheelColumn from './WheelColumn.svelte';

  interface Props {
    value: number;
    step?: number;
    label: string;
    onchange?: (v: number) => void;
  }
  let { value = $bindable(), step = 5, label, onchange }: Props = $props();

  const h12 = (() => {
    const hc = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
    return hc === 'h11' || hc === 'h12';
  })();
  const parts = new Intl.DateTimeFormat(undefined, { hour: 'numeric', hour12: true }).formatToParts(new Date(2000, 0, 1, 1));
  const am = parts.find((p) => p.type === 'dayPeriod')?.value ?? 'AM';
  const pm = new Intl.DateTimeFormat(undefined, { hour: 'numeric', hour12: true }).formatToParts(new Date(2000, 0, 1, 13)).find((p) => p.type === 'dayPeriod')?.value ?? 'PM';

  const hours = h12 ? Array.from({ length: 12 }, (_, i) => String(i === 0 ? 12 : i)) : Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  const mins = $derived(Array.from({ length: Math.ceil(60 / step) }, (_, i) => String(i * step).padStart(2, '0')));

  const h = $derived(Math.floor(value / 60));
  const mi = $derived(Math.round((value % 60) / step) % mins.length);
  const isPm = $derived(h >= 12);

  function set(nh: number, nm: number) {
    const v = ((nh * 60 + nm * step) % 1440 + 1440) % 1440;
    if (v === value) return;
    value = v;
    onchange?.(v);
  }
</script>

<div class="tw" role="group" aria-label={label}>
  <div class="band" aria-hidden="true"></div>
  <!-- equal-width, centre-aligned columns: the visible group sits on the card's centre line
       (end/start alignment left the short hour and the wide AM/PM unbalanced, right of centre) -->
  <WheelColumn items={hours} index={h12 ? h % 12 : h} label="Hour" align="center" cyclic onpick={(i) => set(h12 ? i + (isPm ? 12 : 0) : i, mi)} />
  <WheelColumn items={mins} index={mi} label="Minute" align="center" cyclic onpick={(i) => set(h, i)} />
  {#if h12}
    <WheelColumn items={[am, pm]} index={isPm ? 1 : 0} label="AM or PM" align="center" onpick={(i) => set((h % 12) + (i ? 12 : 0), mi)} />
  {/if}
</div>

<style>
  .tw {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 2px;
    padding: 0 var(--sp-2);
  }
  .band {
    position: absolute;
    left: var(--sp-2);
    right: var(--sp-2);
    top: 50%;
    height: 34px;
    transform: translateY(-50%);
    border-radius: 9px;
    background: var(--fill-3);
    pointer-events: none;
  }
</style>
