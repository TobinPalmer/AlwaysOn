<script lang="ts">
  // One-time inline tip (gesture hints). Shows until dismissed; the flag lives with the coach marks
  // (settings.coach[id]) so it syncs with the rest of the app's "already learned" hints.
  import Icon from '$lib/ui/Icon.svelte';
  import { coachSeen, markCoach } from '$lib/ui/CoachMark.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    id: string;
    icon?: IconName;
    text: string;
  }
  let { id, icon = 'sparkle', text }: Props = $props();
  const seen = $derived(coachSeen(id));
</script>

{#if !seen}
  <div class="tip" role="note">
    <Icon name={icon} size={16} />
    <p>{text}</p>
    <button
      type="button"
      class="x"
      aria-label="Dismiss tip"
      onclick={() => {
        haptic('light');
        markCoach(id);
      }}><Icon name="close" size={12} stroke={2.6} /></button
    >
  </div>
{/if}

<style>
  .tip {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 6px 10px 14px;
    border-radius: var(--r-inner);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tip > :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  p {
    flex: 1;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .x {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    margin: -1px 4px 0 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .x::before {
    content: '';
    position: absolute;
    inset: -10px;
  }
</style>
