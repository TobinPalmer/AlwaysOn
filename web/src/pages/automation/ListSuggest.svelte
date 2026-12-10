<!--
  "Suggested for You": the one suggestion list for both Automations and Shortcuts. Each row is
  chip · title · reason (two lines) · evidence ("Seen 9 times in 2 weeks · weeknights at 11 PM"), with
  one trailing stack on the row's 16pt edge: × (never suggest it again) at the top, and the outcomes at
  the bottom (Make Shortcut / Make Automation; the page's own outcome is the tinted one, on the right).
  The trailing edge matches the Fix… / Restart pills of Needs Attention. One row shows at first; "More
  Suggestions" reveals the rest. Presentational: the page owns loading, dismissing and the editors.
    <ListSuggest items={…} primary="automation" ai={false} onautomation={…} onshortcut={…} ondismiss={…} />
  Pages: Automations (automation-suggestions.svelte.ts) and Shortcuts (ShortcutPatterns → patterns).
-->
<script lang="ts" module>
  export interface SuggestItem {
    key: string;
    title: string;
    /** one sentence: why it's suggested */
    why: string;
    /** "Seen 9 times in 2 weeks" */
    evidence: string;
    /** when it happens ("weeknights at 11 PM"), shown after the evidence */
    when?: string | null;
    icon?: string | null;
    /** palette key or hex */
    color?: string | null;
    /** which outcomes make sense for this one (both by default) */
    shortcut?: boolean;
    automation?: boolean;
  }
</script>

<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { swatchFor, tileIcon } from './catalog';

  type Outcome = 'shortcut' | 'automation';
  interface Props {
    items: SuggestItem[];
    /** still looking (shows one skeleton row while there's nothing yet) */
    loading?: boolean;
    /** the page's own outcome: tinted, trailing */
    primary: Outcome;
    /** attribution in the header: Gemini described them, else the local heuristic */
    ai?: boolean;
    /** resolve once the editor is open (the button spins until then) */
    onshortcut?: (s: SuggestItem) => Promise<void> | void;
    onautomation?: (s: SuggestItem) => Promise<void> | void;
    ondismiss: (s: SuggestItem) => void;
    /** rows shown before "More Suggestions" */
    initial?: number;
  }
  let { items, loading = false, primary, ai = false, onshortcut, onautomation, ondismiss, initial = 1 }: Props = $props();

  let expanded = $state(false);
  const visible = $derived(expanded ? items : items.slice(0, initial));
  const hidden = $derived(items.length - visible.length);
  let busy = $state<string | null>(null);
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);

  const LABEL: Record<Outcome, string> = { shortcut: 'Make Shortcut', automation: 'Make Automation' };
  /** secondary first, the page's own outcome last (trailing) */
  function outcomes(s: SuggestItem): Outcome[] {
    const ok = (o: Outcome) => (o === 'shortcut' ? s.shortcut !== false && !!onshortcut : s.automation !== false && !!onautomation);
    const other: Outcome = primary === 'shortcut' ? 'automation' : 'shortcut';
    return [other, primary].filter(ok);
  }

  async function make(s: SuggestItem, o: Outcome) {
    if (busy) return;
    haptic('light');
    busy = `${s.key}:${o}`;
    try {
      await (o === 'shortcut' ? onshortcut : onautomation)?.(s);
    } finally {
      busy = null;
    }
  }
  function more() {
    haptic('tick');
    expanded = true;
  }
</script>

{#snippet by()}
  <span class="by">{#if ai}<Icon name="sparkle" size={12} stroke={2.2} /> Noticed by Gemini{:else}From your recent activity{/if}</span>
{/snippet}

{#if items.length || loading}
  <div class="sgw" in:fly={{ y: 8, duration: dur(260) }} out:fade={{ duration: dur(180) }} aria-busy={loading}>
    <ListGroup header="Suggested for You" action={by}>
      {#if !items.length}
        <div class="sg sk" aria-hidden="true">
          <Skeleton w="30px" h="30px" r="8px" />
          <span class="txt"><Skeleton h="17px" w="55%" r="6px" /><Skeleton h="14px" w="90%" r="6px" /></span>
        </div>
      {/if}
      {#each visible as s (s.key)}
        {@const sw = swatchFor(s.color ?? 'blue')}
        <div class="sg" animate:flip={{ duration: dur(240) }} in:fly={{ y: 8, duration: dur(260), easing: cubicOut }} out:fade={{ duration: dur(160) }}>
          <span class="chip" class:ink={sw.ink} style:--sw={sw.hex} aria-hidden="true"><Icon name={tileIcon(s.icon)} size={17} stroke={2.1} /></span>
          <span class="txt">
            <span class="nm">{s.title}</span>
            <span class="why" title={s.why}>{s.why}</span>
            <span class="ev"><Icon name="history" size={12} stroke={2.2} />{s.evidence}{#if s.when}<span class="dot" aria-hidden="true">·</span>{s.when}{/if}</span>
          </span>
          <button type="button" class="x" aria-label="Don’t suggest “{s.title}” again" onclick={() => ondismiss(s)}><Icon name="close" size={11} stroke={2.8} /></button>
          {#if outcomes(s).length}
            <span class="acts">
              {#each outcomes(s) as o (o)}
                <Button
                  size="sm"
                  variant={o === primary ? 'tinted' : 'gray'}
                  haptic={false}
                  loading={busy === `${s.key}:${o}`}
                  disabled={!!busy && busy !== `${s.key}:${o}`}
                  onclick={() => make(s, o)}>{LABEL[o]}</Button
                >
              {/each}
            </span>
          {/if}
        </div>
      {/each}
      {#if hidden}
        <button type="button" class="more" onclick={more} aria-label="More suggestions, {hidden} more">
          More Suggestions<span class="n">{hidden}</span><Icon name="chevron-right" size={14} stroke={2.4} />
        </button>
      {/if}
    </ListGroup>
  </div>
{/if}

<style>
  /* chip 30 · gap 14 → text at 60pt (the separator inset); everything trailing ends on the 16pt edge */
  .sg {
    position: relative;
    display: grid;
    grid-template-columns: 30px minmax(0, 1fr) auto;
    grid-template-areas:
      'chip txt x'
      '. acts acts';
    column-gap: 14px;
    padding: 12px 16px;
  }
  .sg + .sg::before,
  .sg + .more::before {
    content: '';
    position: absolute;
    top: 0;
    left: 60px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .sg.sk {
    grid-template-areas: 'chip txt x';
    align-items: start;
  }
  .chip {
    grid-area: chip;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    margin-top: 1px;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
  }
  .chip.ink {
    color: #1d1503;
  }
  .txt {
    grid-area: txt;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sk .txt {
    gap: 8px;
    padding-top: 2px;
  }
  .nm {
    font-size: 17px;
    font-weight: var(--w-regular);
    letter-spacing: -0.01em;
    line-height: 1.25;
    color: var(--label);
  }
  .why {
    font-size: 15px;
    line-height: 1.3;
    color: var(--label-2);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    text-wrap: pretty;
  }
  .ev {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin-top: 2px;
    font-size: 13px;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .ev :global(svg) {
    color: var(--accent);
  }
  .dot {
    margin: 0 1px;
  }
  /* the × glyph (21pt circle) is centred on the title line with its right edge on the 16pt edge */
  .x {
    grid-area: x;
    align-self: start;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -11px -12px 0 -8px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--label-2);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .x :global(svg) {
    box-sizing: content-box;
    padding: 5px;
    border-radius: 50%;
    background: var(--fill-3);
    transition: background-color 160ms var(--ease-out, ease);
  }
  .x:hover :global(svg) {
    background: var(--fill-2);
  }
  .x:active :global(svg) {
    background: var(--fill);
  }
  .x:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
  .acts {
    grid-area: acts;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 10px;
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
  .more {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    padding: 0 16px 0 60px;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 17px;
    color: var(--accent);
    text-align: left;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .more .n {
    margin-left: auto;
    font-size: 17px;
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .more :global(svg) {
    color: var(--label-3);
  }
  .more:active {
    background: var(--fill-4, var(--fill-3));
  }
  .more:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
</style>
