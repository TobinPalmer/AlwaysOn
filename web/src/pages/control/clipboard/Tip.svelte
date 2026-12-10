<!--
  One-time, dismissible tip (TipKit-style) for the Clipboard page. Hidden once dismissed (the flag
  lives in settings.coach via CoachMark's helpers) and under automation unless the URL has coach=1.
    <Tip id="clipboard-swipe" icon="hand" title="Swipe to pin or delete" body="Touch and hold for more." />
-->
<script lang="ts">
  import { slide } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { coachAllowed, coachSeen, markCoach } from '$lib/ui/CoachMark.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    id: string;
    icon: IconName;
    title: string;
    body: string;
  }
  let { id, icon, title, body }: Props = $props();

  const allowed = coachAllowed();
  const show = $derived(allowed && !coachSeen(id));
</script>

{#if show}
  <aside class="tip" aria-label="Tip" transition:slide={{ duration: settings.reducedMotion ? 0 : 220 }}>
    <span class="ic"><Icon name={icon} size={18} stroke={2} /></span>
    <span class="tx">
      <strong>{title}</strong>
      <span>{body}</span>
    </span>
    <Button variant="plain" size="sm" icon="close" round label="Dismiss tip" haptic="light" onclick={() => markCoach(id)} />
  </aside>
{/if}

<style>
  .tip {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 12px 4px 12px 14px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    margin-top: 2px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-top: 2px;
  }
  .tx strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .tx span {
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .tip :global(.btn) {
    margin-top: -4px;
  }
</style>
