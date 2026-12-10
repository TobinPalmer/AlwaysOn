<!--
  "Top consumers" card: the three busiest apps by the current sort metric (CPU, or memory / GPU /
  disk when sorted by those) as one stacked bar against the machine total, with an "Other" slice
  and a one-row legend (value over short name) whose items size to their content, so "rust-analyzer"
  never truncates next to three short names. Segment colours are clearly
  different hues whatever the accent. Below it, Headline compares apps with their own baselines
  ("Chrome is using 4× its usual CPU…" + Ask why / End, or "Everything looks normal").
  Segments animate width via transform (scaleX).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { AskContext } from '$lib/core/ai';
  import Headline from './Headline.svelte';
  import { friendlyName } from './signatures';
  import { memParts, memShort, pctShort, rateLong, type Anomaly, type Row, type SortKey } from './model';

  interface Props {
    /** per-app rows (already grouped by executable) */
    apps: Row[];
    sort: SortKey;
    /** machine-wide used amount for the metric (CPU %, bytes used…); null = sum of apps */
    used: number | null;
    /** full scale of the bar (100 for %, total RAM for memory); null = used */
    scale: number | null;
    stale?: boolean;
    ai?: AskContext;
    /** apps running above their own baseline, most unusual first */
    unusual: { row: Row; anomaly: Anomaly }[];
    baselined: boolean;
    /** filter the list to this app */
    onpick: (r: Row) => void;
    onwhy: (r: Row) => void;
    onend: (r: Row) => void;
  }
  let { apps, sort, used, scale, stale = false, ai, unusual, baselined, onpick, onwhy, onend }: Props = $props();

  const metric = $derived<Exclude<SortKey, 'name'>>(sort === 'name' ? 'cpu' : sort);
  const UNIT: Record<Exclude<SortKey, 'name'>, string> = { cpu: 'CPU', mem: 'memory', gpu: 'GPU', disk: 'disk' };
  const TITLE: Record<Exclude<SortKey, 'name'>, string> = { cpu: 'Top CPU users', mem: 'Top memory users', gpu: 'Top GPU users', disk: 'Top disk users' };
  // three clearly different hues next to whichever accent is set (--cool is blue like the default accent)
  const VIOLET = 'oklch(var(--a-l) 0.15 300)';
  const COLORS = $derived.by(() => {
    const a = settings.current.accent;
    if (a === 'graphite') return ['var(--cool)', 'var(--warn)', VIOLET];
    if (a === 'amber' || a === 'orange') return ['var(--accent)', 'var(--cool)', VIOLET];
    if (a === 'red' || a === 'pink') return ['var(--accent)', 'var(--cool)', 'var(--good)'];
    return ['var(--accent)', 'var(--warn)', VIOLET];
  });

  const fmt = (v: number) => (metric === 'mem' ? memShort(v) : metric === 'disk' ? rateLong(v) : pctShort(v));

  /** the raw value (the list's sortValue rounds to display precision; the bar wants exact sums) */
  const val = (r: Row) => (metric === 'mem' ? r.mem : metric === 'gpu' ? (r.gpu ?? 0) : metric === 'disk' ? (r.disk ?? 0) : r.cpu);
  const top = $derived(
    apps
      .filter((r) => val(r) > 0)
      .slice()
      .sort((a, b) => val(b) - val(a))
      .slice(0, 3),
  );
  const sumAll = $derived(apps.reduce((a, r) => a + val(r), 0));
  const topSum = $derived(top.reduce((a, r) => a + val(r), 0));
  const usedV = $derived(Math.max(used ?? sumAll, topSum));
  const scaleV = $derived(Math.max(scale ?? usedV, usedV, 1e-9));
  const other = $derived(Math.max(0, usedV - topSum));

  const segs = $derived([
    ...top.map((r, i) => ({ key: r.key, label: friendlyName(r.name, { description: r.desc, short: true }), row: r as Row | null, v: val(r), color: COLORS[i] })),
    { key: '_other', label: 'Other', row: null as Row | null, v: other, color: 'var(--label-4)' },
  ]);
  // cumulative offsets so each segment is a scaled, translated block (transform-only animation)
  const placed = $derived.by(() => {
    let at = 0;
    return segs.map((s) => {
      const w = s.v / scaleV;
      const p = { ...s, x: at, w };
      at += w;
      return p;
    });
  });

  const hasData = $derived(apps.length > 0 && usedV > 0);
  const totalLabel = $derived(metric === 'mem' ? memParts(usedV) : null);
</script>

<Card title={TITLE[metric]} icon="activity" {stale} {ai}>
  {#if !hasData}
    <p class="quiet">Nothing is using much {UNIT[metric]} right now.</p>
  {:else}
    <div class="total">
      <span class="metric tv">
        {#if totalLabel}
          <NumberRoll value={totalLabel.n} format={totalLabel.f} />
        {:else}
          <NumberRoll value={usedV} format={fmt} />
        {/if}
      </span>
      <span class="tl">{metric === 'mem' ? 'in use' : metric === 'disk' ? 'total' : `${UNIT[metric]} in use`}</span>
    </div>
    <div class="bar" role="img" aria-label={segs.filter((s) => s.v > 0).map((s) => `${s.label} ${fmt(s.v)}`).join(', ')}>
      {#each placed as s (s.key)}
        <span class="seg" style="background:{s.color};transform:translateX({s.x * 100}%) scaleX({s.w})"></span>
      {/each}
    </div>
    <ul class="legend" style="--n:{segs.filter((s) => s.key !== '_other' || s.v > 0).length}">
      {#each segs as s (s.key)}
        {#if s.key !== '_other' || s.v > 0}
          <li>
            {#if s.row}
              <button
                class="li"
                onclick={() => {
                  haptic('select');
                  onpick(s.row!);
                }}
                aria-label="{s.row.title}, {fmt(s.v)}. Show only {s.row.title}"
              >
                <span class="lv num"><span class="dot" style="background:{s.color}"></span>{fmt(s.v)}</span>
                <span class="ll">{s.label}</span>
              </button>
            {:else}
              <span class="li">
                <span class="lv num"><span class="dot" style="background:{s.color}"></span>{fmt(s.v)}</span>
                <span class="ll">{s.label}</span>
              </span>
            {/if}
          </li>
        {/if}
      {/each}
    </ul>
    <Headline {unusual} {baselined} {onwhy} {onend} {onpick} />
  {/if}
</Card>

<style>
  .quiet {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .total {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin-bottom: var(--sp-2);
  }
  .tv {
    font-size: var(--fs-title2);
  }
  .tl {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .bar {
    position: relative;
    height: 12px;
    border-radius: 6px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .seg {
    position: absolute;
    inset: 0;
    transform-origin: 0 50%;
    transition: transform 600ms var(--ease-out);
    box-shadow: inset -1.5px 0 0 var(--surface);
  }
  /* one row; each item takes its natural width (spread edge to edge) and only shrinks, with an
     ellipsis, when four long names genuinely can't fit */
  .legend {
    list-style: none;
    margin: var(--sp-2) 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, auto));
    justify-content: space-between;
    gap: 0 var(--sp-3);
  }
  .legend li {
    min-width: 0;
  }
  .li {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    width: 100%;
    min-height: 44px;
    padding: 6px 0 2px;
    text-align: left;
    font: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  button.li:active {
    opacity: 0.6;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .lv {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .ll {
    max-width: 100%;
    padding-left: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
</style>
