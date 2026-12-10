<!--
  One timeline event. Swipe right → Mark reviewed (attention events), swipe left → Explain; a full
  swipe past the threshold commits with a haptic. Long-press / right-click opens the context menu.
  Tap opens the detail sheet. Only transform/opacity animate.
-->
<script lang="ts">
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { ago, timeOfDay } from '$lib/core/format';
  import { deviceIcon, src, type Ev } from './model';

  interface Props {
    e: Ev;
    now: number;
    /** warning/error not yet reviewed */
    attention: boolean;
    reviewed: boolean;
    canExplain: boolean;
    highlight?: boolean;
    /** position in its day group (rail + separators) */
    first?: boolean;
    last?: boolean;
    menu: MenuItem[];
    onopen: () => void;
    onreview: () => void;
    onexplain: () => void;
  }
  let { e, now, attention, reviewed, canExplain, highlight = false, first = false, last = false, menu, onopen, onreview, onexplain }: Props = $props();

  const s = $derived(src(e.source));
  const showDevice = $derived(!!e.device && !e.title.startsWith(e.device.name));
  const when = $derived(now - e.ts < 60_000 ? 'Now' : now - e.ts < 3_600_000 ? ago(e.ts, now) : timeOfDay(e.ts));
  const lvl = $derived(e.level === 'error' ? 'Problem' : e.level === 'warning' ? 'Needs attention' : '');

  // ------------------------------------------------------------------ swipe
  const COMMIT = 92;
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state(false);
  let sx = 0;
  let sy = 0;
  let axis: 'x' | 'y' | null = null;
  let suppress = false;
  let width = 360;

  const canRight = $derived(attention);
  const canLeft = $derived(canExplain);

  function down(ev: PointerEvent) {
    if (ev.button !== 0) return;
    sx = ev.clientX;
    sy = ev.clientY;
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
    let nx = dx;
    if (nx > 0 && !canRight) nx = rubber(nx, 200, 0.25);
    else if (nx < 0 && !canLeft) nx = -rubber(-nx, 200, 0.25);
    else if (Math.abs(nx) > width * 0.6) nx = Math.sign(nx) * (width * 0.6 + rubber(Math.abs(nx) - width * 0.6, width));
    x = nx;
    const nowArmed = (nx > 0 ? canRight : canLeft) && Math.abs(nx) >= COMMIT;
    if (nowArmed !== armed) {
      armed = nowArmed;
      haptic(nowArmed ? 'select' : 'tick');
    }
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    dragging = false;
    const commit = armed;
    const dir = x > 0 ? 'right' : 'left';
    armed = false;
    x = 0;
    if (!commit) return;
    if (dir === 'right') onreview();
    else {
      haptic('light');
      onexplain();
    }
  }
  function click() {
    if (suppress) return;
    haptic('tick');
    onopen();
  }
  function key(ev: KeyboardEvent) {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      onopen();
    } else if ((ev.key === 'r' || ev.key === 'R') && attention) onreview();
  }

  const progress = $derived(Math.min(1, Math.abs(x) / COMMIT));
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
      class:reviewed={reviewed && e.level !== 'info' && e.level !== 'success'}
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label="{s.label}: {e.rawTitle}{lvl && !reviewed ? `, ${lvl}` : ''}, {when}"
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
        <span class="dot tint-{reviewed && e.tint !== 'neutral' && (e.level === 'warning' || e.level === 'error') ? 'neutral' : e.tint}">
          <Icon name={e.icon} size={16} stroke={2} />
        </span>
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
          <span class="sub">
            {#if showDevice && e.device}
              <span class="dev" class:unknown={e.device.kind === 'unknown'}>
                <Icon name={deviceIcon(e.device.kind)} size={12} stroke={2.2} />
                <span class="dd">{e.device.dir === 'to' ? 'to' : e.device.dir === 'on' ? 'on' : 'from'}</span>
                {e.device.kind === 'unknown' ? `Unknown · ${e.device.name}` : e.device.name}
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
  .rv :global(svg) {
    vertical-align: -1px;
  }
  .time {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .title {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.3;
    text-wrap: pretty;
  }
  .reviewed .title {
    color: var(--label-2);
  }
  .sub {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 8px;
    min-width: 0;
  }
  .detail {
    min-width: 0;
    flex: 1 1 140px;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  /* device attribution token */
  .dev {
    flex: none;
    align-self: center;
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
    color: var(--label-2);
  }
  .dd {
    font-weight: 400;
    color: var(--label-2);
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
  :global([data-motion='reduce']) .front {
    transition: none;
  }
  :global([data-motion='reduce']) .swipe.hl::after {
    animation-duration: 0.01s;
  }
</style>
