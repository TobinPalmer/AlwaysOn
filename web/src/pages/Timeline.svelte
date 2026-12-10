<!--
  Timeline: everything the agent noticed, newest first, grouped by day — camera / mic / screen
  access, sign-ins and pairing, miner runs, updates, power, network, processes and the assistant.
  Filter by kind (or "Needs attention"), tap an event for details, a jump to the page it came from
  and an AI explanation. New events animate in live. The digest card streams an AI summary of the
  last 24 hours.
  Data: GET /timeline?limit=, topic `timeline` (emit), POST /ai/summarize-timeline {hours}.
-->
<script module lang="ts">
  import { AiStream } from './monitor/stream.svelte';

  // the digest outlives the page so coming back doesn't re-run (or re-pay for) it
  const digest = new AiStream();
  let autoDigested = false;
</script>

<script lang="ts">
  import { fade, slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import type { IconName } from '$lib/ui/icons';
  import AiAnswer from './monitor/AiAnswer.svelte';
  import { copyText, normLevel } from './monitor/util';
  import { on } from '$lib/core/live.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { ago, dayDate, timeOfDay } from '$lib/core/format';
  import type { Level } from '$lib/types/core';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const aiOn = $derived(has('ai'));

  // ------------------------------------------------------------------ sources
  type Tint = 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';
  interface Src {
    label: string;
    icon: IconName;
    tint: Tint;
    /** page the event came from */
    to?: string;
    open?: string;
  }
  const SRC: Record<string, Src> = {
    camera: { label: 'Camera', icon: 'camera', tint: 'neutral', to: 'camera', open: 'Open Camera' },
    mic: { label: 'Microphone', icon: 'mic', tint: 'warn', to: 'talkback', open: 'Open Talk & Listen' },
    screen: { label: 'Screen', icon: 'screen', tint: 'accent', to: 'screen', open: 'Open Screen' },
    auth: { label: 'Devices', icon: 'key', tint: 'neutral', to: 'settings/devices', open: 'Manage devices' },
    vpn: { label: 'VPN', icon: 'vpn', tint: 'good', to: 'vpn', open: 'Open VPN' },
    miner: { label: 'Miner', icon: 'coin', tint: 'warn', to: 'miner', open: 'Open Miner' },
    packages: { label: 'Updates', icon: 'package', tint: 'good', to: 'packages', open: 'Open Updates' },
    agent: { label: 'Agent', icon: 'server', tint: 'neutral', to: 'settings/agent', open: 'About your PC' },
    network: { label: 'Network', icon: 'network', tint: 'cool', to: 'network', open: 'Open Network' },
    processes: { label: 'Processes', icon: 'apps', tint: 'accent', to: 'processes', open: 'Open Processes' },
    perf: { label: 'Performance', icon: 'gauge', tint: 'warn', to: 'performance', open: 'Open Performance' },
    power: { label: 'Power', icon: 'power', tint: 'bad', to: 'power', open: 'Open Power' },
    battery: { label: 'Battery', icon: 'battery', tint: 'good', to: 'battery', open: 'Open Battery' },
    files: { label: 'Files', icon: 'folder', tint: 'cool', to: 'files', open: 'Open Files' },
    ai: { label: 'Assistant', icon: 'sparkle', tint: 'accent', to: 'assistant', open: 'Open Assistant' },
    usage: { label: 'AI usage', icon: 'chart', tint: 'neutral', to: 'usage', open: 'Open AI Usage' },
    automations: { label: 'Automations', icon: 'sliders', tint: 'accent', to: 'automations', open: 'Open Automations' },
    shortcuts: { label: 'Shortcuts', icon: 'bolt', tint: 'warn', to: 'shortcuts', open: 'Open Shortcuts' },
    bluetooth: { label: 'Bluetooth', icon: 'devices', tint: 'cool', to: 'airpods', open: 'Open AirPods' },
  };
  const src = (s: string): Src => SRC[s] ?? { label: s ? s[0].toUpperCase() + s.slice(1) : 'Event', icon: 'info', tint: 'neutral' };

  // filter chips: a handful of plain-language buckets instead of one per module
  const CATS: { id: string; label: string; sources: string[] }[] = [
    { id: 'privacy', label: 'Privacy', sources: ['camera', 'mic', 'screen'] },
    { id: 'access', label: 'Sign-ins', sources: ['auth', 'vpn'] },
    { id: 'miner', label: 'Miner', sources: ['miner'] },
    { id: 'updates', label: 'Updates', sources: ['packages', 'agent'] },
    { id: 'power', label: 'Power', sources: ['power', 'perf', 'battery'] },
    { id: 'network', label: 'Network', sources: ['network', 'bluetooth'] },
    { id: 'apps', label: 'Apps & files', sources: ['processes', 'files', 'automations', 'shortcuts'] },
    { id: 'ai', label: 'Assistant', sources: ['ai', 'usage'] },
  ];

  // ------------------------------------------------------------------ data
  interface RawEntry {
    id: string;
    ts: number;
    source: string;
    level: string;
    title: string;
    detail?: string;
    body?: string;
  }
  interface Ev {
    id: string;
    ts: number;
    source: string;
    level: Level;
    title: string;
    detail?: string;
    fresh?: boolean;
  }
  const norm = (r: RawEntry, fresh = false): Ev => ({
    id: String(r.id ?? `${r.ts}-${r.title}`),
    ts: Number(r.ts) || Date.now(),
    source: r.source ?? '',
    level: normLevel(r.level),
    title: r.title ?? '',
    detail: r.detail ?? r.body ?? undefined,
    fresh,
  });

  let entries = $state.raw<Ev[]>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);

  async function load() {
    try {
      const r = await api.get<{ entries: RawEntry[] } | RawEntry[]>('/timeline', { query: { limit: 500 } });
      const arr = Array.isArray(r) ? r : (r?.entries ?? []);
      const freshIds = new Set(entries.filter((e) => e.fresh).map((e) => e.id));
      entries = arr.map((x) => norm(x, freshIds.has(String(x.id)))).sort((a, b) => b.ts - a.ts);
      error = null;
    } catch (e) {
      const msg = e instanceof ApiError && e.offline ? "Couldn't reach your PC." : ((e as Error)?.message ?? 'Something went wrong.');
      if (loaded && entries.length) toast.error("Couldn't refresh the timeline", { detail: msg });
      error = msg;
    } finally {
      loaded = true;
    }
  }

  $effect(() => {
    load();
  });

  // live: the agent emits each new entry on `timeline` (not cached) — slide it in at the top
  $effect(() =>
    on<RawEntry>('timeline', (d) => {
      if (!d || entries.some((e) => e.id === String(d.id))) return;
      entries = [norm(d, true), ...entries];
    }),
  );

  // relative times ("4 min ago") stay current
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  // ------------------------------------------------------------------ filtering
  let filter = $state<string>('all');
  const attention = (e: Ev) => e.level === 'warn' || e.level === 'error';
  const catOf = (s: string) => CATS.find((c) => c.sources.includes(s))?.id ?? null;

  const chips = $derived.by(() => {
    const present = new Set(entries.map((e) => catOf(e.source)));
    const att = entries.filter(attention).length;
    return [
      { id: 'all', label: 'All', count: 0 },
      ...(att ? [{ id: 'attention', label: 'Needs attention', count: att }] : []),
      ...CATS.filter((c) => present.has(c.id)).map((c) => ({ id: c.id, label: c.label, count: 0 })),
    ];
  });
  // a filter whose bucket disappeared (e.g. after a refresh) falls back to All
  $effect(() => {
    if (loaded && !chips.some((c) => c.id === filter)) filter = 'all';
  });

  function setFilter(id: string) {
    if (id === filter) return;
    haptic('select');
    filter = id;
    limit = PAGE;
    expanded = null;
  }

  const filtered = $derived(
    filter === 'all' ? entries : filter === 'attention' ? entries.filter(attention) : entries.filter((e) => catOf(e.source) === filter),
  );

  const PAGE = 60;
  let limit = $state(PAGE);
  const visible = $derived(filtered.slice(0, limit));

  const startOfDay = (ms: number) => {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = $derived.by(() => {
    const today = startOfDay(now);
    const out: { key: number; label: string; items: Ev[] }[] = [];
    for (const e of visible) {
      const k = startOfDay(e.ts);
      let g = out[out.length - 1];
      if (!g || g.key !== k) {
        const diff = Math.round((today - k) / 86_400_000);
        g = { key: k, label: diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : dayDate(k), items: [] };
        out.push(g);
      }
      g.items.push(e);
    }
    return out;
  });

  const when = (ts: number) => (now - ts < 60_000 ? 'Now' : now - ts < 3_600_000 ? ago(ts, now) : timeOfDay(ts));

  // ------------------------------------------------------------------ digest (last 24 h)
  const day = $derived(entries.filter((e) => e.ts >= now - 86_400_000));
  const dayAttention = $derived(day.filter(attention).length);
  const dayPrivacy = $derived(day.filter((e) => catOf(e.source) === 'privacy').length);
  const todayCount = $derived(entries.filter((e) => e.ts >= startOfDay(now)).length);

  function runDigest() {
    haptic('light');
    digest.start('/ai/summarize-timeline', { hours: 24 });
  }
  $effect(() => {
    if (!autoDigested && loaded && aiOn && day.length >= 3 && !digest.started) {
      autoDigested = true;
      digest.start('/ai/summarize-timeline', { hours: 24 });
    }
  });
  const digestMeta = $derived(digest.running ? 'Writing…' : digest.finishedAt ? `Updated ${ago(digest.finishedAt, now)}` : undefined);

  // ------------------------------------------------------------------ row actions
  let expanded = $state<string | null>(null);
  function toggle(e: Ev) {
    haptic('tick');
    expanded = expanded === e.id ? null : e.id;
  }
  function explain(e: Ev) {
    overlays.openExplain(
      { topic: 'timeline.event', title: e.title, data: { source: e.source, level: e.level, title: e.title, detail: e.detail ?? null, when: new Date(e.ts).toISOString() } },
      `What does “${e.title}” mean, and do I need to do anything?`,
    );
  }
  async function copy(e: Ev) {
    const text = `${new Date(e.ts).toLocaleString()} · ${src(e.source).label} · ${e.title}${e.detail ? ` — ${e.detail}` : ''}`;
    if (await copyText(text)) {
      haptic('success');
      toast.success('Copied');
    } else toast.error("Couldn't copy");
  }
  const levelWord: Record<Level, string> = { info: '', success: 'Done', warning: 'Needs attention', warn: 'Needs attention', error: 'Problem' };

  const dur = $derived(settings.reducedMotion ? 0 : 1);
</script>

<Page title="Timeline" subtitle={loaded && !error ? (todayCount ? `${todayCount} event${todayCount === 1 ? '' : 's'} today` : 'Nothing yet today') : undefined} onrefresh={load}>
  {#snippet header()}
    {#if chips.length > 1}
      <div class="chips" role="tablist" aria-label="Filter events">
        {#each chips as c (c.id)}
          <button class="chip" class:on={filter === c.id} class:att={c.id === 'attention'} role="tab" aria-selected={filter === c.id} onclick={() => setFilter(c.id)}>
            {#if c.id === 'attention'}<Icon name="warning" size={14} stroke={2.2} />{/if}
            {c.label}
            {#if c.count}<span class="cnum num">{c.count}</span>{/if}
          </button>
        {/each}
      </div>
    {/if}
  {/snippet}

  <div class="stack">
    {#if filter === 'all' && loaded && entries.length}
      <Card title={aiOn ? 'Daily digest' : 'Last 24 hours'} icon={aiOn ? 'sparkle' : 'timeline'} meta={digestMeta}>
        {#snippet accessory()}
          {#if aiOn && digest.started}
            <Button variant="plain" size="sm" round icon="refresh" label="Write a new digest" disabled={digest.running} onclick={runDigest} />
          {/if}
        {/snippet}
        <div class="stats">
          <button class="stat interactive-child" onclick={() => setFilter('all')}>
            <span class="sv metric">{day.length}</span>
            <span class="sl">Events</span>
          </button>
          <button class="stat interactive-child" class:warn={dayAttention > 0} disabled={!dayAttention} onclick={() => setFilter('attention')}>
            <span class="sv metric">{dayAttention}</span>
            <span class="sl">Need attention</span>
          </button>
          <button class="stat interactive-child" disabled={!dayPrivacy} onclick={() => setFilter('privacy')}>
            <span class="sv metric">{dayPrivacy}</span>
            <span class="sl">Camera &amp; mic</span>
          </button>
        </div>
        {#if aiOn}
          <div class="digest">
            {#if digest.started}
              <AiAnswer stream={digest} onretry={runDigest} lines={4} />
            {:else}
              <p class="t-secondary cta">A short, plain-English summary of what happened on your PC today — and anything that needs you.</p>
              <Button variant="tinted" icon="sparkle" full disabled={!day.length} onclick={runDigest}>Summarize my day</Button>
            {/if}
          </div>
        {/if}
      </Card>
    {/if}

    {#if !loaded}
      <section class="day">
        <div class="dh"><Skeleton w="64px" h="13px" /></div>
        <div class="rows surface">
          {#each Array(7) as _, i (i)}
            <div class="skrow">
              <Skeleton w="32px" h="32px" r="50%" />
              <div class="sklines"><Skeleton w="{46 + ((i * 19) % 36)}%" h="14px" /><Skeleton w="{30 + ((i * 11) % 30)}%" h="11px" /></div>
              <Skeleton w="44px" h="11px" />
            </div>
          {/each}
        </div>
      </section>
    {:else if error && !entries.length}
      <EmptyState icon="warning" tone="warn" title="Couldn't load the timeline" body={error}>
        {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try again</Button>{/snippet}
      </EmptyState>
    {:else if !entries.length}
      <EmptyState icon="timeline" title="Nothing has happened yet" body="Sign-ins, camera access, miner runs, updates and more will appear here as they happen." />
    {:else if !filtered.length}
      <EmptyState icon="filter" title="No events here" body="Nothing in this category yet." compact>
        {#snippet action()}<Button variant="tinted" onclick={() => setFilter('all')}>Show everything</Button>{/snippet}
      </EmptyState>
    {:else}
      {#each days as g (g.key)}
        <section class="day" in:fade={{ duration: 200 * dur }}>
          <div class="dh">
            <h3 class="t-eyebrow">{g.label}</h3>
            <span class="t-eyebrow dn num">{g.items.length}</span>
          </div>
          <ol class="rows surface">
            {#each g.items as e (e.id)}
              {@const s = src(e.source)}
              {@const open = expanded === e.id}
              <li
                class="ev lv-{e.level}"
                class:fresh={e.fresh}
                class:open
                in:slide={{ duration: (e.fresh ? 380 : 0) * dur, easing: cubicOut }}
              >
                <button class="evb" aria-expanded={open} onclick={() => toggle(e)}>
                  <span class="rail" aria-hidden="true">
                    <span class="dot tint-{e.level === 'warn' ? 'warn' : e.level === 'error' ? 'bad' : s.tint}">
                      <Icon name={e.level === 'error' ? 'warning' : s.icon} size={16} stroke={2} />
                    </span>
                  </span>
                  <span class="main">
                    <span class="top">
                      <span class="meta">
                        {s.label}{#if levelWord[e.level] && e.level !== 'success'}{' · '}<span class="lvl">{levelWord[e.level]}</span>{/if}
                      </span>
                      <time class="time num" datetime={new Date(e.ts).toISOString()} title={new Date(e.ts).toLocaleString()}>{when(e.ts)}</time>
                    </span>
                    <span class="title">{e.title}</span>
                    {#if e.detail}<span class="detail" class:clamp={!open}>{e.detail}</span>{/if}
                  </span>
                </button>
                {#if open}
                  <div class="acts" transition:slide={{ duration: 220 * dur, easing: cubicOut }}>
                    <div class="actsin">
                      {#if s.to && s.open}
                        <Button variant="gray" size="sm" onclick={() => nav.push(s.to!)}>{s.open}</Button>
                      {/if}
                      {#if aiOn}
                        <Button variant="gray" size="sm" onclick={() => explain(e)}>Explain</Button>
                      {/if}
                      <Button variant="gray" size="sm" round icon="copy" label="Copy" onclick={() => copy(e)} />
                    </div>
                  </div>
                {/if}
              </li>
            {/each}
          </ol>
        </section>
      {/each}
      {#if filtered.length > limit}
        <div class="more">
          <Button variant="tinted" full onclick={() => (limit += PAGE)}>Show older events</Button>
        </div>
      {:else if entries.length >= 20}
        <p class="end t-tertiary">That's everything the agent has kept.</p>
      {/if}
    {/if}
  </div>
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-6);
  }

  /* ---------------------------------------------------------------- chips */
  .chips {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin-r)) 0 calc(-1 * var(--margin));
    padding: 2px var(--margin-r) var(--sp-1, 4px) var(--margin);
    scroll-padding-inline: var(--margin);
    mask-image: linear-gradient(90deg, transparent 0, #000 12px, #000 calc(100% - 20px), transparent 100%);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chip {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: 500;
    white-space: nowrap;
    transition:
      transform 150ms var(--ease-out),
      background-color 200ms var(--ease-out),
      color 200ms var(--ease-out);
    -webkit-tap-highlight-color: transparent;
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip.on {
    background: var(--label);
    color: var(--bg);
  }
  .chip.att:not(.on) {
    color: var(--warn);
  }
  .cnum {
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: var(--r-pill);
    display: inline-grid;
    place-items: center;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    background: color-mix(in oklch, var(--warn) 22%, transparent);
    color: var(--warn);
  }
  .chip.on .cnum {
    background: color-mix(in oklch, var(--bg) 22%, transparent);
    color: var(--bg);
  }

  /* ---------------------------------------------------------------- digest */
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .stat {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    pointer-events: auto;
    transition: opacity 150ms var(--ease-out);
  }
  .stat:active:not(:disabled) {
    opacity: 0.6;
  }
  .stat:disabled {
    cursor: default;
  }
  .sv {
    font-size: var(--fs-title2, 22px);
    line-height: 1.1;
    color: var(--label);
  }
  .stat.warn .sv {
    color: var(--warn);
  }
  .sl {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .digest {
    margin-top: var(--sp-4);
    padding-top: var(--sp-4);
    border-top: 0.5px solid var(--separator);
    pointer-events: auto;
  }
  .cta {
    margin-bottom: var(--sp-3);
    font-size: var(--fs-subhead);
    line-height: 1.45;
  }

  /* ---------------------------------------------------------------- days */
  .day {
    display: flex;
    flex-direction: column;
    margin-top: var(--sp-2);
  }
  .dh {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 var(--sp-4) var(--sp-2);
  }
  .dn {
    color: var(--label-3);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card, 14px);
    overflow: hidden;
  }

  .ev {
    position: relative;
  }
  /* the timeline rail: a hairline joining each event's dot to the next */
  .ev::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 15.5px);
    top: 0;
    bottom: 0;
    width: 1px;
    background: var(--separator);
  }
  .ev:first-child::before {
    top: 26px;
  }
  .ev:last-child::before {
    bottom: calc(100% - 26px);
  }
  .ev:only-child::before {
    display: none;
  }
  .ev.fresh {
    animation: fresh 2.6s var(--ease-out) both;
  }
  @keyframes fresh {
    0%,
    30% {
      background: var(--accent-softer);
    }
    100% {
      background: transparent;
    }
  }

  .evb {
    position: relative;
    display: flex;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: 10px var(--sp-4);
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 150ms var(--ease-out);
  }
  .evb:active {
    background: var(--fill);
  }
  .rail {
    flex: none;
    position: relative;
    z-index: 1;
    padding-top: 2px;
  }
  .dot {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    /* opaque base so the rail line doesn't show through the tint */
    background:
      linear-gradient(var(--dot-bg), var(--dot-bg)),
      var(--surface);
    color: var(--dot-fg);
    box-shadow: 0 0 0 3px var(--surface);
  }
  .tint-accent {
    --dot-fg: var(--accent);
    --dot-bg: color-mix(in oklch, var(--accent) 16%, transparent);
  }
  .tint-good {
    --dot-fg: var(--good);
    --dot-bg: color-mix(in oklch, var(--good) 16%, transparent);
  }
  .tint-warn {
    --dot-fg: var(--warn);
    --dot-bg: color-mix(in oklch, var(--warn) 18%, transparent);
  }
  .tint-bad {
    --dot-fg: var(--bad);
    --dot-bg: color-mix(in oklch, var(--bad) 16%, transparent);
  }
  .tint-cool {
    --dot-fg: var(--cool);
    --dot-bg: color-mix(in oklch, var(--cool) 16%, transparent);
  }
  .tint-neutral {
    --dot-fg: var(--label-2);
    --dot-bg: var(--fill);
  }

  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 1px;
  }
  /* inset separators that start after the dot, like iOS lists */
  .ev + .ev .main::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--sp-4) + 32px + var(--sp-3));
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .title {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.3;
    text-wrap: pretty;
  }
  .time {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .detail {
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
    overflow-wrap: anywhere;
  }
  .detail.clamp {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .meta {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .lv-warn .lvl {
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .lv-error .lvl {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }

  .acts {
    overflow: hidden;
  }
  .actsin {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-3) calc(var(--sp-4) + 32px + var(--sp-3));
  }

  .skrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 0 var(--sp-4);
  }
  .sklines {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .more {
    margin-top: var(--sp-2);
  }
  .end {
    text-align: center;
    font-size: var(--fs-footnote);
    padding: var(--sp-3) 0 var(--sp-2);
  }
</style>
