<!--
  Live-Activity-style pill for a pending scheduled power action (restart / shut down / sleep / …).
  Self-contained: reads the shared `power` topic, renders nothing when nothing is scheduled, counts
  down every second (progress ring around the glyph fills toward the deadline), and Cancel →
  POST /power/cancel (optimistic, with an Undo toast that re-schedules the remaining time).

    <PowerSchedulePill />                                  // Control: full-width card-style pill
    <PowerSchedulePill compact onopen={() => nav.push('control')} />   // Home: slim capsule, tap → Control

  Props:
    compact?  slim one-line capsule (Home / widgets); default is the roomier Control variant
    onopen?   makes the body tappable (e.g. open Control or the schedule sheet); Cancel stays separate
    class?    extra class on the root
  Uses the agent's power.scheduled {action, at_ms, in_s, delay_s, scheduled_ms} (docs/API.md).
-->
<script lang="ts">
  import { fly } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { duration, timeOfDay } from '$lib/core/format';
  import type { IconName } from '$lib/ui/icons';
  import type { PowerScheduled, PowerState } from '$lib/types/system';

  interface Props {
    compact?: boolean;
    onopen?: () => void;
    class?: string;
  }
  let { compact = false, onopen, class: cls = '' }: Props = $props();

  const power = topic<PowerState>('power');
  const sched = $derived(power.value?.scheduled ?? null);

  const LABEL: Record<string, { t: string; verb: string; icon: IconName }> = {
    restart: { t: 'Restart', verb: 'Restarting', icon: 'restart' },
    shutdown: { t: 'Shut Down', verb: 'Shutting down', icon: 'power' },
    sleep: { t: 'Sleep', verb: 'Going to sleep', icon: 'sleep' },
    hibernate: { t: 'Hibernate', verb: 'Hibernating', icon: 'moon' },
    display_off: { t: 'Display Off', verb: 'Turning display off', icon: 'display-off' },
    lock: { t: 'Lock', verb: 'Locking', icon: 'lock' },
    logout: { t: 'Sign Out', verb: 'Signing out', icon: 'sign-out' },
  };
  const l = $derived(sched ? (LABEL[sched.action] ?? { t: 'Scheduled', verb: 'Running', icon: 'clock' as IconName }) : null);

  let now = $state(Date.now());
  $effect(() => {
    if (!sched) return;
    now = Date.now();
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  const total = $derived.by(() => {
    if (!sched) return 1;
    if (sched.delay_s) return sched.delay_s * 1000;
    if (sched.scheduled_ms) return Math.max(1, sched.at_ms - sched.scheduled_ms);
    return Math.max(1, sched.in_s * 1000);
  });
  const left = $derived(sched ? Math.max(0, sched.at_ms - now) : 0);
  const progress = $derived(Math.min(1, Math.max(0, 1 - left / total)));
  const soon = $derived(left < 5 * 60_000);
  /** mm:ss under an hour (Live Activity style), "5 h 12 min" beyond */
  const countdown = $derived.by(() => {
    if (left <= 0) return 'now';
    if (left < 3600_000) {
      const s = Math.ceil(left / 1000);
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    return duration(left / 1000);
  });
  const spoken = $derived(left < 60_000 ? `${Math.ceil(left / 1000)} seconds` : duration(left / 1000));

  // ring geometry
  const R = $derived(compact ? 13 : 17);
  const C = $derived(2 * Math.PI * R);

  let busy = $state(false);
  async function cancel() {
    if (busy || !sched) return;
    busy = true;
    const prev: PowerScheduled = sched;
    const name = LABEL[prev.action]?.t ?? 'Scheduled action';
    power.patch((p) => ({ ...p, scheduled: null }));
    try {
      const r = await api.post<Partial<PowerState>>('/power/cancel');
      if (r && 'scheduled' in r) power.patch((p) => ({ ...p, ...r }));
      haptic('success');
      const remaining = Math.round((prev.at_ms - Date.now()) / 1000);
      if (remaining > 30) toast.undo(`${name} cancelled`, () => void restore(prev), { icon: 'check-circle' });
      else toast.show(`${name} cancelled`, { icon: 'check-circle', duration: 1800 });
    } catch (e) {
      power.patch((p) => ({ ...p, scheduled: prev }));
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
  async function restore(prev: PowerScheduled) {
    const delay_s = Math.round((prev.at_ms - Date.now()) / 1000);
    if (delay_s < 5) return;
    try {
      const r = await api.post<Partial<PowerState>>(`/power/${prev.action}`, { delay_s });
      power.patch((p) => ({ ...p, scheduled: r?.scheduled ?? { ...prev, in_s: delay_s } }));
      haptic('select');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
</script>

{#if sched && l}
  <div
    class="pill {cls}"
    class:compact
    class:soon
    role="status"
    aria-live="off"
    transition:fly={{ y: -8, duration: 260, opacity: 0 }}
  >
    {#if onopen}
      <Pressable class="body-hit" label="{l.t} scheduled at {timeOfDay(sched.at_ms)}, in {spoken}. Show details" haptic="select" onclick={onopen}>
        <span class="sr-only">Details</span>
      </Pressable>
    {/if}
    <span class="ring" aria-hidden="true">
      <svg viewBox="0 0 {R * 2 + 4} {R * 2 + 4}">
        <circle class="track" cx={R + 2} cy={R + 2} r={R} />
        <circle class="arc" cx={R + 2} cy={R + 2} r={R} style="stroke-dasharray:{C};stroke-dashoffset:{C * (1 - progress)}" />
      </svg>
      <span class="glyph"><Icon name={l.icon} size={compact ? 13 : 16} stroke={2.3} /></span>
    </span>
    <span class="tx" aria-label="{l.t} at {timeOfDay(sched.at_ms)}, in {spoken}">
      {#if compact}
        <span class="line"><b>{l.t}</b> <span class="cd num">{left < 3600_000 ? `in ${countdown}` : `at ${timeOfDay(sched.at_ms)}`}</span></span>
      {:else}
        <b>{l.t} at {timeOfDay(sched.at_ms)}</b>
        <span class="cd num">{left <= 0 ? `${l.verb}…` : `in ${countdown}`}</span>
      {/if}
    </span>
    <button class="cancel" type="button" disabled={busy} onclick={cancel} aria-label="Cancel scheduled {l.t.toLowerCase()}">
      {#if busy}<Spinner size={13} />{:else}Cancel{/if}
    </button>
  </div>
{/if}

<style>
  .pill {
    --tone: var(--warn);
    position: relative;
    isolation: isolate;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 60px;
    padding: 8px 10px 8px 9px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 1px color-mix(in oklch, var(--tone) 22%, transparent);
    overflow: hidden;
  }
  .pill.soon {
    --tone: var(--bad);
  }
  .pill.compact {
    min-height: 44px;
    gap: 8px;
    padding: 5px 6px 5px 6px;
  }
  .pill :global(.body-hit) {
    position: absolute !important;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
  }
  .ring {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    pointer-events: none;
  }
  .compact .ring {
    width: 32px;
    height: 32px;
  }
  .ring svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
  }
  circle {
    fill: none;
    stroke-width: 3;
  }
  .track {
    stroke: color-mix(in oklch, var(--tone) 22%, transparent);
  }
  .arc {
    stroke: var(--tone);
    stroke-linecap: round;
    transition: stroke-dashoffset 1s linear;
  }
  .glyph {
    display: grid;
    place-items: center;
    color: var(--tone);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.25;
    pointer-events: none;
  }
  .tx b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cd {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .soon .cd {
    color: var(--bad);
    font-weight: var(--w-semibold);
  }
  .line {
    font-size: var(--fs-footnote);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .line b {
    font-size: var(--fs-footnote);
  }
  .cancel {
    flex: none;
    position: relative;
    min-width: 76px;
    height: 36px;
    padding: 0 14px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--r-pill);
    background: color-mix(in oklch, var(--tone) 16%, transparent);
    color: var(--tone);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    cursor: pointer;
    transition:
      transform var(--dur-ui) var(--ease-out),
      background-color var(--dur-ui) var(--ease-out);
  }
  .compact .cancel {
    min-width: 64px;
    height: 32px;
    font-size: var(--fs-footnote);
  }
  /* 44pt hit target even on the slim variant */
  .cancel::after {
    content: '';
    position: absolute;
    inset: -6px -4px;
  }
  .cancel:active {
    transform: scale(0.95);
  }
  .cancel:disabled {
    opacity: 0.6;
  }
  .cancel:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .arc {
      transition: none;
    }
  }
</style>
