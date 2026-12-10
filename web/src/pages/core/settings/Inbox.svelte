<!--
  Alerts (#/inbox): what the PC flagged while the phone was away — the warning/error entries from
  the timeline (GET /timeline?level=warning,error, paged with `before`), newest first.
  • "New" section = alerts newer than this phone last looked (read state is per phone, see
    inbox.svelte.ts); everything else grouped by day.
  • Live: new warnings/errors (`timeline` emits) spring in on top while you watch.
  • Summarize with Gemini (ExplainSheet, topic timeline.digest) when there's anything new.
  • Tap → the event in Timeline (detail + AI explanation). Long-press → Explain / Open page / Timeline.
  • Pending security updates (part of the one "needs attention" count on the More tab) get a row
    on top that opens Updates, so the badge number always adds up to what's on this page.
  • Pull to refresh; skeleton after 200 ms; error + Retry; calm empty state.
  Deep links: #/inbox?level=error · ?fail=inbox (demo: load fails).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { getTimeline, needsAttention, normLevel, type Severity } from '$lib/core/timeline';
  import { on, topic } from '$lib/core/live.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { findRoute, type PageProps } from '$lib/router/routes';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago, timeOfDay } from '$lib/core/format';
  import { inbox, securityUpdates, SOURCE_ICON, SOURCE_LABEL, SOURCE_ROUTE } from './inbox.svelte.js';
  import type { TimelineEntry } from '$lib/types/core';
  import type { PackagesTopic } from '$lib/types/packages';

  let { params }: PageProps = $props();

  type Entry = TimelineEntry & { level: Severity; device?: string };
  type Filter = 'all' | 'warning' | 'error';

  const PAGE = 40;
  let entries = $state<Entry[] | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let more = $state(true);
  let paging = $state(false);
  let filter = $state<Filter>(untrack(() => (params.level === 'error' || params.level === 'warning' ? params.level : 'all')));
  /** read marker as it was when the page opened — "New" stays put while you read */
  const seenAtOpen = inbox.seen;
  const motion = $derived(!settings.reducedMotion);
  const forced = () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('fail')?.split(',').includes('inbox') ?? false;

  async function load() {
    loading = true;
    error = null;
    try {
      if (forced()) throw new Error('Couldn’t reach the timeline');
      const es = await getTimeline({ level: ['warning', 'error'], limit: PAGE });
      entries = es.filter((e) => needsAttention(e.level)) as Entry[];
      more = es.length >= PAGE;
      if (entries[0]) inbox.markSeen(Math.max(entries[0].ts, Date.now()));
    } catch (e) {
      error = (e as Error)?.message || 'Couldn’t load alerts';
    } finally {
      loading = false;
    }
  }
  async function older() {
    if (!entries?.length || paging) return;
    paging = true;
    try {
      const before = entries[entries.length - 1].ts;
      const es = await getTimeline({ level: ['warning', 'error'], limit: PAGE, before });
      const ids = new Set(entries.map((e) => e.id));
      entries = [...entries, ...(es.filter((e) => needsAttention(e.level) && !ids.has(e.id)) as Entry[])];
      more = es.length >= PAGE;
      haptic('tick');
    } catch (e) {
      toast.error(e);
    } finally {
      paging = false;
    }
  }
  $effect(() => {
    untrack(() => void load());
  });

  // live: new warnings/errors slide in on top
  let liveIds = $state(new Set<string>());
  $effect(() =>
    on<TimelineEntry>('timeline', (d) => {
      if (!d || !needsAttention(d.level) || !entries) return;
      const id = String(d.id);
      if (entries.some((e) => e.id === id)) return;
      entries = [{ ...d, id, level: normLevel(d.level) } as Entry, ...entries];
      liveIds = new Set([...liveIds, id]);
      inbox.markSeen(Math.max(d.ts, Date.now()));
      haptic(normLevel(d.level) === 'error' ? 'warning' : 'tick');
    }),
  );

  // relative times stay fresh
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(id);
  });

  const shown = $derived((entries ?? []).filter((e) => filter === 'all' || e.level === filter));
  const fresh = $derived(shown.filter((e) => e.ts > seenAtOpen));
  const counts = $derived({
    all: entries?.length ?? 0,
    warning: (entries ?? []).filter((e) => e.level === 'warning').length,
    error: (entries ?? []).filter((e) => e.level === 'error').length,
  });

  function dayLabel(ts: number): string {
    const d = new Date(ts);
    const today = new Date(now);
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    if (ts >= start) return 'Today';
    if (ts >= start - 86_400_000) return 'Yesterday';
    if (ts >= start - 6 * 86_400_000) return d.toLocaleDateString(undefined, { weekday: 'long' });
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  const days = $derived.by(() => {
    const out: { label: string; items: Entry[] }[] = [];
    for (const e of shown) {
      if (e.ts > seenAtOpen) continue;
      const label = dayLabel(e.ts);
      const last = out[out.length - 1];
      if (last?.label === label) last.items.push(e);
      else out.push({ label, items: [e] });
    }
    return out;
  });

  const when = (e: Entry) => (now - e.ts < 6 * 3600_000 ? ago(e.ts, now) : timeOfDay(e.ts));
  const src = (e: Entry) => SOURCE_LABEL[e.source] ?? e.source.charAt(0).toUpperCase() + e.source.slice(1);
  const ai = $derived(!caps.known || caps.has('ai'));
  const pkgT = topic<PackagesTopic>('packages');
  const security = $derived(caps.known && !caps.has('packages') ? 0 : securityUpdates(pkgT.value));
  const pc = $derived(session.info?.name ?? 'your PC');

  function openEvent(e: Entry, explain = false) {
    nav.push('timeline', explain ? { id: e.id, explain: '1' } : { id: e.id });
  }
  function explain(e: Entry) {
    overlays.openExplain({
      topic: 'timeline.event',
      title: e.title,
      data: { id: e.id, source: e.source, level: e.level, title: e.title, detail: e.detail, ts: e.ts, device: e.device, data: e.data },
      followups: ['Is this something to worry about?', 'How do I stop it happening again?'],
    });
  }
  function menu(e: Entry): MenuItem[] {
    const path = SOURCE_ROUTE[e.source];
    const r = path ? findRoute(path) : undefined;
    return [
      ...(ai ? [{ label: 'Explain', icon: 'sparkle' as const, run: () => explain(e) }] : []),
      ...(r ? [{ label: `Open ${r.title}`, icon: r.icon, run: () => nav.push(r.path) }] : []),
      { label: 'Show in Timeline', icon: 'timeline', run: () => openEvent(e) },
    ];
  }
  function summarize() {
    const list = fresh.length ? fresh : shown.slice(0, 12);
    overlays.openExplain({
      topic: 'timeline.digest',
      title: fresh.length ? 'While you were away' : 'Recent alerts',
      data: {
        window: fresh.length ? `since ${timeOfDay(seenAtOpen)}` : 'recent',
        counts: { events: list.length, attention: list.length, privacy: list.filter((e) => ['camera', 'mic', 'screen'].includes(e.source)).length },
        events: list.map((e) => ({ id: e.id, source: e.source, level: e.level, title: e.title, detail: e.detail, device: e.device })),
      },
      followups: ['What should I do first?', 'Is any of this a security issue?'],
    });
  }
</script>

{#snippet alert(e: Entry, isNew: boolean)}
  <ContextMenu title={`${src(e)} · ${timeOfDay(e.ts)}`} items={menu(e)}>
    <Pressable class="al-row" feedback="highlight" onclick={() => openEvent(e)} label={`${e.level === 'error' ? 'Error' : 'Warning'}: ${e.title}. ${e.detail ?? ''} ${src(e)}, ${ago(e.ts, now)}${isNew ? ', new' : ''}`}>
      <span class="al" class:live={liveIds.has(e.id)}>
        <span class="chip {e.level}" aria-hidden="true"><Icon name={SOURCE_ICON[e.source] ?? (e.level === 'error' ? 'error' : 'warning')} size={17} stroke={2} /></span>
        <span class="body">
          <span class="top">
            <span class="title" class:strong={isNew}>{e.title}</span>
            <span class="time">{when(e)}</span>
          </span>
          {#if e.detail}<span class="detail">{e.detail}</span>{/if}
          <span class="meta">
            <span class="lvl {e.level}">{e.level === 'error' ? 'Error' : 'Warning'}</span>
            <span aria-hidden="true">·</span>
            <span>{src(e)}</span>
            {#if e.device}<span aria-hidden="true">·</span><span class="dev">{e.device}</span>{/if}
          </span>
        </span>
        {#if isNew}<span class="unread" aria-hidden="true"></span>{/if}
      </span>
    </Pressable>
  </ContextMenu>
{/snippet}

<Page title="Alerts" subtitle={`Warnings and errors from ${pc}`} onrefresh={load}>
  {#snippet header()}
    <Segmented
      label="Show"
      value={filter}
      options={[
        { value: 'all' as Filter, label: 'All' },
        { value: 'warning' as Filter, label: counts.warning ? `Warnings · ${counts.warning}` : 'Warnings' },
        { value: 'error' as Filter, label: counts.error ? `Errors · ${counts.error}` : 'Errors' },
      ]}
      onchange={(v) => {
        filter = v;
        haptic('select');
      }}
    />
  {/snippet}

  {#if security}
    <ListGroup footer="Security fixes count toward the badge on More until they're installed.">
      <ListRow icon="shield" iconTint="bad" title={`${security} Security Update${security === 1 ? '' : 's'}`} subtitle="Ready to install on {pc}" to="packages" />
    </ListGroup>
  {/if}

  {#if error && !entries}
    <EmptyState icon="wifi-off" tone="warn" title="Couldn’t load alerts" body={`${error}. Check that ${pc} is online.`} action={{ label: 'Try Again', onclick: load }} />
  {:else if !entries}
    <ListGroup header="New">
      {#each [0, 1, 2] as i (i)}
        <div class="al sk">
          <Skeleton w={30} h={30} r="8px" />
          <span class="body"><Skeleton w="58%" h={15} /><Skeleton w="90%" h={12} /><Skeleton w="34%" h={11} /></span>
        </div>
      {/each}
    </ListGroup>
  {:else if !shown.length}
    <EmptyState
      icon="check-circle"
      tone="good"
      title={filter === 'error' ? 'No errors' : filter === 'warning' ? 'No warnings' : 'All quiet'}
      body={filter === 'all' ? `${pc} hasn’t flagged anything recently. Alerts it raises while you’re away collect here.` : `Nothing at this level. Switch to All to see everything ${pc} flagged.`}
    />
  {:else}
    {#if fresh.length}
      <section class="new" in:fly={{ y: 8, duration: motion ? 320 : 0 }}>
        <ListGroup header={`New · ${fresh.length}`}>
          {#snippet action()}
            {#if ai}
              <button class="sum" onclick={summarize}><Icon name="sparkle" size={14} stroke={2} /> Summarize</button>
            {/if}
          {/snippet}
          {#each fresh as e (e.id)}
            <div class="item" in:fly={{ y: -10, duration: motion ? 340 : 0, opacity: 0 }}>{@render alert(e, true)}</div>
          {/each}
        </ListGroup>
      </section>
    {/if}
    {#each days as d, i (d.label)}
      <ListGroup header={d.label}>
        {#snippet action()}
          {#if i === 0 && !fresh.length && ai}
            <button class="sum" onclick={summarize}><Icon name="sparkle" size={14} stroke={2} /> Summarize</button>
          {/if}
        {/snippet}
        {#each d.items as e (e.id)}
          <div class="item">{@render alert(e, false)}</div>
        {/each}
      </ListGroup>
    {/each}
    {#if more}
      <div class="older">
        <Button variant="gray" full icon="history" loading={paging} onclick={older}>Show Older Alerts</Button>
      </div>
    {:else}
      <p class="end">That’s everything from the last two weeks.</p>
    {/if}
  {/if}

  <ListGroup footer="Touch and hold an alert to explain it or open the page it came from.">
    <ListRow title="Notification Settings" icon="bell" iconTint="bad" value={settings.notifications.enabled ? 'On' : 'Off'} to="settings/notifications" />
    <ListRow title="Full Timeline" icon="timeline" iconTint="neutral" to="timeline" />
  </ListGroup>
  {#if loading && entries}<span class="sr" role="status">Refreshing alerts</span>{/if}
</Page>

<style>
  .item + .item :global(.al)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 58px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  :global(.al-row) {
    display: block !important;
  }
  .al {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 12px var(--sp-4) 12px var(--sp-4);
  }
  .al.sk {
    align-items: center;
  }
  .al.sk + .al.sk::before {
    content: '';
    position: absolute;
    top: 0;
    left: 58px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .al.live {
    animation: flash 1.6s var(--ease-out);
  }
  @keyframes flash {
    from {
      background: var(--accent-softer);
    }
  }
  .chip {
    flex: none;
    width: 30px;
    height: 30px;
    margin-top: 1px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
  }
  .chip.warning {
    background: oklch(0.74 0.15 70);
    color: oklch(0.24 0.05 70);
  }
  .chip.error {
    background: oklch(0.63 0.2 25);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .title {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title.strong {
    font-weight: var(--w-semibold);
  }
  .time {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .detail {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
  }
  .dev {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lvl {
    font-weight: var(--w-semibold);
  }
  .lvl.warning {
    color: var(--warn);
  }
  .lvl.error {
    color: var(--bad);
  }
  .unread {
    position: absolute;
    left: 5px;
    top: 50%;
    width: 8px;
    height: 8px;
    margin-top: -4px;
    border-radius: 50%;
    background: var(--accent);
  }
  .sum {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    margin: -12px 0;
    padding: 0 var(--sp-1);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    text-transform: none;
    letter-spacing: 0;
  }
  .older {
    padding: 0 var(--sp-4) var(--sp-5);
  }
  .end {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    margin: 0 0 var(--sp-5);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  :global([data-motion='reduce']) .al.live {
    animation: none;
  }
</style>
