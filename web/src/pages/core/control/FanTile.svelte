<!--
  Fans module (2×2): live CPU/GPU fan RPM and temperatures from the `system` topic, a spinning fan
  glyph whose speed follows the RPM, and a Boost button (full-speed curve for 15 min, auto-restores).
  Tapping (or long-pressing) the body opens the Fans module sheet (curve, temps, boost durations).
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { num } from '$lib/core/format';
  import { level } from '$lib/ui/levels';
  import type { SystemSample, PerfState } from '$lib/types/system';
  import { boost } from './boost.svelte.js';

  interface Props {
    sys: SystemSample | undefined;
    perf: PerfState | undefined;
    disabled?: boolean;
    onboost: () => void;
    /** open the full Fans module (sheet) */
    onopen: () => void;
  }
  let { sys, perf, disabled = false, onboost, onopen }: Props = $props();

  const fans = $derived(sys?.fans ?? []);
  const cpuFan = $derived(fans.find((f) => /cpu/i.test(f.name)) ?? fans[0]);
  const gpuFan = $derived(fans.find((f) => /gpu/i.test(f.name)) ?? (fans.length > 1 ? fans[1] : undefined));
  const cpuT = $derived(sys?.cpu.temp_c ?? null);
  const gpuT = $derived(sys?.gpu?.[0]?.temp_c ?? null);
  const maxRpm = $derived(Math.max(0, ...fans.map((f) => f.rpm)));
  // one revolution every 2.4 s at idle → 0.35 s flat out; stopped fans don't spin
  const spin = $derived(maxRpm < 200 ? 0 : Math.max(0.35, 2.4 - (maxRpm / 6500) * 2.05));
  const canBoost = $derived(!!(perf?.fan_curves_supported || perf?.fan_boost_supported));

  let now = $state(Date.now());
  $effect(() => {
    if (!boost.state.active) return;
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });
  const left = $derived(boost.state.until_ms ? Math.max(0, boost.state.until_ms - now) : 0);
  const leftText = $derived(`${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`);
  const progress = $derived(boost.state.minutes && boost.state.until_ms ? 1 - left / (boost.state.minutes * 60_000) : 0);
  // shared colour scale (levels.ts): calm temps stay label-2, only warm/hot ones get colour
  const hot = (t: number | null, m: 'cpu_temp' | 'gpu_temp') => {
    const lv = level(m, t);
    return lv === 'warn' || lv === 'bad' ? lv : '';
  };
</script>

<div class="fans" class:boosting={boost.state.active}>
  <Pressable class="hit" label="Fans — show fan curve and boost options" onclick={onopen} feedback="none" {disabled}><span class="sr-only">Fan details</span></Pressable>
  <div class="head">
    <span class="glyph" class:spinning={spin > 0} style="--spin:{spin || 1}s"><Icon name="fan" size={18} stroke={2} /></span>
    <span class="ht">Fans</span>
    {#if perf?.mode}<span class="hm">{perf.mode[0].toUpperCase() + perf.mode.slice(1)}</span>{/if}
  </div>
  <div class="rows">
    {#each [{ l: 'CPU', f: cpuFan, t: cpuT, m: 'cpu_temp' as const }, { l: 'GPU', f: gpuFan, t: gpuT, m: 'gpu_temp' as const }] as r (r.l)}
      <div class="row" role="group" aria-label="{r.l} fan {r.f ? `${num(r.f.rpm)} rpm` : 'unavailable'}{r.t == null ? '' : `, ${Math.round(r.t)} degrees`}">
        <span class="rl" aria-hidden="true">{perf?.fan_boost_supported ? r.f?.name ?? r.l : r.l}</span>
        <span class="rpm num" aria-hidden="true">{#if r.f}<NumberRoll value={r.f.rpm} format={(n) => num(n)} /><span class="unit">rpm</span>{:else}–{/if}</span>
        <span class="rt num {hot(r.t, r.m)}" aria-hidden="true">{r.t == null ? '' : `${Math.round(r.t)}°`}</span>
      </div>
    {/each}
  </div>
  <Pressable
    class="boost {boost.state.active ? 'on' : ''}"
    label={boost.state.active ? `End boost, ${leftText} left` : 'Boost fans for 15 minutes'}
    pressed={boost.state.active}
    haptic="medium"
    disabled={disabled || !canBoost || boost.busy}
    onclick={onboost}
  >
    {#if boost.state.active}<span class="bfill" style="transform: scaleX({1 - progress})" aria-hidden="true"></span>{/if}
    {#if boost.busy}<Spinner size={15} />{:else}<Icon name="wind" size={16} stroke={2.2} />{/if}
    <span>{boost.state.active ? `Boost · ${leftText}` : canBoost ? 'Boost' : 'No fan control'}</span>
  </Pressable>
</div>

<style>
  .fans {
    position: relative;
    isolation: isolate;
    height: 100%;
    display: flex;
    flex-direction: column;
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    overflow: hidden;
  }
  .fans :global(.hit) {
    position: absolute !important;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }
  .glyph {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
  }
  .boosting .glyph {
    background: var(--cool);
    color: oklch(0.2 0.03 230);
  }
  .glyph.spinning :global(svg) {
    animation: spin var(--spin) linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  :global([data-motion='reduce']) .glyph.spinning :global(svg) {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .glyph.spinning :global(svg) {
      animation: none;
    }
  }
  .ht {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .hm {
    margin-left: auto;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  /* the readings fill the space between header and Boost, centred, so there's no dead band */
  .rows {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    pointer-events: none;
  }
  /* NumberRoll's clipped digit columns have no usable text baseline, so every cell is bottom-aligned
     with the same 1.1 line-height: the label, the rpm digits, the unit and the temperature then share
     one optical baseline (≤1px apart). */
  .row {
    display: grid;
    grid-template-columns: 30px 1fr auto;
    align-items: end;
    gap: 4px;
    line-height: 1.1;
  }
  .rl {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    letter-spacing: 0.02em;
    padding-bottom: 1px;
  }
  .rpm {
    display: inline-flex;
    align-items: flex-end;
    gap: 3px;
    min-width: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
  }
  .unit {
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium);
    color: var(--label-2);
    letter-spacing: 0;
    padding-bottom: 1px;
  }
  .rt {
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    color: var(--label-2);
  }
  .rt.warn {
    color: var(--warn);
  }
  .rt.bad {
    color: var(--bad);
  }
  .fans :global(.boost) {
    position: relative;
    margin-top: 8px;
    height: 36px;
    border-radius: var(--r-pill);
    display: flex !important;
    align-items: center;
    justify-content: center;
    gap: 6px;
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    overflow: hidden;
    isolation: isolate;
  }
  .fans :global(.boost.on) {
    background: color-mix(in oklab, var(--cool) 28%, transparent);
    color: var(--cool);
  }
  .fans :global(.boost[aria-disabled='true']) {
    color: var(--label-3);
  }
  .bfill {
    position: absolute;
    inset: 0;
    z-index: -1;
    background: color-mix(in oklab, var(--cool) 30%, transparent);
    transform-origin: left;
    transition: transform 1s linear;
  }
</style>
