<!--
  The Computers screen: every paired computer as a big live card. Shown on a cold start with two or
  more computers (lib/core/computers.svelte.ts → "Launch / resume rules") and from the sidebar's
  "All Computers". Tapping a card enters that computer. Status comes from a light 5 s poll of each
  computer's GET /summary (no sockets to background computers).
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import { computers } from '$lib/core/computers.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import Button from '$lib/ui/Button.svelte';
  import ComputerCard from './ComputerCard.svelte';
  import { presence } from './status';

  let now = $state(Date.now());
  $effect(() => {
    const stop = computers.watch();
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => {
      stop();
      clearInterval(t);
    };
  });

  const online = $derived(computers.list.filter((c) => presence(c, now).online).length);
  const subtitle = $derived.by(() => {
    const n = computers.list.length;
    const checking = computers.list.some((c) => !computers.status[c.id]);
    if (checking && online === 0) return `${n} computers`;
    if (online === n) return n === 2 ? 'Both online' : `All ${n} online`;
    return `${online} of ${n} online`;
  });

  let scrollY = $state(0);
  const collapsed = $derived(scrollY > 38);

  /** Zoom-out entrance when opened from inside the app; plain fade on launch / reduced motion. */
  function enter(_node: Element) {
    const reduce = settings.reducedMotion;
    return {
      duration: reduce ? 180 : 420,
      easing: (t: number) => 1 - Math.pow(1 - t, 3),
      css: (t: number) => (reduce || !computers.overviewReturn ? `opacity:${t}` : `opacity:${t};transform:scale(${1.04 - 0.04 * t})`),
    };
  }
  function leave(_node: Element) {
    const reduce = settings.reducedMotion;
    return {
      duration: reduce ? 160 : 320,
      easing: (t: number) => t * t,
      css: (t: number) => (reduce ? `opacity:${t}` : `opacity:${t};transform:scale(${0.96 + 0.04 * t})`),
    };
  }
</script>

<div class="computers" in:enter out:leave role="dialog" aria-modal="true" aria-label="Computers">
  <header class="nav" class:solid={collapsed}>
    <div class="nav-bg" aria-hidden="true"></div>
    <div class="nav-row">
      <div class="lead">
        {#if computers.overviewReturn && computers.active}
          <Button variant="plain" onclick={() => computers.closeOverview()}>Done</Button>
        {/if}
      </div>
      <!-- svelte-ignore a11y_hidden -->
      <div class="ntitle" class:show={collapsed} aria-hidden="true">Computers</div>
      <div class="trail">
        <Button round variant="plain" icon="plus" label="Add Computer" onclick={() => (computers.adding = {})} />
      </div>
    </div>
  </header>

  <div class="scroll" onscroll={(e) => (scrollY = (e.currentTarget as HTMLElement).scrollTop)}>
    <div class="large">
      <h1>Computers</h1>
      <p class="sub">{subtitle}</p>
    </div>
    <div class="list">
      {#each computers.list as c, i (c.id)}
        <ComputerCard computer={c} {now} index={i} />
      {/each}
    </div>
    <p class="foot" in:fade={{ delay: 300, duration: 200 }}>
      Tap a computer to control it, or touch and hold it to play a sound, lock it or put it to sleep. Switch any time from the sidebar — tap the computer’s name at the top of a tab, or swipe in from the left edge.
    </p>
  </div>
</div>

<style>
  .computers {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-tabbar) + 10);
    background: var(--bg-grouped);
    display: flex;
    flex-direction: column;
    transform-origin: 50% 40%;
  }
  .nav {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 2;
    padding-top: var(--safe-top);
  }
  .nav-bg {
    position: absolute;
    inset: 0;
    background: var(--bg-grouped);
    box-shadow: 0 0.5px 0 transparent;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .nav.solid .nav-bg {
    box-shadow: 0 0.5px 0 var(--separator);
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
  }
  .trail {
    display: flex;
    justify-content: flex-end;
  }
  .trail :global(.btn) {
    width: 44px;
    height: 44px;
    color: var(--accent);
  }
  .ntitle {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .ntitle.show {
    opacity: 1;
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    -webkit-overflow-scrolling: touch;
    padding: calc(var(--safe-top) + var(--nav-h)) var(--margin-r) calc(var(--safe-bottom) + 32px) var(--margin);
    scrollbar-width: none;
  }
  .scroll::-webkit-scrollbar {
    display: none;
  }
  .large {
    padding: 2px 4px 14px;
  }
  .large h1 {
    margin: 0;
    font-size: var(--fs-large);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .sub {
    margin: 2px 0 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .foot {
    margin: 18px 8px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
    text-wrap: balance;
  }
</style>
