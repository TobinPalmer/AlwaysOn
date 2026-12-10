<!--
  Automation builder sheet (new / edit / from template / from an AI draft):
  Name · When · Only If · Do · Options, Cancel/Save chrome, protected actions gated by a hold.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { Automation, AutomationInput } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { api } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago } from '$lib/core/format';
  import FormSheet from './FormSheet.svelte';
  import TriggerEditor from './TriggerEditor.svelte';
  import ConditionList from './ConditionList.svelte';
  import StepList from './StepList.svelte';
  import { isDangerous } from './catalog';
  import { blankAutomation } from './triggers';

  interface Props {
    open?: boolean;
    /** editing an existing automation */
    automation?: Automation | null;
    /** starting point for a new one (template / AI draft) */
    seed?: AutomationInput | null;
    onsaved?: (a: Automation) => void;
    ondeleted?: (a: Automation) => void;
    onhistory?: (a: Automation) => void;
  }
  let { open = $bindable(false), automation = null, seed = null, onsaved, ondeleted, onhistory }: Props = $props();

  let draft = $state<AutomationInput>(blankAutomation());
  let initial = '';
  let saving = $state(false);
  let specs = $state<ActionSpec[]>([]);
  let specsError = $state(false);
  let nameEl = $state<HTMLInputElement>();

  function loadSpecs(force = false) {
    specsError = false;
    listActions(force)
      .then((s) => (specs = s))
      .catch(() => (specsError = true));
  }

  // (re)initialise whenever the sheet opens
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      const src: AutomationInput = automation
        ? { name: automation.name, description: automation.description, enabled: automation.enabled, trigger: automation.trigger, conditions: automation.conditions, actions: automation.actions, cooldown_s: automation.cooldown_s, allow_dangerous: automation.allow_dangerous, notify: automation.notify ?? false, template: automation.template }
        : (seed ?? blankAutomation());
      draft = structuredClone($state.snapshot(src) as AutomationInput);
      draft.conditions ??= [];
      draft.cooldown_s ??= 60;
      initial = JSON.stringify(draft);
      loadSpecs();
      if (!automation && !seed) setTimeout(() => nameEl?.focus(), 450);
    }
    wasOpen = open;
  });

  const dirty = $derived(open && JSON.stringify(draft) !== initial);
  const hasDanger = $derived(draft.actions.some((s) => isDangerous(s.action, specs)));
  const valid = $derived(!!draft.name.trim() && draft.actions.length > 0);
  const title = $derived(automation ? 'Edit Automation' : 'New Automation');

  const COOLDOWNS = [
    { value: '0', label: 'Off' },
    { value: '60', label: '1m' },
    { value: '300', label: '5m' },
    { value: '1800', label: '30m' },
    { value: '3600', label: '1h' },
  ];
  const coolValue = $derived(COOLDOWNS.some((c) => c.value === String(draft.cooldown_s)) ? String(draft.cooldown_s) : '60');

  async function save() {
    if (!valid) {
      haptic('warning');
      toast.warning(!draft.name.trim() ? 'Give it a name first' : 'Add at least one action');
      if (!draft.name.trim()) nameEl?.focus();
      return;
    }
    if (hasDanger && !draft.allow_dangerous) {
      haptic('warning');
      toast.warning('Hold “Allow Protected Actions” to save', { detail: 'This automation shuts down, restarts or removes things.' });
      return;
    }
    saving = true;
    const body: AutomationInput = { ...$state.snapshot(draft), name: draft.name.trim(), allow_dangerous: hasDanger && !!draft.allow_dangerous };
    try {
      const saved = automation ? await api.put<Automation>(`/automations/${encodeURIComponent(automation.id)}`, body) : await api.post<Automation>('/automations', body);
      haptic('success');
      toast.success(automation ? 'Saved' : `“${saved.name}” is on`, { icon: 'automation' });
      initial = JSON.stringify(draft);
      open = false;
      onsaved?.(saved);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  async function runNow() {
    if (!automation) return;
    haptic('medium');
    try {
      await api.post(`/automations/${encodeURIComponent(automation.id)}/run`);
      toast.show(`Running “${automation.name}”…`, { icon: 'play' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function remove() {
    if (!automation) return;
    const a = automation;
    try {
      await api.del(`/automations/${encodeURIComponent(a.id)}`);
      haptic('success');
      open = false;
      ondeleted?.(a);
      toast.undo(`Deleted “${a.name}”`, () => {
        const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...input } = a;
        api.post('/automations', input).catch((e) => toast.error(e));
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
</script>

<FormSheet bind:open {title} doneLabel={automation ? 'Save' : 'Add'} busy={saving} {dirty} ondone={save} doneDisabled={!valid}>
  <ListGroup>
    <label class="name">
      <span class="sr-only">Name</span>
      <input bind:this={nameEl} bind:value={draft.name} type="text" placeholder="Name" maxlength="60" enterkeyhint="done" autocomplete="off" />
      {#if draft.template}<span class="from" title="Started from a template"><Icon name="star" size={14} stroke={2} /></span>{/if}
    </label>
  </ListGroup>

  <TriggerEditor bind:trigger={draft.trigger} />

  <ConditionList bind:conditions={draft.conditions!} />

  <section class="do">
    <div class="gh"><h3 class="t-eyebrow">Do</h3></div>
    <StepList bind:steps={draft.actions} {specs} {specsError} exclude={automation ? ['automation.run', 'automation.set_enabled'] : []} onretry={() => loadSpecs(true)} />
  </section>

  <ListGroup header="Options" footer={draft.cooldown_s ? 'Cooldown stops it from running again too soon after it fires.' : 'Runs every time the trigger matches.'}>
    <div class="opt">
      <span class="ot"><Icon name="bell" size={18} stroke={2} /> Notify me when it runs</span>
      <Switch checked={!!draft.notify} label="Notify me when it runs" onchange={(v) => (draft.notify = v)} />
    </div>
    <div class="opt col">
      <span class="ot"><Icon name="history" size={18} stroke={2} /> Cooldown</span>
      <Segmented size="sm" label="Cooldown" options={COOLDOWNS} value={coolValue} onchange={(v) => (draft.cooldown_s = Number(v))} />
    </div>
  </ListGroup>

  {#if hasDanger}
    <ListGroup header="Protected Actions" footer={draft.allow_dangerous ? 'It can shut down, restart or remove things without asking.' : 'Some steps shut down, restart or remove things. Automations run unattended, so allow this on purpose.'}>
      {#if draft.allow_dangerous}
        <div class="opt">
          <span class="ot"><Icon name="shield" size={18} stroke={2} /> Allowed without asking</span>
          <Switch checked label="Allow protected actions" tint="accent" onchange={(v) => (draft.allow_dangerous = v)} />
        </div>
      {:else}
        <div class="hold">
          <HoldButton label="Hold to Allow Protected Actions" holdingLabel="Keep holding…" icon="shield" tone="warn" full onconfirm={() => {
              draft.allow_dangerous = true;
            }} />
        </div>
      {/if}
    </ListGroup>
  {/if}

  {#if automation}
    <ListGroup footer={automation.run_count ? `Ran ${automation.run_count} ${automation.run_count === 1 ? 'time' : 'times'}${automation.last_run_ms ? `, last ${ago(automation.last_run_ms)}` : ''}.` : 'Hasn’t run yet.'}>
      <ListRow icon="play" iconTint="good" title="Run Now" onclick={runNow} chevron={false} haptic={false} />
      {#if automation.last_result && onhistory}
        <ListRow icon={automation.last_result.ok ? 'check-circle' : 'warning'} iconTint={automation.last_result.ok ? 'neutral' : 'bad'} title="Last Run" value={automation.last_result.ok ? 'Succeeded' : 'Failed'} onclick={() => onhistory(automation)} chevron />
      {/if}
    </ListGroup>
    <ListGroup>
      <ListRow title="Delete Automation" destructive onclick={remove} chevron={false} haptic="warning" />
    </ListGroup>
  {/if}
</FormSheet>

<style>
  .name {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 0 var(--sp-4);
  }
  .name input {
    flex: 1;
    min-width: 0;
    min-height: 52px;
    border: 0;
    outline: none;
    background: none;
    font: inherit;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.015em;
    color: var(--label);
  }
  .name input::placeholder {
    color: var(--label-4);
  }
  .from {
    color: var(--label-3);
    display: inline-grid;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .do {
    margin: 0 0 var(--sp-6);
  }
  .gh {
    padding: 0 var(--sp-4) 7px;
  }
  .gh h3 {
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
  }
  .opt + .opt {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .opt.col {
    flex-direction: column;
    align-items: stretch;
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    gap: var(--sp-3);
  }
  .ot {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
    font-size: var(--fs-body);
  }
  .ot :global(svg) {
    color: var(--label-3);
  }
  .hold {
    padding: var(--sp-3) var(--sp-4);
  }
</style>
