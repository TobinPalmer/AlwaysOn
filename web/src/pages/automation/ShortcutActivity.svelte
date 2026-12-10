<!--
  Live Activity–style banner for long-running shortcuts: a floating pill above the tab bar with the tile's
  glyph, name, the step in progress ("Opening studio.youtube.com…"), "2 of 5" and a progress bar. Only runs
  that take longer than a moment show it, it lingers briefly on Done, and tapping it opens Shortcuts.
  State lives in shortcut-activity.svelte.ts, so it survives navigation.

  Mount once in the app shell with `global`; page-level instances (Shortcuts) hide while a global one exists.
-->
<script lang="ts">
  import { fly, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { activity } from './shortcut-activity.svelte.js';
  import { swatchFor, tileIcon } from './catalog';

  interface Props {
    /** the app shell's instance (shown on every page) */
    global?: boolean;
  }
  let { global = false }: Props = $props();

  $effect(() => {
    if (!global) return;
    activity.globalHosts++;
    return () => activity.globalHosts--;
  });

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  const st = $derived(global || !activity.globalHosts ? activity.live : null);
  const sw = $derived(st ? swatchFor(st.color) : null);
  const others = $derived(Math.max(0, activity.running - (st?.phase === 'run' ? 1 : 0)));
  const here = $derived(nav.current?.route.path === 'shortcuts');
  const said = $derived(!st ? '' : st.phase === 'run' ? `${st.name} is running` : st.phase === 'ok' ? `${st.name} finished` : `${st.name} didn’t finish`);

  function open() {
    if (!here) nav.push('shortcuts');
  }
</script>

<div class="sr-only" aria-live="polite">{said}</div>

{#if st && sw}
  <div class="host" in:fly={{ y: 24, duration: dur(320), easing: cubicOut }} out:fade={{ duration: dur(200) }}>
    <Pressable class="act material" label="{st.name}: {activity.meta(st)}{here ? '' : '. Open Shortcuts'}" haptic="light" onclick={open}>
      <span class="sw" class:ink={sw.ink} style="--sw: {sw.hex}">
        {#key st.phase}
          <span class="g" in:fade={{ duration: dur(180) }}>
            <Icon name={st.phase === 'ok' ? 'check' : st.phase === 'fail' ? 'warning' : tileIcon(st.icon)} size={18} stroke={st.phase === 'run' ? 2.1 : 2.6} />
          </span>
        {/key}
      </span>
      <span class="txt">
        <span class="nm">{st.name}{#if others}<span class="more"> +{others}</span>{/if}</span>
        <span class="lb" class:bad={st.phase === 'fail'}>{activity.meta(st)}</span>
      </span>
      <span class="count" aria-hidden="true">
        {#if st.phase === 'run'}{Math.min(st.done + 1, st.total)} of {st.total}{:else if st.phase === 'ok'}<span class="ok"><Icon name="check-circle" size={20} stroke={2.2} /></span>{:else}<span class="badi"><Icon name="warning" size={19} stroke={2.2} /></span>{/if}
      </span>
      <span class="bar" aria-hidden="true"><span class="fill" style="transform: scaleX({activity.progress(st)}); --sw: {sw.hex}"></span></span>
    </Pressable>
  </div>
{/if}

<style>
  .host {
    position: fixed;
    left: 50%;
    bottom: calc(var(--tabbar-h, 64px) + var(--tabbar-bottom, 10px) + 10px);
    z-index: calc(var(--z-tabbar, 30) + 1);
    width: min(420px, calc(100% - 24px));
    translate: -50% 0;
  }
  .host :global(.act) {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 10px 16px 12px 10px;
    border-radius: 22px;
    overflow: hidden;
    text-align: left;
    color: var(--label);
    background: var(--material-thick, var(--material));
    -webkit-backdrop-filter: saturate(140%) blur(28px);
    backdrop-filter: saturate(140%) blur(28px);
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 10px 30px -10px rgb(0 0 0 / 0.35);
  }
  .sw {
    flex: none;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 11px;
    background: var(--sw);
    color: #fff;
  }
  .sw.ink {
    color: #1d1503;
  }
  .g {
    grid-area: 1 / 1;
    display: grid;
  }
  .txt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .nm,
  .lb {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nm {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .more {
    font-weight: 500;
    color: var(--label-2);
  }
  .lb {
    font-size: 13px;
    color: var(--label-2);
  }
  .lb.bad {
    color: var(--bad);
  }
  .count {
    flex: none;
    font-size: 13px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .ok,
  .badi {
    display: grid;
  }
  .ok {
    color: var(--good);
  }
  .badi {
    color: var(--bad);
  }
  .bar {
    position: absolute;
    left: 16px;
    right: 16px;
    bottom: 5px;
    height: 3px;
    border-radius: 2px;
    background: var(--fill-3);
    overflow: hidden;
  }
  .fill {
    display: block;
    height: 100%;
    background: var(--sw);
    transform-origin: left center;
    transition: transform 0.32s var(--ease-out);
  }
  :global([data-motion='reduce']) .fill {
    transition: none;
  }
</style>
