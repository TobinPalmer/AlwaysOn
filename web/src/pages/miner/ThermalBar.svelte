<!--
  Horizontal gauge with the thermal guard's zones: normal → reduce (amber) → stop (red).
  The fill grows with transform: scaleX so live updates stay cheap.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    label: string;
    value: number | null | undefined;
    /** amber zone starts here */
    warnAt: number;
    /** red zone starts here */
    badAt: number;
    min?: number;
    max?: number;
    icon?: IconName;
    format?: (v: number) => string;
    /** tick captions (default: formatted thresholds) */
    warnLabel?: string;
    badLabel?: string;
    detail?: string;
  }
  let { label, value, warnAt, badAt, min = 30, max, icon, format = (v) => `${Math.round(v)}°`, warnLabel, badLabel, detail }: Props = $props();

  const hi = $derived(max ?? badAt + Math.max(4, (badAt - warnAt) * 1.2));
  const pos = (v: number) => Math.max(0, Math.min(1, (v - min) / (hi - min || 1)));
  const tone = $derived(value == null ? 'none' : value >= badAt ? 'bad' : value >= warnAt ? 'warn' : 'good');
</script>

<div class="tb" data-tone={tone}>
  <div class="head">
    <span class="lbl">{#if icon}<Icon name={icon} size={15} />{/if}{label}</span>
    {#if detail}<span class="detail">{detail}</span>{/if}
    <span class="val num">{value == null ? '–' : format(value)}</span>
  </div>
  <div class="track" role="meter" aria-label={label} aria-valuemin={min} aria-valuemax={hi} aria-valuenow={value ?? undefined}>
    <span class="zone warn" style="left:{pos(warnAt) * 100}%; width:{(pos(badAt) - pos(warnAt)) * 100}%"></span>
    <span class="zone bad" style="left:{pos(badAt) * 100}%; right:0"></span>
    <span class="fill" style="transform:scaleX({value == null ? 0 : pos(value)})"></span>
    <span class="tick" style="left:{pos(warnAt) * 100}%"></span>
    <span class="tick" style="left:{pos(badAt) * 100}%"></span>
  </div>
  <div class="ticks num">
    <span style="left:{pos(warnAt) * 100}%">{warnLabel ?? format(warnAt)}</span>
    <span style="left:{pos(badAt) * 100}%">{badLabel ?? format(badAt)}</span>
  </div>
</div>

<style>
  .tb {
    --tone: var(--good);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .tb[data-tone='warn'] {
    --tone: var(--warn);
  }
  .tb[data-tone='bad'] {
    --tone: var(--bad);
  }
  .tb[data-tone='none'] {
    --tone: var(--label-3);
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .lbl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .lbl :global(svg) {
    color: var(--label-3);
    align-self: center;
  }
  .detail {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .val {
    margin-left: auto;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--tone);
    transition: color 300ms var(--ease-out);
  }
  .track {
    position: relative;
    height: 8px;
    border-radius: 4px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .zone {
    position: absolute;
    top: 0;
    bottom: 0;
  }
  .zone.warn {
    background: color-mix(in srgb, var(--warn) 22%, transparent);
  }
  .zone.bad {
    background: color-mix(in srgb, var(--bad) 22%, transparent);
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: 4px;
    background: var(--tone);
    transform-origin: left center;
    transition:
      transform 700ms var(--ease-out),
      background-color 300ms var(--ease-out);
  }
  .tick {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--surface);
  }
  .ticks {
    position: relative;
    height: 13px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .ticks span {
    position: absolute;
    transform: translateX(-50%);
    white-space: nowrap;
  }
</style>
