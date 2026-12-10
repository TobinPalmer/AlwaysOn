<!--
  Alerts & automations for the battery: low-battery and power-cut alerts and the morning
  full-charge schedule, each backed by an ordinary Automation (created on first enable, then
  enabled/disabled with PUT). Reflects automations made elsewhere (e.g. "Alert at 15% battery").
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ScheduleSheet from './ScheduleSheet.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte';
  import { RULES, clockLabel, cutMinutes, findMorning, findRule, lowThreshold, morningInputs, planOf, type MorningPlan, type RuleKey } from './automations';
  import type { Automation, AutomationsTopic } from '$lib/types/extras';

  interface Props {
    /** the everyday limit to return to after the morning (not 100 while travel mode is on) */
    baseLimit: number;
    scheduleSupported: boolean;
  }
  let { baseLimit, scheduleSupported }: Props = $props();

  const autos = topic<AutomationsTopic>('automations');
  const list = $derived(autos.value?.automations);
  const low = $derived(findRule(list, 'low'));
  const cut = $derived(findRule(list, 'powercut'));
  const morning = $derived(findMorning(list));
  const morningOn = $derived(!!morning.full?.enabled);
  const plan = $derived(planOf(morning.full, morning.back, baseLimit >= 100 ? 80 : baseLimit));

  let busy = $state<Record<string, boolean>>({});

  const replace = (a: Automation) => autos.patch((t) => ({ ...t, automations: [...(t?.automations ?? []).filter((x) => x.id !== a.id), a] }));
  const setEnabled = (id: string, on: boolean) => autos.patch((t) => ({ ...t, automations: (t?.automations ?? []).map((x) => (x.id === id ? { ...x, enabled: on } : x)) }));

  async function toggle(key: RuleKey, on: boolean) {
    const ex = key === 'low' ? low : cut;
    busy[key] = true;
    if (ex) setEnabled(ex.id, on);
    try {
      if (ex) {
        const r = await api.put<Automation>(`/automations/${encodeURIComponent(ex.id)}`, { enabled: on });
        if (r && r.id) replace(r);
      } else if (on) {
        const r = await api.post<Automation>('/automations', RULES[key].make());
        if (r && r.id) replace(r);
      }
      haptic('success');
      const what = key === 'low' ? `Low-battery alert ${on ? 'on' : 'off'}` : `Power-cut alert ${on ? 'on' : 'off'}`;
      toast.show(what, { icon: on ? 'bell-ring' : 'bell' });
    } catch (e) {
      if (ex) setEnabled(ex.id, !on);
      haptic('error');
      toast.error(e);
    } finally {
      busy[key] = false;
    }
  }

  let sheet = $state(false);
  async function saveMorning(p: MorningPlan) {
    busy.morning = true;
    const [full, back] = morningInputs(p);
    try {
      const pairs: [Automation | null, typeof full][] = [
        [morning.full, full],
        [morning.back, back],
      ];
      for (const [ex, body] of pairs) {
        const r = ex ? await api.put<Automation>(`/automations/${encodeURIComponent(ex.id)}`, body) : await api.post<Automation>('/automations', body);
        if (r && r.id) replace(r);
      }
      haptic('success');
      toast.show(`100% ${p.days === 'weekdays' ? 'on weekday mornings' : 'every morning'} from ${clockLabel(p.from)}`, { icon: 'calendar' });
      sheet = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy.morning = false;
    }
  }
  async function setMorning(on: boolean) {
    if (on && !morning.full) {
      sheet = true; // first time: pick the times
      return;
    }
    busy.morning = true;
    const ids = [morning.full, morning.back].filter((a): a is Automation => !!a);
    for (const a of ids) setEnabled(a.id, on);
    try {
      for (const a of ids) await api.put(`/automations/${encodeURIComponent(a.id)}`, { enabled: on });
      haptic('success');
      toast.show(on ? 'Morning full charge on' : 'Morning full charge off', { icon: 'calendar' });
    } catch (e) {
      for (const a of ids) setEnabled(a.id, !on);
      haptic('error');
      toast.error(e);
    } finally {
      busy.morning = false;
    }
  }
  async function removeMorning() {
    busy.morning = true;
    try {
      for (const a of [morning.full, morning.back]) if (a) await api.del(`/automations/${encodeURIComponent(a.id)}`);
      autos.patch((t) => ({ ...t, automations: (t?.automations ?? []).filter((x) => x.template !== morning.full?.template && x.template !== morning.back?.template) }));
      haptic('success');
      toast.show('Morning full charge off', { icon: 'calendar' });
      sheet = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy.morning = false;
    }
  }

  const lowOn = $derived(!!low?.enabled);
  const cutOn = $derived(!!cut?.enabled);
  const lowPct = $derived(lowThreshold(low));
  const cutMin = $derived(cutMinutes(cut));
  const morningSub = $derived(
    morning.full ? `${clockLabel(plan.from)}–${clockLabel(plan.until)} ${plan.days === 'weekdays' ? 'on weekdays' : 'every day'}, then back to ${plan.back}%` : '100% before you leave, then back to the limit',
  );
</script>

<ListGroup header="Alerts & automations" footer="Saved as automations on your PC, so they run even when this app is closed.">
  {#if !autos.value}
    <div class="sk"><Skeleton lines={3} /></div>
  {:else}
    <ListRow title="Alert below {lowPct}%" subtitle="When it's running on battery" icon="bell" iconTint="warn" haptic={false}>
      {#snippet accessory()}<Switch checked={lowOn} disabled={busy.low} label="Alert me when the battery drops below {lowPct}%" onchange={(v) => toggle('low', v)} tint="good" />{/snippet}
    </ListRow>
    <ListRow title="Power-cut alert" subtitle="If it's on battery for over {cutMin} min" icon="warning" iconTint="bad" haptic={false}>
      {#snippet accessory()}<Switch checked={cutOn} disabled={busy.powercut} label="Alert if it's on battery for over {cutMin} minutes" onchange={(v) => toggle('powercut', v)} />{/snippet}
    </ListRow>
    {#if scheduleSupported}
      <ListRow title="Full charge in the morning" subtitle={morningSub} icon="calendar" iconTint="accent" onclick={() => (sheet = true)} chevron={false}>
        {#snippet accessory()}<Switch checked={morningOn} disabled={busy.morning} label="Full charge in the morning" onchange={setMorning} />{/snippet}
      </ListRow>
    {/if}
    <ListRow title="All automations" icon="automation" iconTint="neutral" onclick={() => nav.push('automations')} />
  {/if}
</ListGroup>

{#if scheduleSupported}
  <ScheduleSheet bind:open={sheet} {plan} active={!!morning.full} busy={busy.morning} onsave={saveMorning} onremove={removeMorning} />
{/if}

<style>
  .sk {
    padding: var(--sp-4);
  }
</style>
