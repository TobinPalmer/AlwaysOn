<!--
  iOS-style duration wheel (hours · minutes), for "in 1 hr 30 min" timers. value = minutes.

    <DurationWheel bind:value={minutes} label="Shut down in" />
-->
<script lang="ts">
  import WheelColumn from './WheelColumn.svelte';

  interface Props {
    value: number;
    step?: number;
    /** shortest allowed duration in minutes */
    min?: number;
    maxHours?: number;
    label: string;
  }
  let { value = $bindable(), step = 5, min = 5, maxHours = 23, label }: Props = $props();

  const hours = $derived(Array.from({ length: maxHours + 1 }, (_, i) => String(i)));
  const mins = $derived(Array.from({ length: Math.ceil(60 / step) }, (_, i) => String(i * step)));
  const h = $derived(Math.min(maxHours, Math.floor(value / 60)));
  const mi = $derived(Math.round((value % 60) / step) % mins.length);

  function set(nh: number, nm: number) {
    const v = Math.max(min, nh * 60 + nm * step);
    if (v !== value) value = v;
  }
</script>

<div class="dw" role="group" aria-label={label}>
  <div class="band" aria-hidden="true"></div>
  <div class="col">
    <WheelColumn items={hours} index={h} label="Hours" align="end" width="56px" onpick={(i) => set(i, mi)} />
    <span class="unit" aria-hidden="true">hr</span>
  </div>
  <div class="col">
    <WheelColumn items={mins} index={mi} label="Minutes" align="end" width="56px" cyclic onpick={(i) => set(h, i)} />
    <span class="unit" aria-hidden="true">min</span>
  </div>
</div>

<style>
  .dw {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: var(--sp-4);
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
  .col {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .unit {
    min-width: 30px;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
</style>
