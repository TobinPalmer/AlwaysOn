<!-- Row of one-tap AI prompt pills ("What should I wear?"). Hidden when the agent has no AI. -->
<script lang="ts">
  import { caps } from '$lib/core/session.svelte.js';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';

  interface Props {
    prompts: { label: string; question: string }[];
    active?: string | null;
    onpick: (p: { label: string; question: string }) => void;
    /** Wrap onto extra lines instead of side-scrolling (for short chip sets that must never clip). */
    wrap?: boolean;
  }
  let { prompts, active = null, onpick, wrap = false }: Props = $props();
</script>

{#if !caps.known || caps.has('ai')}
  <div class="chips" class:wrap role="group" aria-label="Ask AI">
    {#each prompts as p (p.label)}
      <Pressable class="chip {active === p.label ? 'on' : ''}" haptic="select" onclick={() => onpick(p)} label={p.label}>
        <Icon name="sparkle" size={14} stroke={2.1} />
        <span>{p.label}</span>
      </Pressable>
    {/each}
    {#if !wrap}<span class="tail" aria-hidden="true"></span>{/if}
  </div>
{/if}

<style>
  .chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin)) var(--sp-5);
    padding: 2px var(--margin);
    /* soft trailing fade instead of a hard clip at the screen edge */
    mask-image: linear-gradient(90deg, #000 calc(100% - 36px), transparent);
    -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 36px), transparent);
  }
  /* lets the last chip scroll clear of the fade */
  .tail {
    flex: 0 0 20px;
  }
  .chips.wrap {
    flex-wrap: wrap;
    overflow: visible;
    margin: 0 0 var(--sp-5);
    padding: 2px 0;
    mask-image: none;
    -webkit-mask-image: none;
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.chip) {
    flex-shrink: 0;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-softer);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    position: relative;
  }
  /* 44px hit target without a 44px-tall pill */
  .chips :global(.chip)::before {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .chips :global(.chip.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
