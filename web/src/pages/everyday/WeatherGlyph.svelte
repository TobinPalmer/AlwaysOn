<!-- Multicolour weather condition glyph (SF Symbols "multicolor" style), drawn in SVG so no emoji/icon-font
     is needed. Keyed off the WMO code the agent returns. -->
<script lang="ts">
  import { skyOf } from './wx';

  interface Props {
    code: number | null | undefined;
    day?: boolean;
    size?: number;
    label?: string;
  }
  let { code, day = true, size = 28, label }: Props = $props();

  const sky = $derived(skyOf(code));
  const CLOUD = 'M6.5 18a3.5 3.5 0 0 1-.4-6.98 5.5 5.5 0 0 1 10.6-1.4 4.2 4.2 0 1 1 .8 8.38z';
  const RAYS = Array.from({ length: 8 }, (_, i) => i * 45);
</script>

<svg class="g" width={size} height={size} viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
  {#snippet sun(x: number, y: number, s: number)}
    <g transform="translate({x} {y}) scale({s})">
      <circle r="4.4" fill="var(--wx-sun)" />
      {#each RAYS as a (a)}
        <line x1="0" y1="-6.6" x2="0" y2="-8.6" stroke="var(--wx-sun)" stroke-width="1.7" stroke-linecap="round" transform="rotate({a})" />
      {/each}
    </g>
  {/snippet}
  {#snippet moon(x: number, y: number, s: number)}
    <path transform="translate({x} {y}) scale({s})" d="M2.2-6.4A6.6 6.6 0 1 0 6.6 2.6 5.2 5.2 0 0 1 2.2-6.4z" fill="var(--wx-moon)" />
  {/snippet}

  {#if sky === 'clear'}
    {#if day}{@render sun(12, 12, 1)}{:else}{@render moon(11, 12, 1.15)}{/if}
  {:else if sky === 'mostly-clear' || sky === 'partly'}
    {#if day}{@render sun(9, 8.6, sky === 'partly' ? 0.72 : 0.82)}{:else}{@render moon(9.4, 8.4, 0.8)}{/if}
    <path d={CLOUD} fill="var(--wx-cloud)" transform={sky === 'partly' ? 'translate(1.6 2.2) scale(.92)' : 'translate(4.6 5.2) scale(.74)'} />
  {:else if sky === 'cloudy'}
    <path d={CLOUD} fill="var(--wx-cloud-2)" transform="translate(-1.6 -3.6) scale(.82)" />
    <path d={CLOUD} fill="var(--wx-cloud)" transform="translate(1 1.2)" />
  {:else if sky === 'fog'}
    <path d={CLOUD} fill="var(--wx-cloud)" transform="translate(0 -3)" />
    <line x1="4" y1="18.6" x2="20" y2="18.6" stroke="var(--wx-cloud-2)" stroke-width="1.7" stroke-linecap="round" />
    <line x1="6.5" y1="21.6" x2="17.5" y2="21.6" stroke="var(--wx-cloud-2)" stroke-width="1.7" stroke-linecap="round" />
  {:else}
    <path d={CLOUD} fill="var(--wx-cloud)" transform="translate(0 -4)" />
    {#if sky === 'snow'}
      {#each [[8, 18], [12, 20.5], [16, 18], [10, 22.6], [14, 22.6]] as [x, y] (`${x}${y}`)}
        <circle cx={x} cy={y} r="1.15" fill="var(--wx-snow)" />
      {/each}
    {:else if sky === 'storm'}
      <path d="M12.6 13.2 9.2 18.4h2.9l-1.4 4.6 4.3-6.2h-3l1.6-3.6z" fill="var(--wx-bolt)" />
      <line x1="6.6" y1="16.6" x2="5.6" y2="19.6" stroke="var(--wx-rain)" stroke-width="1.6" stroke-linecap="round" />
      <line x1="17.6" y1="16.6" x2="16.6" y2="19.6" stroke="var(--wx-rain)" stroke-width="1.6" stroke-linecap="round" />
    {:else}
      {#each sky === 'drizzle' ? [7.6, 12, 16.4] : [7, 10.4, 13.8, 17.2] as x, i (x)}
        <line x1={x + 0.9} y1={16.4 + (i % 2) * 1.4} x2={x - 0.4} y2={sky === 'drizzle' ? 18.6 + (i % 2) * 1.4 : 20.4 + (i % 2) * 1.4} stroke="var(--wx-rain)" stroke-width="1.6" stroke-linecap="round" />
      {/each}
    {/if}
  {/if}
</svg>

<style>
  .g {
    --wx-sun: #ffc93c;
    --wx-moon: #f1ead0;
    --wx-cloud: #f2f3f7;
    --wx-cloud-2: #a9b0bc;
    --wx-rain: #5ac8fa;
    --wx-snow: #ffffff;
    --wx-bolt: #ffd60a;
    display: block;
    flex-shrink: 0;
    overflow: visible;
  }
  :global([data-theme='light']) .g {
    --wx-sun: #ffb800;
    --wx-moon: #8a93ab;
    --wx-cloud: #b9c1cd;
    --wx-cloud-2: #8b95a5;
    --wx-rain: #2b8fe0;
    --wx-snow: #8db7e0;
    --wx-bolt: #f2b100;
  }
  /* On the coloured hero the glyph always uses its dark-theme palette. */
  :global(.on-sky) .g {
    --wx-sun: #ffd34d;
    --wx-moon: #f6f0d6;
    --wx-cloud: #ffffff;
    --wx-cloud-2: rgba(255, 255, 255, 0.62);
    --wx-rain: #8fdcff;
    --wx-snow: #ffffff;
    --wx-bolt: #ffe14d;
  }
</style>
