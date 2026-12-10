<!--
  Today's 24-hour performance timeline: scheduled profile blocks over the base mode, with a "now"
  marker and the next scheduled switch ("Next · Night at 11:00 PM", plus a notch on the track).
  Each profile is drawn in its own colour (profileColors), so two Turbo profiles never look alike.
  Tap a block to edit its profile; tap empty time to add a block there (to an existing profile, or
  a new one). Blocks that cross midnight are drawn as two pieces.
-->
<script lang="ts">
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { MODE_META } from '../curve';
  import { DAY_NAME, clockAt, hhmm, nextSwitch, profileColors, span, type PerfProfile, type ScheduleBlock } from './profiles.svelte.js';
  import type { PerfMode } from '$lib/types/system';

  interface Props {
    profiles: PerfProfile[];
    baseMode: PerfMode;
    activeId?: string | null;
    miningNow?: boolean;
    onedit: (p: PerfProfile) => void;
    /** add a block starting at `start` (minutes) to `p`, or to a new profile when null */
    onadd: (p: PerfProfile | null, start: number) => void;
    /** per-profile colours (defaults to profileColors(profiles)) */
    colors?: Map<string, string>;
    /** profiles are paused until this time (ms) — the next switch is then the hand-back */
    pausedUntil?: number | null;
  }
  let { profiles, baseMode, activeId = null, miningNow = false, onedit, onadd, colors, pausedUntil = null }: Props = $props();
  const tints = $derived(colors ?? profileColors(profiles));

  let now = $state(new Date());
  $effect(() => {
    const t = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(t);
  });
  const today = $derived(now.getDay());
  const nowMin = $derived(now.getHours() * 60 + now.getMinutes());

  interface Seg {
    key: string;
    p: PerfProfile;
    b: ScheduleBlock;
    from: number;
    to: number;
  }
  const onDay = (b: ScheduleBlock, d: number) => !b.days?.length || b.days.includes(d);
  const segs = $derived.by(() => {
    const out: Seg[] = [];
    for (const p of profiles) {
      if (!p.enabled) continue;
      for (const b of p.schedule) {
        if (b.end > b.start) {
          if (onDay(b, today)) out.push({ key: `${p.id}${b.id}`, p, b, from: b.start, to: b.end });
        } else {
          // wraps: tail from yesterday's block, head of today's
          if (onDay(b, (today + 6) % 7) && b.end > 0) out.push({ key: `${p.id}${b.id}y`, p, b, from: 0, to: b.end });
          if (onDay(b, today)) out.push({ key: `${p.id}${b.id}t`, p, b, from: b.start, to: 1440 });
        }
      }
    }
    return out;
  });

  let menu = $state<ReturnType<typeof ContextMenu>>();
  let at = $state(0);
  function tapEmpty(e: MouseEvent) {
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const m = Math.round((((e.clientX - r.left) / r.width) * 1440) / 30) * 30;
    at = Math.max(0, Math.min(1410, m));
    haptic('light');
    menu?.show();
  }
  const items = $derived<MenuItem[]>([
    ...profiles.map((p) => ({ label: `Add to ${p.name}`, icon: p.icon, run: () => onadd(p, at) })),
    { label: 'New Profile…', icon: 'plus' as const, run: () => onadd(null, at) },
  ]);
  /** next change: the override ending, else the schedule's next block start/end */
  const next = $derived.by(() => {
    if (pausedUntil && pausedUntil > now.getTime()) return { at: pausedUntil, text: 'Profiles resume' };
    const n = nextSwitch(profiles, now);
    if (!n) return null;
    const p = n.profile;
    return { at: n.at, text: p ? `${p.name}${p.when_mining ? ' (if mining)' : ''}` : MODE_META[baseMode].label };
  });
  const nextMin = $derived.by(() => {
    if (!next) return null;
    const d = new Date(next.at);
    return d.toDateString() === now.toDateString() ? d.getHours() * 60 + d.getMinutes() : null;
  });
  const nextWhen = $derived(next ? `${new Date(next.at).toDateString() === now.toDateString() ? '' : 'tomorrow '}${clockAt(next.at)}` : '');
  const pct = (m: number) => `${(m / 1440) * 100}%`;
  const TICKS = [0, 360, 720, 1080, 1440];
</script>

<div class="tl">
  <div class="t-head">
    <span>Today · {DAY_NAME[today]}</span>
    {#if next}
      <span class="next-l"><Icon name="clock" size={12} stroke={2.4} />Next · <b>{next.text}</b>&nbsp;at {nextWhen}</span>
    {/if}
  </div>
  <ContextMenu bind:this={menu} title="Add a block at {hhmm(at)}" {items}>
    <div class="track">
      <button type="button" class="empty" aria-label="Add a scheduled block" onclick={tapEmpty}></button>
      {#each segs as s (s.key)}
        {@const meta = MODE_META[s.p.mode]}
        <button
          type="button"
          class="seg"
          style:--tc={tints.get(s.p.id)}
          style:--tb="color-mix(in srgb, {tints.get(s.p.id)} 20%, transparent)"
          class:on={activeId === s.p.id}
          class:dim={s.p.when_mining && !miningNow}
          style="left:{pct(s.from)};width:{pct(s.to - s.from)}"
          aria-label="{s.p.name}, {meta.label}, {span(s.b)}{s.p.when_mining ? ' while mining' : ''}"
          onclick={() => (haptic('light'), onedit(s.p))}
        >
          {#if s.to - s.from >= 150}<Icon name={s.p.icon} size={13} stroke={2.2} /><span>{s.p.name}</span>{/if}
        </button>
      {/each}
      {#if nextMin != null}<i class="next" style="left:{pct(nextMin)}" aria-hidden="true"></i>{/if}
      <i class="now" style="left:{pct(nowMin)}" aria-hidden="true"></i>
    </div>
  </ContextMenu>
  <div class="ticks" aria-hidden="true">
    {#each TICKS as t (t)}
      <span style="left:{pct(t)}">{t === 1440 ? '' : hhmm(t).replace(':00', '')}</span>
    {/each}
  </div>
  <div class="foot">
    <span class="base"><i class="sw"></i>Otherwise {MODE_META[baseMode].label}</span>
  </div>
</div>

<style>
  .tl {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .t-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .base {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: var(--w-regular);
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .track {
    position: relative;
    height: 44px;
    border-radius: 12px;
    background: var(--fill-3);
    overflow: hidden;
  }
  .empty {
    position: absolute;
    inset: 0;
    border: 0;
    background: transparent;
    cursor: copy;
  }
  .seg {
    position: absolute;
    top: 4px;
    bottom: 4px;
    border: 0;
    border-radius: 8px;
    padding: 0 8px;
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 6px;
    overflow: hidden;
    white-space: nowrap;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--tc);
    background: var(--tb);
    cursor: pointer;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .seg span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .seg::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 2px var(--tc);
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .seg.on::after {
    opacity: 1;
  }
  .seg.dim {
    opacity: 0.55;
  }
  .seg:active {
    opacity: 0.7;
  }
  .next-l {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-weight: var(--w-regular);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .next-l b {
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .next-l :global(svg) {
    flex: none;
    color: var(--label-3);
  }
  .next {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 0;
    border-left: 2px dotted var(--label-3);
    margin-left: -1px;
    pointer-events: none;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
  }
  .sw {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    background: var(--fill-2);
  }
  .now {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--label);
    border-radius: 1px;
    pointer-events: none;
  }
  .ticks {
    position: relative;
    height: 14px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .ticks span {
    position: absolute;
    transform: translateX(-50%);
    white-space: nowrap;
  }
  .ticks span:first-child {
    transform: none;
  }
</style>
