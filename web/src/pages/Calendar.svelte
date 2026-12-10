<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { CalendarEvent, CalendarTopic } from '$lib/types/extras';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago } from '$lib/core/format';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Glyph from './everyday/Glyph.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import { addDays, columns, dayStart, dayTitle, length, meetingOf, onDay, placeOf, range, t12, until, type Meeting } from './everyday/cal';

  let { params }: PageProps = $props();

  const cal = topic<CalendarTopic>('calendar');
  const d = $derived(cal.value);
  const enabled = $derived(!caps.known || caps.has('calendar'));

  // ticking clock for countdowns / now line
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });
  const today = $derived(dayStart(now));

  // ---------------------------------------------------------------- events (topic + wider fetched window)
  let extra = $state<CalendarEvent[]>([]);
  let fetched = false;
  $effect(() => {
    if (!d || fetched) return;
    fetched = true;
    const from = addDays(dayStart(Date.now()), -7);
    const to = addDays(from, 7 * 6);
    api
      .get<{ events: CalendarEvent[] }>('/calendar', { query: { from, to } })
      .then((r) => (extra = r.events ?? []))
      .catch(() => {});
  });
  const events = $derived.by(() => {
    const live = d?.events ?? [];
    const lo = d?.range.from_ms ?? Infinity;
    const hi = d?.range.to_ms ?? -Infinity;
    const ids = new Set(live.map((e) => e.id));
    // the live topic wins inside its range; the fetched window fills the rest of the strip
    const rest = extra.filter((e) => !ids.has(e.id) && (e.end_ms <= lo || e.start_ms >= hi));
    return [...live, ...rest].sort((a, b) => Number(b.all_day) - Number(a.all_day) || a.start_ms - b.start_ms);
  });
  const forDay = (day: number) => events.filter((e) => onDay(e, day));

  // ---------------------------------------------------------------- up next
  const nextEv = $derived(events.filter((e) => !e.all_day && e.end_ms > now && e.start_ms < addDays(today, 8)).sort((a, b) => a.start_ms - b.start_ms)[0] ?? null);
  const live = $derived(!!nextEv && nextEv.start_ms <= now);
  const nextMeet = $derived(nextEv ? meetingOf(nextEv) : null);
  const nextPlace = $derived(nextEv ? placeOf(nextEv) : null);
  const progress = $derived(nextEv && live ? (now - nextEv.start_ms) / (nextEv.end_ms - nextEv.start_ms) : 0);
  const laterToday = $derived(events.filter((e) => !e.all_day && onDay(e, today) && e.start_ms > now && e !== nextEv).length);

  // ---------------------------------------------------------------- selection + week strip
  const initial = (() => {
    const p = params?.date;
    if (p && /^\d{4}-\d{2}-\d{2}$/.test(p)) {
      const [y, m, dd] = p.split('-').map(Number);
      return new Date(y, m - 1, dd).getTime();
    }
    return dayStart(Date.now());
  })();
  let sel = $state(initial);
  let view = $state<'list' | 'day'>('list');

  const weekStart = (ms: number) => addDays(dayStart(ms), -new Date(ms).getDay());
  const firstWeek = $derived(addDays(weekStart(today), -7));
  const weeks = $derived(Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(firstWeek, w * 7 + i))));
  const dowLetters = $derived(weeks[0].map((ms) => new Date(ms).toLocaleDateString([], { weekday: 'narrow' })));
  const dots = (day: number) => [...new Set(forDay(day).map((e) => e.color ?? 'var(--accent)'))].slice(0, 3);
  const monthLabel = $derived(new Date(sel).toLocaleDateString([], { month: 'long', year: 'numeric' }));

  let strip = $state<HTMLDivElement>();
  let stripW = $state(0);
  let didScroll = false;
  $effect(() => {
    // keep the selected day's week in view (instant on first layout, smooth afterwards)
    const w = Math.floor((sel - firstWeek) / (7 * 86_400_000) + 1e-6);
    if (!strip || !stripW || w < 0 || w > 5) return;
    strip.scrollTo({ left: w * stripW, behavior: didScroll ? 'smooth' : 'instant' });
    didScroll = true;
  });
  function choose(day: number) {
    if (day === sel) return;
    haptic('select');
    sel = day;
  }

  // ---------------------------------------------------------------- agenda
  const agenda = $derived.by(() => {
    const out: { day: number; evs: CalendarEvent[] }[] = [];
    for (let i = 0; i < 7; i++) {
      const day = addDays(sel, i);
      const evs = forDay(day);
      if (evs.length || i === 0) out.push({ day, evs });
    }
    return out;
  });

  // ---------------------------------------------------------------- day grid
  const HOUR = 52;
  const dayEvs = $derived(forDay(sel));
  const allDay = $derived(dayEvs.filter((e) => e.all_day));
  const timed = $derived(dayEvs.filter((e) => !e.all_day));
  const h0 = $derived(Math.max(0, Math.min(7, ...timed.map((e) => Math.floor((Math.max(e.start_ms, sel) - sel) / 3600e3)))));
  const h1 = $derived(Math.min(24, Math.max(22, ...timed.map((e) => Math.ceil((Math.min(e.end_ms, addDays(sel, 1)) - sel) / 3600e3)))));
  const laid = $derived(columns(timed));
  const yOf = (ms: number) => ((ms - sel) / 3600e3 - h0) * HOUR;
  const hourText = (h: number) => (h === 12 ? 'Noon' : new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }));

  // ---------------------------------------------------------------- actions
  function joinOnPhone(m: Meeting) {
    haptic('medium');
    if (m.call) location.href = m.url;
    else window.open(m.url, '_blank', 'noopener');
  }
  let opening = $state<string | null>(null);
  async function openOnPc(url: string) {
    opening = url;
    try {
      await api.post('/open-url', { url });
      haptic('success');
      toast.success('Opened on your PC');
    } catch (e) {
      toast.error(e);
    } finally {
      opening = null;
    }
  }
  function directions(place: string) {
    window.open(`https://maps.apple.com/?q=${encodeURIComponent(place)}`, '_blank', 'noopener');
  }
  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.success(`${what} copied`);
    } catch {
      toast.warning('Couldn’t access the clipboard');
    }
  }
  async function refresh() {
    try {
      await api.post('/calendar/refresh');
      fetched = false;
      haptic('success');
    } catch (e) {
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- AI
  const PROMPTS = [
    { label: 'Prep my day', question: 'Help me prepare for today: what’s coming up, what should I get ready for each meeting, and when do I have time to focus?' },
    { label: 'When am I free?', question: 'When do I have free blocks of an hour or more this week (9 AM–6 PM)? List them by day.' },
    { label: 'Summarize tomorrow', question: 'Summarize my day tomorrow in a few bullets, including when I need to leave for anything in person.' },
  ];
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  const brief = (e: CalendarEvent) => ({
    title: e.title,
    when: e.all_day ? `${new Date(e.start_ms).toDateString()} (all day)` : `${new Date(e.start_ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}–${t12(e.end_ms)}`,
    calendar: e.calendar,
    place: placeOf(e) ?? undefined,
    meeting: meetingOf(e)?.provider,
  });
  const aiContext = $derived({
    topic: 'calendar',
    title: 'Calendar',
    data: {
      now: new Date(now).toString(),
      events: events.filter((e) => e.end_ms > today && e.start_ms < addDays(today, 7)).map(brief),
    },
  });
  function pick(p: { label: string; question: string }) {
    aiQ = p;
    aiNonce = Date.now();
  }

  // ---------------------------------------------------------------- event sheet
  let sheetOpen = $state(false);
  let ev = $state<CalendarEvent | null>(null);
  const evMeet = $derived(ev ? meetingOf(ev) : null);
  const evPlace = $derived(ev ? placeOf(ev) : null);
  function openEvent(e: CalendarEvent) {
    ev = e;
    sheetOpen = true;
  }
  function menu(e: CalendarEvent) {
    const m = meetingOf(e);
    const p = placeOf(e);
    return [
      ...(m ? [{ label: m.call ? 'Call' : `Join ${m.provider}`, icon: m.call ? ('phone' as const) : ('camera' as const), run: () => joinOnPhone(m) }] : []),
      ...(m && !m.call ? [{ label: 'Open on PC', icon: 'screen' as const, run: () => openOnPc(m.url) }] : []),
      ...(m ? [{ label: 'Copy link', icon: 'link' as const, run: () => copy(m.url, 'Link') }] : []),
      ...(p ? [{ label: 'Directions', icon: 'external' as const, run: () => directions(p) }] : []),
      ...(!caps.known || caps.has('ai') ? [{ label: 'Prep with AI', icon: 'sparkle' as const, run: () => prep(e) }] : []),
    ];
  }
  function prep(e: CalendarEvent) {
    sheetOpen = false;
    pick({ label: `Prep: ${e.title}`, question: `Help me prepare for “${e.title}” (${range(e)}, ${dayTitle(dayStart(e.start_ms), now)}). What should I bring, review or decide beforehand, and when should I leave or join?` });
  }
  const dateLine = (e: CalendarEvent) => {
    const a = new Date(e.start_ms).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    if (!e.all_day || e.end_ms - e.start_ms <= 86_400_000) return a;
    return `${a} – ${new Date(e.end_ms - 1).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}`;
  };
</script>

{#snippet todayBtn()}
  {#if d && sel !== today}
    <Button variant="plain" size="sm" onclick={() => choose(today)}>Today</Button>
  {/if}
{/snippet}

<Page
  title="Calendar"
  subtitle={new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
  actions={todayBtn}
  onrefresh={enabled ? refresh : undefined}
>
  {#if !enabled}
    <EmptyState icon="calendar" title="Calendar is off" body="Turn on the calendar module in your PC’s AlwaysOn settings to see your agenda here." />
  {:else if !d}
    <Skeleton w="100%" h={168} r="var(--r-card)" />
    <div class="sk-row"><Skeleton w={120} h={36} r="18px" /><Skeleton w={140} h={36} r="18px" /></div>
    <Skeleton w="100%" h={84} r="var(--r-card)" />
    <div style="height:var(--sp-6)"></div>
    <Skeleton w="100%" h={260} r="var(--r-card)" />
  {:else if !d.sources.length}
    <EmptyState icon="calendar" title="No calendars connected" body="Add an iCal (ICS) link or a Zebar events file in AlwaysOn settings on your PC, then pull down to refresh." />
  {:else}
    <!-- up next -->
    {#if nextEv}
      <section class="next surface" class:stale={cal.stale} style="--ev:{nextEv.color ?? 'var(--accent)'}" aria-label="Up next">
        <Pressable class="next-hit" feedback="none" onclick={() => openEvent(nextEv!)} label="{nextEv.title}, {range(nextEv)}">
          <span class="sr-only">{nextEv.title}</span>
        </Pressable>
        <div class="nx">
          <p class="eyebrow">
            {#if live}
              <span class="live-dot" aria-hidden="true"></span>Now · {Math.max(1, Math.round((nextEv.end_ms - now) / 60e3))} min left
            {:else}
              Up next · {until(nextEv.start_ms, now)}
            {/if}
          </p>
          <h2 class="nt">{nextEv.title}</h2>
          <p class="nm num">
            {dayStart(nextEv.start_ms) === today ? range(nextEv) : `${new Date(nextEv.start_ms).toLocaleDateString([], { weekday: 'short' })} · ${range(nextEv)}`}
            <span class="sep" aria-hidden="true">·</span>{length(nextEv)}
          </p>
          {#if nextPlace || nextMeet}
            <p class="np">
              {#if nextPlace}<Glyph name="location" size={13} stroke={2} /><span>{nextPlace}</span>
              {:else if nextMeet}<Glyph name={nextMeet.call ? 'bell-ring' : 'video'} size={13} stroke={2} /><span>{nextMeet.call ? 'Phone call' : nextMeet.provider}</span>{/if}
            </p>
          {/if}
          {#if live}
            <span class="prog" aria-hidden="true"><span style="transform:scaleX({progress})"></span></span>
          {/if}
          {#if nextMeet || nextPlace}
            <div class="nb">
              {#if nextMeet}
                <Button icon={nextMeet.call ? 'phone' : undefined} onclick={() => joinOnPhone(nextMeet!)}>{#if nextMeet.call}Call{:else}<span class="bi"><Glyph name="video" size={20} />Join</span>{/if}</Button>
                {#if !nextMeet.call}
                  <Button variant="gray" icon="screen" loading={opening === nextMeet.url} onclick={() => openOnPc(nextMeet!.url)}>Join on PC</Button>
                {/if}
              {:else if nextPlace}
                <Button variant="gray" icon="external" onclick={() => directions(nextPlace!)}>Directions</Button>
              {/if}
            </div>
          {/if}
        </div>
        <span class="bar" aria-hidden="true"></span>
      </section>
      {#if laterToday && !live}
        <p class="later t-footnote">{laterToday} more later today</p>
      {/if}
    {:else}
      <Card padding="normal">
        <div class="clear">
          <span class="clear-ic"><Icon name="check-circle" size={22} stroke={2} /></span>
          <div>
            <p class="clear-t">Nothing else this week</p>
            <p class="clear-s">Your calendar is clear — enjoy the time.</p>
          </div>
        </div>
      </Card>
    {/if}

    <div class="chips"><AiChips prompts={PROMPTS} active={aiQ?.label} onpick={pick} /></div>
    {#if aiQ}
      <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} /></div>
    {/if}

    <!-- week strip -->
    <section class="wk surface" aria-label="Choose a day">
      <div class="wk-h">
        <p class="month">{monthLabel}</p>
        <div class="seg"><Segmented size="sm" bind:value={view} label="View" options={[{ value: 'list', label: 'List' }, { value: 'day', label: 'Day' }]} /></div>
      </div>
      <div class="dow" aria-hidden="true">{#each dowLetters as l, i (i)}<span>{l}</span>{/each}</div>
      <div class="pages" bind:this={strip} bind:clientWidth={stripW}>
        {#each weeks as wk, w (w)}
          <div class="pg" role="group" aria-label="Week of {new Date(wk[0]).toLocaleDateString([], { month: 'long', day: 'numeric' })}">
            {#each wk as day (day)}
              {@const ds = dots(day)}
              <Pressable
                class="dc {day === sel ? 'sel' : ''} {day === today ? 'today' : ''} {day < today ? 'past' : ''}"
                feedback="scale"
                haptic={false}
                selected={day === sel}
                role="tab"
                onclick={() => choose(day)}
                label="{new Date(day).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}{ds.length ? `, ${forDay(day).length} events` : ''}"
              >
                <span class="dn num">{new Date(day).getDate()}</span>
                <span class="dd">{#each ds as c (c)}<i style="background:{c}"></i>{/each}</span>
              </Pressable>
            {/each}
          </div>
        {/each}
      </div>
    </section>

    {#if view === 'list'}
      <!-- agenda -->
      <div class="agenda">
      {#each agenda as g (g.day)}
        <ListGroup header={dayTitle(g.day, now)}>
          {#if !g.evs.length}
            <div class="none">No events</div>
          {/if}
          {#each g.evs as e (e.id)}
            {@const m = meetingOf(e)}
            {@const p = placeOf(e)}
            {@const done = e.end_ms <= now}
            {@const isNow = !e.all_day && e.start_ms <= now && !done}
            <ContextMenu items={menu(e)} title={e.title}>
              <Pressable class="ev {done ? 'done' : ''}" feedback="highlight" onclick={() => openEvent(e)} label="{e.title}, {range(e)}{p ? `, ${p}` : ''}">
                <span class="et num">
                  {#if e.all_day}
                    <b>All day</b>
                  {:else}
                    <b>{t12(Math.max(e.start_ms, g.day))}</b><small>{t12(Math.min(e.end_ms, addDays(g.day, 1)))}</small>
                  {/if}
                </span>
                <span class="eb" style="background:{e.color ?? 'var(--accent)'}"></span>
                <span class="em">
                  <span class="etl">{e.title}</span>
                  {#if isNow || p || m || (e.all_day && e.end_ms - e.start_ms > 86_400_000)}
                    <span class="es">
                      {#if isNow}<span class="nowtag">Now</span>{/if}
                      {#if p}{p}{:else if m}{m.call ? 'Phone call' : m.provider}{:else}{length(e)}{/if}
                    </span>
                  {/if}
                </span>
                {#if m && !done}
                  <Pressable class="jn" haptic="tick" label="{m.call ? 'Call' : 'Join'} {e.title}" onclick={(ev) => (ev.stopPropagation(), joinOnPhone(m))}>
                    {#if m.call}<Icon name="phone" size={18} />{:else}<Glyph name="video" size={19} />{/if}
                  </Pressable>
                {/if}
              </Pressable>
            </ContextMenu>
          {/each}
        </ListGroup>
      {/each}
      </div>
    {:else}
      <!-- day grid -->
      <p class="day-title">{dayTitle(sel, now)}</p>
      {#if allDay.length}
        <div class="ad">
          {#each allDay as e (e.id)}
            <Pressable class="adc" feedback="scale" onclick={() => openEvent(e)} label="{e.title}, all day">
              <span class="adc-in" style="--ev:{e.color ?? 'var(--accent)'}">{e.title}</span>
            </Pressable>
          {/each}
        </div>
      {/if}
      <section class="grid surface" style="height:{(h1 - h0) * HOUR + 20}px" aria-label="Day timeline">
        {#each Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i) as h (h)}
          <div class="hl" style="top:{(h - h0) * HOUR + 10}px"><span class="num">{h === 24 ? '' : hourText(h)}</span></div>
        {/each}
        <div class="lane">
          {#each laid as { e, col, cols } (e.id)}
            {@const top = Math.max(0, yOf(e.start_ms))}
            {@const h = Math.max(24, yOf(Math.min(e.end_ms, addDays(sel, 1))) - top - 2)}
            <Pressable
              class="blk {e.end_ms <= now ? 'done' : ''}"
              feedback="scale"
              onclick={() => openEvent(e)}
              label="{e.title}, {range(e)}"
              style="top:{top + 10}px;height:{h}px;left:calc({col} / {cols} * 100%);width:calc(100% / {cols} - 3px)"
            >
              <span class="blk-in" style="--ev:{e.color ?? 'var(--accent)'}">
                <b>{e.title}</b>
                {#if h > 34}<small class="num">{range(e)}{placeOf(e) ? ` · ${placeOf(e)}` : ''}</small>{/if}
              </span>
            </Pressable>
          {/each}
          {#if sel === today && now >= sel + h0 * 3600e3 && now <= sel + h1 * 3600e3}
            <div class="nowline" style="top:{yOf(now) + 10}px" aria-hidden="true"></div>
          {/if}
        </div>
        {#if !timed.length}
          <p class="grid-empty">{allDay.length ? 'No timed events' : 'Nothing scheduled'}</p>
        {/if}
      </section>
    {/if}

    <!-- sources -->
    <ListGroup header="Calendars" footer="Synced from your PC · updated {ago(d.updated_ms, now)}">
      {#each d.sources as s (s.name)}
        <ListRow
          title={s.name}
          subtitle={s.ok ? `${s.count} event${s.count === 1 ? '' : 's'} · ${s.kind === 'ics' ? 'iCal link' : 'Zebar'}` : (s.error ?? 'Couldn’t sync')}
          icon={s.ok ? 'calendar' : 'warning'}
          iconTint={s.ok ? 'bad' : 'warn'}
        />
      {/each}
    </ListGroup>
  {/if}
</Page>

<Sheet bind:open={sheetOpen} title={ev?.title ?? ''} subtitle={ev?.calendar}>
  {#if ev}
    {@const e = ev}
    <div class="sh" style="--ev:{e.color ?? 'var(--accent)'}">
      <p class="sh-d">{dateLine(e)}</p>
      <p class="sh-t num">{range(e)}<span class="sep">·</span>{length(e)}</p>
      {#if e.end_ms > now}
        <p class="sh-c">{e.start_ms <= now ? `Happening now · ends ${until(e.end_ms, now).replace(/^in /, 'in ')}` : e.all_day ? `Starts ${dayStart(e.start_ms) === addDays(dayStart(now), 1) ? 'tomorrow' : new Date(e.start_ms).toLocaleDateString([], { weekday: 'long' })}` : `Starts ${until(e.start_ms, now)}`}</p>
      {:else}
        <p class="sh-c past">Ended</p>
      {/if}
    </div>
    <ListGroup>
      <ListRow title="Calendar" value={e.calendar}>
        {#snippet leading()}<span class="cdot" style="background:{e.color ?? 'var(--accent)'}"></span>{/snippet}
      </ListRow>
      {#if evPlace}
        <ListRow title={evPlace} subtitle="Tap to copy" onclick={() => copy(evPlace!, 'Address')}>
          {#snippet leading()}<span class="lg"><Glyph name="location" size={18} stroke={1.9} /></span>{/snippet}
          {#snippet accessory()}<Button variant="tinted" size="sm" icon="external" onclick={(x) => (x.stopPropagation(), directions(evPlace!))}>Maps</Button>{/snippet}
        </ListRow>
      {/if}
      {#if evMeet}
        <ListRow title={evMeet.call ? 'Phone call' : evMeet.provider} subtitle={evMeet.url.replace(/^(https?:\/\/|tel:)/, '')} onclick={() => copy(evMeet!.url, 'Link')}>
          {#snippet leading()}<span class="lg"><Glyph name={evMeet!.call ? 'bell-ring' : 'video'} size={18} stroke={1.9} /></span>{/snippet}
          {#snippet accessory()}<span class="cp"><Icon name="copy" size={16} stroke={2} /></span>{/snippet}
        </ListRow>
      {/if}
    </ListGroup>
    <div class="sh-btns">
      {#if evMeet && e.end_ms > now}
        <Button full size="lg" icon={evMeet.call ? 'phone' : undefined} onclick={() => joinOnPhone(evMeet!)}>{#if evMeet.call}Call{:else}<span class="bi"><Glyph name="video" size={22} />Join {evMeet.provider}</span>{/if}</Button>
        {#if !evMeet.call}
          <Button full variant="gray" icon="screen" loading={opening === evMeet.url} onclick={() => openOnPc(evMeet!.url)}>Join on PC</Button>
        {/if}
      {/if}
      {#if !caps.known || caps.has('ai')}
        <Button full variant="tinted" icon="sparkle" onclick={() => prep(e)}>Prep with AI</Button>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .sk-row {
    display: flex;
    gap: 8px;
    margin: var(--sp-4) 0;
  }

  /* ------------------------------------------------ up next */
  .next {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    background: color-mix(in srgb, var(--ev) 9%, var(--surface));
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .next:has(> :global(.next-hit[data-pressed])) {
    transform: scale(var(--press-scale));
    transition: transform var(--dur-press) var(--ease-out);
  }
  .next.stale .nx {
    opacity: 0.6;
  }
  .next :global(.next-hit) {
    position: absolute !important;
    inset: 0;
    z-index: 0;
  }
  .bar {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 5px;
    background: var(--ev);
  }
  .nx {
    position: relative;
    z-index: 1;
    padding: var(--card-pad) var(--card-pad) var(--card-pad) calc(var(--card-pad) + 5px);
    pointer-events: none;
  }
  .nx :global(button) {
    pointer-events: auto;
  }
  .eyebrow {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: color-mix(in srgb, var(--ev) 75%, var(--label));
  }
  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
    animation: pulse 1.6s var(--ease-out) infinite;
  }
  :global([data-motion='reduce']) .live-dot {
    animation: none;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  .nt {
    margin-top: 4px;
    font-size: var(--fs-title2);
    line-height: 1.2;
    font-weight: var(--w-bold);
    letter-spacing: -0.015em;
    text-wrap: balance;
  }
  .nm {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .sep {
    margin: 0 6px;
    color: var(--label-3);
  }
  .np {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 3px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .np span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .prog {
    display: block;
    height: 4px;
    margin-top: 12px;
    border-radius: 2px;
    background: color-mix(in oklch, var(--ev) 20%, transparent);
    overflow: hidden;
  }
  .prog span {
    display: block;
    height: 100%;
    background: var(--ev);
    transform-origin: left;
    transition: transform 1s var(--ease-out);
  }
  .nb {
    display: flex;
    gap: 10px;
    margin-top: 14px;
  }
  .later {
    margin: 8px 4px 0;
    color: var(--label-3);
    text-align: center;
  }
  .clear {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .clear-ic {
    color: var(--good);
    display: grid;
  }
  .clear-t {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .clear-s {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .chips {
    margin-top: var(--sp-5);
  }
  .ai {
    margin-bottom: var(--sp-5);
  }

  /* ------------------------------------------------ week strip */
  .wk {
    border-radius: var(--r-card);
    padding: 12px 0 8px;
    margin-bottom: var(--sp-6);
  }
  .wk-h {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 var(--card-pad) 8px;
  }
  .month {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .seg {
    width: 132px;
  }
  .dow,
  .pg {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    padding: 0 8px;
  }
  .dow span {
    text-align: center;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
  }
  .pages {
    display: flex;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
  }
  .pages::-webkit-scrollbar {
    display: none;
  }
  .pg {
    flex: 0 0 100%;
    scroll-snap-align: start;
  }
  .pg :global(.dc) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 4px 0 2px;
    min-height: 52px;
  }
  .dn {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    font-size: var(--fs-body);
    font-weight: var(--w-medium);
    color: var(--label);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .pg :global(.dc.past .dn) {
    color: var(--label-3);
  }
  .pg :global(.dc.today .dn) {
    color: var(--bad);
    font-weight: var(--w-bold);
  }
  .pg :global(.dc.sel .dn) {
    background: var(--label);
    color: var(--bg);
    font-weight: var(--w-bold);
  }
  .pg :global(.dc.sel.today .dn) {
    background: var(--bad);
    color: #fff;
  }
  .dd {
    display: flex;
    gap: 3px;
    height: 5px;
  }
  .dd i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
  }

  /* ------------------------------------------------ agenda */
  .none {
    padding: 14px var(--card-pad);
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .agenda :global(.ev) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 9px var(--card-pad) !important;
    position: relative;
    width: 100%;
    text-align: left;
  }
  .agenda :global(.ev)::after {
    content: '';
    position: absolute;
    left: calc(var(--card-pad) + 84px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
  }
  .agenda :global(.rows > :last-child .ev)::after,
  .agenda :global(.rows > :last-child.ev)::after {
    display: none;
  }
  .agenda :global(.ev.done .em),
  .agenda :global(.ev.done .et) {
    opacity: 0.45;
  }
  .et {
    flex: 0 0 66px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    line-height: 1.25;
  }
  .et b {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .et small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
  }
  .bi {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .agenda :global(.jn) {
    flex: 0 0 auto;
    width: 36px;
    height: 36px;
    margin: -4px -4px -4px 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    position: relative;
  }
  .agenda :global(.jn)::before {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .eb {
    flex: 0 0 4px;
    align-self: stretch;
    border-radius: 2px;
  }
  .em {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .etl {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .es {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .nowtag {
    flex: none;
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--bad);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
  }

  /* ------------------------------------------------ day grid */
  .day-title {
    margin: 0 4px 10px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .ad {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  .adc-in,
  .blk-in {
    display: block;
    background: color-mix(in srgb, var(--ev) 22%, var(--surface));
    color: color-mix(in srgb, var(--ev) 60%, var(--label));
    border-radius: 8px;
  }
  .adc-in {
    padding: 7px 12px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .grid {
    position: relative;
    border-radius: var(--r-card);
    margin-bottom: var(--sp-6);
    overflow: hidden;
  }
  .hl {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
    border-top: 0.5px solid var(--separator);
    margin-left: 58px;
  }
  .hl span {
    position: absolute;
    right: calc(100% + 8px);
    top: -8px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    white-space: nowrap;
  }
  .lane {
    position: absolute;
    inset: 0 8px 0 62px;
  }
  .lane :global(.blk) {
    position: absolute !important;
    display: block !important;
  }
  .lane :global(.blk.done .blk-in) {
    opacity: 0.55;
  }
  .blk-in {
    height: 100%;
    overflow: hidden;
    padding: 4px 8px;
    border-left: 3px solid var(--ev);
    border-radius: 6px;
    text-align: left;
  }
  .blk-in b {
    display: block;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .blk-in small {
    display: block;
    font-size: var(--fs-caption2);
    opacity: 0.85;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nowline {
    position: absolute;
    left: -6px;
    right: -8px;
    height: 2px;
    margin-top: -1px;
    background: var(--bad);
    pointer-events: none;
  }
  .nowline::before {
    content: '';
    position: absolute;
    left: -4px;
    top: -4px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--bad);
  }
  .grid-empty {
    position: absolute;
    inset: 0 0 0 58px;
    display: grid;
    place-items: center;
    color: var(--label-3);
    font-size: var(--fs-subhead);
    pointer-events: none;
  }

  /* ------------------------------------------------ sheet */
  .sh {
    padding: 2px 4px 18px;
    border-left: 4px solid var(--ev);
    padding-left: 14px;
    margin: 0 0 18px;
  }
  .sh-d {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .sh-t {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    margin-top: 2px;
  }
  .sh-c {
    margin-top: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: color-mix(in srgb, var(--ev) 75%, var(--label));
  }
  .sh-c.past {
    color: var(--label-3);
  }
  .cdot {
    display: block;
    width: 12px;
    height: 12px;
    margin: 0 9px;
    border-radius: 50%;
  }
  .lg {
    display: grid;
    place-items: center;
    width: 30px;
    color: var(--accent);
  }
  .cp {
    color: var(--label-3);
    display: grid;
  }
  .sh-btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
</style>
