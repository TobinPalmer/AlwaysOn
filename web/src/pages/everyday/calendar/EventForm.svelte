<!-- Event details form (new event "Edit details", edit existing). Native date/time pickers, 17px inputs
     (no iOS zoom), all-day switch, calendar picker. Keeps the duration when the start moves. -->
<script lang="ts">
  import Switch from '$lib/ui/Switch.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { addDays, dayStart } from '../cal';
  import type { EventInput } from './model';

  interface Props {
    value: EventInput;
    calendars: { name: string; color: string }[];
    /** focus the title on mount */
    autofocus?: boolean;
  }
  let { value = $bindable(), calendars, autofocus = false }: Props = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const dateOf = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const timeOf = (ms: number) => {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const parse = (date: string, time = '00:00') => {
    const [y, m, d] = date.split('-').map(Number);
    const [h, mi] = time.split(':').map(Number);
    return new Date(y, m - 1, d, h || 0, mi || 0).getTime();
  };

  /** The picker glyph is hidden, so a tap anywhere on the chip opens the native picker. */
  function openPicker(e: MouseEvent & { currentTarget: HTMLInputElement }) {
    try {
      e.currentTarget.showPicker?.();
    } catch {
      /* already open, or not allowed outside a user gesture */
    }
  }

  function setStart(date: string, time: string) {
    if (!date) return;
    const len = value.end_ms - value.start_ms;
    const s = value.all_day ? parse(date) : parse(date, time || timeOf(value.start_ms));
    value = { ...value, start_ms: s, end_ms: s + Math.max(len, value.all_day ? 86_400_000 : 15 * 60e3) };
  }
  function setEnd(date: string, time: string) {
    if (!date) return;
    let e = value.all_day ? addDays(parse(date), 1) : parse(date, time || timeOf(value.end_ms));
    if (e <= value.start_ms) e = value.all_day ? addDays(dayStart(value.start_ms), 1) : value.start_ms + 15 * 60e3;
    value = { ...value, end_ms: e };
  }
  function setAllDay(on: boolean) {
    const day = dayStart(value.start_ms);
    if (on) {
      const days = Math.max(1, Math.round((dayStart(value.end_ms - 1) - day) / 86_400_000) + 1);
      value = { ...value, all_day: true, start_ms: day, end_ms: addDays(day, days) };
    } else {
      const s = day + 9 * 3600e3;
      value = { ...value, all_day: false, start_ms: s, end_ms: s + 3600e3 };
    }
  }
  function pickCal(name: string) {
    if (name === value.calendar) return;
    haptic('select');
    value = { ...value, calendar: name };
  }
  const endDate = $derived(value.all_day ? dateOf(addDays(value.end_ms, -1)) : dateOf(value.end_ms));
  const invalid = $derived(value.end_ms <= value.start_ms);

  function focusOnMount(node: HTMLInputElement) {
    if (autofocus) requestAnimationFrame(() => node.focus({ preventScroll: true }));
  }
</script>

<div class="grp surface">
  <label class="row">
    <span class="sr-only">Title</span>
    <input class="big" type="text" placeholder="Title" enterkeyhint="next" autocomplete="off" bind:value={value.title} use:focusOnMount />
  </label>
  <label class="row">
    <span class="lead" aria-hidden="true"><Icon name="location" size={18} /></span>
    <span class="sr-only">Location or video link</span>
    <input type="text" placeholder="Location or video call link" autocomplete="off" value={value.location ?? ''} oninput={(e) => (value = { ...value, location: e.currentTarget.value || undefined })} />
  </label>
</div>

<div class="grp surface">
  <div class="row">
    <span class="lab">All-day</span>
    <Switch checked={value.all_day} label="All-day" onchange={setAllDay} />
  </div>
  <div class="row">
    <span class="lab">Starts</span>
    <span class="pick">
      <input class="chip num" onclick={openPicker} type="date" aria-label="Start date" value={dateOf(value.start_ms)} onchange={(e) => setStart(e.currentTarget.value, timeOf(value.start_ms))} />
      {#if !value.all_day}
        <input class="chip num" onclick={openPicker} type="time" step="300" aria-label="Start time" value={timeOf(value.start_ms)} onchange={(e) => setStart(dateOf(value.start_ms), e.currentTarget.value)} />
      {/if}
    </span>
  </div>
  <div class="row">
    <span class="lab">Ends</span>
    <span class="pick">
      <input class="chip num" onclick={openPicker} class:bad={invalid} type="date" aria-label="End date" value={endDate} onchange={(e) => setEnd(e.currentTarget.value, timeOf(value.end_ms))} />
      {#if !value.all_day}
        <input class="chip num" onclick={openPicker} class:bad={invalid} type="time" step="300" aria-label="End time" value={timeOf(value.end_ms)} onchange={(e) => setEnd(dateOf(value.end_ms), e.currentTarget.value)} />
      {/if}
    </span>
  </div>
</div>

<p class="cap">Calendar</p>
<div class="cals" role="radiogroup" aria-label="Calendar">
  {#each calendars as c (c.name)}
    <Pressable class="cal {c.name === value.calendar ? 'on' : ''}" feedback="scale" haptic={false} role="option" selected={c.name === value.calendar} onclick={() => pickCal(c.name)} label={c.name}>
      <span class="dot" style="background:{c.color}"></span>{c.name}
      {#if c.name === value.calendar}<Icon name="check" size={14} stroke={2.6} />{/if}
    </Pressable>
  {/each}
</div>

<style>
  .grp {
    border-radius: var(--r-card);
    margin-bottom: 18px;
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 50px;
    padding: 6px var(--card-pad);
    position: relative;
  }
  .row + .row::before {
    content: '';
    position: absolute;
    top: 0;
    left: var(--card-pad);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  input[type='text'] {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: 17px;
    padding: 8px 0;
    outline: none;
  }
  input[type='text']:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    border-radius: 6px;
  }
  input::placeholder {
    color: var(--label-3);
  }
  .big {
    font-weight: var(--w-semibold);
  }
  .lead {
    display: grid;
    color: var(--label-3);
  }
  .lab {
    flex: 1;
    font-size: var(--fs-body);
  }
  .pick {
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    justify-content: flex-end;
    gap: 6px;
  }
  .chip {
    appearance: none;
    border: 0;
    border-radius: 8px;
    background: var(--fill-2);
    color: var(--label);
    font: inherit;
    font-size: 17px;
    padding: 6px 10px;
    min-height: 36px;
    min-width: 0;
    flex: 0 1 auto;
    outline: none;
    cursor: pointer;
  }
  /* the whole chip opens the picker (iOS-style); the desktop glyph just eats width */
  .chip::-webkit-calendar-picker-indicator {
    display: none;
  }
  .chip:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .chip.bad {
    color: var(--bad);
    text-decoration: line-through;
  }
  .cap {
    margin: 0 var(--card-pad) 8px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .cals {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 18px;
  }
  .cals :global(.cal) {
    display: inline-flex !important;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    padding: 0 14px;
    border-radius: 20px;
    background: var(--surface);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    color: var(--label);
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .cals :global(.cal.on) {
    box-shadow: inset 0 0 0 2px var(--accent);
    color: var(--accent);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }
</style>
