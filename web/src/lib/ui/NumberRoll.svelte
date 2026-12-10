<!--
  Rolling digits (odometer). Each digit is a 0–9 strip that springs to its new position.
    <NumberRoll value={hashrate} format={(n) => n.toFixed(1)} />
  Non-digit characters (".", ",", "%", units) are rendered static. Digits are keyed from the right
  so 99 → 100 adds a column on the left instead of re-rolling everything.
-->
<script lang="ts">
  interface Props {
    value: number | null | undefined;
    format?: (n: number) => string;
    /** shown when value is null */
    placeholder?: string;
    class?: string;
    label?: string;
  }
  let { value, format = (n: number) => String(Math.round(n)), placeholder = '–', class: cls = '', label }: Props = $props();

  const text = $derived(value == null || !Number.isFinite(value) ? placeholder : format(value));
  const chars = $derived(
    [...text].map((c, i, a) => ({ c, key: a.length - i, digit: c >= '0' && c <= '9' ? c.charCodeAt(0) - 48 : -1 })),
  );
  const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
</script>

<span class="roll num {cls}" aria-label={label ? `${label} ${text}` : text} role="img">
  {#each chars as ch (ch.key)}
    {#if ch.digit >= 0}
      <span class="col" aria-hidden="true">
        <span class="sizer">0</span>
        <span class="strip" style="transform:translateY({-ch.digit * 10}%)">
          {#each DIGITS as d}<span>{d}</span>{/each}
        </span>
      </span>
    {:else}
      <span class="sym" aria-hidden="true">{ch.c}</span>
    {/if}
  {/each}
</span>

<style>
  .roll {
    display: inline-flex;
    align-items: flex-start;
    white-space: nowrap;
    line-height: 1.1;
    vertical-align: bottom;
  }
  .col {
    position: relative;
    display: inline-block;
    overflow: hidden;
    height: 1.1em;
    line-height: 1.1;
    /* soften the strip edges while rolling */
    -webkit-mask-image: linear-gradient(transparent, #000 12%, #000 88%, transparent);
    mask-image: linear-gradient(transparent, #000 12%, #000 88%, transparent);
  }
  .sizer {
    visibility: hidden;
  }
  .strip {
    position: absolute;
    inset: 0 0 auto 0;
    display: flex;
    flex-direction: column;
    text-align: center;
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
    will-change: transform;
  }
  .strip > span {
    display: block;
    height: 1.1em;
  }
  .sym {
    display: inline-block;
    height: 1.1em;
    line-height: 1.1;
  }
</style>
