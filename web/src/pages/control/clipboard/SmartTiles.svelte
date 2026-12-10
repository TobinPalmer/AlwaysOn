<!--
  Content-aware actions for the PC clipboard, as inset lists so every action says what it will do
  to the text ("Clean Up — fixes spelling, spacing & punctuation"). Instant tools (Format, Open on
  PC…) come first under the clip's own header; AI actions follow in their own group, marked once by
  the sparkle in that group's header (rows carry only their leading icon). Side effects (open a
  link, Maps) end in an arrow, the rest in a chevron; the running one shows a spinner, the shown
  one a tint. Translate names its target language as a value button ("Spanish ›") that opens the
  language sheet. Generic AI helpers that only sometimes fit follow as pills.
    <SmartTiles primary={…} more={…} {lang} active={res?.act.id} onrun={(a) => …} onlang={() => …} />
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Glyph from './Glyph.svelte';
  import type { ActId, SmartAction } from './detect';

  interface Props {
    primary: SmartAction[];
    more: SmartAction[];
    /** translation target (shown on the Translate row) */
    lang: string;
    /** action whose result is showing (highlighted) */
    active?: ActId | null;
    /** action still running (spinner) */
    busy?: ActId | null;
    label?: string;
    onrun: (a: SmartAction) => void;
    /** open the language picker */
    onlang: () => void;
  }
  let { primary, more, lang, active = null, busy = null, label = 'Suggested actions', onrun, onlang }: Props = $props();

  const isAi = (a: SmartAction) => a.mode === 'ai' || a.mode === 'vision';
  const tools = $derived(primary.filter((a) => !isAi(a)));
  const ais = $derived(primary.filter(isAi));
  const tone = (a: SmartAction) => (isAi(a) ? 'cool' : a.mode === 'local' ? 'accent' : 'good');
  const title = (a: SmartAction) => (a.id === 'translate' ? 'Translate' : a.label);
</script>

{#snippet rows(list: SmartAction[])}
  <div class="list surface">
    {#each list as a (a.id)}
      <div class="act tone-{tone(a)}" class:on={active === a.id}>
        <Pressable class="act-main" label="{a.label}: {a.sub}" haptic="light" onclick={() => onrun(a)}>
          <span class="ic"><Glyph name={a.icon} size={17} stroke={2} /></span>
          <span class="tx">
            <span class="l">{title(a)}</span>
            <span class="s">{a.sub}</span>
          </span>
          {#if a.id !== 'translate' || busy === a.id}
            <span class="tr" aria-hidden="true">
              {#if busy === a.id}
                <Spinner size={16} />
              {:else if a.mode === 'effect'}
                <Icon name="external" size={15} />
              {:else}
                <Icon name="chevron-right" size={15} stroke={2.25} />
              {/if}
            </span>
          {/if}
        </Pressable>
        {#if a.id === 'translate'}
          <Pressable class="val" label="Translate to {lang}. Choose another language" haptic="select" onclick={onlang}>
            <span>{lang}</span>
            <Icon name="chevron-right" size={14} stroke={2.4} />
          </Pressable>
        {/if}
      </div>
    {/each}
  </div>
{/snippet}

{#if primary.length || more.length}
  <section class="smart" aria-label={label}>
    {#if tools.length}
      <h3 class="t-eyebrow eh">{label}</h3>
      {@render rows(tools)}
    {/if}
    {#if ais.length || more.length}
      <h3 class="t-eyebrow eh ai-h" class:gap={tools.length > 0}>
        <span class="spark" aria-hidden="true"><Icon name="sparkle" size={12} stroke={2.2} /></span>
        {#if tools.length}AI Tools{:else}{label}<span class="sr-only"> · AI</span>{/if}
      </h3>
      {#if ais.length}
        {@render rows(ais)}
      {/if}
      {#if more.length}
        <div class="more" role="group" aria-label="More AI tools">
          {#each more as a (a.id)}
            <Pressable class="pill {active === a.id ? 'on' : ''}" label="{a.label}: {a.sub}" haptic="light" onclick={() => onrun(a)}>
              {#if busy === a.id}<Spinner size={13} />{:else}<Glyph name={a.icon} size={15} />{/if}
              <span>{a.label}</span>
            </Pressable>
          {/each}
        </div>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .smart {
    display: flex;
    flex-direction: column;
  }
  .eh {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .eh.gap {
    margin-top: var(--sp-5);
  }
  .spark {
    display: inline-grid;
    color: var(--cool);
  }
  .list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .act {
    position: relative;
    display: flex;
    align-items: stretch;
    transition: background var(--dur-ui) var(--ease-out);
  }
  .act :global(.act-main) {
    flex: 1;
    min-width: 0;
    display: flex !important;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 9px var(--sp-4);
    text-align: left;
  }
  .act:has(:global(.val)) :global(.act-main) {
    padding-right: 4px;
  }
  /* inset hairline (starts after the icon, like iOS) */
  .act + .act::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 42px);
    height: 0.5px;
    background: var(--separator);
  }
  .act.on {
    background: color-mix(in oklch, var(--tile-c) 9%, transparent);
  }
  .tone-cool {
    --tile-c: var(--cool);
  }
  .tone-accent {
    --tile-c: var(--accent);
  }
  .tone-good {
    --tile-c: var(--good);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--tile-c);
    color: var(--on-accent);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .l {
    font-size: var(--fs-body);
    color: var(--label);
    line-height: 1.25;
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.3;
    text-wrap: pretty;
  }
  .tr {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 20px;
    color: var(--label-3);
  }
  /* Translate's language: an iOS value button ("Spanish ›") with its own 44 pt target */
  .act :global(.val) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    gap: 3px;
    min-width: 44px;
    padding: 0 var(--sp-4) 0 10px;
    font-size: var(--fs-body);
    color: var(--label-2);
  }
  .act :global(.val svg) {
    color: var(--label-3);
  }

  .more {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: var(--sp-2) calc(-1 * var(--margin)) 0;
    padding: 2px var(--margin);
  }
  .more::-webkit-scrollbar {
    display: none;
  }
  .more :global(.pill) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--cool);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .more :global(.pill span) {
    color: var(--label);
  }
  .more :global(.pill.on) {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--cool);
  }
</style>
