<!--
  A compact stat: big value over a small caption. Symbol units (% °) hug the number at full size;
  word units (GHz, W, GB) sit after a hairline space, one step smaller.
    <Stat label="Clock" value="4.21 GHz" />   <Stat label="Temp" value="61°" color="var(--warn)" />
-->
<script lang="ts">
  import { hairline, splitUnit } from './metrics';

  interface Props {
    label: string;
    value: string;
    color?: string;
    /** small line under the caption */
    sub?: string;
  }
  let { label, value, color, sub }: Props = $props();
  const m = $derived(splitUnit(value));
</script>

<div class="stat">
  <span class="v metric" style={color ? `color:${color}` : undefined}>
    {#if m && m.unit}{m.n}{#if m.word}{hairline}<span class="u">{m.unit}</span>{:else}{m.unit}{/if}{:else}{value}{/if}
  </span>
  <span class="l">{label}</span>
  {#if sub}<span class="s num">{sub}</span>{/if}
</div>

<style>
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .v {
    font-size: var(--fs-title3);
    white-space: nowrap;
    transition: color 300ms;
  }
  .u {
    font-size: 0.72em;
    font-weight: var(--w-semibold);
    letter-spacing: 0;
  }
  .l {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .s {
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
</style>
