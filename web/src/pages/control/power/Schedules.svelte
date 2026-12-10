<!--
  Schedules: the "Schedule…" entry plus every automation that runs a power action — recurring
  ("Restart at 4:00 AM · Every day · Next tomorrow 4:00 AM") and armed one-shot "When…" conditions
  ("Shut Down when the Steam download finishes · Once · about 2 h left"). Titles and subtitles are
  generated from the structured trigger (never the stored free-text name). Toggle with the switch,
  tap to edit (or delete) in Automations. One-shots that already ran drop off after a day.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import { ago } from '$lib/core/format';
  import { OPS, TEMPLATE_WHEN, automationOp, automationTitle, automationDays, triggerMin, nextFire, whenAt, upFor, fmtDur, type PowerJob } from '../power';
  import type { Automation } from '$lib/types/extras';

  interface Props {
    automations: Automation[];
    sub: string;
    title: string;
    /** live context for "When…" rows' next-fire estimate */
    jobs?: PowerJob[] | null;
    idle_s?: number | null;
    gpu?: number | null;
    mining?: boolean | null;
    onopen: () => void;
    onchange: (a: Automation) => void;
  }
  let { automations, sub, title, jobs = null, idle_s = null, gpu = null, mining = null, onopen, onchange }: Props = $props();

  // spent one-shots (disabled after running) drop off after a day
  const rows = $derived(
    automations
      .map((a) => ({ a, op: automationOp(a) }))
      .filter((r) => r.op && !(r.a.template === TEMPLATE_WHEN && !r.a.enabled && r.a.last_run_ms && Date.now() - r.a.last_run_ms > 86400e3))
      .sort((x, y) => Number(y.a.enabled) - Number(x.a.enabled) || automationTitle(x.a).localeCompare(automationTitle(y.a))),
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

  /** "about 2 h 10 m left · ≈ 4:40 PM" / "away 12 of 30 min" / "GPU 64% now" for an armed condition */
  function estimate(a: Automation): string | null {
    const t = a.trigger as Automation['trigger'] & Record<string, unknown>;
    if ((t.type as string) === 'job') {
      const j = jobs?.find((x) => x.id === t.job_id || x.app === t.app);
      if (!j) return jobs ? 'Waiting for it to start' : null;
      return j.eta_s != null ? `about ${upFor(j.eta_s)} left · ≈ ${whenAt(Date.now() + j.eta_s * 1000)}` : j.progress != null ? `${Math.round(j.progress * 100)}% done` : null;
    }
    if (t.type === 'metric') {
      if (t.path === 'system.idle_s' && idle_s != null) {
        const need = Number(t.value) / 60;
        return idle_s > 60 ? `away ${fmtDur(Math.min(need * 60, idle_s))} of ${fmtDur(need * 60)}` : 'Someone is using the PC';
      }
      if (String(t.path).startsWith('system.gpu') && gpu != null) return gpu < 10 ? `GPU quiet now (${Math.round(gpu)}%)` : `GPU ${Math.round(gpu)}% now`;
      if (t.path === 'miner.state' && mining != null) return mining ? 'Miner running now' : 'Miner already stopped';
    }
    return null;
  }

  function status(a: Automation): string {
    if (a.template === TEMPLATE_WHEN || triggerMin(a.trigger) == null) {
      if (!a.enabled) return a.last_run_ms ? `Ran ${ago(a.last_run_ms)}` : 'Off';
      const e = estimate(a);
      return e ? `Once · ${e}` : 'Once, then turns off';
    }
    const days = automationDays(a);
    if (!a.enabled) return `${days} · Off`;
    const next = nextFire(a.trigger as { time?: string; weekdays?: never; cron?: string });
    return next ? `${days} · Next ${whenAt(next)}${next - Date.now() < 3 * 3600e3 ? ` (in ${fmtDur((next - Date.now()) / 1000, 1)})` : ''}` : days;
  }
</script>

<div class="wrap">
  <ListGroup header="Schedules">
    <ListRow {title} subtitle={sub} icon="clock" iconTint="accent" chevron onclick={onopen} />
    {#each rows as r (r.a.id)}
      {@const m = OPS[r.op!]}
      {@const name = automationTitle(r.a)}
      <ListRow title={name} subtitle={status(r.a)} icon={m.icon} iconTint={r.a.enabled ? (m.danger ? 'bad' : m.tone === 'cool' ? 'cool' : 'accent') : 'neutral'} onclick={() => nav.push('automations', { edit: r.a.id })}>
        {#snippet accessory()}
          <Switch checked={r.a.enabled} disabled={busy === r.a.id} label="{name} enabled" onchange={(v) => toggle(r.a, v)} />
        {/snippet}
      </ListRow>
    {/each}
  </ListGroup>
</div>

<style>
  .wrap :global(.lrow .title),
  .wrap :global(.lrow .sub) {
    white-space: normal;
  }
  .wrap {
    margin-top: var(--sp-2);
  }
  .wrap :global(.group) {
    margin: 0;
  }
</style>
