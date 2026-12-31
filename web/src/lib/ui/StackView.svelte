<!--
  Renders every visited tab and its navigation stack. Pages stay mounted (scroll position and state
  survive). Push/pop animate like UINavigationController; drag from the left edge to go back.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { nav, TABS, type Entry } from '$lib/router/router.svelte.js';
  import type { TabId } from '$lib/router/routes';
  import { settings } from '$lib/core/settings.svelte.js';
  import { VelocityTracker } from '$lib/core/motion';
  import { haptic, isIOS } from '$lib/core/haptics';
  import Layer from './Layer.svelte';

  let root = $state<HTMLDivElement>();
  /** key of a non-top layer that must stay visible (being revealed by an animation/gesture) */
  let reveal = $state<number | null>(null);
  let fadingTab = $state<TabId | null>(null);

  const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
  const PARALLAX = 0.3;

  function layers(tab: TabId): { entry: Entry; prevTitle: string | null; leaving: boolean }[] {
    const s = nav.stacks[tab];
    const out = s.map((e, i) => ({ entry: e, prevTitle: i > 0 ? s[i - 1].route.title : null, leaving: false }));
    if (tab === nav.activeTab && nav.leaving) {
      out.push({ entry: nav.leaving, prevTitle: s[s.length - 1]?.route.title ?? null, leaving: true });
    }
    return out;
  }

  const el = (key: number) => root?.querySelector<HTMLElement>(`.layer[data-key="${key}"]`) ?? null;
  const dimOf = (layer: HTMLElement | null) => layer?.querySelector<HTMLElement>(':scope > .dim') ?? null;

  function clear(...els: (HTMLElement | null)[]) {
    for (const e of els) {
      if (!e) continue;
      e.getAnimations().forEach((a) => a.cancel());
      // Cancel before clearing the inline value. WebKit can otherwise keep the
      // animation's composited surface alive for a frame and leave text in the
      // navigation bar looking soft after an interrupted transition.
      e.style.transform = '';
      const d = dimOf(e);
      if (d) {
        d.getAnimations().forEach((a) => a.cancel());
        d.style.opacity = '';
      }
    }
  }

  let animating: Animation[] = [];
  let transitionSerial = 0;
  function finishRunning() {
    // A new navigation can interrupt a push/pop. Finishing an animation with
    // `fill: forwards` leaves its transform applied, which is especially prone
    // to stale blurred compositing on iOS. Cancel and clear every layer instead.
    for (const a of animating) a.cancel();
    animating = [];
    clear(...Array.from(root?.querySelectorAll<HTMLElement>('.layer') ?? []));
  }

  $effect(() => {
    const ev = nav.event;
    if (!ev) return;
    void run(ev);
  });

  async function run(ev: NonNullable<typeof nav.event>) {
    const serial = ++transitionSerial;
    const reduce = settings.reducedMotion;
    if (ev.type === 'tab') {
      finishRunning();
      reveal = null;
      fadingTab = ev.to;
      await tick();
      const t = root?.querySelector<HTMLElement>(`.tab[data-tab="${ev.to}"]`);
      t?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduce ? 100 : 160, easing: 'ease-out' }).finished.finally(() => {
        if (fadingTab === ev.to) fadingTab = null;
      });
      return;
    }
    if (ev.type === 'replace') return;
    if (ev.type === 'push') {
      finishRunning();
      reveal = ev.from.key;
      await tick();
      const top = el(ev.to.key);
      const under = el(ev.from.key);
      if (!top) return;
      const dur = reduce ? 200 : 440;
      const anims: Animation[] = reduce
        ? [top.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: 'ease-out' })]
        : [
            top.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], { duration: dur, easing: EASE }),
            ...(under
              ? [
                  under.animate([{ transform: 'translateX(0)' }, { transform: `translateX(-${PARALLAX * 100}%)` }], { duration: dur, easing: EASE }),
                  dimOf(under)!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: EASE }),
                ]
              : []),
          ];
      animating = anims;
      await Promise.allSettled(anims.map((a) => a.finished));
      if (serial !== transitionSerial) return;
      clear(top, under);
      animating = [];
      if (reveal === ev.from.key) reveal = null;
      return;
    }
    // pop
    if (ev.gesture) {
      reveal = null;
      await tick();
      clear(el(ev.to.key));
      return;
    }
    finishRunning();
    reveal = ev.to.key;
    await tick();
    const leaving = el(ev.from.key);
    const under = el(ev.to.key);
    if (!leaving) {
      nav.finishLeave();
      reveal = null;
      return;
    }
    const dur = reduce ? 180 : 400;
    const anims: Animation[] = reduce
      ? [leaving.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing: 'ease-out', fill: 'forwards' })]
      : [
          leaving.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], { duration: dur, easing: EASE, fill: 'forwards' }),
          ...(under
            ? [
                under.animate([{ transform: `translateX(-${PARALLAX * 100}%)` }, { transform: 'translateX(0)' }], { duration: dur, easing: EASE }),
                dimOf(under)!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing: EASE }),
              ]
            : []),
        ];
    animating = anims;
    await Promise.allSettled(anims.map((a) => a.finished));
    if (serial !== transitionSerial) return;
    clear(leaving, under);
    animating = [];
    nav.finishLeave();
    if (reveal === ev.to.key) reveal = null;
  }

  // ----- interactive edge swipe back -----
  const standalone =
    typeof window !== 'undefined' &&
    ((navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches);
  const gestureEnabled = !isIOS || standalone; // iOS Safari tabs have their own edge swipe

  let g: {
    x0: number;
    y0: number;
    w: number;
    top: HTMLElement;
    under: HTMLElement | null;
    dx: number;
    decided: boolean;
    vt: VelocityTracker;
  } | null = null;

  function apply(dx: number) {
    if (!g) return;
    const p = Math.max(0, Math.min(1, dx / g.w));
    g.top.style.transform = `translateX(${dx}px)`;
    if (g.under) {
      g.under.style.transform = `translateX(${-PARALLAX * g.w * (1 - p)}px)`;
      const d = dimOf(g.under);
      if (d) d.style.opacity = String(1 - p);
    }
  }

  function tstart(e: TouchEvent) {
    if (e.target instanceof Element && e.target.closest('[data-android-touch]')) return;
    if (!gestureEnabled || nav.depth === 0 || nav.leaving || e.touches.length > 1) return;
    const t = e.touches[0];
    if (t.clientX > 24) return;
    const s = nav.stack;
    const top = el(s[s.length - 1].key);
    if (!top) return;
    transitionSerial++;
    finishRunning();
    g = { x0: t.clientX, y0: t.clientY, w: root!.clientWidth, top, under: null, dx: 0, decided: false, vt: new VelocityTracker() };
    g.vt.add(t.clientX, t.clientY);
  }

  async function tmove(e: TouchEvent) {
    if (!g) return;
    const t = e.touches[0];
    const dx = t.clientX - g.x0;
    const dy = t.clientY - g.y0;
    if (!g.decided) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        g = null;
        return;
      }
      if (dx < 6) return;
      g.decided = true;
      const s = nav.stack;
      reveal = s[s.length - 2].key;
      await tick();
      if (!g) return;
      g.under = el(s[s.length - 2].key);
    }
    if (e.cancelable) e.preventDefault();
    g.dx = Math.max(0, dx);
    g.vt.add(t.clientX, t.clientY);
    apply(g.dx);
  }

  function tend() {
    if (!g) return;
    const cur = g;
    g = null;
    if (!cur.decided) return;
    const v = cur.vt.velocity.x;
    const commit = cur.dx > cur.w * 0.4 || (v > 350 && cur.dx > 20);
    const target = commit ? cur.w : 0;
    const remaining = Math.abs(target - cur.dx);
    const dur = Math.max(160, Math.min(380, (remaining / Math.max(600, Math.abs(v))) * 1000));
    const p0 = cur.dx / cur.w;
    const opts: KeyframeAnimationOptions = { duration: dur, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)', fill: 'forwards' };
    const a1 = cur.top.animate([{ transform: `translateX(${cur.dx}px)` }, { transform: `translateX(${target}px)` }], opts);
    const anims = [a1];
    if (cur.under) {
      anims.push(
        cur.under.animate(
          [{ transform: `translateX(${-PARALLAX * cur.w * (1 - p0)}px)` }, { transform: `translateX(${commit ? 0 : -PARALLAX * cur.w}px)` }],
          opts,
        ),
      );
      const d = dimOf(cur.under);
      if (d) anims.push(d.animate([{ opacity: 1 - p0 }, { opacity: commit ? 0 : 1 }], opts));
    }
    Promise.allSettled(anims.map((a) => a.finished)).then(() => {
      if (commit) {
        haptic('tick');
        nav.back(true);
        // the top layer unmounts on the pop; reset the revealed one once the stack has updated
        setTimeout(() => clear(cur.under), 60);
      } else {
        clear(cur.top, cur.under);
        reveal = null;
      }
    });
  }

  $effect(() => {
    const r = root;
    if (!r) return;
    r.addEventListener('touchmove', tmove, { passive: false });
    return () => r.removeEventListener('touchmove', tmove);
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="stack" bind:this={root} ontouchstart={tstart} ontouchend={tend} ontouchcancel={tend}>
  {#each TABS as t (t.id)}
    {#if nav.visited[t.id]}
      {@const ls = layers(t.id)}
      {@const topIdx = ls.filter((l) => !l.leaving).length - 1}
      <div class="tab" class:active={nav.activeTab === t.id} data-tab={t.id} aria-hidden={nav.activeTab !== t.id}>
        {#each ls as l, i (l.entry.key)}
          {@const isTop = i === topIdx}
          <div
            class="layer"
            class:pushed={i > 0}
            class:hidden={!isTop && !l.leaving && reveal !== l.entry.key}
            data-key={l.entry.key}
            inert={(!isTop && !l.leaving) || l.leaving ? true : undefined}
          >
            <Layer entry={l.entry} prevTitle={l.prevTitle} active={nav.activeTab === t.id && isTop} />
            <div class="dim" aria-hidden="true"></div>
          </div>
        {/each}
      </div>
    {/if}
  {/each}
</div>

<style>
  .stack {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: var(--bg-grouped);
  }
  .tab {
    position: absolute;
    inset: 0;
    visibility: hidden;
  }
  .tab.active {
    visibility: visible;
  }
  .layer {
    position: absolute;
    inset: 0;
    background: var(--bg-grouped);
    contain: layout style;
  }
  .layer.pushed {
    box-shadow: -12px 0 32px -8px oklch(0 0 0 / 0.28);
  }
  .layer.hidden {
    visibility: hidden;
  }
  .dim {
    position: absolute;
    inset: 0;
    background: oklch(0 0 0 / 0.14);
    opacity: 0;
    pointer-events: none;
    z-index: 100;
  }
  :global([data-theme='dark']) .dim {
    background: oklch(0 0 0 / 0.42);
  }
</style>
