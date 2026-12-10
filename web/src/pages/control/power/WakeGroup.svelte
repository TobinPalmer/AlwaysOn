<!--
  Wake & Startup: is this PC reachable after Shut Down (Wake-on-LAN armed, via which NIC / relay,
  with a reachability test), the one-off AlwaysOn wake timer, and recurring wakes — "Weekdays 7:00
  AM" or "3:00 AM, install updates, then sleep" — which are real automations with the gap field
  `trigger.wake`. Data is `power.wake` + POST /power/wake-timer + POST /power/wol/test (gaps, mocked).
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import WakeSheet, { type WakePreset } from './WakeSheet.svelte';
  import WolSheet from './WolSheet.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import { WAKE_LABEL, minOfDay, hm, dayWord, triggerMin, nextFire, whenAt, automationDays, wakeSummary, type WakeInfo, type ScheduleTriggerX } from '../power';
  import type { Automation } from '$lib/types/extras';

  interface Props {
    wake: WakeInfo;
    /** recurring / one-off wake automations (`trigger.wake` set) */
    automations: Automation[];
    onstate: (s: unknown) => void;
    onchange: (a: Automation) => void;
    /** open the wake sheet (deep link `?sheet=wake`) */
    timerOpen?: boolean;
    /** open the Wake-on-LAN sheet (deep link `?sheet=wol`) */
    wolOpen?: boolean;
    preset?: WakePreset | null;
  }
  let { wake, automations, onstate, onchange, timerOpen = $bindable(false), wolOpen = $bindable(false), preset = $bindable(null) }: Props = $props();

  const wol = $derived(wake.wol);
  const wolValue = $derived(!wol.supported ? 'Not Supported' : wol.armed ? 'Ready' : 'Off');
  const wolSub = $derived(!wol.supported ? 'This network adapter can’t wake the PC' : wol.armed ? [wol.iface?.replace(/\s*\(.*\)/, ''), wol.relay ? `via ${wol.relay.replace(/\s*\(.*\)/, '')}` : null].filter(Boolean).join(' · ') : 'Turn on “Wake on magic packet” for the adapter');
  const timer = $derived(wake.timer);

  const rows = $derived(
    automations
      .filter((a) => a.enabled || !a.last_run_ms || Date.now() - a.last_run_ms < 86400e3)
      .map((a) => {
        const min = triggerMin(a.trigger);
        const next = a.enabled ? nextFire(a.trigger as { time?: string }) : null;
        const t = a.trigger as ScheduleTriggerX;
        return {
          a,
          title: min != null ? `Wake at ${hm(min)}` : a.name,
          sub: [automationDays(a), wakeSummary(a), t.wake === 'wol' ? 'Wake-on-LAN' : null, next ? `Next ${whenAt(next)}` : a.enabled ? null : 'Off'].filter(Boolean).join(' · '),
        };
      }),
  );

  let busy = $state<string | null>(null);
  async function toggle(a: Automation, enabled: boolean) {
    busy = a.id;
    onchange({ ...a, enabled });
    try {
      onchange(await api.put<Automation>(`/automations/${a.id}`, { enabled }));
      haptic(enabled ? 'success' : 'light');
    } catch (e) {
      onchange(a);
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  function open(p: WakePreset | null = null) {
    preset = p;
    timerOpen = true;
    haptic('light');
  }
</script>

<div class="wrap">
  <ListGroup
    header="Wake & Startup"
    footer={wake.last_wake ? `Last woke ${dayWord(wake.last_wake.ts)} at ${timeOfDay(wake.last_wake.ts)} by ${WAKE_LABEL[wake.last_wake.source]}${wake.last_wake.detail && wake.last_wake.source !== 'wake_timer' ? ` (${wake.last_wake.detail})` : ''}.` : undefined}
  >
    <ListRow title="Wake-on-LAN" subtitle={wolSub} icon="ethernet" iconTint={wol.armed ? 'good' : 'neutral'} value={wolValue} chevron onclick={() => ((wolOpen = true), haptic('light'))} />
    <ListRow
      title="Wake Timer"
      subtitle={!wake.timers_allowed ? 'Wake timers are off in this power plan' : timer ? 'Wakes from sleep or hibernate' : 'Wake from sleep or hibernate at a set time'}
      icon="sunrise"
      iconTint="warn"
      value={timer ? `${dayWord(timer.at_ms)} ${hm(minOfDay(timer.at_ms))}` : 'Off'}
      disabled={!wake.timers_allowed && !wol.armed}
      chevron
      onclick={() => open()}
    />
    {#each rows as r (r.a.id)}
      <ListRow title={r.title} subtitle={r.sub} icon="calendar" iconTint={r.a.enabled ? 'warn' : 'neutral'} onclick={() => nav.push('automations', { edit: r.a.id })}>
        {#snippet accessory()}
          <Switch checked={r.a.enabled} disabled={busy === r.a.id} label="{r.title} enabled" onchange={(v) => toggle(r.a, v)} />
        {/snippet}
      </ListRow>
    {/each}
    <ListRow title="Wake, Do Something, Sleep…" subtitle="e.g. 3:00 AM: install updates, then sleep" icon="automation" iconTint="accent" chevron onclick={() => open({ task: 'updates', repeat: 'daily', at: 180 })} />
  </ListGroup>
</div>

<WakeSheet bind:open={timerOpen} {wake} {preset} {onstate} oncreated={onchange} />
<WolSheet bind:open={wolOpen} {wake} />

<style>
  .wrap {
    margin-top: var(--sp-2);
  }
  .wrap :global(.group) {
    margin: 0;
  }
  .wrap :global(.lrow .sub) {
    white-space: normal;
  }
</style>
