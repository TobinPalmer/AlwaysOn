<!-- New / edit event sheet.
     nl:   type "Dentist Tue 3pm" → POST /calendar/draft → Confirm card → Add (Undo toast)
     hold: a free slot from "When am I free?" → Confirm card with duration chips → Add
     edit: the details form for an existing event, Save + Delete
     Nothing is written until the user confirms. -->
<script lang="ts">
  import type { CalendarEvent } from '$lib/types/extras';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { addDays, dayStart, meetingOf, t12 } from '../cal';
  import EventForm from './EventForm.svelte';
  import { createEvent, deleteEvent, dur, inputOf, streamDraft, updateEvent, type DraftField, type DraftResult, type EventInput, type Seed, type Slot } from './model';

  interface Props {
    open: boolean;
    seed: Seed | null;
    calendars: { name: string; color: string }[];
    events: CalendarEvent[];
    onsaved?: (e: CalendarEvent) => void;
    ondelete?: (e: CalendarEvent) => void;
  }
  let { open = $bindable(), seed, calendars, events, onsaved, ondelete }: Props = $props();

  type Step = 'ask' | 'drafting' | 'confirm' | 'form';
  let step = $state<Step>('ask');
  let text = $state('');
  let input = $state<EventInput>(blank());
  let result = $state<DraftResult | null>(null);
  let error = $state<string | null>(null);
  let saving = $state(false);
  let slot = $state<Slot | null>(null);
  let ctrl: AbortController | null = null;
  /** fields of the draft as they stream in (shown while drafting) */
  let live = $state<Partial<Record<DraftField, unknown>>>({});
  const liveTitle = $derived(typeof live.title === 'string' && live.title ? live.title : null);
  const liveStart = $derived(typeof live.start_ms === 'number' ? live.start_ms : null);
  const liveEnd = $derived(typeof live.end_ms === 'number' ? live.end_ms : null);
  const liveWhere = $derived(typeof live.location === 'string' && live.location ? live.location : null);

  const EXAMPLES = ['Dentist Tue 3pm', 'Lunch with Sam tomorrow 12:30 at Tartine', 'Call Mom Sunday 6pm for 30 min', 'Focus time Friday morning'];
  const color = (name: string) => calendars.find((c) => c.name === name)?.color ?? 'var(--accent)';
  const editing = $derived(seed?.kind === 'edit' ? seed.event : null);

  function blank(): EventInput {
    const s = Math.ceil((Date.now() + 15 * 60e3) / 3600e3) * 3600e3;
    return { title: '', start_ms: s, end_ms: s + 3600e3, all_day: false, calendar: calendars?.[0]?.name ?? 'Calendar' };
  }

  // reset whenever the sheet opens with a new seed
  let opened: Seed | null = null;
  $effect(() => {
    if (!open || !seed || seed === opened) return;
    opened = seed;
    error = null;
    saving = false;
    result = null;
    slot = null;
    if (seed.kind === 'edit') {
      input = inputOf(seed.event);
      step = 'form';
    } else if (seed.kind === 'hold') {
      slot = seed.slot;
      const end = Math.min(seed.slot.end, seed.slot.start + 3600e3);
      input = { title: 'Hold', start_ms: seed.slot.start, end_ms: end, all_day: false, calendar: calendars[0]?.name ?? 'Calendar' };
      step = 'confirm';
    } else if (seed.kind === 'at') {
      input = { ...blank(), start_ms: seed.start, end_ms: seed.end };
      step = 'form';
    } else {
      text = seed.text ?? '';
      step = 'ask';
      if (text.trim()) draft();
    }
  });
  $effect(() => {
    if (!open) {
      ctrl?.abort();
      opened = null;
    }
  });

  async function draft(t = text) {
    const q = t.trim();
    if (!q) return;
    text = q;
    ctrl?.abort();
    const my = new AbortController();
    ctrl = my;
    step = 'drafting';
    error = null;
    try {
      // fields stream in as the parse fills them; the confirm card shows the finished draft
      live = {};
      const r = await streamDraft({ text: q }, (k, v) => (live = { ...live, [k]: v }), my.signal);
      if (my.signal.aborted) return;
      result = r;
      const x = r.draft;
      input = { title: x.title, start_ms: x.start_ms, end_ms: x.end_ms, all_day: x.all_day, location: x.location, url: x.url, calendar: x.calendar, notes: x.notes, attendees: x.attendees, recurrence: x.recurrence, alert: x.alert };
      step = 'confirm';
      haptic('light');
    } catch (e) {
      if (my.signal.aborted) return;
      error = (e as Error).message || 'Couldn’t draft that event.';
      step = 'ask';
      haptic('error');
    }
  }

  // local overlap check (hold / edited drafts; the server reports conflicts for NL drafts)
  const overlaps = $derived(
    input.all_day
      ? []
      : events
          .filter((e) => !e.all_day && e.id !== editing?.id && e.start_ms < input.end_ms && e.end_ms > input.start_ms)
          .slice(0, 2)
          .map((e) => ({ id: e.id, title: e.title, start_ms: e.start_ms, end_ms: e.end_ms })),
  );

  async function save() {
    if (!input.title.trim() || input.end_ms <= input.start_ms) {
      haptic('error');
      toast.warning(input.title.trim() ? 'The event ends before it starts' : 'Add a title first');
      return;
    }
    saving = true;
    const body = { ...input, title: input.title.trim() };
    try {
      if (editing) {
        const before = inputOf(editing);
        const ev = await updateEvent(editing.id, body);
        haptic('success');
        toast.undo('Changes saved', () => void updateEvent(editing.id, before).then(onsaved).catch((e) => toast.error(e)));
        onsaved?.(ev);
      } else {
        const ev = await createEvent(body);
        haptic('success');
        toast.undo(`Added “${ev.title}” · ${dateShort(ev)}`, () =>
          void deleteEvent(ev.id)
            .then(() => toast.show('Event removed', { icon: 'trash' }))
            .catch((e) => toast.error(e)),
        );
        onsaved?.(ev);
      }
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  function setLength(min: number | 'all') {
    if (!slot) return;
    haptic('select');
    input = { ...input, end_ms: min === 'all' ? slot.end : Math.min(slot.end, input.start_ms + min * 60e3) };
  }
  const lenMin = $derived(Math.round((input.end_ms - input.start_ms) / 60e3));
  const slotMin = $derived(slot ? Math.round((slot.end - slot.start) / 60e3) : 0);
  const lengths = $derived(slot ? [30, 60, 120].filter((m) => m <= slotMin) : []);

  const dateLong = (s: number) => new Date(s).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const dateShort = (e: { start_ms: number }) => {
    const day = dayStart(e.start_ms);
    const today = dayStart(Date.now());
    const d = day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : new Date(e.start_ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    return `${d}`;
  };
  const when = $derived(input.all_day ? (input.end_ms - input.start_ms > 86_400_000 ? `All day · ${Math.round((input.end_ms - input.start_ms) / 86_400_000)} days` : 'All day') : `${t12(input.start_ms)} – ${t12(input.end_ms)} · ${dur(input.end_ms - input.start_ms)}`);
  const meet = $derived(meetingOf({ location: input.location, url: input.url } as CalendarEvent));
  const place = $derived(input.location && !meet ? input.location : meet ? (input.location?.replace(/https?:\/\/\S+/, '').trim() || meet.provider) : null);
  const conflicts = $derived(result && step === 'confirm' && seed?.kind === 'nl' && input.start_ms === result.draft.start_ms && input.end_ms === result.draft.end_ms ? result.conflicts : overlaps);

  const title = $derived(step === 'form' ? (editing ? 'Edit Event' : 'Event Details') : step === 'confirm' ? (slot ? 'Hold This Time' : 'Confirm Event') : 'New Event');
</script>

{#snippet confirmCard()}
  <section class="cc surface" style="--ev:{color(input.calendar)}" aria-label="Event to add">
    <p class="cc-eb"><span class="dot" aria-hidden="true"></span>{input.calendar}</p>
    <h3 class="cc-t">{input.title || 'Untitled'}</h3>
    <ul class="cc-rows">
      <li><span class="ic"><Icon name="calendar" size={17} /></span>{dateLong(input.start_ms)}</li>
      <li class="num"><span class="ic"><Icon name="clock" size={17} /></span>{when}</li>
      {#if place}
        <li><span class="ic"><Icon name={meet ? 'video' : 'location'} size={17} /></span><span class="ell">{place}</span></li>
      {/if}
    </ul>
    {#if slot && lengths.length}
      <div class="lens" role="radiogroup" aria-label="Length">
        {#each lengths as m (m)}
          <Pressable class="len {lenMin === m ? 'on' : ''}" role="option" selected={lenMin === m} haptic={false} feedback="scale" onclick={() => setLength(m)}>{dur(m * 60e3)}</Pressable>
        {/each}
        {#if !lengths.some((m) => m === slotMin)}
          {@const all = input.end_ms === slot.end && !lengths.some((m) => m === lenMin)}
          <Pressable class="len {all ? 'on' : ''}" role="option" selected={all} haptic={false} feedback="scale" onclick={() => setLength('all')}>Whole slot · {dur(slot.end - slot.start)}</Pressable>
        {/if}
      </div>
    {/if}
    {#if conflicts.length}
      {#each conflicts as c (c.id)}
        <p class="warn"><Icon name="warning" size={15} stroke={2.2} /><span>Overlaps “{c.title}” · {t12(c.start_ms)} – {t12(c.end_ms)}</span></p>
      {/each}
    {/if}
    {#if result && seed?.kind === 'nl'}
      {#each result.warnings as w (w)}
        <p class="warn"><Icon name="info" size={15} stroke={2.2} /><span>{w}</span></p>
      {/each}
    {/if}
  </section>
  {#if result && seed?.kind === 'nl'}
    <p class="why"><Icon name="sparkle" size={14} /><span>{result.explanation}</span></p>
  {:else if slot}
    <p class="why"><Icon name="check-circle" size={14} /><span>Free on your calendar {slot.label.replace(/^\S+\s/, '')}. A hold blocks the time so nothing else lands there.</span></p>
  {/if}
{/snippet}

<Sheet bind:open {title} subtitle={step === 'confirm' && seed?.kind === 'nl' ? `“${text}”` : undefined}>
  {#snippet leading()}
    {#if step === 'form' && !editing}
      <Button variant="plain" size="sm" icon="chevron-left" label="Back" onclick={() => (step = result || slot ? 'confirm' : 'ask')} />
    {/if}
  {/snippet}
  {#snippet trailing()}
    {#if step === 'form'}
      <Button size="sm" loading={saving} disabled={!input.title.trim()} onclick={save}>{editing ? 'Save' : 'Add'}</Button>
    {/if}
  {/snippet}

  {#if step === 'ask'}
    <form class="ask surface" onsubmit={(e) => (e.preventDefault(), draft())}>
      <span class="spark" aria-hidden="true"><Icon name="sparkle" size={18} /></span>
      <label class="sr-only" for="cal-nl">Describe the event</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="cal-nl" type="text" placeholder="Dentist Tue 3pm" enterkeyhint="go" autocomplete="off" autofocus bind:value={text} />
      <Button round icon="arrow-up" label="Draft event" disabled={!text.trim()} onclick={() => draft()} />
    </form>
    {#if error}
      <p class="err" role="alert"><Icon name="warning" size={15} stroke={2.2} /><span>{error}</span></p>
    {:else}
      <p class="hint">Say it the way you’d text it. You’ll see the date, time and place before anything is saved.</p>
    {/if}
    <p class="cap">Try</p>
    <div class="ex">
      {#each EXAMPLES as x (x)}
        <Pressable class="exc" feedback="scale" haptic="tick" onclick={() => draft(x)}>{x}</Pressable>
      {/each}
    </div>
    <Button full variant="plain" icon="edit" onclick={() => ((input = blank()), (step = 'form'))}>Enter details yourself</Button>
  {:else if step === 'drafting'}
    <section class="cc surface" aria-busy="true" aria-label="Drafting event">
      <p class="cc-eb drafting"><Icon name="sparkle" size={14} />Drafting “{text}”…</p>
      {#if liveTitle}<h3 class="cc-t">{liveTitle}</h3>{:else}<Skeleton w="70%" h={26} r="8px" delay={0} />{/if}
      {#if liveStart}
        <ul class="cc-rows">
          <li><span class="ic"><Icon name="calendar" size={17} /></span>{dateLong(liveStart)}</li>
          <li class="num"><span class="ic"><Icon name="clock" size={17} /></span>{t12(liveStart)}{liveEnd ? ` – ${t12(liveEnd)}` : ''}</li>
          {#if liveWhere}<li><span class="ic"><Icon name="location" size={17} /></span><span class="ell">{liveWhere}</span></li>{/if}
        </ul>
      {:else}
        <div class="sk-rows"><Skeleton lines={3} h={15} delay={0} /></div>
      {/if}
    </section>
    <Button full variant="gray" onclick={() => (ctrl?.abort(), (step = 'ask'))}>Cancel</Button>
  {:else if step === 'confirm'}
    {@render confirmCard()}
    <div class="btns">
      <Button full size="lg" icon="plus" loading={saving} onclick={save}>{slot ? 'Hold Time' : 'Add to Calendar'}</Button>
      <Button full variant="gray" icon="edit" onclick={() => (step = 'form')}>Edit Details</Button>
      {#if seed?.kind === 'nl'}
        <Button full variant="plain" onclick={() => ((step = 'ask'), (result = null))}>Start Over</Button>
      {/if}
    </div>
  {:else}
    <EventForm bind:value={input} {calendars} autofocus={!editing && !input.title} />
    {#if overlaps.length}
      <p class="warn solo"><Icon name="warning" size={15} stroke={2.2} /><span>Overlaps “{overlaps[0].title}” · {t12(overlaps[0].start_ms)} – {t12(overlaps[0].end_ms)}</span></p>
    {/if}
    {#if editing && ondelete}
      <Button full variant="destructive" icon="trash" onclick={() => ((open = false), ondelete(editing))}>Delete Event</Button>
    {/if}
  {/if}
</Sheet>

<style>
  .ask {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 6px 6px 14px;
    border-radius: 26px;
    margin-bottom: 10px;
  }
  .spark {
    display: grid;
    color: var(--accent);
  }
  .ask input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: 17px;
    padding: 10px 0;
    outline: none;
  }
  .ask:has(input:focus-visible) {
    box-shadow: 0 0 0 2px var(--focus);
  }
  .ask input::placeholder {
    color: var(--label-3);
  }
  .hint,
  .err {
    margin: 0 6px 18px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .err {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    color: var(--bad);
  }
  .err :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .cap {
    margin: 0 6px 8px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .ex {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
  }
  .ex :global(.exc) {
    display: inline-flex !important;
    align-items: center;
    min-height: 40px;
    padding: 0 14px;
    border-radius: 20px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--separator);
    font-size: var(--fs-subhead);
    color: var(--label);
  }

  /* confirm card */
  .cc {
    border-radius: var(--r-card);
    padding: var(--card-pad);
    margin-bottom: 12px;
  }
  .cc-eb {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: color-mix(in srgb, var(--ev) 70%, var(--label));
  }
  .cc-eb.drafting {
    color: var(--accent);
    margin-bottom: 10px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--ev);
  }
  .cc-t {
    margin: 4px 0 10px;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.015em;
    line-height: 1.2;
    text-wrap: balance;
  }
  .cc-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cc-rows li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .ic {
    display: grid;
    flex: none;
    color: var(--label-3);
  }
  .ell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sk-rows {
    margin-top: 12px;
  }
  .lens {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 14px;
  }
  .lens :global(.len) {
    display: inline-flex !important;
    align-items: center;
    min-height: 36px;
    padding: 0 14px;
    border-radius: 18px;
    background: var(--fill-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    color: var(--label);
  }
  .lens :global(.len.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .warn {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    margin-top: 12px;
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  .warn :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .warn.solo {
    margin: -6px 6px 16px;
  }
  .why {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    margin: 0 6px 18px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .why :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--accent);
  }
  .btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
</style>
