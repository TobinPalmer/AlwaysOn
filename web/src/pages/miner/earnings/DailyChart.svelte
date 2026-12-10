<!--
  Daily earnings: one stacked bar per local day (electricity at the bottom, net on top), 7D / 30D.
  Drag or tap across the bars to read a day (Apple Health style); the summary above follows.
-->
<script lang="ts">
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { money, duration } from '$lib/core/format';
  import { niceMax } from '$lib/ui/chart';
  import { moneyAxis, type DayBar } from './data';
  import { joinMeta } from '../shared';

  interface Props {
    bars: DayBar[] | null;
    range: '7d' | '30d';
    error?: string | null;
    onrange: (r: '7d' | '30d') => void;
  }
  let { bars, range, error = null, onrange }: Props = $props();

  let sel = $state<number | null>(null);
  let plot = $state<HTMLDivElement>();
  $effect(() => {
    void range;
    sel = null;
  });

  const list = $derived(bars ?? []);
  const max = $derived(niceMax(Math.max(0.01, ...list.map((b) => Math.max(b.gross, b.power)))));
  const ticks = $derived([max, max / 2, 0]);
  const real = $derived(list.filter((b) => !b.empty));
  const tot = $derived({
    net: real.reduce((s, b) => s + b.net, 0),
    gross: real.reduce((s, b) => s + b.gross, 0),
    power: real.reduce((s, b) => s + b.power, 0),
    days: real.filter((b) => !b.partial).length || real.length,
  });
  const avg = $derived(tot.days ? real.filter((b) => !b.partial || real.length === 1).reduce((s, b) => s + b.net, 0) / tot.days : 0);
  const best = $derived(real.length ? real.reduce((a, b) => (b.net > a.net ? b : a)) : null);
  const cur = $derived(sel != null ? list[sel] : null);
  const pool = $derived(real.some((b) => b.source === 'pool'));

  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const wk = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
  const md = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const xlab = (b: DayBar, i: number, n: number) => (n <= 10 ? wk.format(b.day) : i % 7 === (n - 1) % 7 ? md.format(b.day) : '');

  function pick(e: PointerEvent) {
    if (!plot || !list.length) return;
    const r = plot.getBoundingClientRect();
    const i = Math.max(0, Math.min(list.length - 1, Math.floor(((e.clientX - r.left) / r.width) * list.length)));
    if (i !== sel) {
      sel = i;
      haptic('select');
    }
  }
  function down(e: PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pick(e);
  }
  function key(e: KeyboardEvent) {
    if (!list.length) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      sel = Math.max(0, Math.min(list.length - 1, (sel ?? list.length - 1) + (sel == null ? 0 : d)));
      haptic('select');
    } else if (e.key === 'Escape') sel = null;
  }
  const h = (v: number) => Math.max(0, Math.min(1, v / max));
</script>

<section class="card daily" aria-label="Daily earnings">
  <header class="top">
    <div class="sum" aria-live="polite">
      {#if cur}
        {@const isBest = !!best && best.net > 0 && best.day === cur.day && real.length > 1}
        <span class="k">{joinMeta(dayFmt.format(cur.day), cur.partial && 'so far', isBest && 'best day')}</span>
        {#if cur.empty}
          <b class="v num dim">No data</b>
          <span class="sub">The agent wasn’t recording this day</span>
        {:else}
          <b class="v num" class:neg={cur.net < 0}>{money(cur.net)}<small>net</small></b>
          <span class="sub num">{joinMeta(`${money(cur.gross)} earned`, `−${money(cur.power)} power`)}</span>
          <span class="sub sub2 num">{cur.minutes ? `${duration(cur.minutes * 60)} mining` : 'Not mining'}</span>
        {/if}
      {:else if bars}
        <span class="k">{joinMeta(range === '7d' ? 'Last 7 days' : 'Last 30 days', 'net')}</span>
        <b class="v num" class:neg={tot.net < 0}>{money(tot.net)}</b>
        <span class="sub num">{`${range === '7d' ? '7-day' : '30-day'} avg ${money(avg)}/day`}</span>
        <span class="sub sub2 num"
          >{joinMeta(`−${money(tot.power)} power`, best && best.net > 0 && real.length > 1 ? `Best ${md.format(best.day)} ${money(best.net)}` : null)}</span
        >
      {:else}
        <span class="k">{range === '7d' ? 'Last 7 days' : 'Last 30 days'}</span>
        <Skeleton w="120px" h={26} delay={0} />
        <Skeleton w="170px" h={12} delay={0} />
        <Skeleton w="110px" h={12} delay={0} />
      {/if}
    </div>
    <Segmented size="sm" label="Range" value={range} options={[{ value: '7d', label: '7D' }, { value: '30d', label: '30D' }]} onchange={(v) => onrange(v)} />
  </header>

  {#if error && !bars}
    <p class="err">{joinMeta('Couldn’t load history', error)}</p>
  {:else}
    <div class="chart">
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        class="plot"
        class:scrub={sel != null}
        bind:this={plot}
        role="slider"
        tabindex="0"
        aria-label="Day"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, list.length - 1)}
        aria-valuenow={sel ?? list.length - 1}
        aria-valuetext={cur ? `${dayFmt.format(cur.day)}: ${money(cur.net)} net` : 'Latest'}
        onpointerdown={down}
        onpointermove={(e) => e.buttons && pick(e)}
        onkeydown={key}
        onblur={() => (sel = null)}
      >
        {#each ticks as t, i (i)}
          <i class="grid" style="bottom:{(t / max) * 100}%"></i>
        {/each}
        {#if bars}
          {#key range}
            <div class="bars" style="--n:{list.length}">
              {#each list as b, i (b.day)}
                <div class="col" class:on={sel === i} class:off={sel != null && sel !== i} class:partial={b.partial} style="--i:{i}">
                  {#if b.empty}
                    <span class="stub"></span>
                  {:else}
                    <span class="stack" style="height:{h(Math.max(b.gross, b.power)) * 100}%">
                      {#if b.net > 0}<span class="net" style="flex:{b.net}"></span>{/if}
                      <span class="pow" class:loss={b.net < 0} style="flex:{Math.max(b.power, 1e-6)}"></span>
                    </span>
                    {#if b.partial && sel == null}
                      <span class="sofar num" style="--h:{h(Math.max(b.gross, b.power)) * 100}%">{money(b.gross)} so far</span>
                    {/if}
                  {/if}
                </div>
              {/each}
            </div>
          {/key}
        {:else}
          <div class="bars ghost" style="--n:{range === '7d' ? 7 : 30}">
            {#each Array(range === '7d' ? 7 : 30) as _, i (i)}
              <div class="col"><span class="stack sk" style="height:{30 + ((i * 37) % 50)}%"></span></div>
            {/each}
          </div>
        {/if}
      </div>
      <div class="yax num" aria-hidden="true">
        {#each ticks as t, i (i)}<span style="bottom:{(t / max) * 100}%">{moneyAxis(t, max)}</span>{/each}
      </div>
    </div>
    <div class="xax num" style="--n:{list.length || (range === '7d' ? 7 : 30)}" aria-hidden="true">
      {#each list as b, i (b.day)}<span class:today={b.partial}>{xlab(b, i, list.length)}</span>{/each}
    </div>
    <footer class="legend">
      <span><i class="dot net"></i>Net</span>
      <span><i class="dot pow"></i>Electricity</span>
      <span class="src">{pool ? 'Pool-credited coins at today’s price' : 'Estimated from hashrate & prices'}</span>
    </footer>
  {/if}
</section>

<style>
  .card {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: var(--card-pad);
    box-shadow: var(--shadow-card);
  }
  .top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .sum {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    min-height: 80px;
  }
  .k {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .v {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    color: var(--good);
    line-height: 1.15;
    letter-spacing: -0.01em;
  }
  .v small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    margin-left: 5px;
  }
  .v.neg {
    color: var(--bad);
  }
  .v.dim {
    color: var(--label-3);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub2 {
    margin-top: -2px;
    color: var(--label-3);
  }
  .chart {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
    margin-top: var(--sp-4);
  }
  .plot {
    position: relative;
    height: 150px;
    touch-action: pan-y;
    outline: none;
    border-radius: 6px;
  }
  .plot:focus-visible {
    box-shadow: 0 0 0 2px var(--focus);
  }
  .grid {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
    border-top: 0.5px dashed var(--separator);
  }
  .grid:last-of-type {
    border-top-style: solid;
  }
  .yax {
    position: relative;
    width: 34px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .yax span {
    position: absolute;
    right: 0;
    transform: translateY(50%);
    line-height: 1;
  }
  .bars {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: repeat(var(--n), 1fr);
    gap: calc(clamp(2px, 30px / var(--n) * 2, 10px));
    align-items: end;
  }
  .col {
    height: 100%;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    transition: opacity 180ms var(--ease-out);
  }
  .col.off {
    opacity: 0.4;
  }
  .stack {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 30px;
    min-height: 3px;
    border-radius: 4px 4px 2px 2px;
    overflow: hidden;
    transform-origin: bottom;
    animation: grow 620ms var(--ease-out) both;
    animation-delay: calc(var(--i, 0) * 18ms);
  }
  @keyframes grow {
    from {
      transform: scaleY(0);
    }
  }
  .net {
    background: var(--good);
    min-height: 1px;
  }
  .pow {
    background: var(--label-4);
    min-height: 1px;
  }
  .pow.loss {
    background: var(--bad);
  }
  /* today is still accruing: hatched + dashed outline, never a faded "dead day" */
  .col {
    position: relative;
  }
  .partial .stack {
    outline: 1px dashed color-mix(in srgb, var(--good) 70%, transparent);
    outline-offset: 1px;
  }
  .partial .net {
    background: repeating-linear-gradient(-45deg, var(--good) 0 3px, color-mix(in srgb, var(--good) 45%, transparent) 3px 6px);
  }
  .partial .pow {
    background: repeating-linear-gradient(-45deg, var(--label-4) 0 3px, color-mix(in srgb, var(--label-4) 45%, transparent) 3px 6px);
  }
  .partial .pow.loss {
    background: repeating-linear-gradient(-45deg, var(--bad) 0 3px, color-mix(in srgb, var(--bad) 45%, transparent) 3px 6px);
  }
  .sofar {
    position: absolute;
    right: 0;
    bottom: min(calc(var(--h) + 5px), calc(100% - 12px));
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--good);
    white-space: nowrap;
    line-height: 1;
    pointer-events: none;
  }
  .col.on .stack {
    box-shadow: 0 0 0 2px var(--surface), 0 0 0 3.5px var(--label-3);
  }
  .stub {
    width: 100%;
    max-width: 30px;
    height: 3px;
    border-radius: 2px;
    background: var(--fill-2);
  }
  .ghost .stack {
    animation: none;
  }
  .sk {
    background: var(--fill-2);
  }
  .xax {
    display: grid;
    grid-template-columns: repeat(var(--n), 1fr);
    margin: 6px 42px 0 0;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    text-align: center;
    white-space: nowrap;
  }
  .xax span {
    overflow: visible;
    min-width: 0;
  }
  .xax .today {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .legend {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px var(--sp-3);
    margin-top: var(--sp-3);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .legend .src {
    margin-left: auto;
    color: var(--label-3);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  .dot.net {
    background: var(--good);
  }
  .dot.pow {
    background: var(--label-4);
  }
  .err {
    margin: var(--sp-4) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .stack {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .stack {
    animation: none;
  }
</style>
