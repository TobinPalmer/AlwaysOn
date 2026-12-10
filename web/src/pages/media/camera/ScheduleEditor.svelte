<!--
  When something is active: Always / When I'm Away / Custom hours (with from–to time pickers).
    <ScheduleEditor value={rule.schedule} onchange={(s) => save(s)} />
-->
<script lang="ts">
  import Segmented from '$lib/ui/Segmented.svelte';
  import { haptic } from '$lib/core/haptics';
  import { SCHEDULE_HELP } from './schedule';
  import type { ScheduleMode, WatchSchedule } from './types';

  interface Props {
    value: WatchSchedule | undefined;
    onchange: (s: WatchSchedule) => void;
    label?: string;
  }
  let { value, onchange, label = 'Active' }: Props = $props();

  const mode = $derived<ScheduleMode>(value?.mode ?? 'always');
  const from = $derived(value?.from ?? '22:00');
  const to = $derived(value?.to ?? '07:00');
  const OPTS: { value: ScheduleMode; label: string }[] = [
    { value: 'always', label: 'Always' },
    { value: 'away', label: 'When Away' },
    { value: 'custom', label: 'Custom' },
  ];
  function setMode(m: ScheduleMode) {
    haptic('select');
    onchange(m === 'custom' ? { mode: m, from, to } : { mode: m });
  }
  function setTime(k: 'from' | 'to', v: string) {
    if (!/^\d{2}:\d{2}$/.test(v)) return;
    onchange({ mode: 'custom', from, to, [k]: v });
  }
</script>

<div class="sched">
  <Segmented options={OPTS} value={mode} onchange={setMode} {label} />
  {#if mode === 'custom'}
    <div class="times surface">
      <label class="t">
        <span>From</span>
        <input type="time" value={from} onchange={(e) => setTime('from', e.currentTarget.value)} aria-label="Active from" />
      </label>
      <label class="t">
        <span>To</span>
        <input type="time" value={to} onchange={(e) => setTime('to', e.currentTarget.value)} aria-label="Active until" />
      </label>
    </div>
  {/if}
  <p class="help">{SCHEDULE_HELP[mode]}{mode === 'custom' && to < from ? ' Runs overnight.' : ''}</p>
</div>

<style>
  .sched {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .times {
    border-radius: var(--r-control);
    overflow: hidden;
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .t {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 48px;
    padding: 0 var(--sp-2) 0 var(--sp-4);
    font-size: var(--fs-body);
    color: var(--label);
  }
  .t + .t {
    border-top: 0.5px solid var(--separator);
  }
  input[type='time'] {
    height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    font-variant-numeric: tabular-nums;
    color-scheme: light dark;
  }
  input[type='time']:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .help {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  @media (prefers-reduced-motion: reduce) {
    .times {
      animation: none;
    }
  }
</style>
