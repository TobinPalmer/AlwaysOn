<!-- Auto-connect rules: each toggle is a real automation (POST /automations, tagged by `template`), so it shows
     up — and can be fine-tuned — in Automations. -->
<script lang="ts">
  import type { Automation, AutomationsTopic } from '$lib/types/extras';
  import { onMount } from 'svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { RULES, type VpnRule } from '../vpn';

  const live = topic<AutomationsTopic>('automations');
  let fetched = $state<Automation[] | null>(null);
  const list = $derived(live.value?.automations ?? fetched ?? []);
  const rules = $derived(RULES.filter((r) => !r.cap || !caps.known || caps.has(r.cap)));
  let busy = $state<string | null>(null);
  /** optimistic enabled state while a request is in flight */
  let local = $state<Record<string, boolean>>({});

  onMount(async () => {
    if (live.value) return;
    try {
      fetched = (await api.get<{ automations: Automation[] }>('/automations')).automations;
    } catch {
      fetched = [];
    }
  });

  const find = (r: VpnRule) => list.find((a) => a.template === r.template) ?? null;
  const isOn = (r: VpnRule) => local[r.template] ?? find(r)?.enabled ?? false;

  async function setRule(r: VpnRule, on: boolean, quiet = false) {
    const a = find(r);
    busy = r.template;
    local[r.template] = on;
    try {
      let next: Automation;
      if (a) next = await api.put<Automation>(`/automations/${a.id}`, { enabled: on });
      else next = await api.post<Automation>('/automations', { ...r.build(), enabled: on });
      fetched = [...(fetched ?? list).filter((x) => x.id !== next.id), next];
      if (!quiet) {
        haptic(on ? 'success' : 'light');
        if (on && !a) toast.success(`${r.title} — added to Automations`, { action: { label: 'Edit', run: () => nav.push('automations', { edit: next.id }) } });
      }
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      delete local[r.template];
      busy = null;
    }
  }

  const PAUSED = 'ao.vpn.reconnectPaused';
  /** a manual disconnect would immediately trip "Reconnect if it drops": pause it until the next connect */
  export async function manualDisconnect() {
    const r = RULES.find((x) => x.template === 'vpn.reconnect')!;
    if (!isOn(r)) return;
    if (await setRule(r, false, true)) {
      localStorage.setItem(PAUSED, '1');
      toast.undo('Auto-reconnect paused until you connect again', () => {
        localStorage.removeItem(PAUSED);
        setRule(r, true, true);
      });
    }
  }
  export async function connected() {
    if (localStorage.getItem(PAUSED) !== '1') return;
    localStorage.removeItem(PAUSED);
    const r = RULES.find((x) => x.template === 'vpn.reconnect')!;
    if (!isOn(r)) await setRule(r, true, true);
  }

  function sub(r: VpnRule) {
    const a = find(r);
    if (!a || !a.enabled || !a.last_run_ms) return r.sub;
    return `Ran ${a.run_count}× · last ${ago(a.last_run_ms)}`;
  }
  const count = $derived(rules.filter(isOn).length);
</script>

{#if !caps.known || caps.has('automations')}
  <ListGroup header="Auto-Connect" footer={count ? `${count} ${count === 1 ? 'rule is' : 'rules are'} running on the PC, even when your phone is off.` : 'Rules run on the PC as automations, even when your phone is off.'}>
    {#each rules as r (r.template)}
      {@const a = find(r)}
      <ListRow title={r.title} subtitle={sub(r)} icon={r.icon} iconTint={isOn(r) ? 'good' : 'neutral'} onclick={a ? () => nav.push('automations', { edit: a.id }) : undefined} chevron={false}>
        {#snippet accessory()}
          {#if busy === r.template}
            <span class="rbusy"><Spinner size={18} /></span>
          {:else}
            <Switch checked={isOn(r)} label={r.title} onchange={(c) => setRule(r, c)} />
          {/if}
        {/snippet}
      </ListRow>
    {/each}
    <ListRow title="Open in Automations" icon="automation" iconTint="accent" to="automations" />
  </ListGroup>
{/if}

<style>
  .rbusy {
    display: grid;
    place-items: center;
    width: 51px;
    height: 31px;
  }
</style>
