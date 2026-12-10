<!--
  More's PC card: live status (connection, OS, uptime, CPU / temperature / memory, any pending power
  schedule) with a tap-through to Your PC, plus quick power actions:
    • Lock      — instant (POST /power/lock)
    • Sleep     — PowerSheet: plain-words consequence, Now/Later, hold to confirm
    • Restart   — PowerSheet (hold to confirm)
  Actions are gated on the `power` cap, the agent's advertised ops and a live connection.
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { IconName } from '$lib/ui/icons';
  import PowerSheet, { type SheetOp } from '../control/PowerSheet.svelte';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { hub, topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import type { SystemSample, PowerState, PowerOp } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';

  interface Props {
    /** More is the visible layer (topics are only read then) */
    live: boolean;
  }
  let { live }: Props = $props();

  const sysT = topic<SystemSample>('system');
  const powerT = topic<PowerState>('power');
  const minerT = topic<MinerStatus>('miner');
  const has = (c: string) => !caps.known || caps.has(c);
  const sys = $derived(live && has('system') ? sysT.value : undefined);
  const power = $derived(live && has('power') ? powerT.value : undefined);
  const mining = $derived(live && has('miner') && minerT.value?.state === 'mining');

  const info = $derived(session.info);
  const os = $derived(info?.os === 'windows' ? 'Windows' : info?.os === 'macos' ? 'macOS' : info?.os === 'linux' ? 'Linux' : info?.os);
  const conn = $derived(
    hub.status === 'live'
      ? { label: 'Online', tone: 'good' }
      : hub.status === 'connecting' || hub.status === 'reconnecting'
        ? { label: 'Connecting…', tone: 'warn' }
        : { label: 'Offline', tone: 'bad' },
  );
  const online = $derived(hub.status === 'live');
  const uptime = $derived.by(() => {
    const s = sys?.uptime_s;
    if (!s) return '';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const mi = Math.floor((s % 3600) / 60);
    return `up ${d ? `${d}d ${h}h` : h ? `${h}h ${mi}m` : `${mi}m`}`;
  });
  const NAME: Record<string, string> = { sleep: 'Sleep', display_off: 'Display off', restart: 'Restart', shutdown: 'Shut down', hibernate: 'Hibernate', lock: 'Lock', logout: 'Sign out' };
  const sched = $derived(power?.scheduled ?? null);
  const stats = $derived.by(() => {
    if (!sys || !online) return [];
    const t = sys.cpu.temp_c ?? sys.gpu?.[0]?.temp_c;
    return [
      { k: 'CPU', v: `${Math.round(sys.cpu.usage)}%` },
      ...(t != null ? [{ k: 'Temp', v: `${Math.round(t)}°` }] : []),
      { k: 'Memory', v: `${Math.round(sys.mem.percent)}%` },
    ];
  });

  // ── quick power actions ──
  const ops = $derived(new Set(power?.actions ?? []));
  const canOp = (op: PowerOp) => online && has('power') && (!power?.actions?.length || ops.has(op));
  const QUICK: { op: PowerOp; title: string; icon: IconName }[] = [
    { op: 'lock', title: 'Lock', icon: 'lock' },
    { op: 'sleep', title: 'Sleep', icon: 'sleep' },
    { op: 'restart', title: 'Restart', icon: 'restart' },
  ];
  let busy = $state<PowerOp | null>(null);
  let sheetOpen = $state(false);
  let sheetOp = $state<SheetOp>('sleep');

  async function quick(op: PowerOp) {
    if (busy || !canOp(op)) return;
    if (op !== 'lock') {
      sheetOp = op as SheetOp;
      sheetOpen = true;
      return;
    }
    busy = 'lock';
    try {
      await api.post('/power/lock');
      haptic('success');
      toast.success(`${info?.name ?? 'Your PC'} is locked`, { icon: 'lock' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  const DONE: Record<SheetOp, string> = {
    sleep: 'Your PC is going to sleep',
    display_off: 'Display turned off',
    restart: 'Restarting your PC',
    shutdown: 'Shutting down your PC',
  };
  async function runPower(op: SheetOp, delay_s: number) {
    busy = op;
    const t0 = Date.now();
    try {
      const r = await api.post<Partial<PowerState> & { ok?: boolean }>(`/power/${op}`, delay_s > 0 ? { delay_s } : {});
      haptic('success');
      if (delay_s > 0) {
        const got = r?.scheduled;
        powerT.patch((p) => ({ ...p, scheduled: got ?? { action: op, at_ms: t0 + delay_s * 1000, in_s: delay_s, delay_s, scheduled_ms: t0 } }));
        toast.success(`${NAME[op]} at ${timeOfDay(t0 + delay_s * 1000)}`, { icon: 'clock' });
      } else {
        toast.success(DONE[op]);
      }
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    } finally {
      busy = null;
    }
  }
</script>

<div class="card">
<Pressable class="more-pc" to="settings/agent" feedback="highlight" label={`${info?.name ?? 'Your PC'}, ${conn.label}${uptime ? `, ${uptime}` : ''}`}>
  <span class="tile" aria-hidden="true"><Icon name="laptop" size={30} stroke={1.9} /></span>
  <span class="text">
    {#if info}
      <span class="name">{info.name}</span>
    {:else if conn.tone !== 'bad'}
      <Skeleton w={150} h={20} />
    {:else}
      <span class="name">Your PC</span>
    {/if}
    <span class="sub">
      <span class="dot {conn.tone}" aria-hidden="true"></span>
      <span class="ell">{[conn.label, os, uptime].filter(Boolean).join(' · ')}</span>
    </span>
    {#if sched}
      <span class="sched"><Icon name="clock" size={13} stroke={2.2} />{NAME[sched.action] ?? sched.action} at {timeOfDay(sched.at_ms)}</span>
    {:else if stats.length}
      <span class="stats">
        {#each stats as s (s.k)}<span><b>{s.v}</b> {s.k}</span>{/each}
      </span>
    {/if}
  </span>
  <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
</Pressable>
{#if has('power')}
  <div class="quick" role="group" aria-label="Quick power actions">
    {#each QUICK as q (q.op)}
      <Pressable
        class="more-q"
        disabled={!canOp(q.op) || (!!busy && busy !== q.op)}
        haptic={q.op === 'lock' ? 'medium' : 'tick'}
        label={q.op === 'lock' ? `Lock ${info?.name ?? 'PC'} now` : `${q.title}… (asks you to hold to confirm)`}
        onclick={() => quick(q.op)}
      >
        <span class="qi {q.op}" aria-hidden="true">
          {#if busy === q.op}<Spinner size={16} />{:else}<Icon name={q.icon} size={19} stroke={2} />{/if}
        </span>
        <span class="ql">{q.title}</span>
      </Pressable>
    {/each}
  </div>
{/if}
</div>

<PowerSheet bind:open={sheetOpen} op={sheetOp} awake={!!power?.keep_awake?.active} wol={caps.has('wol')} {mining} scheduled={sched} onrun={runPower} />

<style>
  .card {
    -webkit-user-select: none;
    user-select: none;
  }
  .card :global(.more-pc) {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 84px;
    padding: var(--sp-3) var(--sp-4);
  }
  .tile {
    flex-shrink: 0;
    width: 56px;
    height: 56px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    background: oklch(0.6 0.17 255);
    color: #fff;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .name {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub,
  .sched,
  .stats {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .ell {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stats {
    gap: var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .stats b {
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .sched {
    font-size: var(--fs-footnote);
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .dot.good {
    background: var(--good);
  }
  .dot.warn {
    background: var(--warn);
  }
  .dot.bad {
    background: var(--bad);
  }
  .chev {
    color: var(--label-4);
    display: grid;
  }

  /* quick actions: three equal tinted buttons under a hairline */
  .quick {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    border-top: 0.5px solid var(--separator);
    margin-left: var(--sp-4);
    padding-left: 0;
  }
  .quick :global(.more-q) {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border-radius: 12px;
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .qi {
    display: grid;
    place-items: center;
    color: var(--accent);
  }
  .qi.restart {
    color: var(--warn);
  }
  .ql {
    white-space: nowrap;
  }
</style>
