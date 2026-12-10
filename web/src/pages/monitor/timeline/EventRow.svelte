<!--
  One timeline event. Leading swipe → Mark reviewed (attention events). Trailing swipe: rows with a
  quick fix reveal two buttons — [Reviewed / It's mine / Explain] [Fix] — and a full swipe runs the
  fix (the page opens the sheet instead for hold-to-confirm fixes); rows without one keep the
  full-swipe Explain. The parent owns which row is open (one at a time). Long-press / right-click
  opens the context menu; tap opens the detail sheet (or closes an open row). Routine rows use a
  regular-weight title, unreviewed problems a semibold one. Unreviewed problems older than 24 h
  (`stale`) drop back to the plain style with a small amber dot on the icon. Details wrap to two
  lines at word boundaries (full text in the sheet). Only transform/opacity animate.
-->
<script lang="ts">
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { ago, timeOfDay } from '$lib/core/format';
  import { deviceIcon, src, type Ev } from './model';
  import type { Fix } from './fixes';

  interface Props {
    e: Ev;
    now: number;
    /** warning/error not yet reviewed */
    attention: boolean;
    /** unreviewed but older than the 24 h window: plain style + amber dot */
    stale?: boolean;
    reviewed: boolean;
    canExplain: boolean;
    highlight?: boolean;
    /** position in its day group (rail + separators) */
    first?: boolean;
    last?: boolean;
    menu: MenuItem[];
    /** the deterministic quick fix the trailing swipe exposes */
    fix?: Fix | null;
    /** label for the review button when the event offers one ("It's mine") */
    reviewLabel?: string;
    /** trailing actions revealed (parent keeps one row open at a time) */
    open?: boolean;
    onopenchange?: (open: boolean) => void;
    onopen: () => void;
    onreview: () => void;
    onexplain: () => void;
    onfix?: () => void;
  }
  let {
    e,
    now,
    attention,
    stale = false,
    reviewed,
    canExplain,
    highlight = false,
    first = false,
    last = false,
    menu,
    fix = null,
    reviewLabel,
    open = false,
    onopenchange,
    onopen,
    onreview,
    onexplain,
    onfix,
  }: Props = $props();

  const s = $derived(src(e.source));
  const showDevice = $derived(!!e.device && !e.title.startsWith(e.device.name));
  const when = $derived.by(() => {
    const age = now - Math.min(e.ts, now);
    return age < 60_000 ? 'Now' : age < 3_600_000 ? ago(now - age, now) : timeOfDay(Math.min(e.ts, now));
  });
  const lvl = $derived(e.level === 'error' ? 'Problem' : e.level === 'warning' ? 'Needs attention' : '');

  // ------------------------------------------------------------------ swipe
  /** leading (review) / explain full-swipe threshold */
  const COMMIT = 92;
  /** width of one trailing action button */
  const ACT = 78;

  type Btn = { id: string; label: string; icon: IconName; run: () => void };
  const second = $derived<Btn | null>(
    !fix
      ? null
      : attention || reviewLabel
        ? { id: 'review', label: reviewLabel ?? 'Reviewed', icon: 'check-circle', run: onreview }
        : canExplain
          ? { id: 'explain', label: 'Explain', icon: 'sparkle', run: onexplain }
          : null,
  );
  const trail = $derived(!!fix);
  const reveal = $derived(fix ? (second ? 2 : 1) * ACT : 0);

  let x = $state(0);
  let dragging = $state(false);
  let armed = $state<'review' | 'explain' | 'fix' | null>(null);
  let sx = 0;
  let sy = 0;
  let base = 0;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let axis: 'x' | 'y' | null = null;
  let suppress = false;
  let width = 360;

  const canRight = $derived(attention);
  const canLeft = $derived(canExplain);
  const fullAt = () => Math.max(reveal * 1.5, width * 0.5);

  // follow the parent's open state when not under the finger
  $effect(() => {
    const target = open && trail ? -reveal : 0;
    if (!dragging) x = target;
  });

  function setOpen(v: boolean) {
    if (v !== open) onopenchange?.(v);
  }

  function down(ev: PointerEvent) {
    if (ev.button !== 0) return;
    sx = ev.clientX;
    sy = ev.clientY;
    base = open && trail ? -reveal : 0;
    lastX = ev.clientX;
    lastT = ev.timeStamp;
    vx = 0;
    axis = null;
    width = (ev.currentTarget as HTMLElement).offsetWidth || 360;
  }
  function move(ev: PointerEvent) {
    if (!(ev.buttons & 1) && ev.pointerType === 'mouse') return;
    if (sx === 0 && sy === 0) return;
    const dx = ev.clientX - sx;
    const dy = ev.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
      }
    }
    if (axis !== 'x') return;
    ev.preventDefault();
    const dt = ev.timeStamp - lastT;
    if (dt > 0) vx = vx * 0.4 + ((ev.clientX - lastX) / dt) * 0.6;
    lastX = ev.clientX;
    lastT = ev.timeStamp;

    let nx = base + dx;
    const max = width * 0.72;
    if (nx > 0 && !canRight) nx = rubber(nx, 200, 0.25);
    else if (nx < 0 && !trail && !canLeft) nx = -rubber(-nx, 200, 0.25);
    else if (Math.abs(nx) > max) nx = Math.sign(nx) * (max + rubber(Math.abs(nx) - max, width));
    x = nx;

    const next = nx > 0 ? (canRight && nx >= COMMIT ? 'review' : null) : trail ? (-nx >= fullAt() ? 'fix' : null) : canLeft && -nx >= COMMIT ? 'explain' : null;
    if (next !== armed) {
      armed = next;
      haptic(next === 'fix' ? 'medium' : next ? 'select' : 'tick');
    }
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    const a = armed;
    armed = null;
    let stay = false;
    if (!a && trail && x < 0) stay = vx < -0.35 || (vx < 0.35 && x < -reveal / 2);
    x = stay ? -reveal : 0;
    dragging = false;
    if (stay !== open) {
      if (stay) haptic('tick');
      setOpen(stay);
    }
    if (a === 'review') onreview();
    else if (a === 'explain') {
      haptic('light');
      onexplain();
    } else if (a === 'fix') onfix?.();
  }
  function click() {
    if (suppress) return;
    haptic('tick');
    if (open) return setOpen(false);
    onopen();
  }
  function key(ev: KeyboardEvent) {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      onopen();
    } else if (ev.key === 'Escape' && open) setOpen(false);
    else if ((ev.key === 'r' || ev.key === 'R') && attention) onreview();
  }
  function tapAct(b: Btn | 'fix') {
    setOpen(false);
    if (b === 'fix') onfix?.();
    else {
      haptic('light');
      b.run();
    }
  }

  const progress = $derived(Math.min(1, Math.abs(x) / COMMIT));
  /** full-swipe: the fix label rides along with the row's edge */
  const ride = $derived(armed === 'fix' ? Math.min(0, -(Math.abs(x) - ACT)) : 0);
</script>

<ContextMenu items={menu} title={e.rawTitle}>
  <div class="swipe" class:hl={highlight} id="ev-{e.id}">
    {#if x > 0 && canRight}
      <div class="under good" aria-hidden="true">
        <span class="ua" style="transform:scale({0.7 + progress * 0.3});opacity:{0.35 + progress * 0.65}">
          <Icon name="check-circle" size={20} stroke={2.2} />
          <span>Reviewed</span>
        </span>
      </div>
    {:else if x < 0 && trail && fix}
      <div class="acts" class:danger={fix.danger} class:full={armed === 'fix'} aria-hidden={!open}>
        {#if second}
          <button class="act gray" tabindex={open ? 0 : -1} onclick={() => tapAct(second!)}>
            <Icon name={second.icon} size={20} stroke={2.2} />
            <span>{second.label}</span>
          </button>
        {/if}
        <button class="act fixb" tabindex={open ? 0 : -1} aria-label={fix.label} onclick={() => tapAct('fix')}>
          <span class="ride" style="transform:translate3d({ride}px,0,0)">
            <Icon name={fix.icon} size={20} stroke={2.2} />
            <span>{fix.short}</span>
          </span>
        </button>
      </div>
    {:else if x < 0 && canLeft}
      <div class="under accent right" aria-hidden="true">
        <span class="ua" style="transform:scale({0.7 + progress * 0.3});opacity:{0.35 + progress * 0.65}">
          <Icon name="sparkle" size={20} stroke={2.2} />
          <span>Explain</span>
        </span>
      </div>
    {/if}
    <div
      class="front lv-{e.level}"
      class:dragging
      class:att={attention && !stale}
      class:stale={attention && stale}
      class:reviewed={reviewed && e.level !== 'info' && e.level !== 'success'}
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label="{s.label}: {e.rawTitle}{lvl && !reviewed ? `, ${lvl}` : ''}, {when}{fix ? `. Quick fix: ${fix.label}` : ''}"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
      onkeydown={key}
    >
      {#if !(first && last)}<span class="rl" class:first class:last aria-hidden="true"></span>{/if}
      {#if !first}<span class="sep" aria-hidden="true"></span>{/if}
      <span class="rail" aria-hidden="true">
        <span class="dot tint-{(reviewed || (attention && stale)) && e.tint !== 'neutral' && (e.level === 'warning' || e.level === 'error') ? 'neutral' : e.tint}">
          <Icon name={e.icon} size={16} stroke={2} />
        </span>
        {#if attention && stale}<span class="pip"></span>{/if}
      </span>
      <span class="main">
        <span class="top">
          <span class="meta">
            {s.label}{#if lvl}{' · '}{#if reviewed}<span class="rv"><Icon name="check" size={11} stroke={3} /> Reviewed</span>{:else}<span class="lvl">{lvl}</span>{/if}{/if}
          </span>
          <time class="time num" datetime={new Date(e.ts).toISOString()} title={new Date(e.ts).toLocaleString()}>{when}</time>
        </span>
        <span class="title">{e.title}</span>
        {#if e.detail || showDevice}
          <span class="sub" title={e.detail ?? undefined}>
            {#if showDevice && e.device}
              <span class="dev" class:unknown={e.device.kind === 'unknown'}>
                <Icon name={deviceIcon(e.device.kind)} size={12} stroke={2.2} />
                <span class="dd">{e.device.dir === 'to' ? 'to' : e.device.dir === 'on' ? 'on' : 'from'}</span>
                <span class="dn">{e.device.kind === 'unknown' ? `Unknown · ${e.device.name}` : e.device.name}</span>
              </span>
            {/if}
            {#if e.detail}<span class="detail">{e.detail}</span>{/if}
          </span>
        {/if}
      </span>
    </div>
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
  }
  /* deep-link / digest highlight: an overlay whose opacity fades (no background animation) */
  .swipe::after {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--accent);
    opacity: 0;
    pointer-events: none;
  }
  .swipe.hl::after {
    animation: hl 2.4s var(--ease-out) both;
  }
  @keyframes hl {
    0%,
    35% {
      opacity: 0.14;
    }
    100% {
      opacity: 0;
    }
  }
  .under {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    padding: 0 var(--sp-5, 20px);
    color: #fff;
  }
  .under.good {
    background: var(--good);
  }
  .under.accent {
    background: var(--accent);
    color: var(--on-accent, #fff);
  }
  .under.right {
    justify-content: flex-end;
  }
  .ua {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    will-change: transform, opacity;
  }
  /* ---------------------------------------------------------------- trailing actions */
  .acts {
    position: absolute;
    inset: 0;
    display: flex;
    justify-content: flex-end;
    background: var(--accent);
  }
  .acts.danger {
    background: var(--warn);
  }
  .act {
    flex: none;
    width: 78px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0 4px;
    border: 0;
    background: none;
    color: var(--on-accent, #fff);
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    line-height: 1.15;
    text-align: center;
    -webkit-tap-highlight-color: transparent;
    transition: opacity 160ms var(--ease-out);
  }
  .act:active {
    opacity: 0.7;
  }
  .act > span,
  .ride > span {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .act.gray {
    background: color-mix(in oklch, var(--label) 42%, var(--surface));
    color: #fff;
  }
  .acts.danger .fixb {
    color: oklch(0.22 0.03 70);
  }
  .acts.full .act.gray {
    opacity: 0;
  }
  .ride {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    max-width: 100%;
    will-change: transform;
    transition: transform 220ms var(--spring-snappy, var(--ease-out));
  }
  .act:focus-visible {
    outline: 2px solid #fff;
    outline-offset: -4px;
  }
  .front {
    position: relative;
    display: flex;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 10px var(--sp-4);
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition: transform 420ms var(--spring-snappy);
    -webkit-tap-highlight-color: transparent;
  }
  .front::before {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--fill);
    opacity: 0;
    transition: opacity 200ms var(--ease-out);
    pointer-events: none;
  }
  .front:active:not(.dragging)::before {
    opacity: 1;
    transition-duration: 0ms;
  }
  .front.dragging {
    transition: none;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* the timeline rail: a hairline joining each event's dot to the next */
  .rl {
    position: absolute;
    left: calc(var(--sp-4) + 15.5px);
    top: 0;
    bottom: 0;
    width: 1px;
    background: var(--separator);
  }
  .rl.first {
    top: 28px;
  }
  .rl.last {
    bottom: auto;
    height: 28px;
  }
  /* inset separator that starts after the dot, like iOS lists */
  .sep {
    position: absolute;
    top: 0;
    left: calc(var(--sp-4) + 32px + var(--sp-3));
    right: 0;
    height: 0.5px;
    background: var(--separator);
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
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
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
  .lv-warning .lvl {
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .lv-error .lvl {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .rv {
    color: var(--label-3);
  }
  /* older than a day and still unreviewed: plain text, the amber pip carries the state */
  .front.stale .lvl {
    color: var(--label-3);
    font-weight: inherit;
  }
  .pip {
    position: absolute;
    top: 1px;
    right: -2px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--warn);
    box-shadow: 0 0 0 2px var(--surface);
  }
  .rv :global(svg) {
    vertical-align: -1px;
  }
  .time {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  /* 17 pt: regular for routine rows, semibold for problems still needing you */
  .title {
    font-size: var(--fs-body);
    font-weight: var(--w-regular, 400);
    letter-spacing: -0.01em;
    color: var(--label);
    line-height: 1.3;
    text-wrap: pretty;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .front.att .title {
    font-weight: var(--w-semibold);
  }
  .reviewed .title {
    color: var(--label-2);
  }
  /* device token + detail; the detail wraps at word boundaries to two lines (the sheet has the rest) */
  .sub {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-width: 0;
  }
  .detail {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label-2);
    text-wrap: pretty;
    overflow-wrap: break-word;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  /* device attribution token: never shrinks below its content (the detail text gives way first);
     only an extremely long name is capped, and then the name itself ellipsizes */
  .dev {
    flex: 0 0 auto;
    max-width: 72%;
    overflow: hidden;
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px 0 6px;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .dev :global(svg) {
    flex: none;
    color: var(--label-2);
  }
  .dd {
    flex: none;
    font-weight: 400;
    color: var(--label-2);
  }
  .dn {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dev.unknown {
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .dev.unknown :global(svg) {
    color: var(--warn);
  }
  @media (prefers-reduced-motion: reduce) {
    .front {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .front,
  :global([data-motion='reduce']) .ride {
    transition: none;
  }
  :global([data-motion='reduce']) .swipe.hl::after {
    animation-duration: 0.01s;
  }
</style>
