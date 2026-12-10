<!--
  Cooldown as an iOS menu-style picker row: "Cooldown   5 min ›" → a sheet with checkmark presets
  (Off · 1 min · 5 min · 15 min · 30 min · 1 hr · Once per day) and "Custom…" with a stepper.
  Presets commit on tap; Custom commits with Done.
-->
<script lang="ts" module>
  const PRESETS = [
    { s: 0, label: 'Off' },
    { s: 60, label: '1 min' },
    { s: 300, label: '5 min' },
    { s: 900, label: '15 min' },
    { s: 1800, label: '30 min' },
    { s: 3600, label: '1 hr' },
    { s: 86400, label: 'Once per day' },
  ];

  /** 0 → "Off", 86400 → "Once per day", 5400 → "1 hr 30 min", 90 → "1 min 30 s" */
  export function cooldownLabel(s: number): string {
    const p = PRESETS.find((x) => x.s === s);
    if (p) return p.label;
    if (s % 86400 === 0) return `${s / 86400} days`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return [h && `${h} hr`, m && `${m} min`, sec && `${sec} s`].filter(Boolean).join(' ');
  }
</script>

<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import { haptic } from '$lib/core/haptics';
  import FormSheet from './FormSheet.svelte';

  interface Props {
    value: number;
    onchange: (s: number) => void;
  }
  let { value, onchange }: Props = $props();

  let open = $state(false);
  let custom = $state(false);
  let unit = $state<'min' | 'hr'>('min');
  let amount = $state(10);

  const isPreset = $derived(PRESETS.some((p) => p.s === value));
  const pending = $derived(amount * (unit === 'hr' ? 3600 : 60));

  function show() {
    custom = !isPreset;
    if (value >= 3600 && value % 3600 === 0) {
      unit = 'hr';
      amount = value / 3600;
    } else {
      unit = 'min';
      amount = Math.max(5, Math.round(value / 300) * 5 || 10);
    }
    open = true;
  }
  function pick(s: number) {
    haptic('select');
    custom = false;
    onchange(s);
    open = false;
  }
  function done() {
    if (custom) {
      haptic('success');
      onchange(pending);
    }
    open = false;
  }
  function setUnit(u: string) {
    if (u === unit) return;
    // keep the duration roughly the same when switching units
    amount = u === 'hr' ? Math.max(1, Math.round(amount / 60)) : Math.min(720, Math.max(5, amount * 60));
    unit = u as 'min' | 'hr';
  }
</script>

<ListRow icon="history" iconTint="neutral" title="Cooldown" value={cooldownLabel(value)} onclick={show} chevron haptic="light" />

<FormSheet bind:open title="Cooldown" detents={['auto']} noDone={!custom} doneLabel="Done" ondone={done}>
  <ListGroup footer="After it runs, the automation waits this long before it can run again, even if the trigger matches.">
    {#each PRESETS as p (p.s)}
      <ListRow title={p.label} checked={!custom && value === p.s} onclick={() => pick(p.s)} haptic={false} />
    {/each}
    <ListRow
      title="Custom…"
      checked={custom}
      onclick={() => {
        haptic('select');
        custom = true;
      }}
      haptic={false}
    />
  </ListGroup>
  {#if custom}
    <ListGroup header="Custom" footer="Runs at most once every {cooldownLabel(pending)}.">
      <div class="custom">
        <Stepper bind:value={amount} min={unit === 'hr' ? 1 : 5} max={unit === 'hr' ? 72 : 720} step={unit === 'hr' ? 1 : 5} label="cooldown" format={(v) => `${v} ${unit}`} />
        <Segmented size="sm" label="Unit" options={[{ value: 'min', label: 'Minutes' }, { value: 'hr', label: 'Hours' }]} value={unit} onchange={setUnit} />
      </div>
    </ListGroup>
  {/if}
</FormSheet>

<style>
  .custom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 60px;
    padding: var(--sp-2) var(--sp-4);
  }
</style>
