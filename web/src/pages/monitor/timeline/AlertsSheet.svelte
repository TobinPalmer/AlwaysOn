<!--
  Timeline notifications: privacy alerts (camera / mic → push), the morning digest, and the muted
  kinds of event. Both toggles write ordinary automations (see alerts.svelte.ts).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { ago } from '$lib/core/format';
  import { alerts, MORNING_AT, type PrivacyMode } from './alerts.svelte.js';
  const atLabel = (() => {
    const [h, m] = MORNING_AT.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  })();
  import { mutes, type MuteRule } from './store.svelte.js';
  import { src } from './model';

  interface Props {
    open: boolean;
    aiOn: boolean;
    now: number;
  }
  let { open = $bindable(), aiOn, now }: Props = $props();

  $effect(() => {
    if (open) {
      void alerts.load(true);
      void mutes.load();
    }
  });

  const priv = $derived(alerts.privacy);

  async function togglePrivacy(on: boolean) {
    try {
      await alerts.setPrivacy(on);
      haptic(on ? 'success' : 'tick');
      toast.success(on ? "You'll be notified when the camera or mic is used" : 'Privacy alerts off');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async function setMode(m: PrivacyMode) {
    if (!priv.on) return;
    try {
      await alerts.setPrivacy(true, m);
      haptic('select');
    } catch (e) {
      toast.error(e);
    }
  }
  async function toggleMorning(on: boolean) {
    try {
      await alerts.setMorning(on);
      haptic(on ? 'success' : 'tick');
      toast.success(on ? `Digest every morning at ${atLabel}` : 'Morning digest off');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async function unmute(r: MuteRule) {
    haptic('tick');
    await mutes.remove(r);
    toast.success(`Showing “${r.label}” again`);
  }
</script>

<Sheet bind:open title="Notifications" detents={['medium', 'large']} surface="grouped">
  {#if alerts.supported === false}
    <p class="note">Alerts need Automations, which this PC's agent doesn't have yet. Muted events below still work.</p>
  {:else}
    <ListGroup header="Privacy" footer={priv.mode === 'risky' ? 'Only when the PC is locked or the device isn’t one of yours.' : 'Every time a device turns on the camera or microphone.'}>
      <ListRow icon="eye" iconTint="warn" title="Camera & mic alerts" subtitle="Push to your devices">
        {#snippet accessory()}
          <Switch checked={priv.on} disabled={alerts.busy || alerts.supported === null} label="Camera and microphone alerts" onchange={togglePrivacy} />
        {/snippet}
      </ListRow>
      {#if priv.on}
        <div class="seg">
          <Segmented
            size="sm"
            label="When to notify"
            value={priv.mode}
            options={[
              { value: 'always', label: 'Every time' },
              { value: 'risky', label: 'Locked or unknown' },
            ]}
            onchange={setMode}
          />
        </div>
      {/if}
    </ListGroup>

    {#if aiOn}
      <ListGroup header="Daily digest" footer="A short summary of the last 24 h, sent as a notification.">
        <ListRow icon="sunrise" iconTint="accent" title="Every morning" subtitle="At {atLabel}">
          {#snippet accessory()}
            <Switch checked={!!alerts.morning} disabled={alerts.busy || alerts.supported === null} label="Morning digest" onchange={toggleMorning} />
          {/snippet}
        </ListRow>
      </ListGroup>
    {/if}

    <ListGroup>
      <ListRow icon="automation" iconTint="neutral" title="All automations" chevron onclick={() => ((open = false), nav.push('automations'))} />
    </ListGroup>
  {/if}

  <ListGroup header="Muted" footer={mutes.rules.length ? 'Muted kinds of event are hidden and left out of the counts.' : 'Long-press an event and choose Mute to hide that kind of event.'}>
    {#if mutes.rules.length}
      {#each mutes.rules as r (r.id)}
        <ListRow icon={src(r.source).icon} iconTint="neutral" title={r.label} subtitle="{src(r.source).label}{r.created_ms ? ` · muted ${ago(Math.min(r.created_ms, now), now)}` : ''}">
          {#snippet accessory()}
            <Button variant="gray" size="sm" onclick={() => unmute(r)}>Unmute</Button>
          {/snippet}
        </ListRow>
      {/each}
    {:else}
      <ListRow icon="bell-off" iconTint="neutral" title="Nothing muted" />
    {/if}
  </ListGroup>
</Sheet>

<style>
  .note {
    margin: 0 var(--sp-4) var(--sp-4);
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label-2);
  }
  .seg {
    padding: var(--sp-2) var(--sp-4) var(--sp-3);
  }
</style>
