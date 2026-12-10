<!--
  Miner log: BzMiner output tailing live (topic `miner.log`), colour-coded by kind, with search,
  coin filter, errors-only, pause, tap-a-line actions and the AI Log Doctor.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { on, topic } from '$lib/core/live.svelte';
  import { sse } from '$lib/core/sse';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { overlays } from '$lib/core/overlays.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { num } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerLogLine, MinerStatus } from '$lib/types/miner';
  import { prefs } from './prefs.svelte';
  import { classify, KIND_COLOR, splitMatches, logTime, type LogKind } from './log';
  import { coinColor } from './shared';

  let { params }: PageProps = $props();

  const MAX = 2000;
  const SHOW = 600;

  const st = topic<MinerStatus>('miner');
  type Row = MinerLogLine & { id: number; kind: LogKind };
  let seq = 0;
  const wrap = (l: MinerLogLine): Row => ({ ...l, id: ++seq, kind: classify(l) });

  let rows = $state<Row[]>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let paused = $state(false);
  let held: Row[] = [];
  let heldCount = $state(0);
  let q = $state('');
  let selected = $state<number | null>(null);
  let unseen = $state(0);
  let atBottom = true;

  let listEl = $state<HTMLDivElement>();
  const scroller = () => listEl?.closest<HTMLElement>('[data-page-scroller]') ?? null;

  async function load() {
    error = null;
    try {
      const r = await api.get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines: 400 } });
      rows = r.lines.map(wrap);
      loaded = true;
      await tick();
      toBottom(false);
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $effect(() => {
    load();
    const off = on<MinerLogLine>('miner.log', (l) => {
      if (!loaded) return;
      const r = wrap(l);
      if (paused) {
        held.push(r);
        heldCount = held.length;
        return;
      }
      append([r]);
    });
    return off;
  });

  async function append(add: Row[]) {
    const next = rows.concat(add);
    rows = next.length > MAX ? next.slice(next.length - MAX) : next;
    const visibleAdded = add.filter(matches).length;
    if (!visibleAdded) return;
    if (atBottom) {
      await tick();
      toBottom(true);
    } else unseen += visibleAdded;
  }

  function toBottom(smooth: boolean) {
    const s = scroller();
    if (!s) return;
    s.scrollTo({ top: s.scrollHeight, behavior: smooth && !document.documentElement.dataset.motion?.includes('reduce') ? 'smooth' : 'auto' });
    unseen = 0;
    atBottom = true;
  }

  $effect(() => {
    const s = scroller();
    if (!s) return;
    const onScroll = () => {
      atBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
      if (atBottom) unseen = 0;
    };
    s.addEventListener('scroll', onScroll, { passive: true });
    return () => s.removeEventListener('scroll', onScroll);
  });

  function togglePause() {
    haptic('select');
    paused = !paused;
    if (!paused && held.length) {
      const h = held;
      held = [];
      heldCount = 0;
      append(h);
    }
  }

  // ----- filters
  const coinsSeen = $derived.by(() => {
    const ids = new Set<string>(st.value?.coins.filter((c) => c.enabled).map((c) => c.id) ?? []);
    for (const r of rows) ids.add(r.coin);
    return [...ids];
  });
  const coinOptions = $derived([{ value: 'all', label: 'All' }, ...coinsSeen.map((id) => ({ value: id, label: st.value?.coins.find((c) => c.id === id)?.symbol ?? id.toUpperCase() }))]);
  const coinFilter = $derived(coinsSeen.includes(prefs.logCoin) ? prefs.logCoin : 'all');
  const query = $derived(q.trim());
  function matches(r: Row) {
    if (coinFilter !== 'all' && r.coin !== coinFilter) return false;
    if (prefs.logErrorsOnly && r.kind !== 'bad' && r.kind !== 'warn') return false;
    if (query && !r.line.toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  }
  const filtered = $derived(rows.filter(matches));
  const shown = $derived(filtered.length > SHOW ? filtered.slice(filtered.length - SHOW) : filtered);
  const errCount = $derived(rows.filter((r) => r.kind === 'bad').length);
  const filtering = $derived(coinFilter !== 'all' || prefs.logErrorsOnly || !!query);

  const externalOnly = $derived(!!st.value && st.value.coins.some((c) => c.external) && !rows.length);
  const unsupported = $derived(caps.known && !caps.has('miner'));

  function copy(r: Row) {
    navigator.clipboard?.writeText(r.line).then(
      () => {
        haptic('success');
        toast.success('Line copied');
      },
      () => toast.error('Copy failed'),
    );
  }
  function explain(r: Row) {
    overlays.openExplain(
      { topic: 'miner.log', title: 'Miner Log', data: { line: r.line, coin: r.coin, stream: r.stream, context: rows.slice(Math.max(0, rows.indexOf(r) - 6), rows.indexOf(r) + 3).map((x) => x.line) } },
      'What does this log line mean, and do I need to do anything?',
    );
  }
  function onlyCoin(r: Row) {
    haptic('select');
    prefs.logCoin = r.coin;
    selected = null;
  }

  // ----- Log Doctor
  let docOpen = $state(false);
  let docErr = $state<string | null>(null);
  let docLines = $state(0);
  let docCtl: AbortController | null = null;
  const tw = new Typewriter();

  async function diagnose() {
    docCtl?.abort();
    const ctl = (docCtl = new AbortController());
    tw.reset();
    docErr = null;
    docOpen = true;
    const src = (filtering ? filtered : rows).slice(-250);
    docLines = src.length;
    try {
      for await (const ev of sse('/ai/log-doctor', { source: 'miner', lines: src.map((r) => `${logTime(r.ts)} [${r.coin}] ${r.line}`) }, { signal: ctl.signal })) {
        if (ev.event === 'done') break;
        if (ev.event === 'meta' || ev.event === 'actions') continue;
        if (ev.event === 'error') {
          const j = ev.json as { error?: string } | undefined;
          throw new Error(j?.error ?? (ev.data || 'The Log Doctor ran into a problem'));
        }
        const j = ev.json as { text?: string; delta?: string } | string | undefined;
        const piece = typeof j === 'string' ? j : j && typeof j === 'object' ? (j.text ?? j.delta) : ev.data;
        if (piece) tw.push(piece);
      }
      tw.end();
      haptic('success');
    } catch (e) {
      if (ctl.signal.aborted) return;
      tw.end();
      docErr = (e as Error).message;
      haptic('error');
    }
  }
  function closeDoctor() {
    docCtl?.abort();
    docCtl = null;
  }

  let autoDoc = false;
  $effect(() => {
    if (params.doctor === '1' && loaded && !autoDoc) {
      autoDoc = true;
      diagnose();
    }
  });
</script>

<Page title="Miner Log" large={false}>
  {#snippet actions()}
    <Button round variant="plain" icon={paused ? 'play' : 'pause'} label={paused ? 'Resume stream' : 'Pause stream'} onclick={togglePause} />
    {#if caps.has('ai') || !caps.known}
      <Button round variant="plain" icon="sparkle" label="Diagnose with AI" disabled={!rows.length} onclick={diagnose} />
    {/if}
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else}
    <div class="bar material">
      <SearchField bind:value={q} placeholder="Search output" cancel={false} />
      <div class="filters">
        {#if coinOptions.length > 2}
          <div class="seg">
            <Segmented size="sm" label="Coin" options={coinOptions} value={coinFilter} onchange={(v) => (prefs.logCoin = v)} />
          </div>
        {/if}
        <button
          class="chip press"
          class:on={prefs.logErrorsOnly}
          aria-pressed={prefs.logErrorsOnly}
          onclick={() => {
            haptic('select');
            prefs.logErrorsOnly = !prefs.logErrorsOnly;
          }}
        >
          <Icon name="warning" size={14} stroke={2.2} />
          Problems{#if errCount}<span class="count num">{errCount}</span>{/if}
        </button>
      </div>
    </div>

    <div class="meta">
      {#if paused}
        <Badge tone="warn">Paused{heldCount ? ` · ${num(heldCount)} waiting` : ''}</Badge>
      {:else if st.value?.state === 'mining' || st.value?.state === 'starting'}
        <Badge tone="good" live>Live</Badge>
      {:else}
        <Badge tone="neutral">Idle</Badge>
      {/if}
      <span class="num">{filtering ? `${num(filtered.length)} of ${num(rows.length)}` : num(rows.length)} lines</span>
      {#if filtered.length > SHOW}<span>· showing last {SHOW}</span>{/if}
    </div>

    <div class="log" bind:this={listEl} role="log" aria-live="off" aria-label="Miner output">
      {#if error}
        <EmptyState icon="warning" tone="bad" title="Couldn't Load the Log" body={error}>
          {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
        </EmptyState>
      {:else if !loaded}
        <div class="sk"><Skeleton lines={14} /></div>
      {:else if externalOnly}
        <EmptyState icon="terminal" title="Output Not Captured" body="This miner session was started outside AlwaysOn, so its console output isn't available. Restart it from the Miner tab to capture the log." />
      {:else if !rows.length}
        <EmptyState icon="terminal" title="No Output Yet" body="BzMiner's console output appears here as soon as the miner starts." />
      {:else if !shown.length}
        <EmptyState compact icon="search" title="No Matches" body={query ? `Nothing matches “${query}”.` : 'No lines match these filters.'}>
          {#snippet action()}
            <Button
              variant="gray"
              size="sm"
              onclick={() => {
                q = '';
                prefs.logErrorsOnly = false;
                prefs.logCoin = 'all';
              }}>Clear Filters</Button
            >
          {/snippet}
        </EmptyState>
      {:else}
        {#each shown as r (r.id)}
          <div class="row k-{r.kind}" class:sel={selected === r.id}>
            <button
              class="line"
              onclick={() => {
                haptic('tick');
                selected = selected === r.id ? null : r.id;
              }}
              aria-expanded={selected === r.id}
            >
              <span class="ts num">{logTime(r.ts)}</span>
              {#if coinOptions.length > 2 && coinFilter === 'all'}<span class="coin" style="color:{coinColor(r.coin)}">{r.coin.toUpperCase()}</span>{/if}
              <span class="txt" style="color:{KIND_COLOR[r.kind]}">
                {#each splitMatches(r.line, query) as p, i (i)}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}
              </span>
            </button>
            {#if selected === r.id}
              <div class="acts">
                <Button size="sm" variant="gray" icon="copy" onclick={() => copy(r)}>Copy</Button>
                <Button size="sm" variant="tinted" icon="sparkle" onclick={() => explain(r)}>Explain</Button>
                {#if coinFilter === 'all' && coinOptions.length > 2}
                  <Button size="sm" variant="gray" icon="filter" onclick={() => onlyCoin(r)}>Only {r.coin.toUpperCase()}</Button>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      {/if}
    </div>

    {#if unseen > 0}
      <div class="jumpwrap">
        <button class="jump material press" onclick={() => toBottom(true)}>
          <Icon name="arrow-down" size={15} stroke={2.4} />
          <span class="num">{unseen} new line{unseen > 1 ? 's' : ''}</span>
        </button>
      </div>
    {/if}
  {/if}
</Page>

<Sheet bind:open={docOpen} title="Log Doctor" subtitle={docLines ? `AI read of the last ${docLines} lines` : undefined} detents={['medium', 'large']} onclose={closeDoctor}>
  <div class="doc">
    {#if docErr}
      <EmptyState compact icon="warning" tone="bad" title="Diagnosis Failed" body={docErr}>
        {#snippet action()}<Button variant="tinted" icon="refresh" onclick={diagnose}>Try Again</Button>{/snippet}
      </EmptyState>
    {:else if !tw.shown}
      <div class="thinking"><Spinner size={18} /> Reading the log…</div>
    {:else}
      <div class="md">
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        {@html md(tw.shown)}{#if !tw.done}<span class="caret"></span>{/if}
      </div>
      {#if tw.done}
        <div class="docacts">
          <Button variant="gray" size="sm" icon="refresh" onclick={diagnose}>Run Again</Button>
        </div>
      {/if}
    {/if}
  </div>
</Sheet>

<style>
  .bar {
    position: sticky;
    top: calc(var(--safe-top) + var(--nav-h));
    z-index: 2;
    margin: 0 calc(-1 * var(--margin-r, var(--margin))) 0 calc(-1 * var(--margin));
    padding: var(--sp-2) var(--margin) var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    border-bottom: 0.5px solid var(--separator);
  }
  .filters {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  .seg {
    flex: 1;
    min-width: 0;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label-2);
    font: var(--w-semibold) var(--fs-footnote) / 1 inherit;
    border: 0;
    white-space: nowrap;
    margin-left: auto;
    min-height: 32px;
  }
  .chip.on {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .count {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--bad);
    color: #fff;
    font-size: var(--fs-caption2);
    display: inline-grid;
    place-items: center;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-3) 2px var(--sp-2);
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }

  .log {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: 6px 0;
    min-height: 240px;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.5;
    overflow: hidden;
    margin-bottom: var(--sp-6);
  }
  .sk {
    padding: var(--sp-4);
  }
  .row {
    position: relative;
  }
  .row.k-bad {
    background: color-mix(in srgb, var(--bad) 7%, transparent);
  }
  .row.k-bad::before,
  .row.k-warn::before {
    content: '';
    position: absolute;
    left: 0;
    top: 3px;
    bottom: 3px;
    width: 2.5px;
    border-radius: 2px;
    background: var(--bad);
  }
  .row.k-warn::before {
    background: var(--warn);
  }
  .row.sel {
    background: var(--fill-3);
  }
  .line {
    display: flex;
    gap: 8px;
    width: 100%;
    text-align: left;
    padding: 3px 12px;
    background: none;
    border: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
    min-height: 24px;
    -webkit-tap-highlight-color: transparent;
  }
  .line:active {
    background: var(--fill-3);
  }
  .ts {
    color: var(--label-4);
    flex: none;
  }
  .coin {
    flex: none;
    font-weight: var(--w-semibold);
    font-size: 10.5px;
    letter-spacing: 0.02em;
    padding-top: 1px;
  }
  .txt {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .k-info .txt {
    color: var(--label-2);
  }
  mark {
    background: color-mix(in srgb, var(--warn) 38%, transparent);
    color: var(--label);
    border-radius: 3px;
    padding: 0 1px;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: 4px 12px 10px 74px;
    animation: ao-fade-in 0.18s var(--ease-out);
    font-family: var(--font-sans, inherit);
  }

  .jumpwrap {
    position: sticky;
    bottom: calc(var(--tabbar-space) + 4px);
    display: flex;
    justify-content: center;
    pointer-events: none;
    height: 0;
    overflow: visible;
  }
  .jump {
    pointer-events: auto;
    transform: translateY(-56px);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    border: 0.5px solid var(--separator);
    color: var(--accent);
    font: var(--w-semibold) var(--fs-footnote) / 1 inherit;
    box-shadow: var(--shadow-2, 0 6px 20px rgb(0 0 0 / 0.18));
    animation: ao-fade-in 0.2s var(--ease-out);
  }

  .doc {
    padding: 0 var(--sp-1) var(--sp-5);
    min-height: 200px;
  }
  .thinking {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-2);
    padding: var(--sp-5) 0;
  }
  .md {
    font-size: var(--fs-body);
    line-height: 1.45;
    color: var(--label);
  }
  .md :global(p) {
    margin: 0 0 0.7em;
  }
  .md :global(ul) {
    margin: 0 0 0.7em;
    padding-left: 1.2em;
  }
  .md :global(li) {
    margin-bottom: 0.35em;
  }
  .md :global(strong) {
    font-weight: var(--w-semibold);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    vertical-align: -2px;
    background: var(--accent);
    margin-left: 1px;
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .docacts {
    margin-top: var(--sp-3);
  }
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
</style>
