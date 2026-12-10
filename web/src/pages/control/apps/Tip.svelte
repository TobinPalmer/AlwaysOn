<!--
  One-time inline tip (TipKit style): a small card with an icon, a title, one line of help and a
  close button. Shown until dismissed (or until the parent calls `markCoach(id)` because the user
  found the gesture alone); the flag lives in settings.coach[id] via CoachMark's helpers, and like
  coach marks it stays out of automated screenshots unless the URL has `coach=1`.
-->
<script lang="ts">
  import { coachAllowed, coachSeen, markCoach } from '$lib/ui/CoachMark.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    id: string;
    title: string;
    body: string;
    icon?: IconName;
  }
  let { id, title, body, icon = 'hand' }: Props = $props();
  const allowed = coachAllowed();
  const show = $derived(allowed && !coachSeen(id));
</script>

{#if show}
  <div class="tip" class:rm={settings.reducedMotion} role="note" aria-label="Tip: {title}">
    <span class="ic" aria-hidden="true"><Icon name={icon} size={18} stroke={2} /></span>
    <span class="txt">
      <b>{title}</b>
      <span>{body}</span>
    </span>
    <button
      class="x"
      aria-label="Dismiss tip"
      onclick={() => {
        haptic('light');
        markCoach(id);
      }}
    >
      <Icon name="close" size={13} stroke={2.6} />
    </button>
  </div>
{/if}

<style>
  .tip {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 12px 6px 12px var(--sp-4);
    border-radius: var(--r-card, 14px);
    background: var(--surface);
    box-shadow: var(--shadow-card, none);
    animation: ao-rise-in 280ms var(--ease-out) both;
  }
  .ic {
    flex: none;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .txt b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .x {
    flex: none;
    width: 44px;
    height: 44px;
    margin: -10px 0 -10px;
    display: grid;
    place-items: center;
    color: var(--label-3);
    border-radius: 50%;
  }
  .x:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -6px;
  }
  .tip.rm {
    animation-name: ao-fade-in;
  }
  @media (prefers-reduced-motion: reduce) {
    .tip {
      animation: none;
    }
  }
</style>
