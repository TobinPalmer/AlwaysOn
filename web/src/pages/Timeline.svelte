<!--
  Timeline: everything the agent noticed, newest first, grouped by day — camera / mic / screen,
  sign-ins, crashes, miner runs, updates, power, network, apps and the assistant.
  Counts come from one `stats()` over the last 24 h and appear once each: the Needs-attention chip
  badge and the digest's Attention / Privacy / Sign-ins stats (tappable filters); the subtitle only
  names the window.
  Unreviewed problems older than 24 h fade to the plain row style with an amber dot; Needs attention
  lists them after the last 24 h (up to two weeks back) with "Mark all older as reviewed" at the end.
  Digest bullets scroll to their row and flash it.
  Problems get deterministic quick fixes (monitor/timeline/fixes.ts — no AI needed): in the sheet,
  in the long-press menu and as the row's trailing swipe ([Reviewed] [Fix]; a full swipe runs the
  fix, or opens the sheet for hold-to-confirm ones). Rows: tap → detail sheet, swipe right → Mark
  reviewed, long-press → menu (fix, Copy, Open page, Explain, Mute). Search (`q`), date jump
  (`before`), infinite scroll (`before` = oldest loaded).
  Deep links: ?id= (open event, e.g. ?id=m2580 Windows Update failed, m1096 blue screen, m24 new
  device), &explain=1, ?filter=attention|privacy|access|reliability|miner|updates|power|network|apps|ai,
  ?q=, ?date=YYYY-MM-DD, ?sheet=calendar|alerts.
  Data: GET /timeline?limit&since&before&source&level&q, topic `timeline`; gaps (degrade quietly):
  /timeline/ack, /timeline/{id}, /timeline/days, /timeline/mutes, /ai/explain-event, and the fix
  actions listed in fixes.ts (reported as "not available on this PC yet").
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { on } from '$lib/core/live.svelte.js';
  import { api, ApiError } from '$lib/core/api';
  import { runAction } from '$lib/core/actions';
  import { getTimeline, type TimelineQuery } from '$lib/core/timeline';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { dayDate } from '$lib/core/format';
  import type { TimelineEntry } from '$lib/types/core';
  import type { PageProps } from '$lib/router/routes';
  import { copyText, pref } from './monitor/util';
  import EventRow from './monitor/timeline/EventRow.svelte';
  import EventSheet from './monitor/timeline/EventSheet.svelte';
  import CalendarSheet from './monitor/timeline/CalendarSheet.svelte';
  import AlertsSheet from './monitor/timeline/AlertsSheet.svelte';
  import Digest from './monitor/timeline/Digest.svelte';
  import PrivacySummary from './monitor/timeline/PrivacySummary.svelte';
  import { alerts } from './monitor/timeline/alerts.svelte.js';
  import { reviews, mutes } from './monitor/timeline/store.svelte.js';
  import { CATS, PRIVACY, catOf, isAttention, kindKey, norm, pl, src, startOfDay, stats, type Ev } from './monitor/timeline/model';
  import { fixesFor, primaryFix, type Fix } from './monitor/timeline/fixes';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const aiOn = $derived(has('ai'));
  const autoOn = $derived(has('automations'));

  const DAY = 86_400_000;
  const PAGE = 50;

  // relative times stay current; the 24 h window slides with it
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  const errMsg = (e: unknown) => (e instanceof ApiError && e.offline ? "Couldn't reach your PC." : ((e as Error)?.message ?? 'Something went wrong.'));
  const reviewed = (e: Ev) => reviews.has(e);
  const needsReview = (e: Ev) => isAttention(e) && !reviews.has(e);

  // ------------------------------------------------------------------ last 24 h: the one source for every count
  let day = $state.raw<Ev[]>([]);
  let dayLoaded = $state(false);
  let dayError = $state<string | null>(null);

  async function loadDay() {
    try {
      const list = await getTimeline({ since: Date.now() - DAY, limit: 500 });
      const fresh = new Set(day.filter((e) => e.fresh).map((e) => e.id));
      day = list.map((x) => norm(x, fresh.has(String(x.id))));
      dayError = null;
    } catch (e) {
      dayError = errMsg(e);
    } finally {
      dayLoaded = true;
    }
  }

  // unreviewed problems from before the window (two weeks back): faded rows, gathered at the end of Needs attention
  let olderRaw = $state.raw<Ev[]>([]);
  async function loadOlder() {
    const t = Date.now() - DAY;
    try {
      const list = await getTimeline({ before: t, since: t - 13 * DAY, level: ['warning', 'error'], limit: 200 });
      olderRaw = list.map((x) => norm(x));
    } catch {
      // the 24 h view works without it
    }
  }

  const inWindow = $derived(day.filter((e) => e.ts >= now - DAY));
  const dayVis = $derived(inWindow.filter((e) => !mutes.muted(e)));
  const st = $derived(stats(dayVis, reviewed));
  const mutedCount = $derived(inWindow.length - dayVis.length);
  const needWord = (n: number) => (n === 1 ? 'needs' : 'need');

  // ------------------------------------------------------------------ view state (deep-linkable)
  const parseDate = (s: string | undefined) => {
    const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const t = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
    return t < startOfDay(Date.now()) ? t : null;
  };
  let filter = $state(untrack(() => params.filter) ?? 'all');
  let query = $state(untrack(() => params.q) ?? '');
  let q = $state(untrack(() => params.q)?.trim() ?? '');
  let searching = $state(!!untrack(() => params.q));
  let anchor = $state<number | null>(parseDate(untrack(() => params.date)));

  $effect(() => {
    const v = query;
    const t = setTimeout(() => (q = v.trim()), 280);
    return () => clearTimeout(t);
  });

  const textMatch = (e: Ev, needle: string) =>
    !needle || [e.rawTitle, e.rawDetail, e.source, src(e.source).label, e.device?.name].some((s) => s?.toLowerCase().includes(needle.toLowerCase()));

  // ------------------------------------------------------------------ list (server-filtered, paged by `before`)
  let entries = $state.raw<Ev[]>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let more = $state(true);
  let loadingMore = $state(false);
  let gen = 0;

  function baseQuery(): TimelineQuery {
    const cat = CATS.find((c) => c.id === filter);
    return { limit: PAGE, source: cat?.sources, q: q || undefined, before: anchor != null ? anchor + DAY : undefined };
  }

  async function loadList() {
    const g = ++gen;
    if (filter === 'attention') {
      loaded = true;
      return;
    }
    try {
      const list = await getTimeline(baseQuery());
      if (g !== gen) return;
      entries = list.map((x) => norm(x));
      more = list.length >= PAGE;
      error = null;
    } catch (e) {
      if (g !== gen) return;
      if (entries.length) toast.error("Couldn't refresh the timeline", { detail: errMsg(e) });
      error = errMsg(e);
    } finally {
      if (g === gen) loaded = true;
    }
  }

  async function loadMore() {
    if (loadingMore || !more || filter === 'attention' || !entries.length) return;
    loadingMore = true;
    const g = gen;
    try {
      const list = await getTimeline({ ...baseQuery(), before: entries[entries.length - 1].ts });
      if (g !== gen) return;
      const ids = new Set(entries.map((e) => e.id));
      entries = [...entries, ...list.map((x) => norm(x)).filter((e) => !ids.has(e.id))];
      more = list.length >= PAGE;
    } catch (e) {
      if (g === gen) toast.error("Couldn't load older events", { detail: errMsg(e) });
    } finally {
      loadingMore = false;
    }
  }

  $effect(() => {
    void loadDay();
    void loadOlder();
    void mutes.load();
    if (untrack(() => autoOn)) void alerts.load();
  });
  // (re)query when the view changes
  $effect(() => {
    void filter;
    void q;
    void anchor;
    untrack(() => {
      loaded = filter === 'attention' ? loaded : false;
      more = true;
      void loadList();
    });
  });

  function refresh() {
    return Promise.all([loadDay(), loadOlder(), loadList()]);
  }

  // live: the agent emits each new entry on `timeline`
  $effect(() =>
    on<TimelineEntry>('timeline', (d) => {
      if (!d) return;
      const e = norm(d, true);
      if (!day.some((x) => x.id === e.id)) day = [e, ...day];
      const cat = CATS.find((c) => c.id === filter);
      if (anchor == null && filter !== 'attention' && (!cat || cat.sources.includes(e.source)) && textMatch(e, q) && !entries.some((x) => x.id === e.id)) {
        entries = [e, ...entries];
      }
    }),
  );

  // ------------------------------------------------------------------ chips
  const present = $derived(new Set([...day, ...entries].map((e) => catOf(e.source))));
  /** unreviewed problems from before the 24 h window (events that slid out of it included) */
  const olderAtt = $derived.by(() => {
    const seen = new Set<string>();
    return [...day, ...olderRaw]
      .filter((e) => e.ts < now - DAY && !seen.has(e.id) && (seen.add(e.id), true) && needsReview(e) && !mutes.muted(e) && textMatch(e, q))
      .sort((a, b) => b.ts - a.ts);
  });
  const chips = $derived([
    { id: 'all', label: 'All', count: 0 },
    ...(st.attention || olderAtt.length || filter === 'attention' ? [{ id: 'attention', label: 'Needs attention', count: st.attention }] : []),
    ...CATS.filter((c) => present.has(c.id) || filter === c.id).map((c) => ({ id: c.id, label: c.label, count: 0 })),
  ]);

  function setFilter(id: string) {
    if (id === filter) return;
    haptic('select');
    filter = id;
    stackEl?.closest<HTMLElement>('[data-page-scroller]')?.scrollTo({ top: 0 });
  }
  /** the page's content column: its scrolling ancestor is the page scroller */
  let stackEl = $state<HTMLElement>();

  // chip row: fade only the edge(s) that can still scroll; keep the selected chip in view
  let chipsEl = $state<HTMLElement>();
  let fadeL = $state(false);
  let fadeR = $state(false);
  function chipEdges() {
    const el = chipsEl;
    if (!el) return;
    fadeL = el.scrollLeft > 2;
    fadeR = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  }
  $effect(() => {
    const el = chipsEl;
    if (!el) return;
    chipEdges();
    const ro = new ResizeObserver(chipEdges);
    ro.observe(el);
    return () => ro.disconnect();
  });
  $effect(() => {
    void chips.length;
    const id = filter;
    requestAnimationFrame(() => {
      chipEdges();
      chipsEl?.querySelector<HTMLElement>(`[data-chip="${id}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: settings.reducedMotion ? 'auto' : 'smooth' });
    });
  });

  // ------------------------------------------------------------------ visible list
  const attList = $derived(dayVis.filter((e) => needsReview(e) && textMatch(e, q)));
  const isStale = (e: Ev) => e.ts < now - DAY;
  const visible = $derived(filter === 'attention' ? [...attList, ...olderAtt] : entries.filter((e) => !mutes.muted(e)));
  const listLoaded = $derived(filter === 'attention' ? dayLoaded : loaded);
  const listError = $derived(filter === 'attention' ? dayError : error);

  const groups = $derived.by(() => {
    const today = startOfDay(now);
    const out: { key: number; label: string; items: Ev[] }[] = [];
    for (const e of visible) {
      const k = startOfDay(Math.min(e.ts, now));
      let g = out[out.length - 1];
      if (!g || g.key !== k) {
        const diff = Math.round((today - k) / DAY);
        g = { key: k, label: diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : dayDate(k), items: [] };
        out.push(g);
      }
      g.items.push(e);
    }
    return anchor == null ? splitTonight(out, now) : out;
  });

  /**
   * Just after midnight a "Yesterday" header would sit above rows reading "2 min ago". Before 6 AM,
   * yesterday's evening (from 6 PM) gets its own section when its newest event is under 3 h old:
   * "Earlier tonight" when it heads the list, "Last night" under a Today section. The rest of
   * yesterday keeps its header. Pure function of the list and `now`, so it's stable between renders.
   */
  function splitTonight(out: { key: number; label: string; items: Ev[] }[], t: number) {
    if (new Date(t).getHours() >= 6) return out;
    const yKey = startOfDay(startOfDay(t) - 1);
    const i = out.findIndex((g) => g.key === yKey);
    if (i < 0 || i > 1 || (i === 1 && out[0].label !== 'Today')) return out;
    const y = out[i];
    if (t - Math.min(y.items[0].ts, t) >= 3 * 3_600_000) return out;
    const eve = new Date(yKey).setHours(18, 0, 0, 0);
    const night = y.items.filter((e) => e.ts >= eve);
    const rest = y.items.filter((e) => e.ts < eve);
    if (!night.length) return out;
    const parts = [{ key: eve, label: i === 0 ? 'Earlier tonight' : 'Last night', items: night }, ...(rest.length ? [{ ...y, items: rest }] : [])];
    return [...out.slice(0, i), ...parts, ...out.slice(i + 1)];
  }

  // infinite scroll
  let sentinel = $state<HTMLElement>();
  $effect(() => {
    const el = sentinel;
    if (!el) return;
    const io = new IntersectionObserver((xs) => xs.some((x) => x.isIntersecting) && loadMore(), { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  });

  // ------------------------------------------------------------------ event sheet + deep link
  let sheetOpen = $state(false);
  let sheetEv = $state<Ev | null>(null);
  let explainNow = $state(false);
  let hl = $state<string | null>(null);
  let hlTimer: ReturnType<typeof setTimeout> | undefined;

  const pool = $derived.by(() => {
    const seen = new Set<string>();
    return [...day, ...entries].filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
  });

  function highlight(id: string) {
    clearTimeout(hlTimer);
    // clear first so tapping the same event again restarts the flash
    hl = null;
    requestAnimationFrame(() => {
      hl = id;
      document.getElementById(`ev-${id}`)?.scrollIntoView({ block: 'center', behavior: settings.reducedMotion ? 'auto' : 'smooth' });
    });
    hlTimer = setTimeout(() => (hl = null), 2600);
  }
  /** digest bullet: scroll to the row and flash it; open the sheet when it isn't in the list */
  function jumpTo(id: string) {
    if (document.getElementById(`ev-${id}`)) highlight(id);
    else void openEvent(id);
  }

  async function openEvent(id: string, explain = false) {
    let e = pool.find((x) => x.id === id) ?? null;
    if (!e) {
      try {
        e = norm(await api.get<TimelineEntry>(`/timeline/${encodeURIComponent(id)}`, { retries: 0 }));
      } catch {
        toast.warning('That event is no longer in the timeline');
        return;
      }
    }
    sheetEv = e;
    explainNow = explain && aiOn;
    sheetOpen = true;
    highlight(e.id);
  }

  let handledId = '';
  $effect(() => {
    const id = params.id;
    if (!id || !dayLoaded || handledId === id) return;
    handledId = id;
    untrack(() => openEvent(id, params.explain === '1'));
  });

  let calOpen = $state(untrack(() => params.sheet) === 'calendar');
  let alertsOpen = $state(untrack(() => params.sheet) === 'alerts');

  // ------------------------------------------------------------------ actions
  function review(e: Ev) {
    reviews.mark([e.id]);
    haptic('success');
    toast.undo('Marked reviewed', () => reviews.unmark([e.id]), { icon: 'check-circle', kind: 'success' });
  }
  function markAll() {
    const ids = [...st.attentionIds];
    if (!ids.length) return;
    const prev = reviews.markAll(Date.now(), ids);
    haptic('success');
    toast.undo(`${pl(ids.length, 'event')} marked reviewed`, () => reviews.unmark(ids, prev), { icon: 'check-circle', kind: 'success' });
  }
  function markOlder() {
    const ids = olderAtt.map((e) => e.id);
    if (!ids.length) return;
    // with a search, only the matches; otherwise everything before the window (server-side too)
    const prev = q ? undefined : reviews.markAll(now - DAY, ids);
    if (q) reviews.mark(ids);
    haptic('success');
    toast.undo(`${pl(ids.length, 'older event')} marked reviewed`, () => reviews.unmark(ids, prev), { icon: 'check-circle', kind: 'success' });
  }
  async function mute(e: Ev) {
    try {
      const rule = await mutes.add(e);
      haptic('success');
      if (sheetEv?.id === e.id) sheetOpen = false;
      toast.undo(`Muted “${kindKey(e).replace(/#/g, '…')}”`, () => mutes.remove(rule), { icon: 'bell-off' });
    } catch (err) {
      haptic('error');
      toast.error(err);
    }
  }
  function unmute(e: Ev) {
    const r = mutes.rules.find((x) => x.source === e.source && x.match === kindKey(e));
    if (r) void mutes.remove(r);
    haptic('tick');
  }
  async function copy(e: Ev) {
    const text = `${new Date(e.ts).toLocaleString()} · ${src(e.source).label} · ${e.rawTitle}${e.rawDetail ? ` — ${e.rawDetail}` : ''}${e.device ? ` (${e.device.name})` : ''}`;
    if (await copyText(text)) {
      haptic('success');
      toast.success('Copied');
    } else toast.error("Couldn't copy");
  }
  function openPage(e: Ev) {
    const s = src(e.source);
    if (!s.to) return;
    sheetOpen = false;
    nav.push(s.to);
  }

  function menuFor(e: Ev, fx: Fix[]): MenuItem[] {
    const s = src(e.source);
    const p = primaryFix(fx);
    const mine = fx.find((f) => f.run.kind === 'review');
    return [
      // dangerous fixes go through the sheet's hold-to-confirm
      ...(p ? [{ label: p.danger ? `${p.label}…` : p.label, icon: p.icon, run: () => (p.danger ? openEvent(e.id) : runFix(e, p)) }] : []),
      ...(needsReview(e) ? [{ label: mine ? mine.label : 'Mark reviewed', icon: 'check-circle' as const, run: () => review(e) }] : []),
      ...(aiOn ? [{ label: 'Explain', icon: 'sparkle' as const, run: () => openEvent(e.id, true) }] : []),
      { label: 'Copy', icon: 'copy', run: () => copy(e) },
      ...(s.to && s.open ? [{ label: s.open, icon: 'external' as const, run: () => openPage(e) }] : []),
      { label: 'Mute this kind of event', icon: 'bell-off', destructive: true, run: () => mute(e) },
    ];
  }

  // ------------------------------------------------------------------ quick fixes (deterministic, see fixes.ts)
  let busyFix = $state<string | null>(null);
  /** the one row whose trailing actions are revealed */
  let openRow = $state<string | null>(null);
  const wolPref = pref<{ name: string; mac: string; ip?: string | null; vendor?: string | null }[]>('network.wol', []);
  const sheetFixes = $derived(sheetEv ? fixesFor(sheetEv) : []);

  const isGap = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 501 || err.code === 'not_found' || err.unsupported);

  async function runFix(e: Ev, f: Fix) {
    openRow = null;
    const r = f.run;
    if (r.kind === 'nav') {
      haptic('tick');
      sheetOpen = false;
      nav.push(r.to, r.params);
      return;
    }
    if (r.kind === 'review') return review(e);
    if (r.kind === 'wol') {
      const list = wolPref.get();
      if (!list.some((d) => d.mac.toUpperCase() === r.mac.toUpperCase())) wolPref.set([...list, { name: r.name, mac: r.mac, ip: r.ip, vendor: r.vendor }]);
      reviews.mark([e.id]);
      haptic('success');
      toast.success(f.done ?? 'Added to Wake on LAN', { icon: 'power', detail: 'Marked reviewed · wake it from Network', action: { label: 'Open', run: () => nav.push('network') } });
      return;
    }
    if (busyFix) return;
    busyFix = f.id;
    try {
      await runAction(r.action, r.args ?? {}, { silent: true });
      const marked = needsReview(e);
      if (marked) reviews.mark([e.id]);
      haptic('success');
      toast.success(f.done ?? f.label, { icon: f.icon, detail: marked ? 'Marked reviewed' : undefined });
      if (sheetEv?.id === e.id) sheetOpen = false;
    } catch (err) {
      if (isGap(err)) {
        haptic('warning');
        toast.warning(`${f.label} isn't available on this PC yet`, { detail: 'Update the AlwaysOn agent to use it.' });
      } else {
        haptic('error');
        toast.error(err);
      }
    } finally {
      busyFix = null;
    }
  }
  // a touch anywhere outside the open row closes it (like iOS lists)
  $effect(() => {
    const id = openRow;
    if (!id) return;
    const close = (ev: PointerEvent) => {
      if (!(ev.target as Element | null)?.closest?.(`#ev-${CSS.escape(id)}`)) openRow = null;
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  });
  /** row swipe / swipe button: dangerous fixes open the sheet (hold-to-confirm) instead of running */
  function swipeFix(e: Ev, f: Fix) {
    if (f.danger) {
      haptic('light');
      openRow = null;
      void openEvent(e.id);
    } else void runFix(e, f);
  }

  function toggleSearch() {
    haptic('tick');
    searching = !searching;
    if (!searching) query = q = '';
  }
  function pickDay(d: number | null) {
    anchor = d;
  }

  // counts live in the chip badge and the digest's stat tiles; the subtitle only names the window
  const subtitle = $derived(!dayLoaded || dayError ? undefined : st.window);
  const searchLabel = $derived(q ? `${visible.length}${more && filter !== 'attention' ? '+' : ''} result${visible.length === 1 ? '' : 's'} for “${q}”` : '');
</script>

<Page title="Timeline" {subtitle} onrefresh={refresh}>
  {#snippet actions()}
    <Button variant="plain" round icon="search" label={searching ? 'Close search' : 'Search events'} onclick={toggleSearch} />
    <Button variant="plain" round icon="calendar" label="Jump to a date" onclick={() => (haptic('tick'), (calOpen = true))} />
    {#if autoOn}
      <Button variant="plain" round icon={alerts.privacy.on || alerts.morning ? 'bell-ring' : 'bell'} label="Notifications" onclick={() => (haptic('tick'), (alertsOpen = true))} />
    {/if}
  {/snippet}
  {#snippet header()}
    {#if searching}
      <div class="search">
        <SearchField bind:value={query} placeholder="Search events, apps or devices" autofocus={!untrack(() => params.q)} cancel oncancel={toggleSearch} />
      </div>
    {/if}
    {#if chips.length > 1}
      <div class="chips" class:fl={fadeL} class:fr={fadeR} role="tablist" aria-label="Filter events" bind:this={chipsEl} onscroll={chipEdges}>
        {#each chips as c (c.id)}
          <button class="chip" class:on={filter === c.id} class:att={c.id === 'attention'} data-chip={c.id} role="tab" aria-selected={filter === c.id} onclick={() => setFilter(c.id)}>
            <span class="pill">
              {#if c.id === 'attention'}<Icon name="warning" size={14} stroke={2.2} />{/if}
              {c.label}
              {#if c.count}<span class="cnum num" aria-label="{c.count} unreviewed">{c.count}</span>{/if}
            </span>
          </button>
        {/each}
      </div>
    {/if}
  {/snippet}

  <div class="stack" bind:this={stackEl}>
    {#if anchor != null}
      <div class="banner surface">
        <Icon name="calendar" size={16} stroke={2.2} />
        <span class="bt">Up to the end of <strong>{dayDate(anchor)}</strong></span>
        <Button variant="tinted" size="sm" onclick={() => (haptic('tick'), (anchor = null))}>Back to now</Button>
      </div>
    {/if}
    {#if searchLabel && listLoaded}
      <p class="sres t-secondary" aria-live="polite">{searchLabel}</p>
    {/if}

    {#if filter === 'all' && !q && anchor == null && dayLoaded && !dayError && st.events}
      <Digest stats={st} events={dayVis} {reviewed} {aiOn} {now} morning={autoOn ? alerts.morning : null} onjump={jumpTo} onfilter={setFilter} onalerts={() => (alertsOpen = true)} />
    {/if}

    {#if filter === 'privacy' && dayLoaded && anchor == null}
      <PrivacySummary events={dayVis.filter((e) => PRIVACY.includes(e.source))} window={st.window} windowProse={st.windowProse} {now} canAlert={autoOn} onopen={(id) => openEvent(id)} onalerts={() => (alertsOpen = true)} />
    {/if}

    {#if filter === 'attention' && dayLoaded && attList.length}
      <div class="attn surface">
        <span class="ai" aria-hidden="true"><Icon name="warning" size={18} stroke={2.2} /></span>
        <span class="at">
          <strong class="num">{st.attention} {needWord(st.attention)} attention</strong>
          <span class="t-secondary">{st.window} · swipe a row for its fix</span>
        </span>
        <span class="ab"><Button variant="filled" size="sm" icon="check" onclick={markAll}>Mark all reviewed</Button></span>
      </div>
    {:else if filter === 'attention' && dayLoaded && olderAtt.length && !q}
      <p class="sres t-secondary">Nothing new in {st.windowProse}.</p>
    {/if}

    {#if !listLoaded}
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
    {:else if listError && !visible.length}
      <EmptyState icon="warning" tone="warn" title="Couldn't load the timeline" body={listError}>
        {#snippet action()}<Button variant="tinted" icon="refresh" onclick={refresh}>Try again</Button>{/snippet}
      </EmptyState>
    {:else if !visible.length}
      {#if filter === 'attention'}
        <EmptyState icon="check-circle" tone="good" title="All caught up" body="Nothing in {st.windowProse} needs you. New warnings and problems will show up here.">
          {#snippet action()}<Button variant="tinted" onclick={() => setFilter('all')}>Show everything</Button>{/snippet}
        </EmptyState>
      {:else if q}
        <EmptyState icon="search" title="No matches" body="Nothing matches “{q}”{anchor != null ? ' before that date' : ''}. Try an app, a device like “iPhone”, or a word from the event." compact />
      {:else if filter !== 'all'}
        <EmptyState icon="filter" title="No events here" body="Nothing in this category {anchor != null ? 'before that date' : 'yet'}." compact>
          {#snippet action()}<Button variant="tinted" onclick={() => setFilter('all')}>Show everything</Button>{/snippet}
        </EmptyState>
      {:else}
        <EmptyState icon="timeline" title="Nothing has happened yet" body="Sign-ins, camera access, crashes, miner runs, updates and more will appear here as they happen." />
      {/if}
    {:else}
      {#each groups as g (g.key)}
        <section class="day">
          <div class="dh">
            <h3 class="t-eyebrow">{g.label}</h3>
          </div>
          <ol class="rows surface">
            {#each g.items as e, i (e.id)}
              {@const fx = fixesFor(e)}
              {@const mine = fx.find((f) => f.run.kind === 'review')}
              <li class:fresh={e.fresh}>
                <EventRow
                  {e}
                  {now}
                  attention={needsReview(e)}
                  stale={isStale(e)}
                  reviewed={reviewed(e)}
                  canExplain={aiOn}
                  highlight={hl === e.id}
                  first={i === 0}
                  last={i === g.items.length - 1}
                  menu={menuFor(e, fx)}
                  fix={primaryFix(fx)}
                  reviewLabel={mine && needsReview(e) ? mine.short : undefined}
                  open={openRow === e.id}
                  onopenchange={(v) => (openRow = v ? e.id : openRow === e.id ? null : openRow)}
                  onopen={() => openEvent(e.id)}
                  onreview={() => review(e)}
                  onexplain={() => openEvent(e.id, true)}
                  onfix={() => {
                    const p = primaryFix(fx);
                    if (p) swipeFix(e, p);
                  }}
                />
              </li>
            {/each}
          </ol>
        </section>
      {/each}

      {#if filter === 'attention' && olderAtt.length}
        <div class="olderall">
          <Button variant="tinted" icon="check" onclick={markOlder}>Mark all older as reviewed</Button>
          <span class="t-tertiary num">{pl(olderAtt.length, 'event')} from before {st.windowProse}</span>
        </div>
      {/if}
      {#if filter !== 'attention'}
        {#if more}
          <div class="older" bind:this={sentinel}>
            {#if loadingMore}
              <span class="spin" aria-hidden="true"></span><span class="t-tertiary">Loading older events…</span>
            {:else}
              <Button variant="plain" size="sm" onclick={loadMore}>Load older events</Button>
            {/if}
          </div>
        {:else if visible.length >= 12}
          <p class="end t-tertiary">That's everything the agent has kept.</p>
        {/if}
      {/if}
    {/if}

    {#if mutedCount && listLoaded}
      <button class="muted" onclick={() => (haptic('tick'), (alertsOpen = true))}>
        <Icon name="bell-off" size={14} stroke={2.2} />
        {pl(mutedCount, 'muted event')} hidden from {st.windowProse} · Manage
      </button>
    {/if}
  </div>
</Page>

<EventSheet
  bind:open={sheetOpen}
  e={sheetEv}
  {pool}
  {now}
  reviewed={sheetEv ? reviewed(sheetEv) : false}
  attention={sheetEv ? needsReview(sheetEv) : false}
  muted={sheetEv ? mutes.muted(sheetEv) : false}
  {aiOn}
  {explainNow}
  onclose={() => (explainNow = false)}
  onreview={() => sheetEv && review(sheetEv)}
  onunreview={() => sheetEv && (reviews.unmark([sheetEv.id]), haptic('tick'))}
  onmute={() => sheetEv && mute(sheetEv)}
  onunmute={() => sheetEv && unmute(sheetEv)}
  oncopy={() => sheetEv && copy(sheetEv)}
  onpage={() => sheetEv && openPage(sheetEv)}
  onjump={(id) => openEvent(id)}
  fixes={sheetFixes}
  busy={busyFix}
  onfix={(f) => sheetEv && runFix(sheetEv, f)}
/>
<CalendarSheet bind:open={calOpen} value={anchor} {now} onpick={pickDay} />
<AlertsSheet bind:open={alertsOpen} {aiOn} {now} />

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-6);
  }

  /* ---------------------------------------------------------------- header */
  .search {
    padding-bottom: var(--sp-1, 4px);
  }
  /* edge fade only on the side(s) that can scroll, so a cut-off chip reads as "more this way" */
  .chips {
    --fl: 0px;
    --fr: 0px;
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin-r)) 0 calc(-1 * var(--margin));
    padding: 0 var(--margin-r) 0 var(--margin);
    scroll-padding-inline: calc(var(--margin) + 24px) calc(var(--margin-r) + 24px);
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 var(--fl), #000 calc(100% - var(--fr)), transparent 100%);
  }
  .chips.fl {
    --fl: 36px;
  }
  .chips.fr {
    --fr: 48px;
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  /* 44 px hit area around a 34 px pill */
  .chip {
    flex: none;
    display: flex;
    align-items: center;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-subhead);
    font-weight: 500;
    white-space: nowrap;
    transition:
      transform 150ms var(--ease-out),
      background-color 200ms var(--ease-out),
      color 200ms var(--ease-out);
  }
  .chip:active .pill {
    transform: scale(0.95);
  }
  .chip.on .pill {
    background: var(--label);
    color: var(--bg);
  }
  .chip.att:not(.on) .pill :global(svg) {
    color: var(--warn);
  }
  .chip.att .pill:has(.cnum) {
    padding-right: 6px;
  }
  .chip:focus-visible {
    outline: none;
  }
  .chip:focus-visible .pill {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .cnum {
    min-width: 22px;
    height: 22px;
    padding: 0 7px;
    border-radius: var(--r-pill);
    display: inline-grid;
    place-items: center;
    font-size: var(--fs-caption1);
    font-weight: 700;
    background: var(--warn);
    color: #fff;
  }

  /* ---------------------------------------------------------------- banners */
  .banner,
  .attn {
    display: grid;
    grid-template-columns: 34px minmax(0, 1fr);
    align-items: center;
    gap: var(--sp-2) var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card, 14px);
  }
  .banner :global(svg) {
    color: var(--accent);
    flex: none;
  }
  .bt {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .bt strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .sres {
    margin: 0;
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
  }
  .attn .ab {
    grid-column: 2;
    justify-self: start;
  }
  .attn .ai {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .at {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .at strong {
    font-weight: var(--w-semibold);
  }
  .at span {
    font-size: var(--fs-footnote);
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
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card, 14px);
    overflow: hidden;
  }
  /* live arrivals: fade + drop in (compositor-only) */
  li.fresh {
    animation: arrive 420ms var(--spring-snappy, var(--ease-out)) both;
  }
  @keyframes arrive {
    from {
      opacity: 0;
      transform: translate3d(0, -10px, 0);
    }
  }
  :global([data-motion='reduce']) li.fresh {
    animation: none;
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
  .older {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    min-height: 52px;
    font-size: var(--fs-footnote);
  }
  .spin {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid var(--fill);
    border-top-color: var(--label-2);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .olderall {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-3) 0 var(--sp-1, 4px);
    font-size: var(--fs-footnote);
  }
  .end {
    text-align: center;
    font-size: var(--fs-footnote);
    padding: var(--sp-3) 0 var(--sp-2);
  }
  .muted {
    align-self: center;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 var(--sp-3);
    border: 0;
    background: none;
    color: var(--label-3);
    font: inherit;
    font-size: var(--fs-footnote);
    -webkit-tap-highlight-color: transparent;
  }
  .muted:active {
    opacity: 0.55;
  }
</style>
