<!--
  Template gallery: every template the user hasn't adopted yet, with search and category pills.
  "For You" (hardware recommendations) leads when there are any. Opened by the page's Browse
  Templates row, the rail's See All, or ?templates=1.
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { IconName } from '$lib/ui/icons';
  import ListTemplateCard from './ListTemplateCard.svelte';
  import { CATEGORIES, matchesTemplate, type RankedTemplate, type TemplateCard } from './templates';
  import { canBacktest } from './template-backtest';

  interface Props {
    open?: boolean;
    /** ranked, not-yet-adopted templates */
    cards: RankedTemplate[];
    /** how many templates are hidden because they're already in use */
    hidden?: number;
    onuse: (t: TemplateCard) => void;
    /** one-line backtests by template id (undefined = still working it out) */
    lines?: Record<string, string | null>;
  }
  let { open = $bindable(false), cards, hidden = 0, onuse, lines = {} }: Props = $props();

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  let q = $state('');
  let cat = $state<string>('');

  const forYou = $derived(cards.filter((t) => t.why));
  const pills = $derived<{ id: string; title: string; icon: IconName; n: number }[]>([
    ...(forYou.length ? [{ id: 'you', title: 'For You', icon: 'sparkle' as IconName, n: forYou.length }] : []),
    { id: 'all', title: 'All', icon: 'apps', n: cards.length },
    ...CATEGORIES.map((c) => ({ id: c.id, title: c.title, icon: c.icon, n: cards.filter((t) => t.category === c.id).length })).filter((c) => c.n > 0),
  ]);
  // default pill: For You when there are recommendations
  $effect(() => {
    if (open && !pills.some((p) => p.id === cat)) cat = pills[0]?.id ?? 'all';
  });
  $effect(() => {
    if (!open) q = '';
  });

  const shown = $derived.by(() => {
    if (q.trim()) return cards.filter((t) => matchesTemplate(t, q));
    if (cat === 'you') return forYou;
    if (cat === 'all' || !cat) return cards;
    return cards.filter((t) => t.category === cat);
  });

  function pick(id: string) {
    if (id === cat) return;
    haptic('select');
    cat = id;
  }
</script>

<Sheet bind:open title="Templates" subtitle={cards.length ? `${cards.length} ready to use` : undefined} detents={['large']} closeButton class="ao-form-sheet">
  <div class="search"><SearchField bind:value={q} placeholder="Search templates" cancel={false} /></div>
  {#if !q.trim()}
    <div class="pills" role="tablist" aria-label="Categories" transition:fade={{ duration: dur(140) }}>
      {#each pills as p (p.id)}
        <button type="button" role="tab" aria-selected={cat === p.id} class="pill" class:on={cat === p.id} onclick={() => pick(p.id)}>
          <Icon name={p.icon} size={15} stroke={2.1} />
          <span>{p.title}</span>
        </button>
      {/each}
    </div>
  {/if}

  {#if shown.length}
    <div class="grid" role="list">
      {#each shown as t (t.id)}
        <div role="listitem" animate:flip={{ duration: dur(220) }} in:fade={{ duration: dur(160) }}>
          <ListTemplateCard {t} fluid {onuse} line={lines[t.id]} reserve={canBacktest(t.input.trigger)} />
        </div>
      {/each}
    </div>
  {:else if q.trim()}
    <EmptyState icon="search" compact title="No templates match “{q.trim()}”" body="Try another word, or describe what you want in the composer and Gemini will build it." />
  {:else}
    <EmptyState icon="check-circle" compact title="You’re using every template" body="Describe a new automation in the composer, or start from scratch." />
  {/if}
  {#if hidden && !q.trim()}
    <p class="foot">{hidden === 1 ? '1 template you already use is hidden.' : `${hidden} templates you already use are hidden.`}</p>
  {/if}
</Sheet>

<style>
  .search {
    margin: 0 0 var(--sp-3);
  }
  .pills {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    margin: 0 calc(-1 * var(--sp-4)) var(--sp-4);
    padding: 2px var(--sp-4);
    scrollbar-width: none;
  }
  .pills::-webkit-scrollbar {
    display: none;
  }
  .pill {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px 0 12px;
    border: 0;
    border-radius: 999px;
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    cursor: pointer;
    position: relative;
    transition:
      background-color 0.18s ease,
      color 0.18s ease;
    -webkit-tap-highlight-color: transparent;
  }
  /* 44px hit area around the 36px pill */
  .pill::after {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .pill :global(svg) {
    color: var(--label-3);
    transition: color 0.18s ease;
  }
  .pill.on {
    background: var(--accent);
    color: #fff;
  }
  .pill.on :global(svg) {
    color: #fff;
  }
  .pill:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(158px, 1fr));
    gap: 12px;
    padding-bottom: var(--sp-4);
  }
  .foot {
    margin: 0 0 var(--sp-5);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
