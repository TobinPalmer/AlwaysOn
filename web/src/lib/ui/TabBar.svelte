<!--
  Floating capsule tab bar with a sliding selection pill. Re-tapping the active tab pops to its
  root, or scrolls to the top when already there. Long-press anywhere on the bar → a sparkle pops
  out of the finger and the command bar opens (ask / search / jump anywhere).
-->
<script lang="ts">
  import { nav, TABS } from '$lib/router/router.svelte';
  import type { TabId } from '$lib/router/routes';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import { longpress } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import { overlays } from '$lib/core/overlays.svelte';

  const index = $derived(Math.max(0, TABS.findIndex((t) => t.id === nav.activeTab)));

  function select(id: TabId) {
    if (id === nav.activeTab && nav.depth === 0) {
      document
        .querySelector<HTMLElement>(`.tab[data-tab="${id}"] .layer:last-of-type [data-page-scroller]`)
        ?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    nav.tab(id);
  }

  let bar = $state<HTMLElement>();
  let spark = $state<{ x: number; k: number } | null>(null);
  function summon(e: PointerEvent) {
    const r = bar?.getBoundingClientRect();
    spark = { x: r ? e.clientX - r.left : 0, k: (spark?.k ?? 0) + 1 };
    haptic('medium');
    setTimeout(() => overlays.openCommand(''), 140);
    setTimeout(() => (spark = null), 700);
  }
</script>

<nav class="tabbar material" aria-label="Tabs" style="--i:{index};--n:{TABS.length}" bind:this={bar} use:longpress={summon}>
  <span class="pill" aria-hidden="true"></span>
  {#if spark}
    {#key spark.k}
      <span class="spark" style="left:{spark.x}px" aria-hidden="true"><Icon name="sparkle" size={26} stroke={2} /></span>
    {/key}
  {/if}
  <div class="items" role="tablist">
    {#each TABS as t (t.id)}
      {@const sel = nav.activeTab === t.id}
      <Pressable class="tabitem {sel ? 'sel' : ''}" role="tab" selected={sel} haptic="select" label={t.title} onclick={() => select(t.id)}>
        <span class="ic"><Icon name={t.icon} size={23} stroke={sel ? 2.1 : 1.85} /></span>
        <span class="lbl">{t.title}</span>
      </Pressable>
    {/each}
  </div>
</nav>

<style>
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
  }
  .items {
    position: relative;
    display: grid;
    grid-template-columns: repeat(var(--n), 1fr);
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
    border-radius: var(--r-pill);
    color: var(--label-2);
    transition: color var(--dur-ui) var(--ease-out);
  }
  :global(.tabitem.sel) {
    color: var(--accent);
  }
  .ic {
    display: grid;
    place-items: center;
    height: 26px;
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  :global(.tabitem[data-pressed]) .ic {
    transform: scale(0.88);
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
    font-size: 10.5px;
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    line-height: 1.1;
  }
</style>
