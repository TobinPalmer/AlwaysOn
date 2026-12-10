<!--
  Tap a sensor → its sheet: value coloured by threshold, history (range-aware when the agent's
  /system/history carries the field, else since the page opened) with the warm/hot bands, and for
  temperatures an "Alert me above …" switch that writes an Automation (metric trigger → alert.send).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { Automation } from '$lib/types/extras';
  import { RANGES } from '../history.svelte.js';
  import HistoryPanel from './HistoryPanel.svelte';
  import { snap } from './snapshot.svelte.js';
  import { sensorsOf, type Sensor } from './sensors';
  import { localLabel, localPeriod, toneColor } from './metrics';
  import type { HistP } from './types';

  interface Props {
    open?: boolean;
    id: string;
  }
  let { open = $bindable(false), id }: Props = $props();

  let last = $state.raw<Sensor | null>(null);
  const live = $derived(sensorsOf(snap.s).find((x) => x.id === id) ?? null);
  $effect(() => {
    if (live) last = live;
  });
  const x = $derived(live ?? (last?.id === id ? last : null));

  const pts = $derived(snap.hist.points as HistP[]);
  const fromHist = $derived(!!x?.hist && pts.some((p) => p[x.hist!] != null));
  const values = $derived(fromHist && x?.hist ? pts.map((p) => Number(p[x.hist!] ?? 0)) : snap.local(`sensor:${id}`));
  const period = $derived(fromHist ? RANGES[snap.range].title : localPeriod(values.length));

  const fmt = $derived.by(() => {
    switch (x?.kind) {
      case 'temp':
        return (v: number) => `${Math.round(v)}°`;
      case 'fan':
        return (v: number) => `${Math.round(v).toLocaleString()} rpm`;
      case 'volt':
        return (v: number) => `${v.toFixed(2)} V`;
      default:
        return (v: number) => `${v.toFixed(v < 10 ? 1 : 0)} W`;
    }
  });
  const axis = $derived(x?.kind === 'fan' ? (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`) : undefined);
  const bands = $derived(
    x?.limits
      ? [
          { from: x.limits[0], to: x.limits[1], color: 'var(--warn)', label: 'Warm' },
          { from: x.limits[1], to: x.limits[1] + 15, color: 'var(--bad)', label: 'Hot' },
        ]
      : undefined,
  );
  const color = $derived(x?.kind === 'temp' ? 'var(--label-2)' : x?.kind === 'fan' ? 'var(--sys-gpu, var(--cool))' : 'var(--warn)');

  // ------------------------------------------------------------------ threshold alert (Automations)
  let rule = $state<Automation | null>(null);
  /** null = not checked yet / not supported: the row stays hidden */
  let alertsOk = $state<boolean | null>(null);
  let busy = $state(false);
  const hot = $derived(x?.limits?.[1] ?? null);

  async function loadRule(path: string) {
    try {
      const r = await api.get<{ automations: Automation[] }>('/automations');
      rule = r.automations.find((a) => a.trigger.type === 'metric' && a.trigger.path === path) ?? null;
      alertsOk = true;
    } catch {
      alertsOk = false;
    }
  }
  $effect(() => {
    const path = open ? x?.path : undefined;
    if (path) untrack(() => loadRule(path));
  });

  async function toggleAlert(on: boolean) {
    if (!x?.path || hot == null) return;
    busy = true;
    try {
      if (rule) {
        rule = await api.put<Automation>(`/automations/${encodeURIComponent(rule.id)}`, { enabled: on });
      } else if (on) {
        rule = await api.post<Automation>('/automations', {
          name: `${x.title} above ${hot}°C`,
          description: 'Created from the System page.',
          enabled: true,
          cooldown_s: 900,
          trigger: { type: 'metric', path: x.path, op: '>', value: hot, for_s: 60 },
          conditions: [],
          actions: [{ action: 'alert.send', args: { title: `${x.title} is above ${hot}°C`, level: 'warning' } }],
        });
      }
      haptic('success');
      toast.success(on ? `You'll get an alert above ${hot}°` : 'Alert turned off');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title={x?.title ?? 'Sensor'} subtitle={x?.sub} detents={['medium', 'large']} closeButton>
  <div class="sheet">
    {#if x}
      <HistoryPanel
        value={x.text}
        caption={x.kind === 'temp' ? (x.tone === 'hot' ? 'Hot' : x.tone === 'warm' ? 'Warm' : 'Normal') : x.kind === 'fan' ? 'Fan speed' : x.kind === 'volt' ? 'Voltage' : 'Power draw'}
        {color}
        valueColor={toneColor(x.tone, 'var(--label)')}
        {values}
        {period}
        format={fmt}
        {axis}
        min={x.kind === 'temp' ? 20 : 0}
        max={x.limits ? x.limits[1] + 15 : undefined}
        {bands}
        xLabel={fromHist ? snap.hist.label : localLabel}
      />
      {#if x.limits}
        <ListGroup footer="The same thresholds colour the chart bands and the sensor tiles.">
          <ListRow title="Normal" value="below {x.limits[0]}°">
            {#snippet leading()}<span class="key" style="--c:var(--label-3)"></span>{/snippet}
          </ListRow>
          <ListRow title="Warm" value="{x.limits[0]}–{x.limits[1]}°">
            {#snippet leading()}<span class="key" style="--c:var(--warn)"></span>{/snippet}
          </ListRow>
          <ListRow title="Hot" value="{x.limits[1]}° and above">
            {#snippet leading()}<span class="key" style="--c:var(--bad)"></span>{/snippet}
          </ListRow>
        </ListGroup>
      {/if}
      {#if x.path && hot != null && alertsOk}
        <ListGroup footer="Creates an automation that sends an alert when it stays above {hot}° for a minute (at most every 15 minutes). Edit it in Automations.">
          <ListRow title="Alert me above {hot}°" icon="bell" iconTint="warn">
            {#snippet accessory()}
              <Switch checked={!!rule?.enabled} disabled={busy} label="Alert me above {hot} degrees" onchange={toggleAlert} />
            {/snippet}
          </ListRow>
        </ListGroup>
      {/if}
    {:else}
      <ListGroup><ListRow title="This sensor isn't reporting right now" icon="warning" iconTint="warn" chevron={false} /></ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .key {
    width: 12px;
    height: 12px;
    border-radius: 4px;
    background: color-mix(in oklch, var(--c) 45%, transparent);
  }
</style>
