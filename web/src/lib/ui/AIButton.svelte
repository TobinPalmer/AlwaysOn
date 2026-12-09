<!-- Sparkle affordance: opens the AI explanation sheet for whatever card it sits on. -->
<script lang="ts">
  import type { AskContext } from '$lib/core/ai';
  import { overlays } from '$lib/core/overlays.svelte';
  import { caps } from '$lib/core/session.svelte';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';

  let { context, question, size = 30 }: { context: AskContext; question?: string; size?: number } = $props();
</script>

{#if !caps.known || caps.has('ai')}
  <Pressable class="ai-btn" label="Explain with AI" onclick={() => overlays.openExplain(context, question)} style="--s:{size}px">
    <span class="glyph"><Icon name="sparkle" size={Math.round(size * 0.53)} stroke={1.9} /></span>
  </Pressable>
{/if}

<style>
  :global(.ai-btn) {
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
  }
  .glyph {
    width: var(--s);
    height: var(--s);
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--accent);
    background: var(--accent-softer);
  }
</style>
