<!--
  "Switch Automatically": a two-row editor (On Charger → mode, On Battery → mode) backed by its own
  automations (template `perf-on-plugged` / `perf-on-battery`: trigger power.plugged|battery, one
  `perf.set_mode` step). Only automations with exactly that trigger AND a perf.set_mode step count,
  so unrelated power automations (e.g. a low-battery alert) never show here. A third row opens the
  per-app / scheduled profiles page.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { MODE_META } from '../curve';
  import { clockAt, profiles, whenLabel } from './profiles.svelte.js';
  import type { PerfMode } from '$lib/types/system';
  import type { Automation, AutomationInput } from '$lib/types/extras';

  interface Props {
    automations: Automation[] | null;
    modes: PerfMode[];
    /** automations topic updates are slower than our writes: patch locally */
    onlocal?: (a: Automation) => void;
    showProfiles?: boolean;
  }
  let { automations, modes, onlocal, showProfiles = true }: Props = $props();

  type On = 'plugged' | 'battery';
  const ROWS: { on: On; title: string; icon: 'battery-charging' | 'battery'; tint: 'good' | 'warn'; template: string; name: string; suggest: PerfMode }[] = [
    { on: 'plugged', title: 'On Charger', icon: 'battery-charging', tint: 'good', template: 'perf-on-plugged', name: 'Performance on charger', suggest: 'balanced' },
    { on: 'battery', title: 'On Battery', icon: 'battery', tint: 'warn', template: 'perf-on-battery', name: 'Performance on battery', suggest: 'silent' },
  ];

  const modeStep = (a: Automation) => a.actions.find((s) => s.action === 'perf.set_mode');
  const modeOf = (a: Automation | null) => {
    const m = a ? (modeStep(a)?.args?.mode as PerfMode | undefined) : undefined;
    return m && MODE_META[m] ? m : null;
  };
  /** strict: trigger is power.{on} and it sets the performance mode. Our own template wins. */
  function find(on: On, template: string): Automation | null {
    const list = (automations ?? []).filter((a) => a.trigger.type === 'power' && a.trigger.on === on && !!modeStep(a));
    return list.find((a) => a.template === template) ?? list.find((a) => a.enabled) ?? list[0] ?? null;
  }
  const found = $derived(Object.fromEntries(ROWS.map((r) => [r.on, find(r.on, r.template)])) as Record<On, Automation | null>);
  let busy = $state<On | null>(null);
  let menus = $state<Record<On, ReturnType<typeof ContextMenu> | undefined>>({ plugged: undefined, battery: undefined });

  async function choose(r: (typeof ROWS)[number], m: PerfMode | null) {
    const a = found[r.on];
    const cur = a?.enabled ? modeOf(a) : null;
    if (m === cur) return;
    busy = r.on;
    try {
      let next: Automation;
      if (!m) {
        if (!a) return;
        next = await api.put<Automation>(`/automations/${a.id}`, { enabled: false });
        haptic('light');
        toast.undo(`${r.title}: won’t switch modes`, () => void choose(r, cur));
      } else if (a) {
        const actions = a.actions.map((s) => (s.action === 'perf.set_mode' ? { ...s, args: { ...s.args, mode: m } } : s));
        next = await api.put<Automation>(`/automations/${a.id}`, { actions, enabled: true });
        haptic('success');
      } else {
        const body: AutomationInput = {
          name: r.name,
          description: `Switches to ${MODE_META[m].label} when the laptop is ${r.on === 'plugged' ? 'plugged in' : 'unplugged'}.`,
          enabled: true,
          template: r.template,
          trigger: { type: 'power', on: r.on },
          conditions: [],
          actions: [{ action: 'perf.set_mode', args: { mode: m } }],
          cooldown_s: 30,
        };
        next = await api.post<Automation>('/automations', body);
        haptic('success');
        toast.success(`${r.title} → ${MODE_META[m].label}`, { icon: r.icon, detail: 'Saved as an automation' });
      }
      if (next?.id) onlocal?.(next);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  function items(r: (typeof ROWS)[number]): MenuItem[] {
    const a = found[r.on];
    const cur = a?.enabled ? modeOf(a) : null;
    return [
      ...modes.map((m) => ({ label: MODE_META[m].label, icon: MODE_META[m].icon, checked: cur === m, run: () => void choose(r, m) })),
      { label: 'Don’t Switch', icon: 'close' as const, checked: !cur, disabled: !a, run: () => void choose(r, null) },
    ];
  }

  $effect(() => {
    if (showProfiles && !profiles.state && !profiles.loading) void profiles.load();
  });
  const ps = $derived(profiles.state?.profiles.filter((p) => p.enabled) ?? []);
  const activeP = $derived(profiles.state?.profiles.find((p) => p.id === profiles.state?.active.profile_id) ?? null);
  const ov = $derived(profiles.state?.override && profiles.state.override.until > Date.now() ? profiles.state.override : null);
  const pausedP = $derived(ov ? (profiles.state?.profiles.find((p) => p.id === ov.profile_id) ?? null) : null);
  const until = $derived(profiles.state?.active.until ?? null);
  const profSub = $derived(
    ov
      ? `${pausedP ? `${pausedP.name} paused` : 'Profiles paused'} until ${clockAt(ov.until)} · ${MODE_META[ov.mode].label} for now`
      : activeP
        ? `${activeP.name} is on now · ${until ? `until ${clockAt(until)}` : (profiles.state?.active.reason ?? MODE_META[activeP.mode].label)}`
        : ps.length ? ps.slice(0, 2).map((p) => `${p.name}: ${whenLabel(p)}`).join(' · ') : 'Switch when a game opens, or on a schedule',
  );
</script>

<ListGroup header="Switch Automatically" class="rules wrap2">
  {#each ROWS as r (r.on)}
    {@const a = found[r.on]}
    {@const m = a?.enabled ? modeOf(a) : null}
    <ContextMenu bind:this={menus[r.on]} title="{r.title}: switch to" items={items(r)}>
      <ListRow title={r.title} icon={r.icon} iconTint={r.tint} value={m ? MODE_META[m].label : a ? 'Off' : undefined} chevron haptic="light" disabled={busy === r.on} onclick={() => menus[r.on]?.show()}>
        {#snippet accessory()}
          {#if busy === r.on}<Spinner size={14} />{:else if !a}<span class="add">Set Up</span>{/if}
        {/snippet}
      </ListRow>
    </ContextMenu>
  {/each}
  {#if showProfiles}
    <ListRow title="Apps & Schedule" subtitle={profSub} icon="timeline" iconTint="accent" value={ps.length ? String(ps.length) : undefined} chevron haptic="light" onclick={() => nav.push('performance/profiles')} />
  {/if}
</ListGroup>

<style>
  .add {
    font-size: var(--fs-body);
    color: var(--accent);
  }
  :global(.group.wrap2 .lrow .sub) {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
</style>
