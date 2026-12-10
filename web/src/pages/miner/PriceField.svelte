<!--
  Direct-entry price per kWh: "$ [0.16] /kWh" with a decimal keypad. Commits on blur / Enter
  (comma or dot), clamps to 0…max and rounds to tenths of a cent; bad input snaps back.
    <PriceField value={0.16} label="Electricity price" onchange={(v) => …} />
-->
<script lang="ts">
  import { haptic } from '$lib/core/haptics';

  interface Props {
    value: number;
    label: string;
    max?: number;
    unit?: boolean;
    onchange: (v: number) => void;
  }
  let { value, label, max = 2, unit = true, onchange }: Props = $props();

  const fmt = (v: number) => (Math.round(v * 1000) % 10 ? v.toFixed(3) : v.toFixed(2));
  let focused = $state(false);
  let draft = $state('');
  $effect(() => {
    if (!focused) draft = fmt(value);
  });

  function commit() {
    focused = false;
    const v = Number(draft.replace(',', '.').replace(/[^\d.]/g, ''));
    if (!draft.trim() || !Number.isFinite(v)) {
      haptic('warning');
      draft = fmt(value);
      return;
    }
    const next = Math.round(Math.min(max, Math.max(0, v)) * 1000) / 1000;
    draft = fmt(next);
    if (next !== value) {
      haptic('light');
      onchange(next);
    }
  }
</script>

<label class="price">
  <span class="cur" aria-hidden="true">$</span>
  <input
    type="text"
    inputmode="decimal"
    enterkeyhint="done"
    aria-label={`${label}, dollars per kilowatt-hour`}
    autocomplete="off"
    spellcheck="false"
    bind:value={draft}
    onfocus={(e) => {
      focused = true;
      (e.currentTarget as HTMLInputElement).select();
    }}
    onblur={commit}
    onkeydown={(e) => {
      if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
      if (e.key === 'Escape') {
        draft = fmt(value);
        (e.currentTarget as HTMLInputElement).blur();
      }
    }}
  />
  {#if unit}<span class="unit" aria-hidden="true">/kWh</span>{/if}
</label>

<style>
  .price {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 44px;
    cursor: text;
  }
  .cur,
  .unit {
    color: var(--label-2);
    font-size: var(--fs-body);
    font-variant-numeric: tabular-nums;
  }
  .unit {
    font-size: var(--fs-footnote);
    margin-left: 2px;
  }
  input {
    width: 4.2em;
    height: 34px;
    border: 0;
    border-radius: var(--r-sm);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    text-align: center;
    padding: 0 4px;
  }
  input:focus {
    outline: 2px solid var(--accent-soft);
    background: var(--fill-2);
  }
</style>
