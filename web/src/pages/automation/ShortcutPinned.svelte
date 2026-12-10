<!--
  Pinned shortcuts as a compact row that runs on tap: drop it on Home, Control or the Assistant.
    <ShortcutPinned />                                 loads the shortcuts itself (live `shortcuts` topic)
    <ShortcutPinned shortcuts={list} onpress={tap} />  the Shortcuts page passes its list and own run flow
  Protected shortcuts and ones that ask for values at run time open Shortcuts (?run=<id>) to confirm/ask.
  Renders nothing when nothing is pinned (unless `empty` is given) or the agent has no shortcuts.
-->
<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte';
  import type { Shortcut, ShortcutsTopic } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { swatchFor, tileIcon } from './catalog';
  import { activity, asksAtRun, failedStep, runShortcut } from './shortcut-activity.svelte.js';
  import { pinnedShortcuts, pins } from './shortcut-pins.svelte.js';

  interface Props {
    /** the list, if the host already has it (otherwise it subscribes to `shortcuts`) */
    shortcuts?: Shortcut[] | null;
    /** section header; pass '' for none */
    header?: string;
    /** replaces the built-in run (the Shortcuts page uses its own flow with Undo) */
    onpress?: (s: Shortcut) => void;
    /** shown when nothing is pinned */
    empty?: Snippet;
    class?: string;
  }
  let { shortcuts, header = 'Pinned', onpress, empty, class: cls = '' }: Props = $props();

  // decided once: a host either passes the list for its lifetime or lets the row load it
  const own = untrack(() => shortcuts === undefined);
  const live = own ? topic<ShortcutsTopic>('shortcuts') : null;
  let fetched = $state<Shortcut[] | null>(null);
  onMount(() => {
    if (!own || live?.value) return;
    api
      .get<ShortcutsTopic>('/shortcuts')
      .then((r) => (fetched = r.shortcuts))
      .catch(() => {});
  });

  const list = $derived(own ? (live?.value?.shortcuts ?? fetched) : shortcuts);
  const items = $derived(pinnedShortcuts(list));
  const names = $derived(Object.fromEntries((list ?? []).map((s) => [s.id, s.name])));
  const off = $derived(caps.known && !caps.has('shortcuts'));
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);

  async function press(s: Shortcut) {
    if (onpress) return onpress(s);
    if (s.dangerous || asksAtRun(s)) {
      haptic('light');
      return nav.push('shortcuts', { run: s.id });
    }
    haptic('medium');
    try {
      const res = await runShortcut(s, { names });
      if (!res || res.ok) haptic('success');
      else {
        haptic('error');
        toast.show(`“${s.name}” didn’t finish`, { kind: 'error', icon: 'warning', detail: failedStep(res), duration: 5200, action: { label: 'Open', run: () => nav.push('shortcuts') } });
      }
    } catch (e) {
      haptic('error');
      toast.error(e, { detail: `“${s.name}” couldn’t start.` });
    }
  }
</script>

{#if !off && (items.length || (empty && list))}
  <section class="pinned {cls}" aria-label={header || 'Pinned shortcuts'}>
    {#if header}<h3 class="t-eyebrow ph">{header}</h3>{/if}
    {#if items.length}
      <div class="row" role="list">
        {#each items as s (s.id)}
          {@const sw = swatchFor(s.color)}
          {@const st = activity.runs[s.id]}
          <div class="it" role="listitem">
            <Pressable class="chip{sw.ink ? ' ink' : ''}" style="--sw: {sw.hex}" label="Run {s.name}{s.dangerous ? ', protected, hold to run' : ''}" haptic={false} onclick={() => press(s)}>
              <span class="ic">
                {#key st?.phase ?? 'idle'}
                  <span class="g">
                    <Icon name={st?.phase === 'ok' ? 'check-circle' : st?.phase === 'fail' ? 'warning' : tileIcon(s.icon)} size={18} stroke={2.1} />
                  </span>
                {/key}
              </span>
              <span class="tx">
                <span class="nm">{s.name}</span>
                {#if st}<span class="mt">{activity.meta(st)}</span>{:else if s.dangerous}<span class="mt"><Icon name="shield" size={11} stroke={2.6} /> Hold to run</span>{/if}
              </span>
              {#if st}
                <span class="bar" class:done={st.phase !== 'run'} aria-hidden="true"><span class="fill" style="transform: scaleX({activity.progress(st)}); transition-duration: {dur(320)}ms"></span></span>
              {/if}
            </Pressable>
          </div>
        {/each}
      </div>
    {:else}
      {@render empty?.()}
    {/if}
  </section>
{/if}

<style>
  .pinned {
    margin: 0 0 var(--sp-6, 24px);
  }
  .ph {
    margin: 0;
    padding: 0 var(--sp-4, 16px) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .row {
    display: flex;
    gap: 10px;
    margin: 0 calc(-1 * var(--margin-r, 16px)) 0 calc(-1 * var(--margin, 16px));
    padding: 2px var(--margin-r, 16px) 4px var(--margin, 16px);
    overflow-x: auto;
    scroll-snap-type: x proximity;
    scroll-padding: 0 var(--margin, 16px);
    scrollbar-width: none;
  }
  .row::-webkit-scrollbar {
    display: none;
  }
  .it {
    flex: none;
    scroll-snap-align: start;
  }
  .row :global(.chip) {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 132px;
    max-width: 200px;
    height: 56px;
    padding: 0 16px 0 10px;
    border-radius: 16px;
    overflow: hidden;
    background: var(--sw);
    color: #fff;
    text-align: left;
  }
  .row :global(.chip.ink) {
    color: #1d1503;
  }
  :global([data-theme='light']) .row :global(.chip) {
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.06),
      0 4px 12px -6px rgb(0 0 0 / 0.16);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: rgb(255 255 255 / 0.2);
  }
  .row :global(.chip.ink .ic) {
    background: rgb(0 0 0 / 0.1);
  }
  .g {
    grid-area: 1 / 1;
    display: grid;
  }
  .tx {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .nm,
  .mt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nm {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .mt {
    display: flex;
    align-items: center;
    gap: 3px;
    font-size: 12px;
    font-weight: 500;
    opacity: 0.85;
  }
  .bar {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 5px;
    height: 3px;
    border-radius: 2px;
    background: rgb(255 255 255 / 0.28);
    overflow: hidden;
    transition: opacity 0.4s 0.7s;
  }
  .row :global(.chip.ink .bar) {
    background: rgb(0 0 0 / 0.14);
  }
  .bar.done {
    opacity: 0;
  }
  .fill {
    display: block;
    height: 100%;
    background: currentColor;
    transform-origin: left center;
    transition-property: transform;
    transition-timing-function: var(--ease-out);
  }
</style>
