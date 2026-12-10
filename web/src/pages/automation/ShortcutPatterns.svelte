<!--
  "Suggested for You": routines Gemini noticed in the timeline (shortcut-patterns.svelte.ts). The attribution sits
  once in the section header; each compact card is title · one-line rationale · evidence ("Seen 9 times in 2 weeks")
  · Make Shortcut (drafts it, then opens the editor) / Make Automation (Automations, prefilled: ?ai=<prompt>), and ×
  to never suggest it again (with Undo). One card shows at first; "More suggestions ›" reveals the rest.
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
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { swatchFor, tileIcon } from './catalog';
  import { automationPrompt, evidence, patterns, type Pattern } from './shortcut-patterns.svelte.js';

  interface Props {
    items: Pattern[];
    /** still reading the timeline / waiting for Gemini */
    loading?: boolean;
    /** Make Shortcut: the page drafts it and opens the editor; resolve when the editor is open */
    onshortcut: (p: Pattern) => Promise<void> | void;
    max?: number;
    /** the routines were described by Gemini (else they're the local fallback) */
    ai?: boolean;
  }
  let { items, loading = false, onshortcut, max = 3, ai = true }: Props = $props();

  const shown = $derived(items.filter((p) => !patterns.dismissed.includes(p.key)).slice(0, max));
  /** one card above the fold until "More suggestions" */
  let expanded = $state(false);
  const visible = $derived(expanded ? shown : shown.slice(0, 1));
  const hidden = $derived(shown.length - visible.length);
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
    <div class="ph">
      <h3 class="t-eyebrow">Suggested for You</h3>
      <span class="by">{#if ai}<Icon name="sparkle" size={12} stroke={2.2} /> Noticed by Gemini{:else}From your recent activity{/if}</span>
    </div>
    <div class="cards">
      {#if !shown.length}
        <div class="card surface sk" aria-hidden="true">
          <Skeleton h="18px" w="55%" r="6px" />
          <Skeleton h="14px" w="92%" r="6px" />
          <Skeleton h="34px" r="12px" />
        </div>
      {/if}
      {#each visible as p (p.key)}
        {@const sw = swatchFor(p.color)}
        <article class="card surface" aria-label={p.title} animate:flip={{ duration: dur(260) }} in:fly={{ y: 10, duration: dur(260), easing: cubicOut }} out:fade={{ duration: dur(160) }}>
          <div class="head">
            <span class="sw" class:ink={sw.ink} style="--sw: {sw.hex}" aria-hidden="true"><Icon name={tileIcon(p.icon)} size={16} stroke={2.1} /></span>
            <h4>{p.title}</h4>
            <Pressable class="x" label="Don’t suggest {p.title} again" haptic="light" onclick={() => dismiss(p)}><Icon name="close" size={11} stroke={2.8} /></Pressable>
          </div>
          <p class="why" title={p.summary}>{p.summary}</p>
          <span class="ev"><Icon name="history" size={13} stroke={2.2} /> {evidence(p)}{#if p.when}<span class="dot" aria-hidden="true">·</span>{p.when}{/if}</span>
          <div class="btns">
            <Button size="sm" variant="tinted" loading={busy === p.key} disabled={!!busy && busy !== p.key} onclick={() => makeShortcut(p)}>Make Shortcut</Button>
            <Button size="sm" variant="gray" onclick={() => makeAutomation(p)}>Make Automation</Button>
          </div>
        </article>
      {/each}
    </div>
    {#if hidden}
      <Pressable class="more-pats" haptic="light" onclick={() => (expanded = true)} label="More suggestions, {hidden} more">
        More suggestions<Icon name="chevron-right" size={14} stroke={2.4} />
      </Pressable>
    {/if}
  </section>
{/if}

<style>
  .pats {
    margin: 0 0 var(--sp-6, 24px);
  }
  .ph {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 0 var(--sp-4, 16px) 7px;
  }
  .ph h3 {
    margin: 0;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .by {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    color: var(--label-3);
    white-space: nowrap;
  }
  .by :global(svg) {
    color: var(--accent);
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
    min-width: 0;
    padding: 4px 4px 14px 16px;
  }
  .card.sk {
    gap: 12px;
    padding: 16px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }
  .sw {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
  }
  .sw.ink {
    color: #1d1503;
  }
  h4 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .head :global(.x) {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: var(--label-2);
  }
  .head :global(.x svg) {
    box-sizing: content-box;
    padding: 5px;
    border-radius: 50%;
    background: var(--fill-3);
  }
  /* one line of rationale; the full sentence is the composer chip's detail and the title attribute */
  .why {
    margin: 2px 12px 0 0;
    font-size: 15px;
    line-height: 1.35;
    color: var(--label-2);
    /* two lines, then an ellipsis: the reason reads as a sentence, not a clipped fragment */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    min-height: 2.7em;
    overflow: hidden;
    text-wrap: pretty;
  }
  .ev {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin: 4px 12px 0 0;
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
    padding: 12px 12px 0 0;
  }
  .btns > :global(*) {
    width: 100%;
    min-width: 0;
    padding-inline: 8px;
  }
  .pats :global(.more-pats) {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    margin: 4px 0 -8px;
    padding: 0 var(--sp-4, 16px);
    font-size: 15px;
    color: var(--accent);
  }
</style>
