<script lang="ts">
  // One-time, one-line inline tip (gesture hints). The flag lives with the coach marks
  // (settings.coach[id]) so it syncs with the rest of the app's "already learned" hints.
  // It's learned when dismissed, when the gesture is used (the caller calls markCoach), or once it
  // has been on screen for a few seconds during a visit (so it shows once, not on every visit).
  // `hidden` keeps it mounted but out of the way (e.g. while something more important is open).
  import { onMount, untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { coachSeen, markCoach } from '$lib/ui/CoachMark.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    id: string;
    icon?: IconName;
    text: string;
    hidden?: boolean;
  }
  let { id, icon = 'sparkle', text, hidden = false }: Props = $props();
  const show = $derived(!coachSeen(id) && !hidden);

  /** time on screen this visit (ms) */
  let onScreen = 0;
  let since = 0;
  $effect(() => {
    if (!show) return;
    since = performance.now();
    return () => {
      onScreen += performance.now() - since;
      since = 0;
    };
  });
  onMount(() => () => {
    const total = onScreen + (since ? performance.now() - since : 0);
    if (total >= 2500 && untrack(() => !coachSeen(id))) markCoach(id);
  });
</script>

{#if show}
  <div class="tip" role="note">
    <Icon name={icon} size={15} />
    <p>{text}</p>
    <button
      type="button"
      class="x"
      aria-label="Dismiss tip"
      onclick={() => {
        haptic('light');
        markCoach(id);
      }}><Icon name="close" size={11} stroke={2.6} /></button
    >
  </div>
{/if}

<style>
  .tip {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    padding: 4px 4px 4px 12px;
    border-radius: var(--r-inner);
    background: var(--accent-soft);
    color: var(--accent);
    animation: tip-in var(--dur-ui) var(--ease-out);
  }
  @keyframes tip-in {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .tip > :global(svg) {
    flex: none;
  }
  p {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-2);
  }
  .x {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin: 0 6px 0 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  /* 44×44 hit area */
  .x::before {
    content: '';
    position: absolute;
    inset: -11px;
  }
  :global([data-motion='reduce']) .tip {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .tip {
      animation: none;
    }
  }
</style>
