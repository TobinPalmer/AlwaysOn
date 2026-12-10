<!--
  Edit the "full charge in the morning" schedule: two Automations (raise the limit to 100 % at
  `from`, return to `back` % at `until`) on weekdays or every day.
  <ScheduleSheet bind:open plan={plan} active={on} onsave={(p) => …} onremove={() => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { clockLabel, type DaysKey, type MorningPlan } from './automations';

  interface Props {
    open: boolean;
    plan: MorningPlan;
    active: boolean;
    busy?: boolean;
    onsave: (p: MorningPlan) => void;
    onremove: () => void;
  }
  let { open = $bindable(), plan, active, busy = false, onsave, onremove }: Props = $props();

  let from = $state('06:00');
  let until = $state('10:00');
  let days = $state<DaysKey>('weekdays');
  let back = $state('80');
  $effect(() => {
    if (open) {
      from = plan.from;
      until = plan.until;
      days = plan.days;
      back = String(plan.back >= 100 ? 80 : plan.back);
    }
  });
  const valid = $derived(/^\d\d:\d\d$/.test(from) && /^\d\d:\d\d$/.test(until) && from < until);
  const backOpts = [
    { value: '60', label: '60%' },
    { value: '80', label: '80%' },
  ];
</script>

<Sheet bind:open title="Full charge in the morning" subtitle="Charges to 100% before you leave, then protects the battery again." detents={['medium', 'large']}>
  <div class="body">
    <ListGroup header="When">
      <ListRow title="Charge to 100% from">
        {#snippet accessory()}<input type="time" bind:value={from} aria-label="Start time" />{/snippet}
      </ListRow>
      <ListRow title="Back to the limit at">
        {#snippet accessory()}<input type="time" bind:value={until} aria-label="End time" />{/snippet}
      </ListRow>
    </ListGroup>
    <div class="seg">
      <Segmented
        options={[
          { value: 'weekdays', label: 'Weekdays' },
          { value: 'everyday', label: 'Every day' },
        ]}
        bind:value={days}
        label="Days"
      />
    </div>
    <ListGroup header="Afterwards" footer={valid ? `From ${clockLabel(from)} the limit is 100%; at ${clockLabel(until)} it returns to ${back}%. Start early enough to finish — a full charge from 80% takes about 40 minutes.` : 'The end time must be after the start time.'}>
      <ListRow title="Return to">
        {#snippet accessory()}<Segmented options={backOpts} bind:value={back} size="sm" label="Return to limit" />{/snippet}
      </ListRow>
    </ListGroup>
    <div class="actions">
      <Button variant="filled" full size="lg" loading={busy} disabled={!valid} onclick={() => onsave({ from, until, days, back: Number(back) })}>{active ? 'Save' : 'Turn on'}</Button>
      {#if active}
        <Button variant="plain" full onclick={onremove}>Turn off schedule</Button>
      {/if}
    </div>
  </div>
</Sheet>

<style>
  .body {
    padding-bottom: var(--sp-4);
  }
  .seg {
    margin: 0 var(--sp-4) var(--sp-6);
  }
  input[type='time'] {
    font: inherit;
    font-size: var(--fs-body);
    font-variant-numeric: tabular-nums;
    color: var(--label);
    background: var(--fill);
    border: 0;
    border-radius: 8px;
    padding: 6px 10px;
    min-height: 34px;
  }
  input[type='time']:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin: 0 var(--sp-4);
  }
</style>
