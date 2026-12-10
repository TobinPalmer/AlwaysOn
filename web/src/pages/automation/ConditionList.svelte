<!--
  "Only If" section: optional conditions that must all be true when the trigger fires.
-->
<script lang="ts">
  import { slide } from 'svelte/transition';
  import type { AutomationCondition } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { haptic } from '$lib/core/haptics';
  import FormSheet from './FormSheet.svelte';
  import { CONDITION_PRESETS, PATH, conditionText } from './triggers';

  interface Props {
    conditions: AutomationCondition[];
  }
  let { conditions = $bindable() }: Props = $props();

  let adding = $state(false);

  function iconFor(c: AutomationCondition): IconName {
    if (c.type === 'time') return 'clock';
    if (c.type === 'power') return c.on === 'plugged' ? 'battery-charging' : 'battery';
    if (c.path === PATH.miner) return 'miner';
    if (c.path === PATH.battery) return 'gauge';
    if (c.path === PATH.vpn) return 'vpn';
    if (c.path === PATH.windows) return 'apps';
    return 'sliders';
  }

  function add(make: () => AutomationCondition) {
    haptic('select');
    conditions = [...conditions, make()];
    adding = false;
  }
  function remove(i: number) {
    haptic('light');
    conditions = conditions.filter((_, j) => j !== i);
  }
  function patch(i: number, p: Partial<AutomationCondition>) {
    conditions = conditions.map((c, j) => (j === i ? ({ ...c, ...p } as AutomationCondition) : c));
  }
  const MINER_STATES = ['mining', 'stopped', 'paused', 'error'];
</script>

<ListGroup header="Only If" footer={conditions.length ? 'All of these must be true when it triggers.' : 'Optional. Add a condition to narrow when it runs.'}>
  {#each conditions as c, i (i)}
    <div class="cond" transition:slide={{ duration: 200 }}>
      <div class="ch">
        <span class="chip"><Icon name={iconFor(c)} size={16} stroke={2.1} /></span>
        <span class="ct">{conditionText(c)}</span>
        <button class="rm" aria-label="Remove condition: {conditionText(c)}" onclick={() => remove(i)}><span><Icon name="minus" size={12} stroke={3} /></span></button>
      </div>
      {#if c.type === 'time'}
        <div class="edit">
          <label><span>From</span><input class="field num" type="time" value={c.from} onchange={(e) => e.currentTarget.value && patch(i, { from: e.currentTarget.value })} /></label>
          <label><span>To</span><input class="field num" type="time" value={c.to} onchange={(e) => e.currentTarget.value && patch(i, { to: e.currentTarget.value })} /></label>
        </div>
      {:else if c.type === 'metric' && c.path === PATH.battery}
        <div class="edit">
          <label>
            <span>{c.op.startsWith('<') ? 'Below' : 'Above'}</span>
            <span class="unit"><input class="field num" type="number" inputmode="numeric" min="1" max="100" value={Number(c.value)} onchange={(e) => patch(i, { value: Math.max(1, Math.min(100, Number(e.currentTarget.value) || 50)) })} />%</span>
          </label>
        </div>
      {:else if c.type === 'metric' && c.path === PATH.miner}
        <div class="edit">
          <label>
            <span>Miner state</span>
            <select class="field" value={String(c.value)} onchange={(e) => patch(i, { value: e.currentTarget.value })}>
              {#each MINER_STATES as s (s)}<option value={s}>{s[0].toUpperCase() + s.slice(1)}</option>{/each}
            </select>
          </label>
        </div>
      {/if}
    </div>
  {/each}
  <Pressable class="cond-add" feedback="highlight" haptic="light" onclick={() => (adding = true)}>
    <span class="plus"><Icon name="plus" size={14} stroke={2.6} /></span>
    <span>Add Condition</span>
  </Pressable>
</ListGroup>

<FormSheet bind:open={adding} title="Add Condition" noDone detents={['medium', 'large']}>
  <ListGroup>
    {#each CONDITION_PRESETS as p (p.id)}
      <ListRow icon={p.icon} iconTint="neutral" title={p.title} haptic={false} onclick={() => add(p.make)} chevron={false} />
    {/each}
  </ListGroup>
</FormSheet>

<style>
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
    gap: var(--sp-3);
    padding: 0 var(--sp-2) var(--sp-3) 40px;
  }
  .edit label {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .unit {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .field {
    font: inherit;
    font-size: 16px;
    color: var(--label);
    background: var(--fill-3);
    border: 0;
    border-radius: var(--r-sm);
    min-height: 40px;
    padding: 0 var(--sp-3);
    outline: none;
    width: 100%;
    box-sizing: border-box;
    font-variant-numeric: tabular-nums;
  }
  .unit .field {
    width: 88px;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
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
</style>
