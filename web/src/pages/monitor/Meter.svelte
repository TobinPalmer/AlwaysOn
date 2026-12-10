<!--
  Thin horizontal meter with optional stacked parts (used / cached …). Animates with transform.
    <Meter value={0.64} color="var(--accent)" />
    <Meter parts={[{ value: 0.4, color: 'var(--accent)' }, { value: 0.1, color: 'var(--cool)' }]} />
    <Meter value={0.7} marker={0.8} />    (dashed tick, e.g. a power limit or charge limit)
-->
<script lang="ts">
  interface Part {
    value: number;
    color: string;
  }
  interface Props {
    value?: number | null;
    color?: string;
    parts?: Part[];
    marker?: number | null;
    height?: number;
    label?: string;
  }
  let { value, color = 'var(--accent)', parts, marker = null, height = 6, label }: Props = $props();

  const clamp = (v: number) => Math.max(0, Math.min(1, v || 0));
  const segs = $derived.by(() => {
    const list = parts ?? [{ value: value ?? 0, color }];
    let x = 0;
    return list.map((p) => {
      const w = clamp(Math.min(p.value, 1 - x));
      const s = { left: x, w, color: p.color };
      x += w;
      return s;
    });
  });
  const total = $derived(segs.reduce((a, s) => a + s.w, 0));
</script>

<div
  class="meter"
  style="--h:{height}px"
  role="meter"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={Math.round(total * 100)}
>
  {#each segs as s, i (i)}
    <span class="seg" style="left:{s.left * 100}%;width:100%;transform:scaleX({s.w});background:{s.color}"></span>
  {/each}
  {#if marker != null}<span class="mark" style="left:{clamp(marker) * 100}%"></span>{/if}
</div>

<style>
  .meter {
    position: relative;
    height: var(--h);
    border-radius: var(--h);
    background: var(--track);
    overflow: hidden;
  }
  .seg {
    position: absolute;
    top: 0;
    bottom: 0;
    transform-origin: left center;
    transition: transform 700ms var(--ease-out);
  }
  .mark {
    position: absolute;
    top: -1px;
    bottom: -1px;
    width: 2px;
    margin-left: -1px;
    background: var(--label);
    opacity: 0.55;
    border-radius: 1px;
  }
  @media (prefers-reduced-motion: reduce) {
    .seg {
      transition: none;
    }
  }
</style>
