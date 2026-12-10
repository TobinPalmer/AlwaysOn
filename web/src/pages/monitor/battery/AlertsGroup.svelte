<!--
  Alerts & automations for the battery: low-battery and power-cut alerts and the morning
  full-charge schedule, each backed by an ordinary Automation (created on first enable, then
  enabled/disabled and retuned with PUT). Every threshold is tunable right on the row: tapping a
  row opens a pop-up menu (low-battery %, power-cut minutes) or the schedule sheet (morning
  times); the switch stays on/off only. Reflects automations made elsewhere ("Alert at 15% battery").
  Deep links: ?alert=low | ?alert=cut opens that row's menu, ?sheet=morning the schedule.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import ScheduleSheet from './ScheduleSheet.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { CUT_CHOICES, LOW_CHOICES, RULES, choices, clockLabel, cutMinutes, findMorning, findRule, lowThreshold, morningInputs, planOf, retune, type MorningPlan, type RuleKey } from './automations';
  import type { Automation, AutomationsTopic } from '$lib/types/extras';

  interface Props {
    /** the everyday limit to return to after the morning (not 100 while travel mode is on) */
    baseLimit: number;
    scheduleSupported: boolean;
    /** deep link: 'low' | 'cut' opens that menu, 'morning' the schedule sheet */
    open?: string;
  }
  let { baseLimit, scheduleSupported, open: openParam }: Props = $props();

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

  const lowOn = $derived(!!low?.enabled);
  const cutOn = $derived(!!cut?.enabled);
  const lowPct = $derived(lowThreshold(low));
  const cutMin = $derived(cutMinutes(cut));
  const valueOf = (key: RuleKey) => (key === 'low' ? lowPct : cutMin);
  const label = (key: RuleKey, on: boolean, v = valueOf(key)) => (key === 'low' ? `Low-battery alert ${on ? `on · below ${v}%` : 'off'}` : `Power-cut alert ${on ? `on · after ${v} min` : 'off'}`);

  async function toggle(key: RuleKey, on: boolean) {
    const ex = key === 'low' ? low : cut;
    busy[key] = true;
    if (ex) setEnabled(ex.id, on);
    try {
      if (ex) {
        const r = await api.put<Automation>(`/automations/${encodeURIComponent(ex.id)}`, { enabled: on });
        if (r && r.id) replace(r);
      } else if (on) {
        const r = await api.post<Automation>('/automations', RULES[key].make(valueOf(key)));
        if (r && r.id) replace(r);
      }
      haptic('success');
      toast.show(label(key, on), { icon: on ? 'bell-ring' : 'bell' });
    } catch (e) {
      if (ex) setEnabled(ex.id, !on);
      haptic('error');
      toast.error(e);
    } finally {
      busy[key] = false;
    }
  }

  /** Move a rule to a new threshold; picking a value for a rule that doesn't exist yet turns it on. */
  async function tune(key: RuleKey, v: number) {
    const ex = key === 'low' ? low : cut;
    if (ex && v === valueOf(key)) return;
    busy[key] = true;
    try {
      if (ex) {
        const body = retune(ex, key, v);
        autos.patch((t) => ({ ...t, automations: (t?.automations ?? []).map((x) => (x.id === ex.id ? ({ ...x, ...body } as Automation) : x)) }));
        const r = await api.put<Automation>(`/automations/${encodeURIComponent(ex.id)}`, body);
        if (r && r.id) replace(r);
      } else {
        const r = await api.post<Automation>('/automations', RULES[key].make(v));
        if (r && r.id) replace(r);
      }
      haptic('success');
      const on = ex ? ex.enabled : true;
      toast.show(on ? label(key, true, v) : key === 'low' ? `Low-battery alert set to ${v}% (off)` : `Power-cut alert set to ${v} min (off)`, { icon: on ? 'bell-ring' : 'bell' });
    } catch (e) {
      if (ex) replace(ex);
      haptic('error');
      toast.error(e);
    } finally {
      busy[key] = false;
    }
  }

  const lowItems = $derived<MenuItem[]>(choices(LOW_CHOICES, lowPct).map((v) => ({ label: `Below ${v}%`, checked: v === lowPct, run: () => tune('low', v) })));
  const cutItems = $derived<MenuItem[]>(choices(CUT_CHOICES, cutMin).map((v) => ({ label: `After ${v} minutes`, checked: v === cutMin, run: () => tune('powercut', v) })));
  let lowMenu = $state<ContextMenu>();
  let cutMenu = $state<ContextMenu>();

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
      toast.show(`100% ${p.days === 'weekdays' ? 'on weekday mornings' : 'every morning'} from ${clockLabel(p.from)}`, { icon: 'sunrise' });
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
      toast.show(on ? 'Morning full charge on' : 'Morning full charge off', { icon: 'sunrise' });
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
      toast.show('Morning full charge off', { icon: 'sunrise' });
      sheet = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy.morning = false;
    }
  }

  const days = $derived(plan.days === 'weekdays' ? 'Weekdays' : 'Every day');
  const morningSub = $derived(`${days}, back to ${plan.back}% at ${clockLabel(plan.until)}`);

  /**
   * Keeps a switch's own taps, presses and keys from reaching the tappable row around it (which
   * opens the row's picker). Native listeners, so they also stop the row's press feedback.
   */
  function isolate(node: HTMLElement) {
    const stop = (e: Event) => e.stopPropagation();
    const evs = ['click', 'pointerdown', 'pointerup', 'keydown', 'contextmenu'] as const;
    for (const e of evs) node.addEventListener(e, stop);
    return { destroy: () => evs.forEach((e) => node.removeEventListener(e, stop)) };
  }

  // deep link, once the rows exist
  let linked = false;
  $effect(() => {
    if (linked || !openParam || !autos.value) return;
    linked = true;
    setTimeout(() => {
      if (openParam === 'low') lowMenu?.show();
      else if (openParam === 'cut') cutMenu?.show();
      else if (openParam === 'morning' && scheduleSupported) sheet = true;
    }, 450);
  });
</script>

{#snippet updown()}
  <span class="ud" aria-hidden="true"><Icon name="chevron-up" size={10} stroke={2.6} /><Icon name="chevron-down" size={10} stroke={2.6} /></span>
{/snippet}

<ListGroup header="Alerts & automations" footer="Tap a row to change when it fires. Saved as automations on your PC, so they run even when this app is closed." class="balerts">
  {#if !autos.value}
    <div class="sk"><Skeleton lines={3} /></div>
  {:else}
    <ContextMenu bind:this={lowMenu} items={lowItems} title="Alert when the battery drops">
      <ListRow title="Low battery" subtitle="While it's running on battery" icon="bell" iconTint="warn" onclick={() => lowMenu?.show()} chevron={false} haptic={false}>
        {#snippet accessory()}
          <span class="pop num" class:off={!lowOn}>{lowPct}%{@render updown()}</span>
          <span class="sw" use:isolate><Switch checked={lowOn} disabled={busy.low} label="Alert me when the battery drops below {lowPct}%" onchange={(v) => toggle('low', v)} /></span>
        {/snippet}
      </ListRow>
    </ContextMenu>
    <ContextMenu bind:this={cutMenu} items={cutItems} title="Alert when it's been unplugged">
      <ListRow title="Power cut" subtitle="If it stays unplugged, it may be an outage" icon="warning" iconTint="bad" onclick={() => cutMenu?.show()} chevron={false} haptic={false}>
        {#snippet accessory()}
          <span class="pop num" class:off={!cutOn}>{cutMin} min{@render updown()}</span>
          <span class="sw" use:isolate><Switch checked={cutOn} disabled={busy.powercut} label="Alert if it's on battery for over {cutMin} minutes" onchange={(v) => toggle('powercut', v)} /></span>
        {/snippet}
      </ListRow>
    </ContextMenu>
    {#if scheduleSupported}
      <ListRow title="Morning charge" subtitle={morningSub} icon="sunrise" iconTint="accent" onclick={() => (sheet = true)} chevron={false} haptic="light">
        {#snippet accessory()}
          <span class="pop num" class:off={!morningOn} aria-label="100% from {clockLabel(plan.from)}, change times">{clockLabel(plan.from)}<span class="chev"><Icon name="chevron-right" size={13} stroke={2.6} /></span></span>
          <span class="sw" use:isolate><Switch checked={morningOn} disabled={busy.morning} label="Charge to 100% in the morning" onchange={setMorning} /></span>
        {/snippet}
      </ListRow>
    {/if}
    <ListRow title="All automations" icon="automation" iconTint="neutral" to="automations" />
  {/if}
</ListGroup>

{#if scheduleSupported}
  <ScheduleSheet bind:open={sheet} {plan} active={!!morning.full} busy={busy.morning} onsave={saveMorning} onremove={removeMorning} />
{/if}

<style>
  .sk {
    padding: var(--sp-4);
  }
  /* subtitles carry the detail here, so let them wrap instead of truncating */
  :global(.balerts .lrow .sub) {
    white-space: normal;
    text-wrap: pretty;
    line-height: 1.3;
  }
  /* iOS pop-up button: the current value in the tint, with the menu glyph */
  .pop {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-right: var(--sp-3);
    font-size: var(--fs-subhead);
    font-weight: 500;
    color: var(--accent);
    white-space: nowrap;
    transition: color 0.2s;
  }
  .pop.off {
    color: var(--label-3);
  }
  .ud {
    display: inline-flex;
    flex-direction: column;
    margin-top: -1px;
  }
  .ud :global(svg) {
    margin: -2px 0;
  }
  .chev {
    display: inline-flex;
    opacity: 0.8;
  }
  .sw {
    display: inline-flex;
  }
</style>
