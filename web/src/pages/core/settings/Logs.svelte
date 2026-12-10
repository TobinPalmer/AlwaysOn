<!--
  Settings › Agent Logs. Tails the agent's own log (GET /agent/logs) while the page is on screen:
  polls `since=<last ts>` every 2 s, level filter (min=), server-side search (q=), pause/resume
  (new lines wait, with a count), follows the bottom like a terminal (a "new lines" pill when you
  scroll up), tap a line to copy it, long-press to ask the AI about it, and "Explain" sends the
  recent warnings/errors to the Explain sheet (topic `agent.logs`). Share/Copy in the ••• menu.
  `?level=warn|error` opens pre-filtered; `?q=` pre-fills the search.
-->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { longpress } from '$lib/core/motion';
  import { num } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import { copyValue } from './util';

  let { params }: PageProps = $props();

  type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error';
  interface LogLine {
    ts: number;
    level: Level;
    target: string;
    msg: string;
  }
  interface LogsResponse {
    lines: LogLine[];
    path?: string;
    total?: number;
  }
  type Row = LogLine & { id: number };
  type Filter = 'all' | 'info' | 'warn' | 'error';

  const MAX = 1500;
  const POLL_MS = 2000;
  const FILTERS: { value: Filter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'info', label: 'Info' },
    { value: 'warn', label: 'Warnings' },
    { value: 'error', label: 'Errors' },
  ];
  const pc = $derived(session.info?.name ?? 'your PC');
  const aiOn = $derived(caps.has('ai') || !caps.known);

  let seq = 0;
  let rows = $state<Row[]>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let unsupported = $state(false);
  let pollErr = $state<string | null>(null);
  let path = $state<string | null>(null);
  let lastTs = 0;
  let gen = 0;

  // deep-link seeds only (?level=error&q=gpu); the page owns these afterwards
  const seed = untrack(() => ({ level: params.level, q: params.q ?? '' }));
  let filter = $state<Filter>(FILTERS.some((f) => f.value === seed.level) ? (seed.level as Filter) : 'all');
  let q = $state(seed.q);
  let applied = $state(seed.q);
  $effect(() => {
    const v = q.trim();
    const t = setTimeout(() => (applied = v), 300);
    return () => clearTimeout(t);
  });

  let paused = $state(false);
  let held: Row[] = [];
  let heldCount = $state(0);
  let unseen = $state(0);
  let liveFrom = $state(Infinity); // ids above this arrived live → fade in
  let atBottom = true;

  let listEl = $state<HTMLDivElement>();
  const scroller = () => listEl?.closest<HTMLElement>('[data-page-scroller]') ?? null;
  const smooth = () => !settings.reducedMotion;
  const wrap = (l: LogLine): Row => ({ ...l, id: ++seq });

  const query = () => ({ min: filter === 'all' ? undefined : filter, q: applied || undefined });

  async function load() {
    const my = ++gen;
    error = null;
    unseen = 0;
    held = [];
    heldCount = 0;
    try {
      const r = await api.get<LogsResponse>('/agent/logs', { query: { lines: 400, ...query() }, retries: 1, timeoutMs: 8000 });
      if (my !== gen) return;
      rows = r.lines.map(wrap);
      lastTs = rows.at(-1)?.ts ?? Date.now() - 1000;
      path = r.path ?? path;
      liveFrom = seq;
      loaded = true;
      pollErr = null;
      await tick();
      toBottom(false);
    } catch (e) {
      if (my !== gen) return;
      if (e instanceof ApiError && (e.unsupported || e.status === 404)) unsupported = true;
      else error = (e as Error).message || 'Couldn’t read the log';
    }
  }

  // reload whenever the filter or (debounced) search changes
  $effect(() => {
    void filter;
    void applied;
    untrack(() => void load());
  });

  // ── follow: poll since the last line while this page is on screen
  let onScreen = $state(true);
  let inflight = false;
  async function poll() {
    if (inflight || !loaded || error || document.visibilityState !== 'visible' || !onScreen) return;
    inflight = true;
    const my = gen;
    try {
      const r = await api.get<LogsResponse>('/agent/logs', { query: { lines: 500, since: lastTs, ...query() }, retries: 0, timeoutMs: 6000 });
      if (my !== gen) return;
      pollErr = null;
      if (!r.lines.length) return;
      lastTs = r.lines.at(-1)!.ts;
      const add = r.lines.map(wrap);
      if (paused) {
        held.push(...add);
        heldCount = held.length;
      } else void append(add);
    } catch (e) {
      if (my === gen) pollErr = (e as Error).message || 'Reconnecting';
    } finally {
      inflight = false;
    }
  }
  $effect(() => {
    const id = setInterval(poll, POLL_MS);
    const onVis = () => document.visibilityState === 'visible' && void poll();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  });
  // pause polling while another page covers this one
  $effect(() => {
    if (!listEl || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => (onScreen = e.isIntersecting));
    io.observe(listEl);
    return () => io.disconnect();
  });

  async function append(add: Row[]) {
    const next = rows.concat(add);
    rows = next.length > MAX ? next.slice(next.length - MAX) : next;
    if (atBottom) {
      await tick();
      toBottom(true);
    } else unseen += add.length;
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
    // While following, stay pinned to the newest line whenever the log grows or the page settles
    // (first layout, push transition, fonts, wrapping on rotate).
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => atBottom && !paused && (s.scrollTop = s.scrollHeight));
    if (listEl) ro?.observe(listEl);
    ro?.observe(s);
    return () => {
      s.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  });

  function togglePause() {
    paused = !paused;
    if (!paused && held.length) {
      const h = held;
      held = [];
      heldCount = 0;
      atBottom = true;
      void append(h);
    }
  }

  // ── derived
  const errors = $derived(rows.filter((r) => r.level === 'error').length);
  const warnings = $derived(rows.filter((r) => r.level === 'warn').length);
  const issues = $derived(errors + warnings);
  const filtering = $derived(filter !== 'all' || !!applied);

  const p2 = (n: number) => String(n).padStart(2, '0');
  const clock = (ts: number) => {
    const d = new Date(ts);
    return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  };
  const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
  const short = (t: string) => t.replace(/^ao_/, '');
  const LEVEL_TAG: Record<Level, string> = { trace: 'TRACE', debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR' };
  const lineText = (r: LogLine) => `${clock(r.ts)} ${LEVEL_TAG[r.level].padEnd(5)} ${r.target} ${r.msg}`;
  const logText = (xs: LogLine[]) => xs.map((r) => `${new Date(r.ts).toISOString()} ${LEVEL_TAG[r.level].padEnd(5)} ${r.target} ${r.msg}`).join('\n');

  function parts(text: string, needle: string): { t: string; hit: boolean }[] {
    if (!needle) return [{ t: text, hit: false }];
    const out: { t: string; hit: boolean }[] = [];
    const lo = text.toLowerCase();
    const n = needle.toLowerCase();
    let i = 0;
    for (let j = lo.indexOf(n); j >= 0; j = lo.indexOf(n, i)) {
      if (j > i) out.push({ t: text.slice(i, j), hit: false });
      out.push({ t: text.slice(j, j + n.length), hit: true });
      i = j + n.length;
    }
    if (i < text.length) out.push({ t: text.slice(i), hit: false });
    return out;
  }

  // ── line actions
  let copiedId = $state<number | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  function copyLine(r: Row) {
    void copyValue('Line', lineText(r));
    copiedId = r.id;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copiedId = null), 900);
  }
  function explainLine(r: Row) {
    if (!aiOn) return copyLine(r);
    haptic('medium');
    const i = rows.indexOf(r);
    overlays.openExplain(
      {
        topic: 'agent.logs',
        title: 'Agent Log',
        data: { line: lineText(r), lines: rows.slice(Math.max(0, i - 8), i + 3).map(lineText) },
        followups: ['Do I need to do anything?', 'Has this happened before?'],
      },
      'What does this log line mean, and do I need to do anything?',
    );
  }
  function explainIssues() {
    const bad = rows.filter((r) => r.level === 'warn' || r.level === 'error').slice(-60);
    overlays.openExplain(
      {
        topic: 'agent.logs',
        title: 'Agent Log',
        data: { lines: bad.length ? bad.map(lineText) : rows.slice(-60).map(lineText), path },
        followups: ['Do I need to fix anything?', 'What happened most recently?', 'Is the agent healthy?'],
      },
      bad.length ? `Explain the ${bad.length === 1 ? 'problem' : `${bad.length} warnings and errors`} in my agent log. Do I need to fix anything?` : 'Summarise my agent log. Is anything wrong?',
    );
  }

  // ── share / copy
  const stamp = () => {
    const d = new Date();
    return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
  };
  async function share() {
    if (!rows.length) return;
    const name = `alwayson-agent-${stamp()}.log`;
    const file = new File([logText(rows)], name, { type: 'text/plain' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'AlwaysOn Agent Log' });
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
    toast.success(`Saved ${name}`);
  }
  let menu = $state<ContextMenu>();
  const menuItems = $derived<MenuItem[]>([
    { label: filtering ? `Share ${num(rows.length)} Lines…` : 'Share Log…', icon: 'share', disabled: !rows.length, run: share },
    { label: 'Copy All', icon: 'copy', disabled: !rows.length, run: () => copyValue(filtering ? 'Filtered log' : 'Log', logText(rows)) },
    ...(path ? [{ label: 'Copy File Location', icon: 'folder' as const, run: () => copyValue('Log location', path) }] : []),
  ]);

  function clearFilters() {
    q = '';
    applied = '';
    filter = 'all';
  }
</script>

<Page title="Agent Logs" large={false} class="agentlog">
  {#snippet actions()}
    <Button round variant="plain" icon={paused ? 'play' : 'pause'} label={paused ? 'Resume following' : 'Pause following'} haptic="select" disabled={!loaded} onclick={togglePause} />
    {#if aiOn}
      <Button round variant="plain" icon="sparkle" label="Explain warnings and errors" haptic="light" disabled={!rows.length} onclick={explainIssues} />
    {/if}
    <ContextMenu bind:this={menu} items={menuItems}>
      <Button round variant="plain" icon="ellipsis" label="Share and copy" onclick={() => menu?.show()} />
    </ContextMenu>
  {/snippet}

  {#if unsupported}
    <EmptyState icon="terminal" title="Logs Need a Newer Agent" body={`The agent on ${pc} can’t share its log yet. Update AlwaysOn on the PC to read it here.`}>
      {#snippet action()}<Button variant="tinted" icon="laptop" to="settings/agent">Your PC</Button>{/snippet}
    </EmptyState>
  {:else}
    <div class="bar">
      <SearchField bind:value={q} placeholder="Search log" cancel={false} />
      <Segmented size="sm" label="Minimum level" options={FILTERS} value={filter} onchange={(v) => (filter = v)} />
    </div>

    <div class="meta">
      {#if paused}
        <Badge tone="warn">Paused{heldCount ? ` · ${num(heldCount)} new` : ''}</Badge>
      {:else if error}
        <Badge tone="bad" dot>Unavailable</Badge>
      {:else if pollErr}
        <Badge tone="warn" dot>Reconnecting</Badge>
      {:else if loaded}
        <Badge tone="good" live>Live</Badge>
      {:else}
        <Badge tone="neutral">Loading</Badge>
      {/if}
      <span class="num count" class:hide={!!error || !loaded}>{num(rows.length)} line{rows.length === 1 ? '' : 's'}{#if issues && filter !== 'error'}<span class="sep">·</span><span class="w">{warnings} warn</span>{/if}{#if errors}<span class="sep">·</span><span class="e">{errors} error{errors === 1 ? '' : 's'}</span>{/if}</span>
      {#if aiOn && issues}
        <button class="ai press" onclick={explainIssues}><Icon name="sparkle" size={13} stroke={2.2} />Explain</button>
      {/if}
    </div>

    <div class="log" class:fill={!loaded || !!error || !rows.length} bind:this={listEl} role="log" aria-live="off" aria-label="Agent log">
      {#if error}
        <EmptyState icon="warning" tone="bad" title="Couldn’t Read the Log" body={error}>
          {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
        </EmptyState>
      {:else if !loaded}
        <div class="sk"><Skeleton lines={16} /></div>
      {:else if !rows.length}
        {@const clean = filter !== 'all' && !applied}
        <EmptyState
          compact
          icon={clean ? 'check-circle' : applied ? 'search' : 'terminal'}
          tone={clean ? 'good' : undefined}
          title={clean ? (filter === 'error' ? 'No Errors' : filter === 'warn' ? 'No Warnings' : 'Nothing Logged') : applied ? 'No Matches' : 'Nothing Logged Yet'}
          body={applied ? `Nothing in the log matches “${applied}”.` : clean ? 'The agent hasn’t logged anything at this level recently.' : 'New lines appear here as the agent writes them.'}
        >
          {#snippet action()}
            {#if filtering}<Button variant="gray" size="sm" onclick={clearFilters}>Show Everything</Button>{/if}
          {/snippet}
        </EmptyState>
      {:else}
        {#each rows as r (r.id)}
          <button
            class="row l-{r.level}"
            class:fresh={r.id > liveFrom}
            class:copied={copiedId === r.id}
            title={fullTime.format(r.ts)}
            aria-label={`${fullTime.format(r.ts)}, ${r.level}, ${short(r.target)}: ${r.msg}. Tap to copy${aiOn ? ', long-press to explain' : ''}.`}
            onclick={() => copyLine(r)}
            use:longpress={() => explainLine(r)}
          >
            <span class="ts">{clock(r.ts)}</span>
            <span class="txt">
              {#if r.level === 'warn' || r.level === 'error'}<span class="tag">{r.level === 'warn' ? 'WARN' : 'ERROR'}</span>{/if}<span class="tgt">{short(r.target)}</span>
              {#each parts(r.msg, applied) as p, i (i)}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}
            </span>
          </button>
        {/each}
      {/if}
    </div>

    {#if path && loaded && !error}
      <button class="path press" onclick={() => copyValue('Log location', path)} aria-label={`Log file ${path}. Tap to copy.`}>
        <Icon name="file" size={13} stroke={2} />
        <span>{path}</span>
      </button>
    {/if}

    {#if unseen > 0 || (paused && heldCount > 0)}
      <div class="jumpwrap">
        <button
          class="jump material press"
          onclick={() => {
            haptic('tick');
            if (paused) togglePause();
            else toBottom(true);
          }}
        >
          <Icon name="arrow-down" size={15} stroke={2.4} />
          <span class="num">{paused ? `Resume · ${num(heldCount)} new` : `${num(unseen)} new line${unseen > 1 ? 's' : ''}`}</span>
        </button>
      </div>
    {/if}
  {/if}
</Page>

<style>
  /* near-opaque nav so dense log text never reads through the title */
  :global(.page.agentlog > .nav .nav-bg) {
    background: var(--material-solid);
  }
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
    background: var(--material-solid);
    -webkit-backdrop-filter: blur(20px) saturate(1.8);
    backdrop-filter: blur(20px) saturate(1.8);
  }
  .meta {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: var(--sp-2) 2px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .count {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sep {
    margin: 0 5px;
  }
  .w {
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .e {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .ai {
    position: relative;
    margin-left: auto;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    border: 0;
    background: var(--accent-soft);
    color: var(--accent);
    font: var(--w-semibold) var(--fs-footnote) / 1 inherit;
    cursor: pointer;
  }
  .ai::after {
    content: '';
    position: absolute;
    inset: -7px -2px;
  }

  .log {
    background: var(--surface);
    border-radius: var(--r-card);
    padding: 6px 0;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.45;
    overflow: hidden;
  }
  .log.fill {
    min-height: 260px;
    font-family: var(--font-ui);
  }
  .count.hide {
    visibility: hidden;
  }
  .sk {
    padding: var(--sp-4);
  }
  .row {
    position: relative;
    display: flex;
    gap: 8px;
    width: 100%;
    min-height: 24px;
    padding: 3px 12px 3px 14px;
    text-align: left;
    background: none;
    border: 0;
    color: var(--label-2);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
    transition: background-color 400ms var(--ease-out);
  }
  .row:active {
    background: var(--fill-3);
    transition: none;
  }
  .row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 6px;
  }
  .row.fresh {
    animation: ao-fade-in 0.32s var(--ease-out);
  }
  .row.copied {
    background: var(--accent-soft);
    transition: none;
  }
  .row.l-error {
    background: color-mix(in srgb, var(--bad) 9%, transparent);
    color: var(--label);
  }
  .row.l-warn {
    color: var(--label);
  }
  .row.l-error::before,
  .row.l-warn::before {
    content: '';
    position: absolute;
    left: 4px;
    top: 4px;
    bottom: 4px;
    width: 2.5px;
    border-radius: 2px;
    background: var(--bad);
  }
  .row.l-warn::before {
    background: var(--warn);
  }
  .row.l-debug,
  .row.l-trace {
    color: var(--label-3);
  }
  .ts {
    flex: none;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    padding-top: 1px;
  }
  .txt {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .tgt {
    color: var(--cool);
    margin-right: 6px;
  }
  .l-debug .tgt,
  .l-trace .tgt {
    color: var(--label-3);
  }
  .tag {
    display: inline-block;
    margin-right: 6px;
    padding: 0 4px;
    border-radius: 4px;
    font-size: 10px;
    font-weight: var(--w-bold);
    letter-spacing: 0.04em;
    line-height: 15px;
    vertical-align: 1px;
    color: #fff;
    background: var(--bad);
  }
  .l-warn .tag {
    color: oklch(0.25 0.05 80);
    background: var(--warn);
  }
  mark {
    background: color-mix(in srgb, var(--warn) 40%, transparent);
    color: var(--label);
    border-radius: 3px;
    padding: 0 1px;
  }
  .path {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    padding: var(--sp-2) var(--sp-4) var(--sp-6);
    background: none;
    border: 0;
    color: var(--label-3);
    font-family: var(--font-mono);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .path span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
  :global([data-motion='reduce']) .row,
  :global([data-motion='reduce']) .row.fresh,
  :global([data-motion='reduce']) .jump {
    animation: none;
    transition: none;
  }
</style>
