<!--
  One template card, shared by the page's rail and the gallery sheet. A recommendation ("Recommended
  for your RTX 5080") shows as an accent line with a sparkle above the title.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { PALETTE } from './catalog';
  import type { TemplateCard } from './templates';

  interface Props {
    t: TemplateCard & { why?: string };
    onuse: (t: TemplateCard) => void;
    /** fill the grid cell instead of the rail's fixed width */
    fluid?: boolean;
    /** one-line backtest ("Would have run 4× this week"); undefined while it's being worked out */
    line?: string | null;
    /** keep the backtest line's height while it loads, so the card never grows under a finger */
    reserve?: boolean;
  }
  let { t, onuse, fluid = false, line, reserve = false }: Props = $props();
  const sw = $derived(PALETTE.find((p) => p.key === t.color) ?? PALETTE[0]);
</script>

<div class="tc" class:fluid>
<Pressable class="tcard surface" label="Use template: {t.title}" onclick={() => onuse(t)}>
  <span class="top">
    <span class="chip" class:ink={sw.key === 'amber'} style="--sw: {sw.hex}"><Icon name={t.icon} size={19} stroke={2.1} /></span>
    <span class="use" aria-hidden="true"><Icon name="plus" size={15} stroke={2.6} /></span>
  </span>
  {#if t.why}<span class="why"><Icon name="sparkle" size={12} stroke={2.2} /><span>{t.why}</span></span>{/if}
  <span class="ct">{t.title}</span>
  <span class="cb">{t.blurb}</span>
  {#if line || (reserve && line === undefined)}
    <span class="bt" class:on={!!line}><Icon name="history" size={12} stroke={2.2} /><span>{line ?? 'Checking this week…'}</span></span>
  {/if}
</Pressable>
</div>

<style>
  .tc {
    width: 196px;
    height: 100%;
  }
  .tc.fluid {
    width: 100%;
  }
  .tc > :global(.tcard) {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    height: 100%;
    min-height: 156px;
    padding: 14px;
    text-align: left;
  }
    .top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
  }
  .chip {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--sw);
    color: #fff;
  }
  .chip.ink {
    color: #1d1503;
  }
  .use {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .why {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    margin-top: 12px;
    font-size: 12px;
    line-height: 1.25;
    color: var(--accent);
  }
  .why :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .why span {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .ct {
    margin-top: 12px;
    font-size: 16px;
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    line-height: 1.25;
    color: var(--label);
  }
  .why + .ct {
    margin-top: 3px;
  }
  .cb {
    margin-top: 4px;
    font-size: 13px;
    line-height: 1.35;
    color: var(--label-2);
    text-wrap: pretty;
  }
  .bt {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: auto;
    padding-top: 10px;
    font-size: 12px;
    line-height: 1.25;
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
    opacity: 0.55;
    transition: opacity var(--dur-ui, 0.2s) var(--ease-out);
  }
  .bt.on {
    opacity: 1;
  }
  .bt span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bt :global(svg) {
    flex: none;
    color: var(--label-3);
  }
</style>
