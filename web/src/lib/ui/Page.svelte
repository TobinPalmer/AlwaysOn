<!--
  Page chrome: scroll container, sticky nav bar (back button, centred title that fades in as the
  large title scrolls away, trailing actions), large title, optional pull-to-refresh / pull action.

    <Page title="System" onrefresh={reload}>
      {#snippet actions()}<Button round variant="plain" icon="ellipsis" label="More" onclick={...} />{/snippet}
      ...content...
    </Page>

  `large={false}` for detail pages that want only the inline title.
  `onpull` turns the pull-down into an action (Home opens the command bar). Tab roots with a large
  title and no onrefresh/onpull open the command bar on pull by default (`commandPull={false}` opts out).
  `leading` adds content at the left of the nav bar (after the back button, if any).
  `actions`: put round icon <Button round variant="plain" icon=… label=…>s or <AIButton>s here — the
  nav bar gives them one toolbar look (plain accent glyph, 44pt). Custom elements: class="nav-action".
  The nav bar is sticky: once the large title scrolls away it turns into a solid compact bar.
  `computerChip` (default true): on tab roots, when 2+ computers are paired, the nav bar shows the
  current computer (sidebar glyph + name; opens the computer drawer). It is left out automatically
  when the page draws its own top bar — i.e. it passes a `leading` snippet, or an empty `title` with
  `large={false}` (Assistant) — and never shows on pushed pages. `computerChip={false}` hides it.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import { nav } from '$lib/router/router.svelte.js';
  import { isIOS, haptic } from '$lib/core/haptics';
  import { rubber, spring, SPRINGS } from '$lib/core/motion';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { computers } from '$lib/core/computers.svelte.js';
  import type { IconName } from './icons';

  interface Props {
    title: string;
    /** text for the collapsed (compact) nav bar title; defaults to `title` (e.g. Home: greeting → 'Home') */
    compactTitle?: string;
    /** small grey line under the large title */
    subtitle?: string;
    large?: boolean;
    /** override the back button (default: shows when there's a page underneath) */
    back?: boolean;
    /** Page-sized background shared by the safe area, navigation and scrolling content. */
    backdrop?: Snippet;
    actions?: Snippet;
    /** left side of the nav bar (after the back button, if shown) */
    leading?: Snippet;
    /** content under the large title that scrolls with it (segmented control, search) */
    header?: Snippet;
    onrefresh?: () => Promise<unknown> | void;
    onpull?: () => void;
    pullIcon?: IconName;
    pullLabel?: string;
    /** tab roots: pull down opens the command bar when there's no onrefresh/onpull (default true) */
    commandPull?: boolean;
    /** no horizontal padding on the body (full-bleed content) */
    bleed?: boolean;
    /** tab roots with 2+ computers show the current computer's chip (opens the sidebar); false hides it.
     *  Never shown when the page brings its own top bar (`leading` snippet, or empty title + large={false}). */
    computerChip?: boolean;
    class?: string;
    children: Snippet;
  }

  let {
    title,
    compactTitle,
    subtitle,
    large = true,
    back,
    backdrop,
    actions,
    leading,
    header,
    onrefresh,
    onpull,
    pullIcon = 'search',
    pullLabel,
    commandPull = true,
    bleed = false,
    computerChip = true,
    class: cls = '',
    children,
  }: Props = $props();

  const layer = getLayer();
  const showBack = $derived(back ?? !!layer?.prevTitle);
  // pages that draw their own top bar (a `leading` snippet, or no title at all) keep it to themselves
  const ownBar = $derived(!!leading || (!large && !title));
  const showChip = $derived(computerChip && !ownBar && computers.multiple && !!layer?.entry.route.tab && !layer?.prevTitle && !showBack);
  const backLabel = $derived(layer?.prevTitle ?? 'Back');

  let scroller = $state<HTMLDivElement>();
  let scrollY = $state(0);
  let pull = $state(0); // custom (non-iOS) pull distance, px
  let refreshing = $state(false);
  let armed = $state(false);

  const collapsed = $derived(large ? scrollY > 38 : scrollY > 2);
  const effectivePull = $derived(Math.max(pull, -scrollY));
  const THRESH = 72;
  const cmdPull = $derived(commandPull && large && !onrefresh && !onpull && !!layer?.entry.route.tab && !layer?.prevTitle);
  const pullAction = $derived(onpull ?? (cmdPull ? () => overlays.openCommand('') : undefined));
  const pullText = $derived(pullLabel ?? (cmdPull ? 'Pull to ask or search' : 'Pull to search'));
  const pullable = $derived(!!(onrefresh || pullAction));

  let raf = 0;
  function onScroll() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!scroller) return;
      scrollY = scroller.scrollTop;
      if (pullable && isIOS) checkArm(-scrollY);
    });
  }

  function checkArm(d: number) {
    const a = d > THRESH;
    if (a !== armed) {
      armed = a;
      if (a) haptic('light');
    }
  }

  // ----- pull handling -----
  // iOS: native rubber band gives negative scrollTop; we read it and fire on touchend.
  // Elsewhere: translate the content ourselves while at the top.
  let ty = -1;
  let pulling = false;
  let anim: { cancel: () => unknown } | null = null;

  function touchstart(e: TouchEvent) {
    if (e.target instanceof Element && e.target.closest('[data-android-touch]')) {
      ty = -1;
      return;
    }
    if (!pullable || refreshing || !scroller) return;
    ty = scroller.scrollTop <= 0 ? e.touches[0].clientY : -1;
    pulling = false;
  }
  function touchmove(e: TouchEvent) {
    if (ty < 0 || isIOS || !scroller) return;
    const dy = e.touches[0].clientY - ty;
    if (dy > 0 && scroller.scrollTop <= 0) {
      pulling = true;
      anim?.cancel();
      pull = rubber(dy, 600, 0.55);
      checkArm(pull);
      if (e.cancelable) e.preventDefault();
    } else if (pulling) {
      pull = 0;
    }
  }
  async function touchend() {
    if (ty < 0) return;
    ty = -1;
    const fire = armed;
    armed = false;
    if (!isIOS) {
      const from = pull;
      pulling = false;
      anim = spring({ from, to: fire && onrefresh ? 56 : 0, ...SPRINGS.snappy, onUpdate: (v) => (pull = v) });
    }
    if (!fire) return;
    if (pullAction && !onrefresh) {
      haptic('medium');
      pullAction();
      return;
    }
    if (onrefresh) {
      refreshing = true;
      try {
        await Promise.all([onrefresh(), new Promise((r) => setTimeout(r, 600))]);
      } finally {
        refreshing = false;
        haptic('success');
        if (!isIOS) anim = spring({ from: pull, to: 0, ...SPRINGS.smooth, onUpdate: (v) => (pull = v) });
      }
    }
  }

  $effect(() => {
    const el = scroller;
    if (!el) return;
    el.addEventListener('touchmove', touchmove, { passive: false });
    return () => el.removeEventListener('touchmove', touchmove);
  });

  /** Scroll to top (tab re-tap at root). */
  export function scrollTop() {
    scroller?.scrollTo({ top: 0, behavior: 'smooth' });
  }
</script>

<div class="page {cls}" class:immersive={!!backdrop}>
  {@render backdrop?.()}
  <header class="nav" class:collapsed class:solid={collapsed}>
    <div class="nav-bg" aria-hidden="true"></div>
    <div class="nav-row">
      <div class="lead">
        {#if showBack}
          <button class="backbtn" onclick={() => { haptic('tick'); nav.back(); }} aria-label="Back to {backLabel}">
            <Icon name="chevron-left" size={24} stroke={2.4} />
            <span class="backlbl">{backLabel}</span>
          </button>
        {/if}
        {#if showChip}
          <button class="pcchip" onclick={() => { haptic('tick'); computers.drawer = true; }} aria-label="{computers.active?.name ?? 'Computer'}. Switch computer" aria-haspopup="dialog">
            <Icon name="sidebar" size={20} stroke={1.9} />
            <span class="pcname">{computers.active?.name ?? ''}</span>
          </button>
        {/if}
        {#if leading}{@render leading()}{/if}
      </div>
      <!-- svelte-ignore a11y_hidden -->
      <h2 class="ntitle" class:show={!large || collapsed} aria-hidden={large ? 'true' : undefined}>{compactTitle || title}</h2>
      <div class="trail">
        {#if actions}{@render actions()}{/if}
      </div>
    </div>
  </header>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="scroller"
    bind:this={scroller}
    onscroll={onScroll}
    ontouchstart={touchstart}
    ontouchend={touchend}
    ontouchcancel={touchend}
    data-page-scroller
  >
    {#if pullable}
      <div class="ptr" style="--pull-offset:{(isIOS ? -1 : 1) * Math.min(effectivePull, 72) / 2 - 34}px" aria-hidden={!refreshing}>
        {#if refreshing}
          <Spinner size={22} />
        {:else if onrefresh}
          <span class="ptr-spin" style="opacity:{Math.min(1, effectivePull / THRESH)};transform:rotate({effectivePull * 3}deg)">
            <Spinner size={22} />
          </span>
        {:else}
          <span class="ptr-hint" class:armed style="opacity:{Math.min(1, effectivePull / THRESH)}">
            <Icon name={pullIcon} size={18} stroke={2.2} />
            <span>{pullText}</span>
          </span>
        {/if}
      </div>
    {/if}

    <div class="content" style={pull ? `transform:translateY(${pull}px)` : ''}>
      {#if large}
        <div class="large">
          <h1 class="ltitle">{title}</h1>
          {#if subtitle}<p class="lsub">{subtitle}</p>{/if}
        </div>
      {/if}
      {#if header}<div class="pheader">{@render header()}</div>{/if}
      <div class="body" class:bleed>
        {@render children()}
      </div>
    </div>
  </div>
</div>

<style>
  .page {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--bg-grouped);
  }
  .scroller {
    flex: 1;
    min-height: 0;
    position: relative;
    overflow-y: auto;
    overflow-x: hidden;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-y: contain;
    background: var(--bg-grouped);
    scrollbar-width: none;
    /* keep focused / scrolled-into-view content clear of the nav edge and the floating tab bar */
    scroll-padding-top: 8px;
    scroll-padding-bottom: calc(var(--tabbar-inset) + 16px);
  }
  .scroller::-webkit-scrollbar {
    display: none;
  }

  /* ----- nav bar ----- */
  .nav {
    flex: none;
    position: relative;
    z-index: var(--z-nav);
    isolation: isolate;
    padding-top: var(--safe-top);
    background: var(--bg-grouped);
  }
  /* Keep scrolled content out of the status area behind a solid navigation bar with no blur. */
  .nav-bg {
    position: absolute;
    inset: 0;
    background: var(--bg-grouped);
    opacity: 1;
    box-shadow: 0 0.5px 0 transparent;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .nav.solid .nav-bg {
    box-shadow: 0 0.5px 0 var(--separator);
  }
  .immersive > .nav,
  .immersive > .nav > .nav-bg,
  .immersive > .scroller {
    background: transparent;
    box-shadow: none;
  }
  .nav-row {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    height: var(--nav-h);
    padding: 0 calc(var(--margin-r) - 8px) 0 calc(var(--margin) - 8px);
  }
  .lead {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .trail {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 0;
  }
  /* One toolbar icon-button look for every page: a plain accent glyph on a 44pt target. Round
     <Button>s (any variant), <AIButton>s and anything with class="nav-action" all render alike;
     text buttons (Edit / Done) keep their plain text style. */
  .trail :global(:is(.btn:has(> .inner.round), .ai-btn, .nav-action)) {
    width: 44px !important;
    height: 44px !important;
    padding: 0 !important;
    display: inline-grid !important;
    place-items: center;
    border-radius: 50%;
    background: none !important;
    color: var(--accent) !important;
  }
  .trail :global(:is(.btn:has(> .inner.round), .ai-btn, .nav-action) svg) {
    width: 22px;
    height: 22px;
  }
  .trail :global(.ai-btn .glyph) {
    width: auto;
    height: auto;
    background: none;
  }
  .trail :global(.btn.disabled:has(> .inner.round)) {
    color: var(--label-4) !important;
    opacity: 1;
  }
  /* current computer (multi-computer): sidebar glyph + name, accent like a bar button */
  .pcchip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    height: 44px;
    padding: 0 8px;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-body);
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .pcchip:active {
    opacity: 0.45;
  }
  .pcchip :global(svg) {
    flex: none;
  }
  .pcname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .backbtn {
    display: flex;
    align-items: center;
    gap: 0;
    height: 44px;
    padding: 0 8px 0 0;
    margin-left: -2px;
    color: var(--accent);
    font-size: var(--fs-body);
    min-width: 0;
    max-width: 100%;
  }
  .backbtn:active {
    opacity: 0.5;
  }
  .backlbl {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-left: -3px;
  }
  .ntitle {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: -0.014em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 52vw;
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .ntitle.show {
    opacity: 1;
    transform: none;
  }

  /* ----- large title ----- */
  .large {
    padding: 2px var(--margin-r) 10px var(--margin);
  }
  .ltitle {
    font-size: var(--fs-large);
    line-height: 1.206;
    font-weight: var(--w-bold);
    letter-spacing: -0.022em;
  }
  .lsub {
    margin-top: 2px;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .pheader {
    padding: 0 var(--margin-r) 12px var(--margin);
  }
  .body {
    padding: 4px var(--margin-r) calc(var(--tabbar-inset) + 16px) var(--margin);
  }
  .body.bleed {
    padding-left: 0;
    padding-right: 0;
  }

  /* ----- pull indicator ----- */
  .ptr {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0;
    display: flex;
    justify-content: center;
    pointer-events: none;
    z-index: 2;
  }
  .ptr > * {
    /* iOS moves the whole scroll container during rubber-banding. Counter half that movement
       so the indicator stays in the space above the title, as it does with the custom pull. */
    margin-top: var(--pull-offset);
  }
  .ptr-hint {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--bg-grouped);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      scale var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .ptr-hint.armed {
    background: var(--accent-soft);
    color: var(--accent);
    scale: 1.06;
  }
  .content {
    will-change: auto;
  }
</style>
