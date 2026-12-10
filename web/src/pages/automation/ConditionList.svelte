<!--
  "Only If" section: optional conditions checked when the trigger fires, matched All or Any.
  Rows are keyed by a stable per-object id (not the index) so removing one never re-binds another's editor.
  Inline editors use Segmented / Slider / Stepper / EditorDays instead of raw selects and number inputs.
  Suggestion chips fit the trigger + steps (suggestConditions): never one the trigger contradicts or one already added.
-->
<script lang="ts">
  import { fly } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import type { ActionStep, AutomationCondition, AutomationTrigger, CompareOp, Weekday } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import FormSheet from './FormSheet.svelte';
  import EditorDays from './EditorDays.svelte';
  import { dur } from './editor-motion';
  import { CONDITION_PRESETS, PATH, conditionText, suggestConditions } from './triggers';

  interface Props {
    conditions: AutomationCondition[];
    /** how the conditions combine (agent today: all) */
    match?: 'all' | 'any';
    /** the automation's trigger + steps: suggestions fit them (without them: generic ideas) */
    trigger?: AutomationTrigger;
    actions?: ActionStep[];
  }
  let { conditions = $bindable(), match = $bindable('all'), trigger, actions = [] }: Props = $props();

  let adding = $state(false);

  // ---- stable ids per condition object
  const ids = new WeakMap<object, number>();
  let nextId = 1;
  const keyOf = (c: AutomationCondition) => {
    let k = ids.get(c);
    if (k === undefined) ids.set(c, (k = nextId++));
    return k;
  };

  function iconFor(c: AutomationCondition): IconName {
    if (c.type === 'time') return 'clock';
    if (c.type === 'power') return c.on === 'plugged' ? 'battery-charging' : 'battery';
    if (c.path === PATH.miner) return 'miner';
    if (c.path === PATH.battery) return 'gauge';
    if (c.path === PATH.vpn) return 'vpn';
    if (c.path === PATH.windows) return 'apps';
    if (c.path === PATH.idle) return c.op.startsWith('<') ? 'user' : 'moon';
    if (c.path === PATH.perf) return 'gauge';
    if (c.path === PATH.hold) return 'gamepad';
    if (c.path === PATH.online || c.path === PATH.ssid) return 'wifi';
    return 'sliders';
  }

  function add(make: () => AutomationCondition) {
    haptic('select');
    conditions = [...conditions, make()];
    adding = false;
  }
  function remove(c: AutomationCondition) {
    haptic('light');
    const at = conditions.indexOf(c);
    conditions = conditions.filter((x) => x !== c);
    toast.undo(`Removed “${conditionText(c)}”`, () => {
      const next = [...conditions];
      next.splice(Math.min(at, next.length), 0, c);
      conditions = next;
    }, { icon: 'minus' });
  }
  function patch(c: AutomationCondition, p: Record<string, unknown>) {
    const n = { ...c, ...p } as AutomationCondition;
    ids.set(n, keyOf(c));
    conditions = conditions.map((x) => (x === c ? n : x));
  }

  const MINER_STATES = [
    { value: 'mining', label: 'Mining' },
    { value: 'stopped', label: 'Stopped' },
    { value: 'paused', label: 'Paused' },
    { value: 'error', label: 'Error' },
  ];
  const PERF = [
    { value: 'silent', label: 'Silent' },
    { value: 'balanced', label: 'Balanced' },
    { value: 'turbo', label: 'Turbo' },
  ];
  const IS = [
    { value: '==', label: 'Is' },
    { value: '!=', label: 'Is not' },
  ];

  /** one-tap ideas that fit the trigger and steps (none the trigger contradicts, none already added) */
  const quick = $derived(conditions.length < 2 ? suggestConditions(trigger, actions, conditions) : []);
  const SECTIONS = [...new Set(CONDITION_PRESETS.map((p) => p.section))];

  // no footer while the quick chips show: they already say what this section is for
  const footer = $derived(
    !conditions.length
      ? undefined
      : conditions.length === 1
        ? 'This must be true when it triggers.'
        : match === 'any'
          ? 'Runs if at least one of these is true when it triggers.'
          : 'Runs only if all of these are true when it triggers.',
  );
</script>

<ListGroup header="Only If" {footer}>
  {#if conditions.length > 1}
    <div class="match" in:fly={{ y: -6, duration: dur(200) }} out:fly={{ y: -6, duration: dur(140) }}>
      <span class="ml">Match</span>
      <Segmented
        size="sm"
        label="Match"
        value={match}
        onchange={(v) => {
          haptic('select');
          match = v;
        }}
        options={[
          { value: 'all', label: 'All' },
          { value: 'any', label: 'Any' },
        ]}
      />
    </div>
  {/if}
  {#each conditions as c (keyOf(c))}
    <div class="cond" in:fly={{ y: 8, duration: dur(220) }} out:fly={{ y: -4, duration: dur(140) }} animate:flip={{ duration: dur(220) }}>
      <div class="ch">
        <span class="chip"><Icon name={iconFor(c)} size={16} stroke={2.1} /></span>
        <span class="ct">{conditionText(c)}</span>
        <button type="button" class="rm" aria-label="Remove condition: {conditionText(c)}" onclick={() => remove(c)}><span><Icon name="minus" size={12} stroke={3} /></span></button>
      </div>
      {#if c.type === 'time'}
        <div class="edit">
          <div class="times">
            <label><span>From</span><input class="field num" type="time" value={c.from} onchange={(e) => e.currentTarget.value && patch(c, { from: e.currentTarget.value })} /></label>
            <label><span>To</span><input class="field num" type="time" value={c.to} onchange={(e) => e.currentTarget.value && patch(c, { to: e.currentTarget.value })} /></label>
          </div>
          <EditorDays size="sm" label="On these days" days={c.weekdays} onchange={(d: Weekday[]) => patch(c, { weekdays: d.length ? d : undefined })} />
        </div>
      {:else if c.type === 'power'}
        <div class="edit">
          <Segmented
            size="sm"
            label="Power source"
            value={c.on}
            onchange={(v) => patch(c, { on: v })}
            options={[
              { value: 'plugged', label: 'On AC power' },
              { value: 'battery', label: 'On battery' },
            ]}
          />
        </div>
      {:else if c.type === 'metric' && c.path === PATH.battery}
        <div class="edit">
          <Segmented
            size="sm"
            label="Battery comparison"
            value={c.op.startsWith('<') ? 'below' : 'above'}
            onchange={(v) => patch(c, { op: (v === 'below' ? '<' : '>') as CompareOp })}
            options={[
              { value: 'above', label: 'Above' },
              { value: 'below', label: 'Below' },
            ]}
          />
          <Slider
            label="Battery level"
            icon="battery"
            tone="accent"
            showValue
            step={0.05}
            value={Number(c.value) / 100}
            format={(v) => `${Math.round(v * 100)}%`}
            onchange={(v) => patch(c, { value: Math.max(5, Math.min(100, Math.round(v * 100))) })}
          />
        </div>
      {:else if c.type === 'metric' && c.path === PATH.miner}
        <div class="edit">
          <Segmented size="sm" label="Miner" value={c.op === '!=' ? '!=' : '=='} onchange={(v) => patch(c, { op: v as CompareOp })} options={IS} />
          <Segmented size="sm" label="Miner state" value={String(c.value)} onchange={(v) => patch(c, { value: v })} options={MINER_STATES} />
        </div>
      {:else if c.type === 'metric' && c.path === PATH.perf}
        <div class="edit">
          <Segmented size="sm" label="Performance mode" value={c.op === '!=' ? '!=' : '=='} onchange={(v) => patch(c, { op: v as CompareOp })} options={IS} />
          <Segmented size="sm" label="Mode" value={String(c.value)} onchange={(v) => patch(c, { value: v })} options={PERF} />
        </div>
      {:else if c.type === 'metric' && c.path === PATH.idle}
        <div class="edit row">
          <span class="el">{c.op.startsWith('<') ? 'Used within' : 'Idle for at least'}</span>
          <Stepper size="sm" label="Minutes" min={1} max={240} step={c.op.startsWith('<') ? 1 : 5} value={Math.max(1, Math.round(Number(c.value) / 60))} format={(v) => `${v} min`} onchange={(v) => patch(c, { value: v * 60 })} />
        </div>
      {:else if c.type === 'metric' && (c.path === PATH.vpn || c.path === PATH.online)}
        <div class="edit">
          <Segmented
            size="sm"
            label={c.path === PATH.vpn ? 'VPN' : 'Internet'}
            value={c.value === false || c.value === 'false' ? 'off' : 'on'}
            onchange={(v) => patch(c, { op: '==', value: v === 'on' })}
            options={c.path === PATH.vpn
              ? [
                  { value: 'on', label: 'Connected' },
                  { value: 'off', label: 'Off' },
                ]
              : [
                  { value: 'on', label: 'Up' },
                  { value: 'off', label: 'Down' },
                ]}
          />
        </div>
      {:else if c.type === 'metric' && (c.path === PATH.windows || c.path === PATH.ssid)}
        <div class="edit">
          <label class="wide">
            <span>{c.path === PATH.windows ? 'App or window title contains' : 'Wi-Fi network'}</span>
            <input class="field" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value={String(c.value ?? '')} onchange={(e) => patch(c, { value: e.currentTarget.value.trim() })} />
          </label>
        </div>
      {/if}
    </div>
  {/each}
  {#if quick.length}
    <div class="quick" role="group" aria-labelledby="cond-sugg" in:fly={{ y: 6, duration: dur(200) }}>
      <span class="qh" id="cond-sugg">Suggestions</span>
      {#each quick as q (q.preset.id)}
        <button type="button" class="qc" onclick={() => add(q.preset.make)} in:fly={{ y: 4, duration: dur(180) }} animate:flip={{ duration: dur(200) }}>
          <Icon name="plus" size={13} stroke={2.8} />
          {q.label}
        </button>
      {/each}
    </div>
  {/if}
  <Pressable class="cond-add" feedback="highlight" haptic="light" onclick={() => (adding = true)}>
    <span class="plus"><Icon name="plus" size={14} stroke={2.6} /></span>
    <span>Add Condition</span>
  </Pressable>
</ListGroup>

<FormSheet bind:open={adding} title="Add Condition" noDone detents={['medium', 'large']}>
  {#each SECTIONS as s (s)}
    <ListGroup header={s}>
      {#each CONDITION_PRESETS.filter((p) => p.section === s) as p (p.id)}
        <ListRow icon={p.icon} iconTint={p.tint} title={p.title} haptic={false} onclick={() => add(p.make)} chevron={false} />
      {/each}
    </ListGroup>
  {/each}
</FormSheet>

<style>
  .match {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 52px;
    padding: var(--sp-2) var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
  }
  .match :global(> :last-child) {
    flex: 0 1 180px;
  }
  .ml {
    font-size: var(--fs-body);
  }
  .cond {
    border-bottom: 0.5px solid var(--separator);
    padding: 0 var(--sp-2) 0 var(--sp-4);
  }
  .ch {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
  }
  .chip {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--label-2);
    background: var(--fill-2);
  }
  .ct {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
  }
  .rm {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    background: none;
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
    -webkit-tap-highlight-color: transparent;
  }
  .rm span {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--bad);
    color: #fff;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .rm:active span {
    transform: scale(0.88);
  }
  .edit {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: 0 var(--sp-2) var(--sp-3) 40px;
  }
  .edit.row {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
  .el {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .times {
    display: flex;
    gap: var(--sp-3);
  }
  .times label,
  .wide {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .field {
    font: inherit;
    font-size: 16px;
    color: var(--label);
    background: var(--fill-3);
    border: 0;
    border-radius: var(--r-sm);
    min-height: 44px;
    padding: 0 var(--sp-3);
    outline: none;
    width: 100%;
    box-sizing: border-box;
    font-variant-numeric: tabular-nums;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .quick {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
  }
  .qc {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px 0 12px;
    /* filled tinted capsule: reads as an add-action, not an applied condition */
    border: 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform var(--dur-press) var(--ease-out),
      opacity var(--dur-press) var(--ease-out);
  }
  .qc:active {
    transform: scale(0.96);
    opacity: 0.7;
  }
  .qc:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .qc :global(svg) {
    color: var(--accent);
  }
  .qh {
    flex-basis: 100%;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  :global(.cond-add) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 48px;
    padding: 0 var(--sp-4);
    color: var(--accent);
    font-size: var(--fs-body);
  }
  .plus {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--good);
    color: #fff;
  }
  :global([data-theme='dark']) .plus {
    color: oklch(0.16 0.01 260);
  }
  :global([data-motion='reduce']) .qc,
  :global([data-motion='reduce']) .rm span {
    transition: none;
  }
</style>
