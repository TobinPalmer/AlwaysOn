<!--
  Electricity price editor (opened from the Projected card's inline "Electricity" row). Direct
  decimal entry with a live preview of what the new price does to power cost and net per day.
  Saves through the shared miner config store (GET /miner/config → PUT full config).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { money } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { minerCfg } from '../configStore.svelte';

  interface Props {
    open?: boolean;
    /** current price (from status.earnings) */
    kwh: number;
    gross: number;
    power: number;
  }
  let { open = $bindable(false), kwh, gross, power }: Props = $props();

  const PRESETS = [0.1, 0.16, 0.25, 0.35];
  let text = $state('');
  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (open) {
      text = kwh.toFixed(kwh * 100 === Math.round(kwh * 100) ? 2 : 3);
      void minerCfg.load();
      setTimeout(() => input?.select(), 350);
    }
  });

  const value = $derived.by(() => {
    const v = Number(text.replace(',', '.').replace(/[^0-9.]/g, ''));
    return text.trim() === '' || !Number.isFinite(v) ? null : v;
  });
  const invalid = $derived(value == null || value < 0 || value > 2);
  // the miner's power cost scales linearly with the price
  const nextPower = $derived(value != null && kwh > 0 ? (power * value) / kwh : null);
  const nextNet = $derived(nextPower != null ? gross - nextPower : null);
  const tou = $derived((minerCfg.cfg?.tou_rates?.length ?? 0) > 0);

  function save() {
    if (invalid || value == null) return;
    const prev = minerCfg.cfg?.electricity_usd_per_kwh ?? kwh;
    const v = Math.round(value * 1000) / 1000;
    open = false;
    if (Math.abs(v - prev) < 1e-9) return;
    if (!minerCfg.cfg) {
      toast.error("Couldn't load miner settings");
      return;
    }
    minerCfg.save((c) => (c.electricity_usd_per_kwh = v));
    haptic('success');
    toast.undo(`Electricity set to $${v.toFixed(v * 100 === Math.round(v * 100) ? 2 : 3)}/kWh`, () => minerCfg.save((c) => (c.electricity_usd_per_kwh = prev)));
  }
</script>

<Sheet bind:open title="Electricity Price" subtitle="What you pay per kilowatt-hour" detents={['medium']}>
  {#snippet leading()}<Button variant="plain" size="sm" onclick={() => (open = false)}>Cancel</Button>{/snippet}
  {#snippet trailing()}<Button variant="plain" size="sm" disabled={invalid} onclick={save}>Save</Button>{/snippet}
  <form
    class="body"
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <label class="field surface" class:bad={invalid && text.trim() !== ''}>
      <span class="cur">$</span>
      <input
        bind:this={input}
        bind:value={text}
        type="text"
        inputmode="decimal"
        enterkeyhint="done"
        autocomplete="off"
        aria-label="Price per kilowatt-hour in US dollars"
        aria-invalid={invalid}
        class="num"
      />
      <span class="unit">/ kWh</span>
    </label>
    {#if invalid && text.trim() !== ''}<p class="err">Enter a price between $0 and $2.00 per kWh.</p>{/if}

    <div class="chips" role="group" aria-label="Common prices">
      {#each PRESETS as p (p)}
        <Pressable class="chip num {value === p ? 'on' : ''}" pressed={value === p} haptic="select" onclick={() => (text = p.toFixed(2))}>${p.toFixed(2)}</Pressable>
      {/each}
    </div>

    <div class="preview surface num" aria-live="polite">
      <div><span>Power cost</span><b>{nextPower != null ? `−${money(nextPower)}` : '–'}<small>/day</small></b></div>
      <div><span>Net</span><b class:neg={(nextNet ?? 0) < 0} class:pos={(nextNet ?? 0) > 0}>{money(nextNet)}<small>/day</small></b></div>
      <div><span>Net / month</span><b class:neg={(nextNet ?? 0) < 0}>{nextNet != null ? money(nextNet * 30) : '–'}</b></div>
    </div>
    <p class="fine">
      Find it on your power bill (total ÷ kWh used). The US average is about $0.16.
      {#if tou}Time-of-use rates are set — this flat price is used outside them.{/if}
      <button type="button" class="link" onclick={() => ((open = false), nav.push('miner/config', { section: 'power' }))}>More power settings</button>
    </p>
  </form>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-4) var(--sp-6);
  }
  .field {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    border: 1.5px solid transparent;
    transition: border-color 160ms;
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  .field.bad {
    border-color: var(--bad);
  }
  .cur,
  .unit {
    font-size: var(--fs-title2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .unit {
    font-size: var(--fs-headline);
  }
  input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    font: inherit;
    font-size: 40px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
    padding: 0;
  }
  .err {
    margin: -4px 4px 0;
    font-size: var(--fs-footnote);
    color: var(--bad);
  }
  .chips {
    display: flex;
    gap: var(--sp-2);
  }
  .chips :global(.chip) {
    flex: 1;
    min-height: 44px;
    display: grid;
    place-items: center;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .chips :global(.chip.on) {
    background: var(--accent);
    color: var(--on-accent, #fff);
  }
  .preview {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
  }
  .preview div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .preview span {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .preview b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .preview small {
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular, 400);
    color: var(--label-3);
    margin-left: 1px;
  }
  .pos {
    color: var(--good) !important;
  }
  .neg {
    color: var(--bad) !important;
  }
  .fine {
    margin: 0 4px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .link {
    display: inline;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--accent);
    cursor: pointer;
  }
</style>
