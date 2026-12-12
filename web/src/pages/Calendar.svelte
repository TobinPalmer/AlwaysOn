<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { AutomationsTopic, CalendarEvent, CalendarTopic } from '$lib/types/extras';
  import type { FileEntry } from '$lib/types/system';
  import { topic } from '$lib/core/live.svelte.js';
  import { api, ApiError } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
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
  import Switch from '$lib/ui/Switch.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import { addDays, columns, dayStart, dayTitle, length, meetingOf, onDay, placeOf, range, t12, until, type Meeting } from './everyday/cal';
  import NewEventSheet from './everyday/calendar/NewEventSheet.svelte';
  import JoinSheet from './everyday/calendar/JoinSheet.svelte';
  import MonthGrid from './everyday/calendar/MonthGrid.svelte';
  import PrepDocs from './everyday/calendar/PrepDocs.svelte';
  import SwipeRow from './everyday/calendar/SwipeRow.svelte';
  import { pager, slideIn } from './everyday/calendar/pager';
  import SourceSheet from './everyday/calendar/SourceSheet.svelte';
  import AddCalendarSheet from './everyday/calendar/AddCalendarSheet.svelte';
  import { calPrefs, setColor } from './everyday/calendar/prefs.svelte.js';
  import { calsOf, colorOf, keyOf, providerOf, type CalSource } from './everyday/calendar/sources';
  import { settings } from '$lib/core/settings.svelte.js';
  import {
    alertLabel,
    ext,
    invited,
    myResponse,
    notesOf,
    repeatLabel,
    rsvp,
    type Attendee,
    type Rsvp,
    deleteEvent,
    openFileOnPc,
    dur,
    editable,
    freeSlots,
    recurring,
    isVideo,
    anyStep,
    can,
    CAP,
    skipsOf,
    stepsOf,
    writeMeetingMode,
    MEETING_END,
    MEETING_OFF,
    MEETING_START,
    type MeetingSteps,
    type Seed,
    type Slot,
  } from './everyday/calendar/model';

  let { params }: PageProps = $props();

  const cal = topic<CalendarTopic>('calendar');
  const d = $derived(cal.value);
  const enabled = $derived(!caps.known || caps.has('calendar'));
  const hasAi = $derived(!caps.known || caps.has('ai'));

  // ticking clock for countdowns / now line
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });
  const today = $derived(dayStart(now));

  // ---------------------------------------------------------------- selection
  const initial = untrack(() => {
    const p = params?.date;
    if (p && /^\d{4}-\d{2}-\d{2}$/.test(p)) {
      const [y, m, dd] = p.split('-').map(Number);
      return new Date(y, m - 1, dd).getTime();
    }
    return dayStart(Date.now());
  });
  let sel = $state(initial);
  let view = $state<'list' | 'day'>(untrack(() => (params?.view === 'day' ? 'day' : 'list')));
  /** the strip above the agenda: one week (swipe ±1 week) or the whole month (pinch out / tap the month) */
  let strip = $state<'week' | 'month'>(untrack(() => (params?.view === 'month' ? 'month' : 'week')));

  const monthOf = (ms: number) => {
    const x = new Date(ms);
    return new Date(x.getFullYear(), x.getMonth(), 1).getTime();
  };
  const shiftMonth = (ms: number, n: number) => {
    const x = new Date(ms);
    return new Date(x.getFullYear(), x.getMonth() + n, 1).getTime();
  };
  const weekStart = (ms: number) => addDays(dayStart(ms), -new Date(ms).getDay());

  // ---------------------------------------------------------------- events (live topic + fetched months around the selection)
  let cache = $state<Record<number, CalendarEvent[]>>({});
  let gone = $state<string[]>([]); // soft deletes: hidden now, DELETE sent when the undo toast goes away
  let gen = 0;
  const pending = new Set<number>();
  function load(m: number) {
    if (pending.has(m) || cache[m]) return;
    pending.add(m);
    const my = gen;
    api
      .get<{ events: CalendarEvent[] }>('/calendar', { query: { from: addDays(m, -7), to: addDays(shiftMonth(m, 1), 7) } })
      .then((r) => {
        if (my === gen) cache[m] = r.events ?? [];
      })
      .catch(() => {})
      .finally(() => pending.delete(m));
  }
  $effect(() => {
    if (!d) return;
    const m = monthOf(sel);
    for (const n of [-1, 0, 1]) load(shiftMonth(m, n));
  });
  function reloadWindow() {
    gen++;
    pending.clear();
    cache = {};
  }
  // ---------------------------------------------------------------- calendar sources (hide / colour on this phone)
  const sources = $derived((d?.sources ?? []) as CalSource[]);
  /** event calendar names whose source is hidden on this phone */
  const hiddenCals = $derived(new Set(sources.filter((s) => calPrefs.hidden.includes(keyOf(s))).flatMap(calsOf)));
  /** event calendar name → colour picked on this phone (until the agent reports it) */
  const recolor = $derived.by(() => {
    const m = new Map<string, string>();
    for (const s of sources) {
      const c = calPrefs.colors[keyOf(s)];
      if (c) for (const n of calsOf(s)) m.set(n, c);
    }
    return m;
  });
  // the agent caught up with a colour picked here: drop the local copy
  $effect(() => {
    for (const s of sources) {
      const k = keyOf(s);
      const c = calPrefs.colors[k];
      if (c && s.color?.toLowerCase() === c.toLowerCase()) untrack(() => setColor(k, null));
    }
  });

  /** every known event (incl. hidden calendars), recoloured; soft-deleted ones dropped */
  const allEvents = $derived.by(() => {
    const live = d?.events ?? [];
    const lo = d?.range.from_ms ?? Infinity;
    const hi = d?.range.to_ms ?? -Infinity;
    const out = new Map<string, CalendarEvent>();
    for (const e of live) out.set(e.id, e);
    // the live topic wins inside its range; fetched months fill the rest
    for (const list of Object.values(cache)) for (const e of list) if (!out.has(e.id) && (e.end_ms <= lo || e.start_ms >= hi)) out.set(e.id, e);
    for (const id of gone) out.delete(id);
    const list = [...out.values()];
    return (recolor.size ? list.map((e) => (recolor.has(e.calendar) ? { ...e, color: recolor.get(e.calendar) } : e)) : list).sort(
      (a, b) => Number(b.all_day) - Number(a.all_day) || a.start_ms - b.start_ms,
    );
  });
  /** what the page shows: hidden calendars filtered out */
  const events = $derived(hiddenCals.size ? allEvents.filter((e) => !hiddenCals.has(e.calendar)) : allEvents);
  const forDay = (day: number) => events.filter((e) => onDay(e, day));
  /** writable calendars (read-only subscriptions such as holidays excluded) for the new-event sheet */
  const calendars = $derived.by(() => {
    const seen = new Map<string, { name: string; color: string; n: number }>();
    for (const e of allEvents) {
      if (!editable(e)) continue;
      const c = seen.get(e.calendar) ?? { name: e.calendar, color: e.color ?? 'var(--accent)', n: 0 };
      c.n++;
      seen.set(e.calendar, c);
    }
    return [...seen.values()].sort((a, b) => b.n - a.n).map(({ name, color }) => ({ name, color }));
  });

  // ---------------------------------------------------------------- up next
  const nextEv = $derived(events.filter((e) => !e.all_day && e.end_ms > now && e.start_ms < addDays(today, 8)).sort((a, b) => a.start_ms - b.start_ms)[0] ?? null);
  const live = $derived(!!nextEv && nextEv.start_ms <= now);
  const nextMeet = $derived(nextEv ? meetingOf(nextEv) : null);
  const nextPlace = $derived(nextEv ? placeOf(nextEv) : null);
  const progress = $derived(nextEv && live ? (now - nextEv.start_ms) / (nextEv.end_ms - nextEv.start_ms) : 0);
  const laterToday = $derived(events.filter((e) => !e.all_day && onDay(e, today) && e.start_ms > now && e !== nextEv).length);

  // ---------------------------------------------------------------- week strip / month grid
  const wk0 = $derived(weekStart(sel));
  const weeks = $derived([-1, 0, 1].map((n) => Array.from({ length: 7 }, (_, i) => addDays(wk0, n * 7 + i))));
  const dowLetters = $derived(weeks[1].map((ms) => new Date(ms).toLocaleDateString([], { weekday: 'narrow' })));
  const dots = (day: number) => [...new Set(forDay(day).map((e) => e.color ?? 'var(--accent)'))].slice(0, 3);
  const monthLabel = $derived(new Date(sel).toLocaleDateString([], { month: 'long', year: 'numeric' }));
  let weekVp = $state<HTMLDivElement>();
  let monthVp = $state<HTMLDivElement>();

  function choose(day: number) {
    if (day === sel) return;
    haptic('select');
    sel = day;
  }
  /** programmatic jump (Today, month taps): spring the strip in from the side when its page changes */
  async function jump(day: number) {
    if (day === sel) return;
    const dir = day > sel ? 1 : -1;
    const moved = strip === 'week' ? weekStart(day) !== wk0 : monthOf(day) !== monthOf(sel);
    choose(day);
    if (!moved) return;
    await tick();
    slideIn(strip === 'week' ? weekVp : monthVp, dir);
  }
  function pageWeek(delta: -1 | 1) {
    sel = addDays(sel, delta * 7);
  }
  function pageMonth(delta: -1 | 1) {
    const m = shiftMonth(monthOf(sel), delta);
    sel = m === monthOf(today) ? today : m;
  }
  function setStrip(s: 'week' | 'month') {
    if (s === strip) return;
    haptic('select');
    strip = s;
  }
  function pinch(dir: 'out' | 'in') {
    setStrip(dir === 'out' ? 'month' : 'week');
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

  // ---------------------------------------------------------------- day grid (whole day in its own scroller, iOS-style)
  const HOUR = 52;
  const h0 = 0;
  const h1 = 24;
  const dayEvs = $derived(forDay(sel));
  const allDay = $derived(dayEvs.filter((e) => e.all_day));
  const timed = $derived(dayEvs.filter((e) => !e.all_day));
  const laid = $derived(columns(timed));
  const yOf = (ms: number) => ((ms - sel) / 3600e3 - h0) * HOUR;
  /** the red now-line is on screen (today, inside the hours shown); hour labels within 12px of it hide */
  const showNow = $derived(sel === today && now >= sel + h0 * 3600e3 && now <= sel + h1 * 3600e3);
  const hourText = (h: number) => (h === 12 ? 'Noon' : new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }));
  let tl = $state<HTMLDivElement>();
  /** which day the timeline was last scrolled for, and whether that day had events by then */
  let scrolled: { day: number; had: boolean } | null = null;
  // on open / day change: today → an hour before now; other days → just before the first event (else 8 AM)
  $effect(() => {
    if (view !== 'day' || !tl) return;
    const day = sel;
    const first = timed[0]?.start_ms;
    untrack(() => {
      if (scrolled?.day === day && (scrolled.had || first === undefined)) return;
      const at = day === today ? now - 3600e3 : first !== undefined ? first - 20 * 60e3 : day + 8 * 3600e3;
      const smooth = !!scrolled && scrolled.day !== day && !settings.reducedMotion;
      tl!.scrollTo({ top: Math.max(0, yOf(at)), behavior: smooth ? 'smooth' : 'instant' });
      scrolled = { day, had: first !== undefined || day === today };
    });
  });
  $effect(() => {
    if (view !== 'day') scrolled = null;
  });

  // ---------------------------------------------------------------- agenda: today's finished events fold away
  let earlierOpen = $state(false);
  /** today's group split: all-day first, finished timed events folded, then what's still ahead */
  const split = (g: { day: number; evs: CalendarEvent[] }) => {
    if (g.day !== today) return { head: g.evs, past: [] as CalendarEvent[], rest: [] as CalendarEvent[] };
    const head = g.evs.filter((e) => e.all_day);
    const past = g.evs.filter((e) => !e.all_day && e.end_ms <= now);
    const rest = g.evs.filter((e) => !e.all_day && e.end_ms > now);
    return past.length ? { head, past, rest } : { head: g.evs, past, rest: [] as CalendarEvent[] };
  };
  // a new day starts folded again
  $effect(() => {
    void today;
    untrack(() => (earlierOpen = false));
  });
  function toggleEarlier() {
    haptic('select');
    earlierOpen = !earlierOpen;
  }

  // ---------------------------------------------------------------- calendar sources: tap → sheet, add
  let srcOpen = $state(false);
  let srcKey = $state<string | null>(null);
  const srcObj = $derived(sources.find((s) => keyOf(s) === srcKey) ?? null);
  const srcColor = (s: CalSource) => colorOf(s, allEvents, calPrefs.colors[keyOf(s)]);
  const hiddenCount = $derived(sources.filter((s) => calPrefs.hidden.includes(keyOf(s))).length);
  function openSource(s: CalSource) {
    srcKey = keyOf(s);
    srcOpen = true;
  }
  let addOpen = $state(false);
  let addStart = $state<'ics' | 'google' | 'outlook' | null>(null);
  function openAdd(start: typeof addStart = null) {
    srcOpen = false;
    addStart = start;
    addOpen = true;
  }
  function added() {
    reloadWindow();
  }

  // ---------------------------------------------------------------- actions
  function joinOnPhone(m: Meeting) {
    haptic('medium');
    if (m.call) location.href = m.url;
    else window.open(m.url, '_blank', 'noopener');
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
      reloadWindow();
      haptic('success');
    } catch (e) {
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- join on PC (camera / mic check → wake → open)
  let joinOpen = $state(false);
  let joinEv = $state<CalendarEvent | null>(null);
  function openJoin(e: CalendarEvent) {
    sheetOpen = false;
    joinEv = e;
    joinOpen = true;
  }

  // ---------------------------------------------------------------- new / edit event
  let newOpen = $state(false);
  let seed = $state<Seed | null>(null);
  function openNew(s: Seed = { kind: 'nl' }) {
    sheetOpen = false;
    seed = s;
    newOpen = true;
  }
  function saved(e: CalendarEvent) {
    reloadWindow();
    if (!e.all_day && dayStart(e.start_ms) !== sel && !onDay(e, sel)) jump(dayStart(e.start_ms));
  }
  // Soft delete: the event disappears at once, but the DELETE is only sent once the undo toast has gone
  // (timed out, swiped away, replaced) or the page is left. Undo just un-hides it, so the event keeps
  // its id, recurrence, attendees and conferencing; nothing is recreated.
  type PendingDelete = { e: CalendarEvent; toast: number };
  const pendingDeletes = new Map<string, PendingDelete>();
  const unhide = (id: string) => (gone = gone.filter((x) => x !== id));
  function remove(e: CalendarEvent) {
    if (pendingDeletes.has(e.id)) return;
    if (ev?.id === e.id) sheetOpen = false;
    gone = [...gone, e.id];
    haptic('success');
    const p: PendingDelete = { e, toast: 0 };
    pendingDeletes.set(e.id, p);
    p.toast = toast.undo(
      `Deleted “${e.title}”`,
      () => {
        pendingDeletes.delete(e.id);
        unhide(e.id);
        haptic('select');
      },
      { icon: 'trash' },
    );
  }
  async function commitDelete(p: PendingDelete) {
    if (pendingDeletes.get(p.e.id) !== p) return;
    pendingDeletes.delete(p.e.id);
    try {
      await deleteEvent(p.e.id);
      reloadWindow();
    } catch (err) {
      unhide(p.e.id);
      haptic('error');
      toast.error(`Couldn’t delete “${p.e.title}”`, { detail: err instanceof Error ? err.message : undefined });
    }
  }
  /** send every pending delete now (page left / app backgrounded); their undo toasts go too */
  function flushDeletes() {
    for (const p of [...pendingDeletes.values()]) {
      void commitDelete(p);
      toast.dismiss(p.toast);
    }
  }
  // the undo toast went away without Undo (timeout, dismissed, replaced) → commit that delete
  $effect(() => {
    const showing = new Set(toast.items.map((t) => t.id));
    untrack(() => {
      for (const p of [...pendingDeletes.values()]) if (!showing.has(p.toast)) void commitDelete(p);
    });
  });
  $effect(() => {
    const hide = () => document.visibilityState === 'hidden' && flushDeletes();
    document.addEventListener('visibilitychange', hide);
    addEventListener('pagehide', flushDeletes);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      removeEventListener('pagehide', flushDeletes);
      flushDeletes();
    };
  });

  // ---------------------------------------------------------------- AI
  type PromptId = 'prep' | 'free' | 'tomorrow' | 'event';
  type Prompt = { id: PromptId; label: string; question: string; event?: CalendarEvent };
  const PROMPTS: Prompt[] = [
    { id: 'prep', label: 'Prep my day', question: 'Help me prepare for today: what’s coming up, what should I get ready for each meeting, and when do I have time to focus?' },
    { id: 'free', label: 'When am I free?', question: 'When do I have free blocks of an hour or more this week (9 AM–6 PM)? Point out the best one for deep work.' },
    { id: 'tomorrow', label: 'Summarize tomorrow', question: 'Summarize my day tomorrow in a few bullets, including when I need to leave for anything in person.' },
  ];
  let aiQ = $state<Prompt | null>(null);
  let aiNonce = $state(0);
  const brief = (e: CalendarEvent) => ({
    title: e.title,
    when: e.all_day ? `${new Date(e.start_ms).toDateString()} (all day)` : `${new Date(e.start_ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}–${t12(e.end_ms)}`,
    calendar: e.calendar,
    place: placeOf(e) ?? undefined,
    meeting: meetingOf(e)?.provider,
  });
  const slots = $derived(freeSlots(events, now));
  /** meetings still ahead today, for the linked docs under "Prep my day" */
  // calls still ahead today — or, once the day's calls are over, tomorrow's (an evening "prep my day")
  const callsOn = (day: number) => events.filter((e) => !e.all_day && onDay(e, day) && e.end_ms > now && !!meetingOf(e));
  const prepMeetings = $derived((callsOn(today).length ? callsOn(today) : callsOn(addDays(today, 1))).slice(0, 3));
  /** files PrepDocs found for those meetings, and what the AI answer said — the answer cites files as chips */
  let prepFiles = $state<Record<string, FileEntry[]>>({});
  let aiText = $state('');
  const stem = (n: string) => n.replace(/\.[a-z0-9]{1,5}$/i, '').toLowerCase();
  const cited = $derived.by(() => {
    if (aiQ?.id !== 'prep' || !aiText) return [];
    const t = aiText.toLowerCase();
    return Object.values(prepFiles)
      .flat()
      .filter((f, i, all) => all.findIndex((x) => x.path === f.path) === i && stem(f.name).length >= 4 && t.includes(stem(f.name)));
  });
  let citing = $state<string | null>(null);
  let prepWait = $state(false);
  let prepTimer: ReturnType<typeof setTimeout> | undefined;
  function gotDocs(d: Record<string, FileEntry[]>) {
    prepFiles = d;
    if (prepMeetings.every((e) => e.id in d)) prepWait = false;
  }
  async function openCited(f: FileEntry) {
    citing = f.path;
    try {
      await openFileOnPc(f.path);
      haptic('success');
      toast.success(`Opened “${f.name}” on your PC`, { icon: 'screen' });
    } catch (e) {
      toast.error(e);
    } finally {
      citing = null;
    }
  }
  const aiContext = $derived({
    topic: `calendar.${aiQ?.id ?? 'day'}`,
    title: 'Calendar',
    data: {
      now: new Date(now).toString(),
      events: events.filter((e) => e.end_ms > today && e.start_ms < addDays(today, 7)).map(brief),
      ...(aiQ?.id === 'free' ? { slots: [...slots].sort((a, b) => b.end - b.start - (a.end - a.start)).map((s) => ({ label: s.label, minutes: Math.round((s.end - s.start) / 60e3) })) } : {}),
      ...(aiQ?.event ? { event: brief(aiQ.event) } : {}),
      ...(aiQ?.id === 'prep'
        ? {
            linked_files: prepMeetings.map((e) => ({ meeting: e.title, files: (prepFiles[e.id] ?? []).map((f) => f.name) })),
            note: 'The linked files are already listed above your answer. When you refer to one, use its exact file name without the extension, and never say they are “below”.',
          }
        : {}),
    },
  });
  function pick(p: { label: string; question: string }) {
    aiText = '';
    if (p.label === PROMPTS[0].label && prepMeetings.length && Object.keys(prepFiles).length < prepMeetings.length) {
      // let the linked files load first (they render above the answer) so the AI can cite them
      prepWait = true;
      clearTimeout(prepTimer);
      prepTimer = setTimeout(() => (prepWait = false), 2500);
    }
    aiQ = PROMPTS.find((x) => x.label === p.label) ?? (p as Prompt);
    aiNonce = Date.now();
  }
  function prep(e: CalendarEvent) {
    sheetOpen = false;
    aiQ = {
      id: 'event',
      event: e,
      label: `Prep: ${e.title}`,
      question: `Help me prepare for “${e.title}” (${range(e)}, ${dayTitle(dayStart(e.start_ms), now)}). What should I bring, review or decide beforehand, and when should I leave or join?`,
    };
    aiNonce = Date.now();
  }
  function hold(s: Slot) {
    openNew({ kind: 'hold', slot: s });
  }

  // ---------------------------------------------------------------- meeting mode (automations around video calls)
  const LEAD = 2;
  const autos = topic<AutomationsTopic>('automations');
  const hasAutos = $derived(!caps.known || caps.has('automations'));
  const hasMiner = $derived(!caps.known || caps.has('miner'));
  const mStart = $derived(autos.value?.automations.find((a) => a.template === MEETING_START));
  const mEnd = $derived(autos.value?.automations.find((a) => a.template === MEETING_END));
  let localSteps = $state<MeetingSteps | null>(null);
  const steps = $derived(localSteps ?? (mStart?.enabled ? (stepsOf(mStart, mEnd) ?? MEETING_OFF) : MEETING_OFF));
  let modeBusy = $state(false);
  type BoolStep = { [K in keyof MeetingSteps]: MeetingSteps[K] extends boolean ? K : never }[keyof MeetingSteps];
  async function setStep(k: BoolStep, on: boolean) {
    const was = anyStep(steps);
    const s: MeetingSteps = { ...steps, [k]: on };
    localSteps = s;
    modeBusy = true;
    try {
      // both automations change together; a failed second write rolls the first one back
      await writeMeetingMode(s, skipsOf(mStart), { start: mStart, end: mEnd }, LEAD);
      haptic('success');
      if (!was && anyStep(s)) toast.success('Your PC will get ready before video calls', { icon: 'automation' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      // the automations topic reflects the result; drop the optimistic copy once it has
      setTimeout(() => (localSteps = null), 600);
      modeBusy = false;
    }
  }

  // ---------------------------------------------------------------- event sheet
  let sheetOpen = $state(false);
  let ev = $state<CalendarEvent | null>(null);
  const evMeet = $derived(ev ? meetingOf(ev) : null);
  const evPlace = $derived(ev ? placeOf(ev) : null);
  function openEvent(e: CalendarEvent) {
    ev = e;
    guestsAll = false;
    sheetOpen = true;
  }

  // ---------------------------------------------------------------- invitees + RSVP (backend gap: POST /calendar/events/{id}/rsvp {response})
  /** optimistic replies, until the topic catches up */
  let replies = $state<Record<string, Rsvp>>({});
  let replying = $state<string | null>(null);
  let guestsAll = $state(false);
  const respOf = (e: CalendarEvent): Rsvp | null => replies[e.id] ?? myResponse(e);
  const RSVP_WORD: Record<Rsvp, string> = { accepted: 'Going', tentative: 'Maybe', declined: 'Declined', needs_action: 'Awaiting reply' };
  const RSVP_BTNS: { value: Rsvp; label: string; icon: 'check' | 'clock' | 'close' }[] = [
    { value: 'accepted', label: 'Accept', icon: 'check' },
    { value: 'tentative', label: 'Maybe', icon: 'clock' },
    { value: 'declined', label: 'Decline', icon: 'close' },
  ];
  /** organiser first, then you, then everyone else by reply */
  const guestsOf = (e: CalendarEvent): Attendee[] => {
    const order: Record<Rsvp, number> = { accepted: 0, tentative: 1, needs_action: 2, declined: 3 };
    return [...(ext(e).attendees ?? [])]
      .map((a) => (a.self && replies[e.id] ? { ...a, status: replies[e.id] } : a))
      .sort((a, b) => Number(!!b.organizer) - Number(!!a.organizer) || Number(!!b.self) - Number(!!a.self) || order[a.status ?? 'needs_action'] - order[b.status ?? 'needs_action']);
  };
  const guestSummary = (g: Attendee[]) => {
    const n = (s: Rsvp) => g.filter((a) => (a.status ?? 'needs_action') === s).length;
    return [n('accepted') && `${n('accepted')} going`, n('tentative') && `${n('tentative')} maybe`, n('declined') && `${n('declined')} declined`, n('needs_action') && `${n('needs_action')} awaiting`].filter(Boolean).join(' · ');
  };
  const initials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('');
  const AVATAR = ['#0a84ff', '#30d158', '#ff9f0a', '#ff375f', '#64d2ff', '#ac8e68', '#ff6482'];
  const avatarColor = (name: string) => AVATAR[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR.length];
  async function reply(e: CalendarEvent, r: Rsvp) {
    const was = respOf(e);
    if (was === r || replying) return;
    haptic('select');
    replies = { ...replies, [e.id]: r };
    replying = e.id;
    try {
      await rsvp(e.id, r);
      haptic('success');
      toast.success(r === 'accepted' ? `You’re going to “${e.title}”` : r === 'tentative' ? 'Replied maybe' : `Declined “${e.title}”`, { icon: 'calendar' });
      reloadWindow();
    } catch (err) {
      const { [e.id]: _, ...rest } = replies;
      replies = was && was !== myResponse(e) ? { ...rest, [e.id]: was } : rest;
      haptic('error');
      if (err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 501)) toast.warning('Your PC can’t send replies yet. Update AlwaysOn on the PC to RSVP from here.');
      else toast.error(err);
    } finally {
      replying = null;
    }
  }
  function menu(e: CalendarEvent) {
    const m = meetingOf(e);
    const p = placeOf(e);
    return [
      ...(m ? [{ label: m.call ? 'Call' : `Join ${m.provider}`, icon: m.call ? ('phone' as const) : ('video' as const), run: () => joinOnPhone(m) }] : []),
      ...(m && !m.call ? [{ label: 'Join on PC', icon: 'screen' as const, run: () => openJoin(e) }] : []),
      ...(m ? [{ label: 'Copy link', icon: 'link' as const, run: () => copy(m.url, 'Link') }] : []),
      ...(p ? [{ label: 'Directions', icon: 'external' as const, run: () => directions(p) }] : []),
      ...(hasAi ? [{ label: 'Prep with AI', icon: 'sparkle' as const, run: () => prep(e) }] : []),
      ...(editable(e) ? [{ label: 'Edit', icon: 'edit' as const, run: () => openNew({ kind: 'edit', event: e }) }] : []),
      ...(editable(e) ? [{ label: 'Delete', icon: 'trash' as const, destructive: true, run: () => remove(e) }] : []),
    ];
  }
  const dateLine = (e: CalendarEvent) => {
    const a = new Date(e.start_ms).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    if (!e.all_day || e.end_ms - e.start_ms <= 86_400_000) return a;
    return `${a} – ${new Date(e.end_ms - 1).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}`;
  };

  // ---------------------------------------------------------------- deep links: ?sheet=new[&q=…] | join | event, ?ai=prep|free|tomorrow, ?view=day|month
  let linked = false;
  $effect(() => {
    if (linked || !d) return;
    linked = true;
    untrack(() => {
      const s = params?.sheet;
      if (s === 'new') openNew({ kind: 'nl', text: params?.q });
      else if (s === 'join') {
        const e = events.find((x) => isVideo(x) && x.end_ms > now);
        if (e) openJoin(e);
      } else if (s === 'event') {
        const e = (params?.id && events.find((x) => x.id === params.id)) || nextEv;
        if (e) openEvent(e);
      } else if (s === 'edit') {
        const e = events.find((x) => editable(x) && !x.all_day && x.end_ms > now);
        if (e) openNew({ kind: 'edit', event: e });
      } else if (s === 'hold' && slots[0]) hold(slots[0]);
      else if (s === 'source') {
        const x = (params?.id && sources.find((y) => keyOf(y) === params.id)) || sources[0];
        if (x) openSource(x);
      } else if (s === 'add') {
        const k = params?.kind;
        openAdd(k === 'google' || k === 'outlook' || k === 'ics' ? k : null);
      }
      if (params?.earlier === '1') earlierOpen = true;
      const a = PROMPTS.find((p) => p.id === params?.ai);
      if (a) pick(a);
    });
  });
</script>

{#snippet navActions()}
  {#if d && sel !== today}
    <Button variant="plain" size="sm" onclick={() => jump(today)}>Today</Button>
  {/if}
  {#if d && calendars.length}
    <Button variant="plain" round icon="plus" label="New event" onclick={() => openNew()} />
  {/if}
{/snippet}

{#snippet dayCell(day: number, cls: string)}
  {@const ds = dots(day)}
  <Pressable
    class="dc {cls} {day === sel ? 'sel' : ''} {day === today ? 'today' : ''} {day < today ? 'past' : ''}"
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
{/snippet}
{#snippet evRow(e: CalendarEvent, day: number)}
  {@const m = meetingOf(e)}
  {@const p = placeOf(e)}
  {@const done = e.end_ms <= now}
  {@const isNow = !e.all_day && e.start_ms <= now && !done}
  <SwipeRow id="{e.id}:{day}" leading={m && !m.call && !done ? { label: 'Join on PC', icon: 'screen', tone: 'accent', run: () => openJoin(e) } : null} trailing={editable(e) ? [{ label: 'Delete', icon: 'trash', tone: 'bad', run: () => remove(e) }] : []}>
    <ContextMenu items={menu(e)} title={e.title}>
      <Pressable class="ev {done ? 'done' : ''} {respOf(e) === 'declined' ? 'declined' : ''}" feedback="highlight" onclick={() => openEvent(e)} label="{e.title}, {range(e)}{p ? `, ${p}` : ''}{respOf(e) === 'declined' ? ', declined' : ''}">
        <span class="et num">
          {#if e.all_day}
            <b>All day</b>
          {:else}
            <b>{t12(Math.max(e.start_ms, day))}</b><small>{t12(Math.min(e.end_ms, addDays(day, 1)))}</small>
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
          <Pressable class="jn" haptic="tick" label="{m.call ? 'Call' : 'Join'} {e.title}" onclick={(x) => (x.stopPropagation(), joinOnPhone(m))}>
            <Icon name={m.call ? 'phone' : 'video'} size={18} />
          </Pressable>
        {/if}
      </Pressable>
    </ContextMenu>
  </SwipeRow>
{/snippet}

<Page
  title="Calendar"
  subtitle={new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
  actions={navActions}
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
    <EmptyState
      icon="calendar"
      title="No Calendars Yet"
      body="Subscribe to Google, Outlook, iCloud or any iCal link right from here. Your PC keeps it in sync, so events, countdowns and meeting mode show up on this phone."
      action={{ label: 'Add Calendar…', icon: 'plus', onclick: () => openAdd() }}
    />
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
              <span class="cal-dot" aria-hidden="true"></span>Up next · {until(nextEv.start_ms, now)}
            {/if}
          </p>
          <h2 class="nt">{nextEv.title}</h2>
          <p class="nm num">
            {dayStart(nextEv.start_ms) === today ? range(nextEv) : `${new Date(nextEv.start_ms).toLocaleDateString([], { weekday: 'short' })} · ${range(nextEv)}`}
            <span class="sep" aria-hidden="true">·</span>{length(nextEv)}
          </p>
          {#if nextPlace || nextMeet}
            <p class="np">
              {#if nextPlace}<Icon name="location" size={13} stroke={2} /><span>{nextPlace}</span>
              {:else if nextMeet}<Icon name={nextMeet.call ? 'bell-ring' : 'video'} size={13} stroke={2} /><span>{nextMeet.call ? 'Phone call' : nextMeet.provider}</span>{/if}
            </p>
          {/if}
          {#if live}
            <span class="prog" aria-hidden="true"><span style="transform:scaleX({progress})"></span></span>
          {/if}
          {#if nextMeet || nextPlace}
            <div class="nb">
              {#if nextMeet}
                <Button icon={nextMeet.call ? 'phone' : 'video'} onclick={() => joinOnPhone(nextMeet!)}>{nextMeet.call ? 'Call' : 'Join'}</Button>
                {#if !nextMeet.call}
                  <Button variant="gray" icon="screen" onclick={() => openJoin(nextEv!)}>Join on PC</Button>
                {/if}
              {:else if nextPlace}
                <Button variant="gray" icon="external" onclick={() => directions(nextPlace!)}>Directions</Button>
              {/if}
            </div>
          {/if}
        </div>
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
      <div class="ai">
        {#if aiQ.id === 'prep'}
          <!-- the docs come first: the answer refers to them, so they must already be on screen -->
          <div class="docs first"><PrepDocs meetings={prepMeetings} ondocs={gotDocs} /></div>
        {/if}
        {#if !(aiQ.id === 'prep' && prepWait)}
        <AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} ontext={(t) => (aiText = t)}>
          {#snippet footer()}
            {#if aiQ?.id === 'prep' && cited.length}
              <p class="cite-h">Mentioned in this answer</p>
              <div class="cites">
                {#each cited as f (f.path)}
                  <Pressable class="cite" feedback="scale" haptic="light" disabled={citing === f.path} onclick={() => openCited(f)} label="Open {f.name} on your PC">
                    <Icon name="file" size={14} stroke={2.1} /><span>{f.name}</span><Icon name="screen" size={13} stroke={2.1} />
                  </Pressable>
                {/each}
              </div>
            {/if}
            {#if aiQ?.id === 'free'}
              <div class="slots">
                {#each slots.slice(0, 5) as s (s.start)}
                  <div class="slot">
                    <span class="slot-t num">{s.label}</span>
                    <span class="slot-d num">{dur(s.end - s.start)}</span>
                    <Button size="sm" variant="tinted" icon="plus" onclick={() => hold(s)}>Hold</Button>
                  </div>
                {:else}
                  <p class="slot-none">No free hour in your working hours this week.</p>
                {/each}
              </div>
            {/if}
          {/snippet}
        </AiAnswer>
        {/if}
      </div>
    {/if}

    <!-- week strip / month grid -->
    <section class="wk surface" aria-label="Choose a day">
      <div class="wk-h">
        <Pressable class="month" haptic={false} onclick={() => setStrip(strip === 'week' ? 'month' : 'week')} label="{monthLabel}, {strip === 'week' ? 'show month' : 'show week'}">
          <span>{monthLabel}</span>
          <span class="chev" class:open={strip === 'month'}><Icon name="chevron-down" size={15} stroke={2.4} /></span>
        </Pressable>
        <div class="seg"><Segmented size="sm" bind:value={view} label="View" options={[{ value: 'list', label: 'List' }, { value: 'day', label: 'Day' }]} /></div>
      </div>
      <div class="dow" aria-hidden="true">{#each dowLetters as l, i (i)}<span>{l}</span>{/each}</div>
      {#if strip === 'week'}
        <div class="vp" bind:this={weekVp} use:pager={{ onpage: pageWeek, onpinch: pinch }}>
          <div class="track">
            {#each weeks as wk, w (wk[0])}
              <div class="pg" role="group" aria-label="Week of {new Date(wk[0]).toLocaleDateString([], { month: 'long', day: 'numeric' })}" aria-hidden={w !== 1} inert={w !== 1}>
                {#each wk as day (day)}{@render dayCell(day, '')}{/each}
              </div>
            {/each}
          </div>
        </div>
      {:else}
        <MonthGrid month={monthOf(sel)} {sel} {today} {forDay} onpick={choose} onpage={pageMonth} onpinch={pinch} bind:viewport={monthVp} />
      {/if}
    </section>

    {#if view === 'list'}
      <!-- agenda -->
      <div class="agenda">
        {#each agenda as g (g.day)}
          <ListGroup header={dayTitle(g.day, now)}>
            {#if !g.evs.length}
              <div class="none">
                <span>No events</span>
                {#if calendars.length && g.day >= today}
                  <Button variant="plain" size="sm" icon="plus" onclick={() => openNew()}>Add</Button>
                {/if}
              </div>
            {/if}
            {@const parts = split(g)}
            {#each parts.head as e (e.id)}{@render evRow(e, g.day)}{/each}
            {#if parts.past.length}
              <div class="earlier" class:open={earlierOpen}>
                <button type="button" class="disc" aria-expanded={earlierOpen} aria-controls="cal-earlier" onclick={toggleEarlier}>
                  <span class="et disc-ic" aria-hidden="true"><Icon name="history" size={17} stroke={2} /></span>
                  <span class="eb disc-eb" aria-hidden="true">
                    {#each parts.past.slice(0, 3) as e (e.id)}<i style="background:{e.color ?? 'var(--accent)'}"></i>{/each}
                  </span>
                  <span class="em">
                    <span class="disc-t">{parts.past.length} earlier event{parts.past.length === 1 ? '' : 's'}</span>
                    <span class="es disc-s">{earlierOpen ? 'Tap to hide' : parts.past.map((e) => e.title).join(', ')}</span>
                  </span>
                  <span class="disc-chev" aria-hidden="true"><Icon name="chevron-down" size={16} stroke={2.4} /></span>
                </button>
                <div class="ex" id="cal-earlier" inert={!earlierOpen} aria-hidden={!earlierOpen}>
                  <div class="ex-in">
                    {#each parts.past as e (e.id)}{@render evRow(e, g.day)}{/each}
                  </div>
                </div>
              </div>
            {/if}
            {#each parts.rest as e (e.id)}{@render evRow(e, g.day)}{/each}
          </ListGroup>
        {/each}
      </div>
    {:else}
      <!-- day grid -->
      <p class="day-title">{dayTitle(sel, now)}</p>
      <section class="grid surface" aria-label="Day timeline">
        {#if allDay.length}
          <div class="adl">
            <span class="adl-l">all-day</span>
            <div class="adl-c">
              {#each allDay as e (e.id)}
                <Pressable class="adc" feedback="scale" onclick={() => openEvent(e)} label="{e.title}, all day">
                  <span class="adc-in" style="--ev:{e.color ?? 'var(--accent)'}">{e.title}</span>
                </Pressable>
              {/each}
            </div>
          </div>
        {/if}
        <div class="tl" bind:this={tl}>
          <div class="tl-in" style="height:{(h1 - h0) * HOUR + 20}px">
            {#each Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i) as h (h)}
              {@const nearNow = showNow && Math.abs((h - h0) * HOUR - yOf(now)) < 12}
              <div class="hl" style="top:{(h - h0) * HOUR + 10}px"><span class="num" class:hid={nearNow}>{h === 24 ? '' : hourText(h)}</span></div>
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
              {#if showNow}
                <div class="nowline" style="top:{yOf(now) + 10}px" aria-hidden="true">
                  <span class="now-t num">{t12(now)}</span>
                </div>
              {/if}
            </div>
          </div>
        </div>
        {#if !timed.length}
          <p class="grid-empty">{allDay.length ? 'No timed events' : 'Nothing scheduled'}</p>
        {/if}
      </section>
    {/if}

    <!-- meeting mode -->
    {#if hasAutos && can(CAP.trigger)}
      <ListGroup
        header="Before video calls"
        footer={anyStep(steps) ? `Runs ${LEAD} min before each video call on your calendar and switches back when it ends.` : `Get your PC ready ${LEAD} min before each video call, then switch back when it ends.`}
      >
        <ListRow title="Wake the screen" subtitle="Keeps the PC awake through the call" icon="screen" iconTint="accent">
          {#snippet accessory()}<Switch checked={steps.wake} disabled={modeBusy} label="Wake the screen before video calls" onchange={(v) => setStep('wake', v)} />{/snippet}
        </ListRow>
        {#if hasMiner}
          <ListRow title="Pause mining" subtitle="Frees the GPU for video" icon="pickaxe" iconTint="warn">
            {#snippet accessory()}<Switch checked={steps.miner} disabled={modeBusy} label="Pause mining during video calls" onchange={(v) => setStep('miner', v)} />{/snippet}
          </ListRow>
        {/if}
        <ListRow title="Turn on Focus" subtitle="Silences notifications on the PC" icon="moon" iconTint="cool">
          {#snippet accessory()}<Switch checked={steps.focus} disabled={modeBusy} label="Turn on Focus during video calls" onchange={(v) => setStep('focus', v)} />{/snippet}
        </ListRow>
        <ListRow title="Pause music and video" subtitle="Whatever is playing stops when the call starts" icon="pause" iconTint="good">
          {#snippet accessory()}<Switch checked={steps.media} disabled={modeBusy} label="Pause media before video calls" onchange={(v) => setStep('media', v)} />{/snippet}
        </ListRow>
        <ListRow title="Quiet fans" subtitle="Silent profile so the mic doesn’t pick them up" icon="fan" iconTint="neutral">
          {#snippet accessory()}<Switch checked={steps.quiet} disabled={modeBusy} label="Quiet fans during video calls" onchange={(v) => setStep('quiet', v)} />{/snippet}
        </ListRow>
      </ListGroup>
    {/if}

    <!-- sources -->
    <ListGroup header="Calendars" footer="Synced from your PC · updated {ago(d.updated_ms, now)}{hiddenCount ? ` · ${hiddenCount} hidden on this phone` : ''}">
      {#each sources as s (keyOf(s))}
        {@const off = calPrefs.hidden.includes(keyOf(s))}
        <ListRow
          title={s.name}
          subtitle={s.ok ? `${s.count} event${s.count === 1 ? '' : 's'} · ${providerOf(s)}` : (s.error ?? 'Couldn’t sync')}
          icon={!s.ok ? 'warning' : off ? 'eye-off' : 'calendar'}
          iconTint={!s.ok ? 'warn' : off ? 'neutral' : 'accent'}
          iconColor={s.ok && !off ? srcColor(s) : undefined}
          value={off ? 'Hidden' : undefined}
          chevron
          onclick={() => openSource(s)}
        />
      {/each}
      <ListRow title="Add Calendar…" icon="plus" iconTint="accent" onclick={() => openAdd()} />
    </ListGroup>
  {/if}
</Page>

<Sheet bind:open={sheetOpen} title={ev?.title ?? ''}>
  {#snippet trailing()}
    {#if ev && editable(ev)}
      <Button variant="plain" size="sm" onclick={() => ev && openNew({ kind: 'edit', event: ev })}>Edit</Button>
    {/if}
  {/snippet}
  {#if ev}
    {@const e = ev}
    {@const guests = guestsOf(e)}
    {@const mine = respOf(e)}
    {@const org = guests.find((a) => a.organizer && !a.self)}
    {@const notes = notesOf(e)}
    <div class="sh" style="--ev:{e.color ?? 'var(--accent)'}">
      <p class="sh-cal"><i aria-hidden="true"></i>{e.calendar}</p>
      <p class="sh-d">{dateLine(e)}</p>
      <p class="sh-t num">{range(e)}<span class="sep">·</span>{length(e)}</p>
      {#if e.end_ms > now}
        <p class="sh-c">{e.start_ms <= now ? `Happening now · ends ${until(e.end_ms, now)}` : e.all_day ? `Starts ${dayStart(e.start_ms) === addDays(dayStart(now), 1) ? 'tomorrow' : new Date(e.start_ms).toLocaleDateString([], { weekday: 'long' })}` : `Starts ${until(e.start_ms, now)}`}</p>
      {:else}
        <p class="sh-c past">Ended</p>
      {/if}
    </div>
    {#if invited(e)}
      <section class="rsvp" aria-label="Your reply">
        <p class="rsvp-q">
          {#if mine && mine !== 'needs_action'}
            {RSVP_WORD[mine]}{org ? ` · invited by ${org.name}` : ''}
          {:else}
            {org ? `${org.name} invited you` : 'You’re invited'}
          {/if}
        </p>
        {#if can(CAP.write) && e.end_ms > now}
          <div class="rsvp-b" role="radiogroup" aria-label="Going?">
            {#each RSVP_BTNS as b (b.value)}
              <Pressable
                class="rb rb-{b.value} {mine === b.value ? 'on' : ''}"
                feedback="scale"
                haptic={false}
                role="radio"
                selected={mine === b.value}
                disabled={!!replying}
                onclick={() => reply(e, b.value)}
                label={b.label}
              >
                <Icon name={b.icon} size={15} stroke={2.4} /><span>{b.label}</span>
              </Pressable>
            {/each}
          </div>
        {/if}
      </section>
    {/if}
    {#if evPlace || evMeet}
      <ListGroup>
        {#if evPlace}
          <ListRow title={evPlace} subtitle="Tap to copy" onclick={() => copy(evPlace!, 'Address')}>
            {#snippet leading()}<span class="lg"><Icon name="location" size={18} stroke={1.9} /></span>{/snippet}
            {#snippet accessory()}<Button variant="tinted" size="sm" icon="external" onclick={(x) => (x.stopPropagation(), directions(evPlace!))}>Maps</Button>{/snippet}
          </ListRow>
        {/if}
        {#if evMeet}
          <ListRow title={evMeet.call ? 'Phone call' : evMeet.provider} subtitle={evMeet.url.replace(/^(https?:\/\/|tel:)/, '')} onclick={() => copy(evMeet!.url, 'Link')}>
            {#snippet leading()}<span class="lg"><Icon name={evMeet!.call ? 'bell-ring' : 'video'} size={18} stroke={1.9} /></span>{/snippet}
            {#snippet accessory()}<span class="cp"><Icon name="copy" size={16} stroke={2} /></span>{/snippet}
          </ListRow>
        {/if}
      </ListGroup>
    {/if}
    <div class="sh-btns">
      {#if evMeet && e.end_ms > now}
        <Button full size="lg" icon={evMeet.call ? 'phone' : 'video'} onclick={() => joinOnPhone(evMeet!)}>{evMeet.call ? 'Call' : `Join ${evMeet.provider}`}</Button>
        {#if !evMeet.call}
          <Button full variant="gray" icon="screen" onclick={() => openJoin(e)}>Join on PC</Button>
        {/if}
      {/if}
      {#if hasAi}
        <Button full variant="tinted" icon="sparkle" onclick={() => prep(e)}>Prep with AI</Button>
      {/if}
    </div>
    {#if guests.length}
      {@const shown = guestsAll || guests.length <= 5 ? guests : guests.slice(0, 4)}
      <ListGroup header="Invitees · {guests.length}" footer={guestSummary(guests)}>
        {#each shown as a (a.email ?? a.name)}
          {@const st = a.status ?? 'needs_action'}
          <ListRow title={a.self ? `${a.name} (you)` : a.name} subtitle={a.organizer ? 'Organizer' : RSVP_WORD[st]}>
            {#snippet leading()}
              <span class="av" style="--av:{avatarColor(a.name)}" aria-hidden="true">{initials(a.name)}</span>
            {/snippet}
            {#snippet accessory()}
              <span class="gst gst-{st}" aria-label={RSVP_WORD[st]}>
                <Icon name={st === 'accepted' ? 'check' : st === 'declined' ? 'close' : st === 'tentative' ? 'clock' : 'ellipsis'} size={13} stroke={2.6} />
              </span>
            {/snippet}
          </ListRow>
        {/each}
        {#if shown.length < guests.length}
          <ListRow title="Show all {guests.length}" chevron onclick={() => (guestsAll = true)}>
            {#snippet leading()}<span class="lg"><Icon name="user" size={18} stroke={1.9} /></span>{/snippet}
          </ListRow>
        {/if}
      </ListGroup>
    {/if}
    {#if notes}
      <ListGroup header="Notes">
        <p class="sh-notes">{notes}</p>
      </ListGroup>
    {/if}
    <ListGroup>
      <ListRow title="Alert" value={ext(e).alerts?.length ? alertLabel(ext(e).alerts![0]) : 'None'}>
        {#snippet leading()}<span class="lg"><Icon name="bell" size={18} stroke={1.9} /></span>{/snippet}
      </ListRow>
      <ListRow title="Repeat" value={repeatLabel(ext(e).recurrence ?? (ext(e).series_id ? 'weekly' : 'none'))}>
        {#snippet leading()}<span class="lg"><Icon name="refresh" size={18} stroke={1.9} /></span>{/snippet}
      </ListRow>
    </ListGroup>
    {#if editable(e)}
      <ListGroup footer={recurring(e) ? 'Deletes only this occurrence. You can undo for a few seconds.' : undefined}>
        <ListRow title="Delete Event" destructive onclick={() => remove(e)} />
      </ListGroup>
    {/if}
  {/if}
</Sheet>

<NewEventSheet bind:open={newOpen} {seed} {calendars} {events} onsaved={saved} ondelete={remove} />
<JoinSheet bind:open={joinOpen} event={joinEv} />
<SourceSheet
  bind:open={srcOpen}
  source={srcObj}
  color={srcObj ? srcColor(srcObj) : undefined}
  hidden={!!srcObj && calPrefs.hidden.includes(keyOf(srcObj))}
  updated={d?.updated_ms ?? now}
  {now}
  onchanged={reloadWindow}
/>
<AddCalendarSheet bind:open={addOpen} {sources} colors={sources.map(srcColor)} start={addStart} onadded={added} />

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
  .cal-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ev);
    flex: none;
  }
  .nx {
    position: relative;
    z-index: 1;
    padding: var(--card-pad);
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
  .slots {
    margin-top: 12px;
    border-top: 0.5px solid var(--separator);
  }
  .slot {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    border-bottom: 0.5px solid var(--separator);
  }
  .slot:last-child {
    border-bottom: 0;
  }
  .slot-t {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .slot-d {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
  }
  .slot-none {
    padding-top: 12px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .docs {
    margin-top: var(--sp-5);
  }
  .docs.first {
    margin: 0 0 var(--sp-4);
  }
  .cite-h {
    margin: 12px 0 8px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .cites {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .cites :global(.cite) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-height: 32px;
    padding: 0 12px;
    border-radius: 16px;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .cites :global(.cite span) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
  .wk-h :global(.month) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .chev {
    display: grid;
    color: var(--accent);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .chev.open {
    transform: rotate(180deg);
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
  .vp {
    overflow: hidden;
    touch-action: pan-y;
  }
  .track {
    display: flex;
    transform: translate3d(-100%, 0, 0);
    will-change: transform;
  }
  .pg {
    flex: 0 0 100%;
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
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 48px;
    padding: 4px 8px 4px var(--card-pad);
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
  .agenda :global(.rows > :last-child:not(.earlier) .ev)::after,
  .agenda :global(.rows > :last-child.ev)::after,
  .agenda :global(.rows > .earlier:last-child:not(.open) .disc)::after,
  .agenda :global(.rows > .earlier:last-child .ex-in > :last-child .ev)::after {
    display: none;
  }
  .earlier {
    position: relative;
  }
  .disc {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 8px var(--card-pad);
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    position: relative;
    -webkit-tap-highlight-color: transparent;
    transition: background-color var(--dur-press) var(--ease-out);
  }
  .disc:active {
    background: var(--fill-pressed, color-mix(in srgb, var(--label) 8%, transparent));
  }
  .disc:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .disc::after {
    content: '';
    position: absolute;
    left: calc(var(--card-pad) + 84px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
  }
  .disc-ic {
    color: var(--label-3);
    justify-content: center;
  }
  .disc-eb {
    display: flex;
    flex-direction: column;
    gap: 2px;
    background: none !important;
  }
  .disc-eb i {
    flex: 1;
    border-radius: 2px;
    opacity: 0.5;
  }
  .disc-t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .disc-s {
    color: var(--label-3);
  }
  .disc-chev {
    flex: none;
    display: grid;
    color: var(--label-3);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .earlier.open .disc-chev {
    transform: rotate(180deg);
  }
  .ex {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--dur-ui) var(--ease-out);
  }
  .earlier.open .ex {
    grid-template-rows: 1fr;
  }
  .ex-in {
    min-height: 0;
    overflow: hidden;
    opacity: 0;
    transform: translateY(-6px);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-ui) var(--ease-out);
  }
  .earlier.open .ex-in {
    opacity: 1;
    transform: none;
  }
  :global([data-motion='reduce']) .ex,
  :global([data-motion='reduce']) .ex-in,
  :global([data-motion='reduce']) .disc-chev {
    transition: none;
  }
  .agenda :global(.ev.done .em),
  .agenda :global(.ev.done .et) {
    opacity: 0.45;
  }
  /* you declined: struck through, like iOS */
  .agenda :global(.ev.declined .etl) {
    text-decoration: line-through;
    color: var(--label-3);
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
  .adl-c {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .adl {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 8px 8px 0;
    border-bottom: 0.5px solid var(--separator);
    box-shadow: 0 6px 10px -10px rgb(0 0 0 / 0.35);
    position: relative;
    z-index: 1;
  }
  .adl-l {
    flex: 0 0 54px;
    padding-top: 7px;
    text-align: right;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .adl-c {
    flex: 1;
    min-width: 0;
  }
  .adl-c :global(.adc) {
    max-width: 100%;
  }
  .adc-in {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
  .tl {
    height: clamp(320px, 58dvh, 620px);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .tl::-webkit-scrollbar {
    display: none;
  }
  .tl-in {
    position: relative;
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
  /* the now label sits in the gutter; an hour label under it would collide */
  .hl span.hid {
    visibility: hidden;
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
  .now-t {
    position: absolute;
    right: calc(100% + 4px);
    top: -8px;
    padding: 0 2px 0 4px;
    background: var(--surface);
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    line-height: 16px;
    color: var(--bad);
    white-space: nowrap;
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
    margin: 0 0 4px;
  }
  .sh-cal {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .sh-cal i {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--ev);
    flex: none;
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
  /* RSVP: iOS-style three-way reply under the time */
  .rsvp {
    margin: 0 0 var(--sp-5);
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .rsvp-q {
    padding: 0 4px 10px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .rsvp-q:last-child {
    padding-bottom: 0;
  }
  .rsvp-b {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .rsvp-b :global(.rb) {
    display: flex !important;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border-radius: 12px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--tone);
    background: color-mix(in srgb, var(--tone) 13%, transparent);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .rsvp-b :global(.rb-accepted) {
    --tone: var(--good);
  }
  .rsvp-b :global(.rb-tentative) {
    --tone: var(--warn);
  }
  .rsvp-b :global(.rb-declined) {
    --tone: var(--bad);
  }
  .rsvp-b :global(.rb.on) {
    color: #fff;
    background: var(--tone);
  }
  :global([data-motion='reduce']) .rsvp-b :global(.rb) {
    transition: none;
  }
  .av {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--av) 18%, var(--surface));
    color: color-mix(in srgb, var(--av) 80%, var(--label));
    font-size: 12px;
    font-weight: var(--w-bold);
    letter-spacing: 0.02em;
  }
  .gst {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    color: var(--label-3);
    background: var(--fill, color-mix(in srgb, var(--label) 8%, transparent));
  }
  .gst-accepted {
    color: var(--good);
    background: color-mix(in srgb, var(--good) 15%, transparent);
  }
  .gst-declined {
    color: var(--bad);
    background: color-mix(in srgb, var(--bad) 13%, transparent);
  }
  .gst-tentative {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }
  .sh-notes {
    padding: 12px var(--card-pad);
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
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
    margin-bottom: var(--sp-5);
  }
</style>
