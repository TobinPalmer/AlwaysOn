<!--
  Floating capsule tab bar with a sliding selection pill. Re-tapping the active tab pops to its
  root, or scrolls to the top when already there.
-->
<script lang="ts">
  import { nav, TABS } from '$lib/router/router.svelte';
  import type { TabId } from '$lib/router/routes';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';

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
</script>

<nav class="tabbar material" aria-label="Tabs" style="--i:{index};--n:{TABS.length}">
  <span class="pill" aria-hidden="true"></span>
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
  .lbl {
    font-size: 10.5px;
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    line-height: 1.1;
  }
</style>
