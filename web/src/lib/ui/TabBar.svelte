<!--
  Floating capsule tab bar with a sliding selection pill. Re-tapping the active tab pops to its
  root, or scrolls to the top when already there. Long-press anywhere on the bar → a sparkle pops
  out of the finger and the command bar opens (ask / search / jump anywhere); a one-time coach mark
  teaches the gesture. Selected tabs swap to a filled glyph with identical geometry (no weight jump).
  Live badges: More shows the single "needs attention" count (unread alerts + security updates,
  see pages/core/settings/inbox.svelte.ts — the same number More's Alerts row shows) as a red badge,
  or a quiet dot when only routine updates are pending; hidden entirely with Settings › Notifications
  › Tab Badge off. Miner gets a dot when it's stopped or overheating. A long-press swallows the click
  that follows so the tab under the finger doesn't also activate.
  Keyboard: one tab stop (roving tabindex); Left/Right/Home/End move focus, Enter/Space opens.
  Presentation: `tabbar.setMode('hidden' | 'minimized' | 'visible')` / `tabbar.request(mode)` from
  ./tabbar.svelte.ts; the legacy html[data-ao-tabs] attribute still works.
-->
<script lang="ts">
  import { nav, TABS } from '$lib/router/router.svelte.js';
  import { tabbar } from './tabbar.svelte.js';
  import { attention, inbox } from '$pages/core/settings/inbox.svelte.js';
  import type { TabId } from '$lib/router/routes';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import CoachMark, { markCoach } from './CoachMark.svelte';
  import type { IconName } from './icons';
  import { longpress } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { hub, topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { MinerStatus } from '$lib/types/miner';

  const COACH = 'tabbar-longpress';
  const index = $derived(Math.max(0, TABS.findIndex((t) => t.id === nav.activeTab)));

  // live badges (only subscribe when the PC has the feature)
  const pkgT = topic<PackagesTopic>('packages');
  const minerT = topic<MinerStatus>('miner');
  const pkg = $derived(caps.known && !caps.has('packages') ? undefined : pkgT.value);
  const updates = $derived(pkg?.total_updates ?? 0);
  /** the one "needs attention" number (unread alerts + security updates) gets the red badge */
  const need = $derived(attention(pkg));
  // keep the alert count fresh app-wide (coalesced; re-checked whenever the link comes back)
  $effect(() => {
    if (hub.status === 'live') void inbox.refresh();
  });
  $effect(() => inbox.watch());
  const badgeOn = $derived(settings.notifications.tabBadge !== false);
  const minerAlert = $derived.by((): { level: 'bad' | 'warn'; label: string } | null => {
    if (caps.known && !caps.has('miner')) return null;
    const m = minerT.value;
    if (!m) return null;
    const th = m.thermal?.state;
    if (m.state === 'failed') return { level: 'bad', label: 'miner failed' };
    if (m.state === 'cooling' || th === 'stopped' || th === 'cooling') return { level: 'bad', label: 'miner overheating' };
    if (th === 'reducing') return { level: 'warn', label: 'miner throttled for heat' };
    if (m.state === 'stopped' || m.state === 'paused') return { level: 'warn', label: `miner ${m.state}` };
    return null;
  });

  const filled: Record<TabId, IconName> = {
    home: 'home-fill',
    control: 'control-fill',
    miner: 'miner-fill',
    assistant: 'assistant-fill',
    more: 'more-fill',
  };

  function ariaLabel(id: TabId, title: string) {
    if (id === 'more' && badgeOn) {
      if (need.total) return `${title}, ${need.total} need${need.total === 1 ? 's' : ''} attention: ${need.summary}`;
      if (updates) return `${title}, ${updates} update${updates === 1 ? '' : 's'} available`;
    }
    if (id === 'miner' && minerAlert && badgeOn) return `${title}, ${minerAlert.label}`;
    return title;
  }

  // A long-press opens the command bar; the pointerup that ends it must not also select the tab.
  let suppressClick = false;
  function swallow(e: MouseEvent) {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopPropagation();
  }

  function select(id: TabId) {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (id === nav.activeTab && nav.depth === 0) {
      document
        .querySelector<HTMLElement>(`.tab[data-tab="${id}"] .layer:last-of-type [data-page-scroller]`)
        ?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    nav.tab(id);
  }

  // ── roving tabindex: one tab stop; arrows / Home / End move focus between tabs ──
  let list = $state<HTMLElement>();
  let focusIdx = $state(-1); // -1 = follow the selected tab
  const stop = $derived(focusIdx >= 0 ? focusIdx : index);
  const items = () => [...(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
  $effect(() => {
    void TABS.length;
    items().forEach((el, i) => (el.tabIndex = i === stop ? 0 : -1));
  });
  $effect(() => {
    void nav.activeTab;
    focusIdx = -1;
  });
  function onKeydown(e: KeyboardEvent) {
    const n = TABS.length;
    const next = e.key === 'ArrowRight' ? (stop + 1) % n : e.key === 'ArrowLeft' ? (stop - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    focusIdx = next;
    items()[next]?.focus();
  }
  function onFocusout(e: FocusEvent) {
    if (!list?.contains(e.relatedTarget as Node | null)) focusIdx = -1;
  }

  const mode = $derived(tabbar.mode);

  let bar = $state<HTMLElement>();
  let spark = $state<{ x: number; k: number } | null>(null);
  function summon(e: PointerEvent) {
    const r = bar?.getBoundingClientRect();
    spark = { x: r ? e.clientX - r.left : 0, k: (spark?.k ?? 0) + 1 };
    suppressClick = true;
    // if no click follows (touch long-press often fires none), clear on the next press
    addEventListener('pointerdown', () => (suppressClick = false), { once: true, capture: true });
    haptic('medium');
    markCoach(COACH);
    setTimeout(() => overlays.openCommand(''), 140);
    setTimeout(() => (spark = null), 700);
  }
</script>

{#if mode !== 'hidden'}
  <div class="home-inset" aria-hidden="true"></div>
{/if}

<nav
  class="tabbar material"
  data-mode={mode}
  aria-label="Tabs"
  aria-hidden={mode === 'hidden' || undefined}
  inert={mode === 'hidden'}
  style="--i:{index};--n:{TABS.length}"
  bind:this={bar}
  use:longpress={summon}
  onclickcapture={swallow}
>
  <span class="pill" aria-hidden="true"></span>
  {#if spark}
    {#key spark.k}
      <span class="spark" style="left:{spark.x}px" aria-hidden="true"><Icon name="sparkle" size={26} stroke={2} /></span>
    {/key}
  {/if}
  <div class="items" role="tablist" aria-orientation="horizontal" tabindex="-1" bind:this={list} onkeydown={onKeydown} onfocusout={onFocusout}>
    {#each TABS as t (t.id)}
      {@const sel = nav.activeTab === t.id}
      <Pressable class="tabitem {sel ? 'sel' : ''}" role="tab" selected={sel} haptic="select" label={ariaLabel(t.id, t.title)} onclick={() => select(t.id)}>
        <span class="ic">
          <Icon name={sel ? filled[t.id] : t.icon} size={23} stroke={1.85} />
          {#if t.id === 'more' && badgeOn && (need.total || updates)}
            {#if need.total}
              {#key need.total}<span class="badge" aria-hidden="true">{need.total > 99 ? '99+' : need.total}</span>{/key}
            {:else}
              <span class="dot info" aria-hidden="true"></span>
            {/if}
          {:else if t.id === 'miner' && minerAlert && badgeOn}
            <span class="dot {minerAlert.level}" aria-hidden="true"></span>
          {/if}
        </span>
        <span class="lbl">{t.title}</span>
      </Pressable>
    {/each}
  </div>
</nav>

{#if bar}
  <CoachMark
    id={COACH}
    anchor={bar}
    icon="sparkle"
    title="Ask or jump anywhere"
    body="Touch and hold the tab bar to search every page, run quick actions or ask Gemini."
    action="Try It"
    onaction={() => overlays.openCommand('')}
    delay={1800}
  />
{/if}

<style>
  .home-inset {
    position: fixed;
    inset: auto 0 0;
    height: env(safe-area-inset-bottom, 0px);
    z-index: calc(var(--z-tabbar) - 1);
    background: var(--bg-grouped);
    pointer-events: none;
  }
  .tabbar {
    position: fixed;
    left: 50%;
    bottom: var(--tabbar-bottom);
    z-index: var(--z-tabbar);
    width: min(calc(100% - 2 * 14px), 440px);
    height: var(--tabbar-h);
    transform: translateX(-50%);
    border-radius: var(--r-pill);
    box-shadow:
      var(--shadow-float),
      inset 0 0 0 0.5px var(--hairline);
    padding: 4px;
    transition:
      transform var(--dur-spring-snappy) var(--spring-snappy),
      opacity var(--dur-ui) var(--ease-out);
  }
  /* Thicker than the shared .material: content scrolling underneath must never stay legible
     between the labels (~94% fill + 20px blur — Chromium skips ≥24px on short bars, saturate 180%). */
  @supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
    .tabbar.material {
      background: color-mix(in oklch, var(--material-solid) 94%, transparent);
      -webkit-backdrop-filter: blur(20px) saturate(180%);
      backdrop-filter: blur(20px) saturate(180%);
    }
  }
  .tabbar[data-mode='hidden'] {
    transform: translateX(-50%) translateY(calc(100% + var(--tabbar-bottom) + 16px));
    opacity: 0;
    pointer-events: none;
  }
  .tabbar[data-mode='minimized'] {
    transform: translateX(-50%) translateY(10px) scale(0.84);
  }
  .tabbar[data-mode='minimized'] .lbl {
    opacity: 0;
  }
  .tabbar[data-mode='minimized'] .ic {
    transform: translateY(7px);
  }
  .items {
    position: relative;
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, 1fr));
    height: 100%;
  }
  .pill {
    position: absolute;
    top: 4px;
    bottom: 4px;
    left: 4px;
    width: calc((100% - 8px) / var(--n));
    border-radius: var(--r-pill);
    background: var(--fill);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  :global(.tabitem) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    min-width: 0;
    border-radius: var(--r-pill);
    color: var(--label-2);
    transition: color var(--dur-ui) var(--ease-out);
  }
  :global(.tabitem.sel) {
    color: var(--accent);
  }
  .ic {
    position: relative;
    display: grid;
    place-items: center;
    height: 26px;
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  :global(.tabitem[data-pressed]) .ic {
    transform: scale(0.88);
  }
  /* Badges sit on the glyph's top-right corner (pushed up and out so only the corner is covered),
     ringed in the bar's own fill so they read as cut out of the glyph. */
  .badge {
    position: absolute;
    top: -2px;
    left: calc(100% - 6px);
    translate: 0 -40%;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: var(--r-pill);
    background: var(--bad);
    color: #fff;
    font-size: 11px;
    font-weight: var(--w-semibold);
    line-height: 18px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    box-shadow: 0 0 0 2px var(--material-solid);
    animation: badge-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .dot {
    position: absolute;
    top: -2px;
    left: calc(100% - 5px);
    translate: 0 -30%;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--material-solid);
    animation: badge-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .dot.bad {
    background: var(--bad);
  }
  .dot.warn {
    background: var(--warn);
  }
  .dot.info {
    width: 8px;
    height: 8px;
    top: -1px;
    background: var(--accent);
  }
  @keyframes badge-in {
    from {
      transform: scale(calc(1 - var(--dur-move)));
    }
  }
  .spark {
    position: absolute;
    top: 0;
    width: 48px;
    height: 48px;
    margin: -24px 0 0 -24px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: 0 6px 20px color-mix(in oklch, var(--accent) 45%, transparent);
    pointer-events: none;
    z-index: 2;
    animation: spark-up 640ms var(--ease-out) both;
  }
  @keyframes spark-up {
    0% {
      opacity: 0;
      transform: translateY(20px) scale(0.3) rotate(-40deg);
    }
    45% {
      opacity: 1;
      transform: translateY(calc(-34px * var(--dur-move))) scale(1.08) rotate(0deg);
    }
    100% {
      opacity: 0;
      transform: translateY(calc(-60px * var(--dur-move))) scale(0.9);
    }
  }
  .lbl {
    max-width: 100%;
    padding: 0 2px;
    /* 11px floor, grows with the root text size, capped so five labels still fit */
    font-size: clamp(11px, 0.6875rem, 13px);
    font-weight: var(--w-semibold);
    letter-spacing: 0.005em;
    line-height: 1.15;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  :global([data-motion='reduce']) .pill,
  :global([data-motion='reduce']) .ic,
  :global([data-motion='reduce']) .lbl,
  :global([data-motion='reduce']) .tabbar {
    transition: none;
  }
  :global([data-motion='reduce']) .spark {
    animation: none;
    opacity: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    .pill,
    .ic,
    .lbl,
    .tabbar {
      transition: none;
    }
    .spark {
      animation: none;
      opacity: 0;
    }
  }
</style>
