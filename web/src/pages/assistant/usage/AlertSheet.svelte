<!--
  Quota alert ("Notify me before quota runs out"): pick the threshold (Stepper) and the pools inline,
  then one button creates (or updates) one automation per pool. With nothing configured it opens on the
  smart default the page suggests (the pool that runs out first, at the % left ~30 min before it does),
  and shows the lead time that threshold buys at today's pace. Each automation: trigger `metric usage.ai.antigravity.pools.<key>.remaining_pct < N`,
  action `alert.send`. Confirms with a success haptic and a toast that opens the automation.
  Data: `automations.create` / `automation.set_enabled` actions, PUT /automations/{id}.
-->
<script module lang="ts">
  import type { Automation } from '$lib/types/extras';

  export const ALERT_PREFIX = 'usage.ai.antigravity.pools.';
  /** the "about 30 min before it runs out" alerts made from the forecast */
  export const isRunoutAlert = (a: Automation) => a.trigger.type === 'metric' && a.trigger.path.startsWith(ALERT_PREFIX) && / about to run out$/.test(a.name);
  /** the "under N%" alerts made here */
  export const isLowAlert = (a: Automation) =>
    a.trigger.type === 'metric' && a.trigger.path.startsWith(ALERT_PREFIX) && a.trigger.path.endsWith('.remaining_pct') && (a.trigger.op === '<' || a.trigger.op === '<=') && !isRunoutAlert(a);
  export const poolKeyOf = (a: Automation) => (a.trigger.type === 'metric' ? a.trigger.path.slice(ALERT_PREFIX.length).split('.')[0] : '');
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';
  import { runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import { leadText, leftTone, listOr } from '../usage';

  interface Props {
    open?: boolean;
    pools: { key: string; label: string; left: number }[];
    alerts: Automation[];
    /** the smart default to preselect when no alert is on */
    suggest?: { pool: string; pct: number } | null;
    /** quota % per hour at the current pace, for pools that run out before they reset */
    pace?: Record<string, number>;
    onchanged?: () => void;
  }
  let { open = $bindable(false), pools, alerts, suggest = null, pace = {}, onchanged }: Props = $props();

  const enabled = $derived(alerts.filter((a) => a.enabled));
  let pct = $state(15);
  let picked = $state<string[]>([]);
  let busy = $state(false);

  // fresh state each time the sheet opens: the current alert, else the smart default, else 15% on every pool
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      const a = enabled[0];
      const s = suggest && pools.some((p) => p.key === suggest!.pool) ? suggest : null;
      pct = a && a.trigger.type === 'metric' ? Number(a.trigger.value) || 15 : (s?.pct ?? 15);
      picked = enabled.length ? [...new Set(enabled.map(poolKeyOf))].filter((k) => pools.some((p) => p.key === k)) : s ? [s.pool] : pools.map((p) => p.key);
    }
    wasOpen = open;
  });
  // fine steps at the bottom (a ~30 min lead is often a few %), fives above
  const step = $derived(pct < 10 ? 1 : 5);
  /** "About 30 min before Gemini Flash runs out at today's pace" */
  const lead = $derived.by(() => {
    const paced = pools.filter((p) => picked.includes(p.key) && pace[p.key]);
    if (paced.length !== 1 || picked.length !== 1) return null;
    const p = paced[0];
    return pct >= p.left ? `${p.label} is already under ${pct}%.` : `About ${leadText(pct / pace[p.key])} before ${p.label} runs out at today’s pace.`;
  });

  const all = $derived(picked.length === pools.length);
  const toggle = (k: string) => (picked = picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]);
  const labels = $derived(pools.filter((p) => picked.includes(p.key)).map((p) => p.label));
  const unchanged = $derived(
    enabled.length > 0 &&
      enabled.length === picked.length &&
      enabled.every((a) => picked.includes(poolKeyOf(a)) && a.trigger.type === 'metric' && Number(a.trigger.value) === pct),
  );

  async function save() {
    if (!picked.length || busy) return;
    busy = true;
    haptic('medium');
    try {
      let firstId: string | undefined;
      for (const p of pools) {
        const path = `${ALERT_PREFIX}${p.key}.remaining_pct`;
        const same = alerts.filter((a) => a.trigger.type === 'metric' && a.trigger.path === path);
        const existing = same.find((a) => a.enabled) ?? same[0];
        if (!picked.includes(p.key)) {
          if (existing?.enabled) await runAction('automation.set_enabled', { id: existing.id, enabled: false }, { silent: true });
          continue;
        }
        const body = {
          trigger: { type: 'metric' as const, path, op: '<' as const, value: pct, for_s: 0 },
          actions: [{ action: 'alert.send', args: { title: `${p.label} quota is low`, body: `Under ${pct}% left. Background AI may pause until it resets.`, level: 'warning' } }],
        };
        let id: string | undefined = existing?.id;
        if (existing) {
          await api.put(`/automations/${existing.id}`, { ...body, enabled: true });
        } else {
          const r = await runAction<{ automation?: Automation }>('automations.create', { name: `Low AI quota: ${p.label}`, description: 'Created from AI Usage', cooldown_s: 3600, ...body }, { silent: true });
          id = r?.automation?.id;
          // automations.create saves new automations switched off; this one was asked for
          if (id) await runAction('automation.set_enabled', { id, enabled: true }, { silent: true });
        }
        firstId ??= id;
      }
      haptic('success');
      const id = firstId;
      toast.success(lead && !lead.includes('already') ? `We’ll alert you ${lead.replace(/^About/, 'about').replace(/\.$/, '')}` : `We’ll alert you when ${listOr(labels)} drops under ${pct}%`, id ? { action: { label: picked.length > 1 ? 'Automations' : 'View', run: () => nav.push('automations', picked.length > 1 ? {} : { edit: id }) }, duration: 5000 } : {});
      open = false;
      onchanged?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  async function turnOff() {
    busy = true;
    haptic('medium');
    try {
      for (const a of enabled) await runAction('automation.set_enabled', { id: a.id, enabled: false }, { silent: true });
      haptic('light');
      toast.show('Quota alerts off', { icon: 'bell-off' });
      open = false;
      onchanged?.();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title="Quota Alert" subtitle="Sends an alert to your devices">
  <div class="body">
    <div class="hero">
      <div class="herorow">
        <span class="lbl">Alert me under</span>
        <Stepper bind:value={pct} min={1} max={50} {step} label="alert threshold" format={(v) => `${v}%`} size="md" />
      </div>
      {#if lead}<p class="lead num">{lead}</p>{/if}
    </div>

    <ListGroup header="Pools" footer={picked.length ? `Alerts when ${listOr(labels)} drops under ${pct}%. Each pool is an automation you can edit.` : 'Pick at least one pool.'}>
      {#if pools.length > 1}
        <ListRow title="All pools" checked={all} haptic="select" onclick={() => (picked = all ? [] : pools.map((p) => p.key))} />
      {/if}
      {#each pools as p (p.key)}
        <ListRow title={p.label} checked={picked.includes(p.key)} haptic="select" onclick={() => toggle(p.key)}>
          {#snippet accessory()}
            <span class="left num" style="color:{leftTone(p.left)}">{Math.round(p.left)}% left</span>
          {/snippet}
        </ListRow>
      {/each}
    </ListGroup>

    <div class="buttons">
      <Button full size="lg" loading={busy} disabled={!picked.length || unchanged} haptic={false} onclick={save}>{enabled.length ? 'Update Alert' : 'Create Alert'}</Button>
      {#if enabled.length}
        <Button full variant="plain" disabled={busy} onclick={turnOff}>Turn Off Alert</Button>
      {/if}
    </div>
  </div>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .body > :global(.group) {
    margin: 0;
  }
  .hero {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 60px;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .herorow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .lead {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .lbl {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .left {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    margin-right: var(--sp-2);
  }
  .buttons {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
</style>
