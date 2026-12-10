<!--
  Weekday circles for the builder (trigger "Time of Day" and the time-window condition).
  37px circles, accent 15% tint + accent label when on, --fill-3 + secondary label when off; each button pads out to a 44px hit area.
  `days` empty = every day (that's how the agent stores it); at least one day stays on.
-->
<script lang="ts">
  import type { Weekday } from '$lib/types/extras';
  import { haptic } from '$lib/core/haptics';
  import { WEEKDAYS } from './triggers';

  interface Props {
    days: Weekday[] | undefined;
    onchange: (days: Weekday[]) => void;
    /** "Repeat on" / "On these days" */
    label?: string;
    size?: 'md' | 'sm';
  }
  let { days, onchange, label = 'Repeat on', size = 'md' }: Props = $props();

  const ALL = WEEKDAYS.map((w) => w.v);
  const on = (d: Weekday) => !days?.length || days.includes(d);

  function toggle(d: Weekday) {
    haptic('tick');
    const cur = days?.length ? days : ALL;
    let next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d];
    if (!next.length) next = [d];
    onchange(next.length === 7 ? [] : ALL.filter((v) => next.includes(v)));
  }
</script>

<div class="days" class:sm={size === 'sm'} role="group" aria-label={label}>
  {#each WEEKDAYS as d (d.v)}
    <button type="button" class="day" class:on={on(d.v)} aria-pressed={on(d.v)} aria-label={d.l} onclick={() => toggle(d.v)}>
      <span>{d.s}</span>
    </button>
  {/each}
</div>

<style>
  .days {
    display: flex;
    justify-content: space-between;
    margin: 0 -3px;
  }
  .day {
    /* 44px hit area around a 37px circle */
    flex: 0 0 44px;
    height: 44px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .day span {
    width: 37px;
    height: 37px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    background: var(--fill-3);
    transition: transform var(--dur-press) var(--ease-out);
  }
  .sm .day span {
    width: 32px;
    height: 32px;
    font-size: var(--fs-footnote);
  }
  .day:active span {
    transform: scale(0.9);
  }
  /* iOS Clock repeat style: on = accent tint with accent label, off = neutral fill with secondary label.
     Kept light so seven days never outweigh the rest of the sheet. */
  .day.on span {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
  }
  .day:focus-visible {
    outline: none;
  }
  .day:focus-visible span {
    box-shadow: 0 0 0 2px var(--accent);
  }
  :global([data-motion='reduce']) .day span {
    transition: none;
  }
</style>
