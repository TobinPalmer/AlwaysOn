<script lang="ts">
  // "What each part does": every part of a command we can name, as a mono chip plus a one-line meaning.
  // The dangerous part is tinted red. Collapses to the first few parts when the list is long.
  import { explain } from './tokens';
  import type { ShellKind } from '$lib/types/extras';

  interface Props {
    command: string;
    shell: ShellKind;
    /** the assistant's own "- `part`: meaning" lines, preferred over the built-in dictionary */
    ai?: Record<string, string>;
    max?: number;
  }
  let { command, shell, ai = {}, max = 5 }: Props = $props();
  const parts = $derived(explain(command, shell, ai));
  let all = $state(false);
  const list = $derived(all ? parts : parts.slice(0, max));
</script>

{#if parts.length}
  <section class="parts" aria-label="What each part does">
    <h4>What Each Part Does</h4>
    <ul>
      {#each list as p (p.start)}
        <li class:danger={p.danger}>
          <code class="tok">{p.text}</code>
          <span class="m">{p.meaning ?? 'Changes things on your PC'}</span>
        </li>
      {/each}
    </ul>
    {#if parts.length > max}
      <button type="button" class="more" onclick={() => (all = !all)}>{all ? 'Show Less' : `Show All ${parts.length}`}</button>
    {/if}
  </section>
{/if}

<style>
  .parts {
    margin-top: var(--sp-3);
  }
  h4 {
    margin: 0 0 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--label-3);
  }
  ul {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .tok {
    flex: none;
    max-width: 48%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 7px;
    border-radius: var(--r-xs);
    background: var(--fill-3);
    font-family: var(--font-mono);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  li.danger .tok {
    background: color-mix(in srgb, var(--bad) 16%, transparent);
    color: var(--bad);
  }
  li.danger .m {
    color: var(--bad);
  }
  .m {
    min-width: 0;
  }
  .more {
    position: relative;
    margin-top: 4px;
    padding: 6px 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .more::before {
    content: '';
    position: absolute;
    inset: -6px -8px;
  }
</style>
