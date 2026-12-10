<!--
  iOS-style battery level: "64%" + a small battery glyph whose fill tracks the level.
  Normal levels draw in the label colour (like the status bar); low → amber, critical → red,
  charging → green with a bolt.
    <BatteryLevel percent={64} threshold={20} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    percent: number;
    charging?: boolean;
    /** below this the level reads as low (amber) */
    threshold?: number | null;
    /** hide the number, glyph only */
    compact?: boolean;
    label?: string;
  }
  let { percent, charging = false, threshold = 20, compact = false, label }: Props = $props();

  const p = $derived(Math.max(0, Math.min(100, Math.round(percent))));
  const tone = $derived(charging ? 'good' : p < 10 ? 'bad' : threshold != null && p < threshold ? 'warn' : 'normal');
</script>

<span class="batt {tone}" role="img" aria-label={label ?? `${p}% battery${charging ? ', charging' : ''}`}>
  {#if !compact}<span class="num">{p}%</span>{/if}
  <span class="glyph" aria-hidden="true">
    <span class="fill" style="transform:scaleX({Math.max(p, 6) / 100})"></span>
    {#if charging}<span class="bolt"><Icon name="bolt" size={9} stroke={2.6} /></span>{/if}
  </span>
</span>

<style>
  .batt {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }
  .num {
    font-size: var(--fs-subhead);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .glyph {
    position: relative;
    display: inline-flex;
    width: 25px;
    height: 12px;
    padding: 1.5px;
    border-radius: 4px;
    border: 1px solid color-mix(in oklab, var(--label) 38%, transparent);
  }
  .glyph::after {
    content: '';
    position: absolute;
    right: -3.5px;
    top: 3.5px;
    width: 2px;
    height: 4px;
    border-radius: 0 1.5px 1.5px 0;
    background: color-mix(in oklab, var(--label) 38%, transparent);
  }
  .fill {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 2px;
    background: var(--label);
    transform-origin: left center;
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .warn .fill {
    background: var(--warn);
  }
  .warn .num {
    color: var(--warn);
  }
  .bad .fill {
    background: var(--bad);
  }
  .bad .num {
    color: var(--bad);
  }
  .good .fill {
    background: var(--good);
  }
  .bolt {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--label);
  }
</style>
