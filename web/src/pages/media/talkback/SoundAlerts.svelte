<!--
  Sound alerts: the PC listens for a few household sounds on-device and notifies you. Each kind is a
  44px toggle chip (bell = notify on). A chip flashes when that sound was just heard.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { ago } from '$lib/core/format';
  import type { SoundAlerts, LiveCaptions } from './stores.svelte';
  import { SOUNDS, soundMeta } from './types';

  interface Props {
    alerts: SoundAlerts;
    captions: LiveCaptions;
  }
  let { alerts, captions }: Props = $props();

  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15000);
    return () => clearInterval(t);
  });

  // flash the chip of the sound that was just heard
  let flash = $state<string | null>(null);
  $effect(() => {
    const s = captions.lastSound;
    if (!s) return;
    flash = s.kind;
    now = Date.now();
    const t = setTimeout(() => (flash = null), 2400);
    return () => clearTimeout(t);
  });

  const meta = $derived(alerts.status === 'ok' ? (alerts.count ? `${alerts.count} on` : 'Off') : undefined);
  const last = $derived(captions.lastSound);
</script>

<Card title="Sound alerts" icon="bell-ring" tint="warn" {meta}>
  {#if alerts.status === 'loading'}
    <div class="chips" aria-hidden="true">
      {#each SOUNDS as s (s.kind)}<Skeleton w={s.label.length * 8 + 70} h={44} r="22px" delay={0} />{/each}
    </div>
  {:else if alerts.status === 'error'}
    <div class="err">
      <span>Couldn't load your alert settings.</span>
      <Button size="sm" variant="gray" icon="refresh" onclick={() => alerts.load()}>Retry</Button>
    </div>
  {:else}
    <div class="chips" role="group" aria-label="Notify me when the PC hears">
      {#each SOUNDS as s (s.kind)}
        {@const on = alerts.on(s.kind)}
        <Pressable class="chip {on ? 'on' : ''} {flash === s.kind ? 'flash' : ''}" role="switch" selected={on} label="Notify for {s.label.toLowerCase()}" haptic="select" onclick={() => alerts.toggle(s.kind)}>
          <Icon name={s.icon} size={18} stroke={2} />
          <span>{s.label}</span>
          <span class="tb-bell" aria-hidden="true"><Icon name={on ? 'bell' : 'bell-off'} size={14} stroke={2.2} /></span>
        </Pressable>
      {/each}
    </div>
  {/if}
  <p class="foot">
    {#if last}
      <strong>Last heard: {soundMeta(last.kind).label}</strong> · {ago(last.ts, now)}<br />
    {/if}
    Detected on your PC while you're listening. You'll get a notification for the sounds that are on.
  </p>
</Card>

<style>
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .chips :global(.chip) {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 12px 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    transition:
      background-color 160ms var(--ease-out),
      color 160ms var(--ease-out),
      box-shadow 240ms var(--ease-out);
  }
  .chips :global(.chip.on) {
    background: var(--warn-bg);
    color: var(--label);
  }
  .chips :global(.chip.on > :first-child) {
    color: var(--warn);
  }
  .chips :global(.chip.flash) {
    box-shadow: 0 0 0 2px var(--warn);
    animation: flash 0.8s ease-in-out 3;
  }
  .chips :global(.tb-bell) {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-3);
  }
  .chips :global(.chip.on .tb-bell) {
    background: var(--warn);
    color: oklch(0.2 0.02 60);
  }
  @keyframes flash {
    50% {
      opacity: 0.6;
    }
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .err span {
    flex: 1;
  }
  .foot {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption1);
    line-height: 1.45;
    color: var(--label-3);
  }
  .foot strong {
    color: var(--label-2);
    font-weight: var(--w-semibold);
  }
  @media (prefers-reduced-motion: reduce) {
    .chips :global(.chip.flash) {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .chips :global(.chip.flash) {
    animation: none;
  }
</style>
