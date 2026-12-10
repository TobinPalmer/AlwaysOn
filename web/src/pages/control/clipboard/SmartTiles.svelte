<!--
  Content-aware actions for the PC clipboard, as an inset list so every action says what it will do
  to the text ("Clean Up — fixes spelling, spacing & punctuation"). AI actions carry a sparkle,
  side effects (open a link, Maps) an arrow; the running one shows a spinner, the shown one a tint.
  Generic AI helpers that only sometimes fit follow as pills.
    <SmartTiles primary={…} more={…} active={res?.act.id} onrun={(a) => …} />
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { ActId, SmartAction } from './detect';

  interface Props {
    primary: SmartAction[];
    more: SmartAction[];
    /** action whose result is showing (highlighted) */
    active?: ActId | null;
    /** action still running (spinner) */
    busy?: ActId | null;
    label?: string;
    onrun: (a: SmartAction) => void;
  }
  let { primary, more, active = null, busy = null, label = 'Suggested actions', onrun }: Props = $props();

  const tone = (a: SmartAction) => (a.mode === 'ai' || a.mode === 'vision' ? 'cool' : a.mode === 'local' ? 'accent' : 'good');
</script>

{#if primary.length || more.length}
  <section class="smart" aria-label={label}>
    <h3 class="t-eyebrow eh">{label}</h3>
    {#if primary.length}
      <div class="list surface">
        {#each primary as a (a.id)}
          <Pressable class="act tone-{tone(a)} {active === a.id ? 'on' : ''}" label="{a.label}: {a.sub}" haptic="light" onclick={() => onrun(a)}>
            <span class="ic"><Icon name={a.icon} size={17} stroke={2} /></span>
            <span class="tx">
              <span class="l">{a.label}</span>
              <span class="s">{a.sub}</span>
            </span>
            <span class="tr" aria-hidden="true">
              {#if busy === a.id}
                <Spinner size={16} />
              {:else if a.mode === 'ai' || a.mode === 'vision'}
                <Icon name="sparkle" size={15} />
              {:else if a.mode === 'effect'}
                <Icon name="external" size={15} />
              {:else}
                <Icon name="chevron-right" size={15} stroke={2.25} />
              {/if}
            </span>
          </Pressable>
        {/each}
      </div>
    {/if}
    {#if more.length}
      <div class="more" role="group" aria-label="More AI tools">
        {#each more as a (a.id)}
          <Pressable class="pill {active === a.id ? 'on' : ''}" label="{a.label}: {a.sub}" haptic="light" onclick={() => onrun(a)}>
            {#if busy === a.id}<Spinner size={13} />{:else}<Icon name={a.icon} size={15} />{/if}
            <span>{a.label}</span>
          </Pressable>
        {/each}
      </div>
    {/if}
  </section>
{/if}

<style>
  .smart {
    display: flex;
    flex-direction: column;
  }
  .eh {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .list :global(.act) {
    position: relative;
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 9px var(--sp-4);
    text-align: left;
    transition: background var(--dur-ui) var(--ease-out);
  }
  /* inset hairline (starts after the icon, like iOS) */
  .list :global(.act + .act)::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 42px);
    height: 0.5px;
    background: var(--separator);
  }
  .list :global(.act.on) {
    background: color-mix(in oklch, var(--tile-c) 9%, transparent);
  }
  .list :global(.tone-cool) {
    --tile-c: var(--cool);
  }
  .list :global(.tone-accent) {
    --tile-c: var(--accent);
  }
  .list :global(.tone-good) {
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
  .list :global(.tone-cool .tr) {
    color: var(--cool);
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
