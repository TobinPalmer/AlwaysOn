<!--
  Miner log: BzMiner output tailing live (topic `miner.log`), colour-coded by kind, with search,
  coin filter, problems filter (scrolls to + flashes the first error), wrap / no-wrap, runs of
  "new job" chatter folded into one expandable row, tap-a-line actions, Share/Export (•••) and the
  AI Log Doctor (streamed diagnosis + confirmable fixes; `?doctor=1` opens it on load).

  Deep links:
    #/miner/log?doctor=1                 open the Log Doctor on load
    #/miner/log?ts=<unix ms>&q=<text>    jump to a line: scroll it to the centre and highlight it
                                         (ts = the line's timestamp, nearest within ±2 min; q = text it
                                         contains, optional; q alone = newest line containing it).
                                         Filters that would hide it are cleared, a folded run opens.
-->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { on, topic } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { num } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerLogLine, MinerStatus } from '$lib/types/miner';
  import { prefs } from './prefs.svelte.js';
  import { logPrefs } from './logprefs.svelte.js';
  import { classify, KIND_COLOR, splitMatches, logClock, logTimeFull, foldJobs, logText, findJumpTarget, NEW_JOB, type LogKind, type LogItem } from './log';
  import { doctorLine } from './doctor';
  import { coinColor, joinMeta } from './shared';
  import LogDoctor from './LogDoctor.svelte';

  let { params }: PageProps = $props();

  const MAX = 2000;
  const SHOW = 600;

  const st = topic<MinerStatus>('miner');
  type Row = MinerLogLine & { id: number; kind: LogKind };
  let seq = 0;
  const wrapRow = (l: MinerLogLine): Row => ({ ...l, id: ++seq, kind: classify(l) });

  let rows = $state.raw<Row[]>([]);
  let loaded = $state(false);
  let ready = $state(false); // loaded + first scroll done (deep-link jumps wait for it)
  let error = $state<string | null>(null);
  let paused = $state(false);
  let held: Row[] = [];
  let heldCount = $state(0);
  let q = $state('');
  let selected = $state<number | null>(null);
  let unseen = $state(0);
  let liveFrom = $state(Infinity); // rows with a higher id arrived live → fade in
  let atBottom = true;

  let listEl = $state<HTMLDivElement>();
  let hsEl = $state<HTMLDivElement>();
  const scroller = () => listEl?.closest<HTMLElement>('[data-page-scroller]') ?? null;
  const smooth = () => !settings.reducedMotion;

  async function load() {
    error = null;
    try {
      // a jump-to-line deep link may point further back than the usual tail
      const lines = params.ts || params.q ? MAX : 400;
      const r = await api.get<{ lines: MinerLogLine[] }>('/miner/log', { query: { lines } });
      rows = r.lines.map(wrapRow);
      liveFrom = seq;
      loaded = true;
      await tick();
      toBottom(false);
      ready = true;
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $effect(() => {
    untrack(load);
    return on<MinerLogLine>('miner.log', (l) => {
      if (!loaded) return;
      const r = wrapRow(l);
      if (paused) {
        held.push(r);
        heldCount = held.length;
        return;
      }
      append([r]);
    });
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

  function toBottom(anim: boolean) {
    const s = scroller();
    if (!s) return;
    s.scrollTo({ top: s.scrollHeight, behavior: anim && smooth() ? 'smooth' : 'auto' });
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

  // ----- search + filters live under the large title and scroll away with it (the log opens scrolled
  // to its newest line); while they're off screen a nav-bar search button scrolls back and focuses
  let barEl = $state<HTMLDivElement>();
  let barAway = $state(false);
  $effect(() => {
    const el = barEl;
    const s = el?.closest<HTMLElement>('[data-page-scroller]');
    if (!el || !s) return;
    const nav = s.querySelector<HTMLElement>(':scope > .nav');
    const io = new IntersectionObserver(([e]) => (barAway = !e.isIntersecting), {
      root: s,
      rootMargin: `-${Math.round(nav?.getBoundingClientRect().height ?? 0)}px 0px 0px 0px`,
    });
    io.observe(el);
    return () => io.disconnect();
  });
  function revealBar() {
    haptic('tick');
    atBottom = false;
    barEl?.closest<HTMLElement>('[data-page-scroller]')?.scrollTo({ top: 0, behavior: smooth() ? 'smooth' : 'auto' });
    barEl?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
  }

  function togglePause() {
    paused = !paused;
    haptic(paused ? 'select' : 'light');
    announce = paused ? 'Stream paused' : 'Stream resumed';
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
  const isProblem = (r: Row) => r.kind === 'bad' || r.kind === 'warn';
  function matches(r: Row) {
    if (coinFilter !== 'all' && r.coin !== coinFilter) return false;
    if (prefs.logErrorsOnly && !isProblem(r)) return false;
    if (query && !r.line.toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  }
  const filtered = $derived(rows.filter(matches));
  // a deep-linked line older than the last SHOW lines widens the window back to it
  let pinId = $state<number | null>(null);
  const shown = $derived.by(() => {
    let from = Math.max(0, filtered.length - SHOW);
    if (pinId != null && from > 0) {
      const i = filtered.findIndex((r) => r.id === pinId);
      if (i >= 0 && i < from) from = Math.max(0, i - 40);
    }
    return from ? filtered.slice(from) : filtered;
  });
  // searching shows every matching line; otherwise runs of "new job" chatter fold into one row.
  // Items are reused by identity (line id / run key + length) so a live append only touches the
  // keyed each block's new row instead of re-running every row's template effects.
  const lineCache = new Map<number, LogItem<Row>>();
  const runCache = new Map<number, LogItem<Row>>();
  function stable(list: LogItem<Row>[]): LogItem<Row>[] {
    if (lineCache.size + runCache.size > 3 * MAX) {
      lineCache.clear();
      runCache.clear();
    }
    return list.map((it) => {
      if (it.t === 'line') {
        const c = lineCache.get(it.r.id);
        if (c) return c;
        lineCache.set(it.r.id, it);
        return it;
      }
      const c = runCache.get(it.key);
      if (c && c.t === 'jobs' && c.rows.length === it.rows.length && c.rows[0] === it.rows[0] && c.rows[c.rows.length - 1] === it.rows[it.rows.length - 1]) return c;
      runCache.set(it.key, it);
      return it;
    });
  }
  const items = $derived<LogItem<Row>[]>(stable(query ? shown.map((r) => ({ t: 'line', r })) : foldJobs(shown)));
  const problemCount = $derived(rows.filter((r) => isProblem(r) && (coinFilter === 'all' || r.coin === coinFilter)).length);
  const filtering = $derived(coinFilter !== 'all' || prefs.logErrorsOnly || !!query);
  // the coin column only earns its ~4 mono columns when lines from two or more coins are interleaved
  // in what's on screen; a single-coin stream gives that width back to the message
  const showCoin = $derived.by(() => {
    if (coinFilter !== 'all' || shown.length < 2) return false;
    const c0 = shown[0].coin;
    return shown.some((r) => r.coin !== c0);
  });

  const externalOnly = $derived(!!st.value && st.value.coins.some((c) => c.external) && !rows.length);
  const unsupported = $derived(caps.known && !caps.has('miner'));

  // ----- folded "new job" runs
  let openRuns = $state<Record<number, boolean>>({});
  function toggleRun(key: number) {
    haptic('tick');
    openRuns[key] = !openRuns[key];
    tick().then(measureH);
  }

  // ----- problems: scroll to + flash the first error, announce the count
  let announce = $state('');
  let flashId = $state<number | null>(null);
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  async function toggleProblems() {
    haptic('select');
    prefs.logErrorsOnly = !prefs.logErrorsOnly;
    if (!prefs.logErrorsOnly) {
      announce = 'Showing all lines';
      return;
    }
    const bad = filtered.filter((r) => r.kind === 'bad').length;
    const warn = filtered.length - bad;
    const pl = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
    announce = filtered.length ? `${pl(filtered.length, 'problem')}: ${pl(bad, 'error')}, ${pl(warn, 'warning')}` : 'No problems in the log';
    await tick();
    const first = shown.find((r) => r.kind === 'bad') ?? shown[0];
    if (first) flashRow(first.id);
  }
  let jumpId = $state<number | null>(null);
  function flashRow(id: number, tone: 'bad' | 'accent' = 'bad', anim = smooth()) {
    const el = listEl?.querySelector<HTMLElement>(`[data-id="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: anim ? 'smooth' : 'auto' });
    hsEl?.scrollTo({ left: 0 });
    clearTimeout(flashTimer);
    if (tone === 'accent') {
      // deep-linked line: tinted + accent bar for a few seconds, then fades back (CSS transition)
      flashId = null;
      jumpId = id;
      flashTimer = setTimeout(() => (jumpId = null), 4200);
      return;
    }
    flashId = null;
    requestAnimationFrame(() => {
      flashId = id;
      flashTimer = setTimeout(() => (flashId = null), 1800);
    });
  }

  // ----- jump-to-line deep link (?ts=<ms>&q=<text>, e.g. from the Miner tab's live-log tail)
  let jumpQ = $state('');
  let jumpedFor = '';
  $effect(() => {
    const tsP = params.ts;
    const qP = params.q ?? '';
    const key = `${tsP ?? ''}|${qP}`;
    if ((!tsP && !qP) || !ready || key === jumpedFor) return;
    jumpedFor = key;
    untrack(() => jumpTo(tsP ? Number(tsP) : null, qP));
  });
  async function jumpTo(ts: number | null, text: string) {
    const target = findJumpTarget(rows, ts != null && Number.isFinite(ts) ? ts : null, text);
    if (!target) {
      toast.show(text ? `No line matching “${text}”` : 'That line is no longer in the log');
      return;
    }
    // clear filters that would hide it (search text stays: the line is highlighted, not filtered)
    if (!matches(target)) {
      q = '';
      prefs.logErrorsOnly = false;
      if (prefs.logCoin !== 'all' && prefs.logCoin !== target.coin) prefs.logCoin = 'all';
    }
    pinId = target.id;
    jumpQ = text.trim();
    selected = null;
    await tick();
    // inside a folded "new jobs" run → open it
    const run = items.find((it) => it.t === 'jobs' && it.rows.some((r) => r.id === target.id));
    if (run && run.t === 'jobs') {
      openRuns[run.key] = true;
      await tick();
    }
    atBottom = false;
    // first paint: jump instantly; the highlight carries the motion
    flashRow(target.id, 'accent', false);
    announce = `Showing the line from ${logTimeFull(target.ts)}`;
  }

  // ----- line actions
  function copy(text: string, what = 'Line') {
    navigator.clipboard?.writeText(text).then(
      () => {
        haptic('success');
        toast.success(`${what} copied`);
      },
      () => toast.error('Copy failed'),
    );
  }
  function explain(r: Row) {
    const i = rows.indexOf(r);
    overlays.openExplain(
      { topic: 'miner.log', title: 'Miner Log', data: { line: r.line, coin: r.coin, stream: r.stream, context: rows.slice(Math.max(0, i - 6), i + 3).map((x) => x.line) } },
      'What does this log line mean, and do I need to do anything?',
    );
  }
  function onlyCoin(r: Row) {
    haptic('select');
    prefs.logCoin = r.coin;
    selected = null;
  }
  function toggleWrap() {
    haptic('select');
    logPrefs.wrap = !logPrefs.wrap;
  }

  // ----- row size estimates for `content-visibility: auto`: off-screen rows skip style/layout/paint
  // entirely; the estimate (wrapped text lines at the current width) keeps the scroll height honest
  // until a row has rendered once, after which the browser remembers its real size (`auto`).
  let cols = $state(44);
  let colsW = 0;
  function measureCols() {
    const el = listEl;
    if (!el || el.clientWidth === colsW) return;
    colsW = el.clientWidth;
    const probe = document.createElement('span');
    probe.textContent = '0'.repeat(20);
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
    el.append(probe);
    const ch = probe.getBoundingClientRect().width / 20 || 7.5;
    probe.remove();
    const fixed = 24 + 8 * ch + 8 + (showCoin ? 3 * ch + 8 : 0);
    cols = Math.max(12, Math.floor((colsW - fixed) / ch));
  }
  $effect(() => {
    const el = listEl;
    void showCoin;
    if (!el) return;
    colsW = 0;
    const ro = new ResizeObserver(measureCols);
    ro.observe(el);
    measureCols();
    return () => ro.disconnect();
  });
  /** text lines a row will wrap to (1 in no-wrap mode); a little slack for word-boundary breaks */
  const estLines = (s: string) => (logPrefs.wrap ? Math.max(1, Math.ceil((s.length * 1.08) / cols)) : 1);

  // ----- no-wrap: horizontal scroll with edge fades that show there's more line to either side
  let fadeL = $state(false);
  let fadeR = $state(false);
  function measureH() {
    const el = hsEl;
    if (!el || logPrefs.wrap) {
      fadeL = fadeR = false;
      return;
    }
    fadeL = el.scrollLeft > 2;
    fadeR = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  }
  $effect(() => {
    const el = hsEl;
    void logPrefs.wrap;
    if (!el) return;
    const ro = new ResizeObserver(measureH);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    measureH();
    return () => ro.disconnect();
  });
  $effect(() => {
    void items;
    tick().then(measureH);
  });

  // ----- share / export (share sheet with a .txt file, download fallback)
  const stamp = () => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  };
  async function share() {
    const src = filtered;
    if (!src.length) return;
    const name = `miner-log-${stamp()}.txt`;
    const file = new File([logText(src)], name, { type: 'text/plain' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Miner Log' });
        haptic('success');
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(file);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    haptic('success');
    toast.success(`Saved ${name}`);
  }

  let menu = $state<ContextMenu>();
  const menuItems = $derived<MenuItem[]>([
    { label: filtering ? `Share ${num(filtered.length)} Lines…` : 'Share Log…', icon: 'share', disabled: !filtered.length, run: share },
    { label: 'Copy All', icon: 'copy', disabled: !filtered.length, run: () => copy(logText(filtered), filtering ? 'Filtered log' : 'Log') },
    { label: 'Wrap Lines', icon: 'text', checked: logPrefs.wrap, run: toggleWrap },
    { label: paused ? 'Resume Stream' : 'Pause Stream', icon: paused ? 'play' : 'pause', run: togglePause },
  ]);

  // ----- Log Doctor
  let docOpen = $state(false);
  let docCount = $state<number | null>(null);
  let doc = $state<LogDoctor>();
  const docLines = () => (filtering ? filtered : rows).slice(-250).map(doctorLine);

  function diagnose() {
    haptic('light');
    if (docOpen && doc) doc.run();
    else docOpen = true;
  }

  let autoDoc = false;
  $effect(() => {
    if (params.doctor === '1' && loaded && !autoDoc) {
      autoDoc = true;
      docOpen = true;
    }
  });
</script>

<Page title="Miner Log" class="logpage">
  {#snippet actions()}
    {#if barAway && !unsupported}
      <Button round variant="plain" icon="search" label="Search and filter" onclick={revealBar} />
    {/if}
    {#if caps.has('ai') || !caps.known}
      <Button round variant="plain" icon="sparkle" label="Diagnose with AI" disabled={!rows.length} onclick={diagnose} />
    {/if}
    <ContextMenu bind:this={menu} items={menuItems}>
      <Button round variant="plain" icon="ellipsis" label="Share, wrap and pause options" onclick={() => menu?.show()} />
    </ContextMenu>
  {/snippet}
  {#snippet header()}
    {#if !unsupported}
      <!-- search + filters scroll with the large title (not sticky); once they're off screen a search
           button in the nav bar brings them back -->
      <div class="bar" bind:this={barEl}>
        <SearchField bind:value={q} placeholder="Search output" cancel={false} />
        <div class="filters">
          {#if coinOptions.length > 2}
            <div class="seg">
              <Segmented size="sm" label="Coin" options={coinOptions} value={coinFilter} onchange={(v) => (prefs.logCoin = v)} />
            </div>
          {/if}
          <button class="chip press" class:on={prefs.logErrorsOnly} aria-pressed={prefs.logErrorsOnly} onclick={toggleProblems}>
            <Icon name="warning" size={14} stroke={2.2} />
            Problems{#if problemCount}<span class="count num">{problemCount}</span>{/if}
          </button>
        </div>
      </div>
    {/if}
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else}
    <div class="sr-only" aria-live="polite" aria-atomic="true">{announce}</div>

    <div class="meta">
      {#if paused}
        <Badge tone="warn">Paused</Badge>
      {:else if st.value?.state === 'mining' || st.value?.state === 'starting'}
        <Badge tone="good" live>Live</Badge>
      {:else}
        <Badge tone="neutral">Idle</Badge>
      {/if}
      <span class="num">{joinMeta(`${filtering ? `${num(filtered.length)} of ${num(rows.length)}` : num(rows.length)} lines`, shown.length < filtered.length && `last ${num(shown.length)}`)}</span>
    </div>

    <div class="log" class:nowrap={!logPrefs.wrap} class:fl={fadeL} class:fr={fadeR} bind:this={listEl} role="log" aria-live="off" aria-label="Miner output">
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
        {@const clean = prefs.logErrorsOnly && !query}
        <EmptyState
          compact
          icon={clean ? 'check-circle' : 'search'}
          tone={clean ? 'good' : undefined}
          title={clean ? 'No Problems' : 'No Matches'}
          body={query ? `Nothing matches “${query}”.` : clean ? 'No errors or warnings in the captured output.' : 'No lines match these filters.'}
        >
          {#snippet action()}
            <Button
              variant="gray"
              size="sm"
              onclick={() => {
                q = '';
                prefs.logErrorsOnly = false;
                prefs.logCoin = 'all';
              }}>{clean ? 'Show All Lines' : 'Clear Filters'}</Button
            >
          {/snippet}
        </EmptyState>
      {:else}
        <div class="hs" bind:this={hsEl} onscroll={measureH}>
        <div class="rows">
          {#each items as it (it.t === 'line' ? it.r.id : `j${it.key}`)}
            {#if it.t === 'line'}
              {@render line(it.r)}
            {:else}
              {@const open = !!openRuns[it.key]}
              {@const first = it.rows[0]}
              {@const last = it.rows[it.rows.length - 1]}
              <div class="run" class:fresh={last.id > liveFrom}>
                <button class="runbtn" aria-expanded={open} onclick={() => toggleRun(it.key)} title="{logTimeFull(first.ts)} – {logTimeFull(last.ts)}">
                  <span class="ts num">{logClock(first.ts)}</span>
                  {#if showCoin}<span class="coin" style="color:{coinColor(first.coin)}">{first.coin.toUpperCase()}</span>{/if}
                  <!-- the run's text starts on the message column (like every line); the disclosure
                       chevron trails it -->
                  <span class="runlbl">
                    <span class="runtxt">{joinMeta(`${it.rows.length} new jobs`, it.host && `from ${it.host}`)}</span>
                    <span class="chev" class:open><Icon name="chevron-right" size={9} stroke={3} /></span>
                  </span>
                </button>
                {#if open}
                  <div class="runrows">
                    {#each it.rows as r (r.id)}{@render line(r)}{/each}
                  </div>
                {/if}
              </div>
            {/if}
          {/each}
        </div>
        </div>
      {/if}
    </div>

    {#if paused}
      <!-- iOS Console style: the stream is held, one tap resumes (and flushes what arrived meanwhile) -->
      <div class="jumpwrap">
        <button class="jump held material press" onclick={togglePause} aria-label={heldCount ? `Paused, ${heldCount} new lines waiting. Resume` : 'Paused. Resume'}>
          <Icon name="pause" size={13} stroke={2.6} />
          <span class="hl">Paused</span>
          {#if heldCount > 0}<span class="hn num">{num(heldCount)} new</span>{/if}
          <span class="dot" aria-hidden="true">·</span>
          <span class="res">Resume</span>
        </button>
      </div>
    {:else if unseen > 0}
      <div class="jumpwrap">
        <button class="jump material press" onclick={() => toBottom(true)}>
          <Icon name="arrow-down" size={15} stroke={2.4} />
          <span class="num">{unseen} new line{unseen > 1 ? 's' : ''}</span>
        </button>
      </div>
    {/if}
  {/if}
</Page>

{#snippet line(r: Row)}
  <div class="row k-{r.kind}" class:sel={selected === r.id} class:flash={flashId === r.id} class:jumped={jumpId === r.id} class:fresh={r.id > liveFrom} data-id={r.id} style="--l:{estLines(r.line)}; --n:{r.line.length}">
    <button
      class="line"
      title={logTimeFull(r.ts)}
      onclick={() => {
        haptic('tick');
        selected = selected === r.id ? null : r.id;
      }}
      aria-expanded={selected === r.id}
    >
      <span class="ts num">{logClock(r.ts)}</span>
      {#if showCoin}<span class="coin" style="color:{coinColor(r.coin)}">{r.coin.toUpperCase()}</span>{/if}
      <span class="txt" style="color:{r.kind === 'job' && NEW_JOB.test(r.line) ? 'var(--label-3)' : KIND_COLOR[r.kind]}">
        {#each splitMatches(r.line, query || (r.id === pinId ? jumpQ : '')) as p, i (i)}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}
      </span>
    </button>
    {#if selected === r.id}
      <div class="acts">
        <div class="when">
          <Icon name="clock" size={12} stroke={2.2} />
          <span>{joinMeta(logTimeFull(r.ts), r.coin.toUpperCase(), r.stream)}</span>
        </div>
        <div class="btns">
          <Button size="sm" variant="gray" icon="copy" onclick={() => copy(r.line)}>Copy</Button>
          {#if caps.has('ai') || !caps.known}
            <Button size="sm" variant="tinted" icon="sparkle" onclick={() => explain(r)}>Explain</Button>
          {/if}
          {#if showCoin}
            <Button size="sm" variant="gray" icon="filter" onclick={() => onlyCoin(r)}>Only {r.coin.toUpperCase()}</Button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
{/snippet}

<Sheet
  bind:open={docOpen}
  title="Log Doctor"
  subtitle={docCount ? `AI read of the last ${num(docCount)} lines` : 'AI read of the miner log'}
  detents={['medium', 'large']}
  onclose={() => doc?.cancel()}
>
  <LogDoctor bind:this={doc} auto getLines={docLines} onstart={(n) => (docCount = n)} />
</Sheet>

<style>
  /* Nav material: near-opaque so dense log text never reads through the title (shared .material is 72%). */
  :global(.page.logpage > .nav .nav-bg) {
    background: var(--material-solid);
  }
  /* the log card fills the screen below the title + filters and its lines sit at the bottom, so a
     short log doesn't leave a hole under the last line and new lines always arrive in one place */
  :global(.page.logpage > .content) {
    display: flex;
    flex-direction: column;
    min-height: calc(100% - var(--safe-top) - var(--nav-h));
  }
  :global(.page.logpage > .content > .body) {
    flex: 1;
    display: flex;
    flex-direction: column;
  }
  .bar {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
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
    position: relative;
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
  }
  .chip::after {
    content: '';
    position: absolute;
    inset: -6px -2px;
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
    padding: 0 2px var(--sp-2);
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }

  .log {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    background: var(--surface);
    border-radius: var(--r-card);
    padding: 6px 0 12px;
    min-height: 240px;
    /* 12.5px monospaced: readable, ~42 columns of text beside the timestamp on a phone */
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.4;
    overflow: hidden;
    /* breathing room under the card, never closer than the home indicator */
    margin-bottom: max(var(--sp-6), calc(var(--safe-bottom) + var(--sp-4)));
  }
  /* lines (and their skeleton) pin to the bottom of the card; empty states stay centred */
  .hs,
  .sk {
    margin-top: auto;
  }
  .nowrap .hs {
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
  }
  /* no-wrap: every line runs on past the right edge and fades out there the same way (folded runs
     included, no ellipses), with a little clear space at the very edge; a left fade appears once
     scrolled. Only masked while there's something to fade. */
  .log.nowrap.fl .hs,
  .log.nowrap.fr .hs {
    --fl: 0px;
    --fr: 0px;
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent calc(100% - 6px));
    mask-image: linear-gradient(to right, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent calc(100% - 6px));
  }
  .log.nowrap.fl .hs {
    --fl: 24px;
  }
  .log.nowrap.fr .hs {
    --fr: 44px;
  }
  .log.nowrap.fl:not(.fr) .hs {
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--fl));
    mask-image: linear-gradient(to right, transparent 0, #000 var(--fl));
  }
  .nowrap .hs::-webkit-scrollbar {
    display: none;
  }
  .nowrap .rows {
    width: max-content;
    min-width: 100%;
  }
  .sk {
    padding: var(--sp-4);
  }
  .row {
    position: relative;
    /* off-screen rows skip style, layout and paint; the estimate is replaced by the real size
       once a row has rendered (auto), so the 600-row window scrolls at 60 fps */
    content-visibility: auto;
    contain-intrinsic-block-size: auto max(28px, calc(var(--l, 1) * 1.4em + 10px));
  }
  .nowrap .row {
    contain-intrinsic-inline-size: auto calc(var(--n, 60) * 1ch + 120px);
  }
  .row.fresh,
  .run.fresh {
    animation: ao-fade-in 0.32s var(--ease-out);
  }
  .row.k-bad {
    background: color-mix(in srgb, var(--bad) 8%, transparent);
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
  .row.flash::after {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--bad);
    opacity: 0;
    pointer-events: none;
    animation: flash 1.6s var(--ease-out);
  }
  @keyframes flash {
    0%,
    40% {
      opacity: 0;
    }
    15%,
    55% {
      opacity: 0.28;
    }
    100% {
      opacity: 0;
    }
  }
  /* deep-linked line: tints in quickly, holds, then settles back slowly */
  .row {
    transition: background-color 1.1s var(--ease-out);
  }
  .row.jumped {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    transition-duration: 0.18s;
  }
  .row.jumped::before {
    content: '';
    position: absolute;
    left: 0;
    top: 3px;
    bottom: 3px;
    width: 2.5px;
    border-radius: 2px;
    background: var(--accent);
  }
  .line,
  .runbtn {
    display: flex;
    gap: 8px;
    width: 100%;
    text-align: left;
    padding: 5px 12px;
    background: none;
    border: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
    min-height: 28px;
    -webkit-tap-highlight-color: transparent;
  }
  .line:focus-visible,
  .runbtn:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .line:active,
  .runbtn:active {
    background: var(--fill-3);
  }
  .ts {
    color: var(--label-3);
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .coin {
    flex: none;
    font-weight: var(--w-semibold);
    font-size: 0.9em;
    letter-spacing: 0.02em;
    padding-top: 1px;
  }
  .txt {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .nowrap .txt {
    white-space: pre;
    overflow-wrap: normal;
    /* clear space at the end of the scroll, past the edge fade */
    padding-right: 32px;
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

  /* folded run: same mono column as the lines, secondary colour; wraps like a line in wrap mode and
     runs on (faded at the edge, scrolling with the lines) in no-wrap mode */
  .runlbl {
    flex: 1;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
    color: var(--label-2);
  }
  .runtxt {
    flex: 0 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .nowrap .runtxt {
    white-space: pre;
    overflow-wrap: normal;
    padding-right: 32px;
  }
  .chev {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 14px;
    height: 14px;
    /* centred on the first text line (12.5px × 1.4) */
    margin-top: 1.75px;
    border-radius: 7px;
    background: var(--fill-2);
    color: var(--label-2);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .runrows {
    position: relative;
    animation: ao-fade-in 0.2s var(--ease-out);
  }
  .runrows::before {
    content: '';
    position: absolute;
    left: 5px;
    top: 3px;
    bottom: 3px;
    width: 1.5px;
    border-radius: 1px;
    background: color-mix(in srgb, var(--cool) 45%, transparent);
  }

  .acts {
    position: sticky;
    left: 0;
    max-width: calc(100vw - 2 * var(--margin));
    /* indent to the text column: 12px pad + 8ch timestamp + 8px gap (in the mono font) */
    padding: 2px 12px 10px calc(20px + 8ch);
    animation: ao-fade-in 0.18s var(--ease-out);
  }
  .acts > * {
    font-family: var(--font-ui);
  }
  .when {
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    margin-bottom: 8px;
  }
  .btns {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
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
    animation: pill-in 0.5s var(--spring-snappy);
  }
  @keyframes pill-in {
    from {
      opacity: 0;
      transform: translateY(-36px) scale(0.92);
    }
  }
  .jump.held {
    gap: 5px;
    padding: 0 16px 0 13px;
    color: var(--label);
  }
  .jump.held :global(svg) {
    color: var(--warn);
  }
  .hn {
    color: var(--label-2);
    font-weight: var(--w-regular);
  }
  .jump.held .dot {
    color: var(--label-3);
  }
  .res {
    color: var(--accent);
  }
  :global([data-motion='reduce']) .jump {
    animation: ao-fade-in 0.2s linear;
  }
  :global([data-motion='reduce']) .row.fresh,
  :global([data-motion='reduce']) .run.fresh,
  :global([data-motion='reduce']) .chev {
    animation: none;
    transition: none;
  }
  :global([data-motion='reduce']) .row.flash::after {
    animation-duration: 2.4s;
    animation-timing-function: steps(3);
  }
  :global([data-motion='reduce']) .row {
    transition: none;
  }
</style>
