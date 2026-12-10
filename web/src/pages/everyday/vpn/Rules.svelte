<!-- Auto-connect rules: each toggle is a real automation (POST /automations, tagged by `template`), so it shows
     up — and can be fine-tuned — in Automations. Toggles flip instantly and roll back if the PC says no. --><script lang="ts">
  import type { Automation, AutomationsTopic } from '$lib/types/extras';
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { RULES, type VpnRule } from '../vpn';

  const live = topic<AutomationsTopic>('automations');
  let fetched = $state<Automation[] | null>(null);
  let loadErr = $state(false);
  const list = $derived(live.value?.automations ?? fetched ?? []);
  const rules = $derived(RULES.filter((r) => !r.cap || !caps.known || caps.has(r.cap)));
  /** templates with a request in flight — a Set so toggling two rules at once can't clobber each other */
  const busy = new SvelteSet<string>();
  /** optimistic enabled state while a request is in flight */
  let local = $state<Record<string, boolean>>({});

  async function load() {
    loadErr = false;
    try {
      fetched = (await api.get<{ automations: Automation[] }>('/automations')).automations;
    } catch {
      loadErr = !live.value;
    }
  }
  onMount(() => {
    if (!live.value) load();
  });

  // "last run 3 min ago" keeps ticking without waiting for the next automations frame
  let now = $state(Date.now());
  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 30000);
    return () => clearInterval(t);
  });

  const find = (r: VpnRule) => list.find((a) => a.template === r.template) ?? null;
  const isOn = (r: VpnRule) => local[r.template] ?? find(r)?.enabled ?? false;

  async function setRule(r: VpnRule, on: boolean, quiet = false) {
    if (busy.has(r.template)) return false;
    const a = find(r);
    busy.add(r.template);
    local[r.template] = on;
    try {
      let next: Automation;
      if (a) next = await api.put<Automation>(`/automations/${a.id}`, { enabled: on });
      else next = await api.post<Automation>('/automations', { ...r.build(), enabled: on });
      fetched = [...(fetched ?? list).filter((x) => x.id !== next.id), next];
      if (!quiet && on && !a) toast.success(`${r.title} — added to Automations`, { action: { label: 'Edit', run: () => nav.push('automations', { edit: next.id }) } });
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? `Couldn’t ${on ? 'turn on' : 'turn off'} “${r.title}”: ${e.message}` : e);
      return false;
    } finally {
      // dropping the override puts the switch back to the PC's answer (the rollback on failure)
      delete local[r.template];
      busy.delete(r.template);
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
    if (!a || !isOn(r) || !a.last_run_ms) return r.sub;
    return `Ran ${a.run_count}× · last ${ago(a.last_run_ms, now)}`;
  }
  const count = $derived(rules.filter(isOn).length);
  const clash = $derived(rules.some((r) => r.template === 'vpn.gaming' && isOn(r)) && rules.some((r) => r.template === 'vpn.reconnect' && isOn(r)));
  const footer = $derived(
    clash
      ? '“Reconnect if it drops” will turn IPVanish back on 30 s into a game. Turn one of them off.'
      : count
        ? `${count} ${count === 1 ? 'rule is' : 'rules are'} running on the PC, even when your phone is off. Tap one to fine-tune it.`
        : 'Rules run on the PC as automations, even when your phone is off.',
  );
</script>

{#if !caps.known || caps.has('automations')}
  <ListGroup header="Auto-Connect" {footer}>
    {#if loadErr}
      <ListRow title="Couldn’t load your rules" subtitle="Switches may not match the PC" icon="warning" iconTint="warn" value="Retry" onclick={load} chevron={false} />
    {/if}
    {#each rules as r (r.template)}
      {@const a = find(r)}
      <ListRow title={r.title} subtitle={sub(r)} icon={r.icon} iconTint={r.tint} onclick={a ? () => nav.push('automations', { edit: a.id }) : undefined} chevron={!!a}>
        {#snippet accessory()}
          <Switch checked={isOn(r)} label={r.title} onchange={(c) => setRule(r, c)} />
        {/snippet}
      </ListRow>
    {/each}
    <ListRow title="Open in Automations" icon="automation" iconTint="accent" to="automations" />
  </ListGroup>
{/if}
