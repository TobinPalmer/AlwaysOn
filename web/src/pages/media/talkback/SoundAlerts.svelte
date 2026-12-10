<!--
  Sound alerts: the PC watches its own microphone on-device for a few household sounds and pushes
  a notification to this phone (GET/PUT /mic/alerts). This runs on the agent whether or not anyone
  is listening; sounds heard while you listen also show up live (row badge + caption pill).
  An inset list: a Push row, then one switch per sound with when it was last heard.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { ago } from '$lib/core/format';
  import type { SoundAlerts, LiveCaptions } from './stores.svelte';
  import { SOUNDS } from './types';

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

  // badge the row of the sound that was just heard live
  let flash = $state<string | null>(null);
  $effect(() => {
    const s = captions.lastSound;
    if (!s) return;
    flash = s.kind;
    now = Date.now();
    const t = setTimeout(() => (flash = null), 6000);
    return () => clearTimeout(t);
  });

  const meta = $derived(alerts.status === 'ok' ? (alerts.count ? `${alerts.count} on` : 'Off') : undefined);
  const sub = (k: (typeof SOUNDS)[number]) => {
    const l = alerts.last(k.kind);
    return l && now - l.ts < 24 * 3600_000 ? `Heard ${ago(l.ts, now)}` : k.hint;
  };
</script>

<Card title="Sound alerts" icon="bell-ring" tint="warn" {meta} padding="none">
  {#if alerts.status === 'loading'}
    <div class="rows" aria-hidden="true">
      {#each [0, 1, 2, 3] as i (i)}
        <div class="sk"><Skeleton w={30} h={30} r="8px" delay={0} /><span class="skt"><Skeleton w="42%" h={15} delay={0} /><Skeleton w="30%" h={12} delay={0} /></span><Skeleton w={51} h={31} r="16px" delay={0} /></div>
      {/each}
    </div>
  {:else if alerts.status === 'error'}
    <div class="err">
      <span>Couldn't load your alert settings.</span>
      <Button size="sm" variant="gray" icon="refresh" onclick={() => alerts.load()}>Retry</Button>
    </div>
  {:else}
    <div class="rows">
      <ListRow title="Notify this phone" subtitle="Even when AlwaysOn is closed" icon="bell" iconTint="bad">
        {#snippet accessory()}
          <Switch checked={alerts.push} label="Push notifications for sound alerts" tint="good" onchange={(c) => alerts.setPush(c)} />
        {/snippet}
      </ListRow>
    </div>
    <h4 class="t-eyebrow eb">Listen for</h4>
    <div class="rows" role="group" aria-label="Sounds to listen for">
      {#each SOUNDS as s (s.kind)}
        <ListRow title={s.label} subtitle={sub(s)} icon={s.icon} iconTint={s.tint}>
          {#if flash === s.kind}<span class="now">Just now</span>{/if}
          {#snippet accessory()}
            <Switch checked={alerts.on(s.kind)} label="Alert for {s.label.toLowerCase()}" tint="good" onchange={(c) => alerts.toggle(s.kind, c)} />
          {/snippet}
        </ListRow>
      {/each}
    </div>
  {/if}
  <p class="foot">Recognised on your PC — audio never leaves it and nothing is recorded. Works whether or not anyone is listening.</p>
</Card>

<style>
  .rows {
    margin-top: var(--sp-2);
    pointer-events: auto;
  }
  .eb {
    margin: var(--sp-4) var(--card-pad) 0;
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 8px var(--sp-4);
  }
  .skt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .now {
    flex: none;
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    animation: ao-pulse 1.2s ease-in-out 3;
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding: 0 var(--card-pad);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .err span {
    flex: 1;
  }
  .foot {
    margin: var(--sp-2) 0 0;
    padding: var(--sp-3) var(--card-pad) var(--card-pad);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-caption1);
    line-height: 1.45;
    color: var(--label-3);
  }
  @media (prefers-reduced-motion: reduce) {
    .now {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .now {
    animation: none;
  }
</style>
