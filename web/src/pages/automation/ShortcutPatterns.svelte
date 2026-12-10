<!--
  "Suggested for you": routines Gemini noticed in the timeline (shortcut-patterns.svelte.ts), as cards with the
  evidence ("Seen 9 times in 2 weeks"), one-tap Make Shortcut (drafts it, then opens the editor) or Make
  Automation (Automations, prefilled: ?ai=<prompt>), and × to never suggest it again (with Undo).
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { swatchFor, tileIcon } from './catalog';
  import { automationPrompt, evidence, patterns, type Pattern } from './shortcut-patterns.svelte';

  interface Props {
    items: Pattern[];
    /** still reading the timeline / waiting for Gemini */
    loading?: boolean;
    /** Make Shortcut: the page drafts it and opens the editor; resolve when the editor is open */
    onshortcut: (p: Pattern) => Promise<void> | void;
    max?: number;
  }
  let { items, loading = false, onshortcut, max = 2 }: Props = $props();

  const shown = $derived(items.filter((p) => !patterns.dismissed.includes(p.key)).slice(0, max));
  let busy = $state<string | null>(null);
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);

  async function makeShortcut(p: Pattern) {
    if (busy) return;
    busy = p.key;
    try {
      await onshortcut(p);
    } finally {
      busy = null;
    }
  }
  function makeAutomation(p: Pattern) {
    haptic('light');
    nav.push('automations', { ai: automationPrompt(p) });
  }
  function dismiss(p: Pattern) {
    patterns.dismiss(p.key);
    toast.undo(`Won’t suggest “${p.title}” again`, () => patterns.undismiss(p.key), { icon: 'eye-off', duration: 5000 });
  }
</script>

{#if shown.length || (loading && !items.length)}
  <section class="pats" aria-label="Suggested shortcuts" aria-busy={loading}>
    <h3 class="t-eyebrow ph">Suggested for You</h3>
    <div class="cards">
      {#if !shown.length}
        <div class="card surface sk" aria-hidden="true">
          <Skeleton h="14px" w="40%" r="6px" />
          <Skeleton h="18px" w="55%" r="6px" />
          <Skeleton h="14px" w="92%" r="6px" />
          <Skeleton h="36px" r="12px" />
        </div>
      {/if}
      {#each shown as p (p.key)}
        {@const sw = swatchFor(p.color)}
        <article class="card surface" animate:flip={{ duration: dur(260) }} in:fly={{ y: 10, duration: dur(260), easing: cubicOut }} out:fade={{ duration: dur(160) }}>
          <div class="top">
            <span class="by"><Icon name="sparkle" size={13} stroke={2.2} /> Noticed by Gemini</span>
            <Pressable class="x" label="Don’t suggest {p.title} again" haptic="light" onclick={() => dismiss(p)}><Icon name="close" size={12} stroke={2.8} /></Pressable>
          </div>
          <div class="body">
            <span class="sw" class:ink={sw.ink} style="--sw: {sw.hex}"><Icon name={tileIcon(p.icon)} size={19} stroke={2} /></span>
            <div class="tx">
              <h4>{p.title}</h4>
              <p>{p.summary}</p>
              <span class="ev"><Icon name="history" size={13} stroke={2.2} /> {evidence(p)}{#if p.when}<span class="dot" aria-hidden="true">·</span>{p.when}{/if}</span>
            </div>
          </div>
          <div class="btns">
            <Button size="sm" variant="tinted" loading={busy === p.key} disabled={!!busy && busy !== p.key} onclick={() => makeShortcut(p)}>Make Shortcut</Button>
            <Button size="sm" variant="gray" onclick={() => makeAutomation(p)}>Make Automation</Button>
          </div>
        </article>
      {/each}
    </div>
  </section>
{/if}

<style>
  .pats {
    margin: 0 0 var(--sp-6, 24px);
  }
  .ph {
    margin: 0;
    padding: 0 var(--sp-4, 16px) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .cards {
    display: grid;
    gap: 12px;
  }
  @media (min-width: 640px) {
    .cards {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    padding: 6px 6px 14px 16px;
  }
  .card.sk {
    gap: 12px;
    padding: 16px;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
  }
  .by {
    display: flex;
    align-items: center;
    gap: 5px;
    padding-top: 6px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--accent);
  }
  .top :global(.x) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -6px -6px -6px 0;
    color: var(--label-2);
  }
  .top :global(.x svg) {
    box-sizing: content-box;
    padding: 5px;
    border-radius: 50%;
    background: var(--fill-3);
  }
  .body {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding-right: 10px;
  }
  .sw {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    margin-top: 2px;
    border-radius: 10px;
    background: var(--sw);
    color: #fff;
  }
  .sw.ink {
    color: #1d1503;
  }
  .tx {
    min-width: 0;
  }
  h4 {
    margin: 0 0 2px;
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--label);
  }
  p {
    margin: 0 0 6px;
    font-size: 15px;
    line-height: 1.38;
    color: var(--label-2);
    text-wrap: pretty;
  }
  .ev {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    color: var(--label-3);
  }
  .dot {
    margin: 0 2px;
  }
  .btns {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    padding: 4px 10px 0 0;
  }
  .btns > :global(*) {
    width: 100%;
    min-width: 0;
    padding-inline: 8px;
  }
</style>
