<!--
  Content-aware actions for the PC clipboard: the 2–3 that fit this clip as tiles (an odd first
  tile spans the row so there is never an empty cell), then the generic AI helpers as pills.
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
    /** action still running (spinner in its tile) */
    busy?: ActId | null;
    label?: string;
    onrun: (a: SmartAction) => void;
  }
  let { primary, more, active = null, busy = null, label = 'Suggested actions', onrun }: Props = $props();

  const tone = (a: SmartAction) => (a.mode === 'ai' || a.mode === 'vision' ? 'cool' : a.mode === 'local' ? 'accent' : 'good');
</script>

{#if primary.length || more.length}
  <section class="smart" aria-label={label}>
    {#if primary.length}
      <div class="tiles" class:odd={primary.length % 2 === 1}>
        {#each primary as a (a.id)}
          <Pressable class="tile tone-{tone(a)} {active === a.id ? 'on' : ''}" label="{a.label} — {a.sub}" haptic="light" onclick={() => onrun(a)}>
            <span class="ic">
              {#if busy === a.id}<Spinner size={16} />{:else}<Icon name={a.icon} size={19} stroke={2} />{/if}
            </span>
            <span class="tx">
              <span class="l">{a.label}</span>
              <span class="s">{a.sub}</span>
            </span>
            {#if a.mode === 'ai' || a.mode === 'vision'}<span class="badge" aria-hidden="true"><Icon name="sparkle" size={11} /></span>{/if}
          </Pressable>
        {/each}
      </div>
    {/if}
    {#if more.length}
      <div class="more" role="group" aria-label="More AI tools">
        {#each more as a (a.id)}
          <Pressable class="pill {active === a.id ? 'on' : ''}" label="{a.label} — {a.sub}" haptic="light" onclick={() => onrun(a)}>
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
    gap: var(--sp-2);
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  /* odd count: the first (most relevant) tile takes the whole row — no empty cell */
  .tiles.odd > :global(.tile:first-child) {
    grid-column: 1 / -1;
  }
  .tiles :global(.tile) {
    position: relative;
    display: flex !important;
    align-items: center;
    gap: 10px;
    min-height: 64px;
    padding: 10px 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    text-align: left;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .tiles :global(.tile.on) {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--tile-c);
  }
  .tiles :global(.tone-cool) {
    --tile-c: var(--cool);
  }
  .tiles :global(.tone-accent) {
    --tile-c: var(--accent);
  }
  .tiles :global(.tone-good) {
    --tile-c: var(--good);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--tile-c) 15%, transparent);
    color: var(--tile-c);
  }
  .tx {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .l {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.2;
  }
  .s {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    position: absolute;
    top: 8px;
    right: 9px;
    display: inline-grid;
    color: var(--cool);
    opacity: 0.7;
  }

  .more {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin));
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
