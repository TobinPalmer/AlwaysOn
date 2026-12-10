<!--
  "Top consumers" card: the three busiest apps by the current sort metric (CPU, or memory / GPU /
  disk when sorted by those) as one stacked bar against the machine total, with an "Other" slice
  and a legend. The headline sentence ("chrome is the busiest at 23% CPU across 11 processes") is
  a button that filters the list to that app. Segments animate width via transform (scaleX).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { AskContext } from '$lib/core/ai';
  import { memParts, memShort, pctShort, rateLong, sortValue, type Row, type SortKey } from './model';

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
    /** filter the list to this app */
    onpick: (label: string) => void;
  }
  let { apps, sort, used, scale, stale = false, ai, onpick }: Props = $props();

  const metric = $derived<Exclude<SortKey, 'name'>>(sort === 'name' ? 'cpu' : sort);
  const UNIT: Record<Exclude<SortKey, 'name'>, string> = { cpu: 'CPU', mem: 'memory', gpu: 'GPU', disk: 'disk' };
  const TITLE: Record<Exclude<SortKey, 'name'>, string> = { cpu: 'Top CPU users', mem: 'Top memory users', gpu: 'Top GPU users', disk: 'Top disk users' };
  const COLORS = ['var(--accent)', 'var(--cool)', 'var(--warn)'];

  const fmt = (v: number) => (metric === 'mem' ? memShort(v) : metric === 'disk' ? rateLong(v) : pctShort(v));

  const top = $derived(
    apps
      .filter((r) => sortValue(r, metric) > 0)
      .slice()
      .sort((a, b) => sortValue(b, metric) - sortValue(a, metric))
      .slice(0, 3),
  );
  const sumAll = $derived(apps.reduce((a, r) => a + sortValue(r, metric), 0));
  const topSum = $derived(top.reduce((a, r) => a + sortValue(r, metric), 0));
  const usedV = $derived(Math.max(used ?? sumAll, topSum));
  const scaleV = $derived(Math.max(scale ?? usedV, usedV, 1e-9));
  const other = $derived(Math.max(0, usedV - topSum));

  const segs = $derived([
    ...top.map((r, i) => ({ key: r.key, label: r.label, v: sortValue(r, metric), color: COLORS[i] })),
    { key: '_other', label: 'Other', v: other, color: 'var(--label-4)' },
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

  const lead = $derived(top[0] ?? null);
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
    <ul class="legend">
      {#each segs as s (s.key)}
        {#if s.key !== '_other' || s.v > 0}
          <li>
            <span class="dot" style="background:{s.color}"></span>
            <span class="ll">{s.label}</span>
            <span class="lv num">{fmt(s.v)}</span>
          </li>
        {/if}
      {/each}
    </ul>
    {#if lead}
      <button
        class="lead"
        onclick={() => {
          haptic('select');
          onpick(lead.label);
        }}
        aria-label="Show only {lead.label}"
      >
        <span>
          <strong>{lead.label}</strong> is the busiest at <span class="num">{fmt(sortValue(lead, metric))}</span>
          {UNIT[metric]}{lead.count > 1 ? ` across ${lead.count} processes` : ''}.
        </span>
        <Icon name="chevron-right" size={14} stroke={2.4} />
      </button>
    {/if}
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
  .legend {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px var(--sp-4);
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    font-size: var(--fs-footnote);
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .ll {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--label);
  }
  .lv {
    color: var(--label-2);
  }
  .lead {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    min-height: 44px;
    margin: var(--sp-3) 0 calc(-1 * var(--sp-2));
    padding: var(--sp-2) 0;
    border-top: 0.5px solid var(--separator);
    text-align: left;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
    -webkit-tap-highlight-color: transparent;
  }
  .lead > span {
    flex: 1;
  }
  .lead strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .lead :global(svg) {
    color: var(--label-4);
    flex-shrink: 0;
  }
  .lead:active {
    opacity: 0.6;
  }
</style>
