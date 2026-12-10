<!--
  Schedules: the "Schedule…" entry plus every automation that runs a power action — recurring
  ("Restart every day at 4:00 AM") and armed one-shots ("Shut down when the Blender render
  finishes"). Toggle with the switch, tap to edit (or delete) in Automations. One-shots that
  already ran drop off after a day.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte';
  import { ago } from '$lib/core/format';
  import { OPS, TEMPLATE_WHEN, automationOp, automationWhen } from '../power';
  import type { Automation } from '$lib/types/extras';

  interface Props {
    automations: Automation[];
    sub: string;
    title: string;
    onopen: () => void;
    onchange: (a: Automation) => void;
  }
  let { automations, sub, title, onopen, onchange }: Props = $props();

  // spent one-shots (disabled after running) drop off after a day
  const rows = $derived(
    automations
      .map((a) => ({ a, op: automationOp(a) }))
      .filter((r) => r.op && !(r.a.template === TEMPLATE_WHEN && !r.a.enabled && r.a.last_run_ms && Date.now() - r.a.last_run_ms > 86400e3))
      .sort((x, y) => Number(y.a.enabled) - Number(x.a.enabled) || x.a.name.localeCompare(y.a.name)),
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
  function status(a: Automation) {
    const when = automationWhen(a);
    if (a.template === TEMPLATE_WHEN) {
      if (a.enabled) return `${when} · once`;
      return a.last_run_ms ? `Ran ${ago(a.last_run_ms)}` : `${when} · off`;
    }
    return when;
  }
</script>

<ListGroup header="Schedules">
  <ListRow {title} subtitle={sub} icon="clock" iconTint="accent" chevron onclick={onopen} />
  {#each rows as r (r.a.id)}
    {@const m = OPS[r.op!]}
    <ListRow title={r.a.name} subtitle={status(r.a)} icon={m.icon} iconTint={r.a.enabled ? (m.danger ? 'bad' : m.tone === 'cool' ? 'cool' : 'accent') : 'neutral'} onclick={() => nav.push('automations', { edit: r.a.id })}>
      {#snippet accessory()}
        <Switch checked={r.a.enabled} disabled={busy === r.a.id} label="{r.a.name} enabled" onchange={(v) => toggle(r.a, v)} />
      {/snippet}
    </ListRow>
  {/each}
</ListGroup>
