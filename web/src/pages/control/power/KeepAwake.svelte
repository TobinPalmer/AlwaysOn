<!--
  Keep Awake card — one control model:
    · tapping a duration chip turns it on for that long (tapping another changes it);
    · "Until … finishes" rows keep it awake until a live job ends (GET /power/jobs → `until:{kind:'job'}`)
      or the miner quits (`until:{kind:'process', app:'bzminer.exe'}`; the agent ends it ~20 s after
      the process is gone and rejects a process that isn't running);
    · while it's on, a "Stop" pill in the header turns it off, and "Keep display on" appears.
  POST /power/keep-awake {enabled, minutes | until, display}. Starting asks once for notification
  permission so the page can say when it ends (AwakePill).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay } from '$lib/core/format';
  import { ticker } from './clock.svelte.js';
  import { fmtDur, untilOptions, untilText, type PowerX, type PowerJob, type KeepUntil } from '../power';
  import type { MinerStatus } from '$lib/types/miner';

  interface Props {
    st: PowerX;
    stale?: boolean;
    jobs?: PowerJob[] | null;
    onstate: (s: unknown) => void;
  }
  let { st, stale = false, jobs = null, onstate }: Props = $props();

  const power = topic<PowerX>('power');
  const miner = topic<MinerStatus>('miner');
  const ka = $derived(st.keep_awake);
  const OPTS = [30, 60, 120, 240, 480];
  const span = $derived(ka.active && ka.until_ms && ka.since_ms ? ka.until_ms - ka.since_ms : null);
  /** the lit chip, from server state so it's right after a reload too (−1 = a custom length) */
  const lit = $derived(!ka.active || ka.until || span == null ? null : (OPTS.find((o) => Math.abs(o * 60e3 - span) < 90e3) ?? -1));
  let busy = $state(false);

  const untils = $derived(untilOptions(jobs, miner.value ? { mining: miner.value.state === 'mining', proc: null } : null));
  const same = (a: KeepUntil | null | undefined, b: KeepUntil) =>
    !!a && a.kind === b.kind && (a.kind === 'job' && b.kind === 'job' ? a.job_id === b.job_id : a.app.toLowerCase() === b.app.toLowerCase());

  const clock = ticker(() => !!(ka.active && ka.until_ms));
  const left = $derived(ka.active && ka.until_ms ? Math.max(0, Math.round((ka.until_ms - clock.now) / 1000)) : null);
  const frac = $derived(ka.active && ka.until_ms && span ? Math.min(1, (ka.until_ms - clock.now) / span) : ka.active ? 1 : 0);

  async function set(enabled: boolean, o: { minutes?: number; until?: KeepUntil | null; display?: boolean } = {}) {
    busy = true;
    const before = st;
    const until = enabled ? (o.until ?? null) : null;
    const minutes = enabled && !until ? (o.minutes ?? 60) : undefined;
    const display = enabled && (o.display ?? ka.display);
    const optimistic = { active: enabled, since_ms: enabled ? Date.now() : null, until_ms: minutes ? Date.now() + minutes * 60e3 : null, display, until };
    power.patch((v) => ({ ...v, keep_awake: optimistic }));
    onstate({ ...st, keep_awake: optimistic });
    if (enabled && typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    try {
      onstate(await api.post('/power/keep-awake', enabled ? { enabled, minutes, until: until ?? undefined, display } : { enabled: false }));
      haptic(enabled ? 'success' : 'light');
    } catch (e) {
      power.patch(() => before);
      onstate(before);
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
  /** re-send the current length/target (for the display switch) */
  function current(display: boolean) {
    if (ka.until) return set(true, { until: ka.until, display });
    return set(true, { minutes: left != null ? Math.max(1, Math.round(left / 60)) : 60, display });
  }
</script>

<Card title="Keep Awake" icon="sun" tint="warn" {stale}>
  {#snippet accessory()}
    {#if ka.active}
      <Button variant="gray" size="sm" icon="stop" disabled={busy} onclick={() => set(false)}>Stop</Button>
    {/if}
  {/snippet}
  <div class="ka">
    <div class="top">
      <Ring value={frac} size={46} stroke={5} color={ka.active ? 'var(--warn)' : 'var(--fill)'} label="Keep awake remaining">
        <span class="r-ic" class:on={ka.active}><Icon name={ka.active ? 'sun' : 'moon'} size={17} stroke={2.1} /></span>
      </Ring>
      <div class="t">
        {#if ka.active && ka.until}
          <b>Until {untilText(ka.until)}</b>
          <span>Then the PC can sleep again</span>
        {:else if ka.active}
          <b class="metric">{left != null ? `${fmtDur(left)} left` : 'On'}</b>
          <span>{left != null && ka.until_ms ? `Can sleep again at ${timeOfDay(ka.until_ms)}` : 'The PC won’t sleep'}</span>
        {:else}
          <b>Off</b>
          <span>The PC sleeps on its usual schedule</span>
        {/if}
      </div>
    </div>

    <div class="chips" class:idle={!ka.active} role="group" aria-label="Keep awake for">
      {#each OPTS as m (m)}
        <Pressable class="chip {lit === m ? 'on' : ''}" pressed={lit === m} haptic="select" disabled={busy} label="Keep awake for {fmtDur(m * 60)}" onclick={() => set(true, { minutes: m })}>{fmtDur(m * 60)}</Pressable>
      {/each}
    </div>

    <div class="ulist" role="group" aria-label="Keep awake until">
      {#each untils as u (u.until.kind + (u.until.kind === 'job' ? u.until.job_id : u.until.app))}
        {@const on = same(ka.until, u.until)}
        <Pressable class="uopt {on ? 'on' : ''}" pressed={on} haptic="select" feedback="highlight" disabled={busy} onclick={() => set(true, { until: u.until })}>
          <span class="u-ic"><Icon name={u.icon} size={15} stroke={2.1} /></span>
          <span class="u-t"><b>Until {untilText(u.until)}</b><span>{u.detail}</span></span>
          {#if on}<Icon name="check" size={16} stroke={2.6} />{/if}
        </Pressable>
      {:else}
        <div class="uopt none">
          <span class="u-ic"><Icon name="download" size={15} stroke={2.1} /></span>
          <span class="u-t"><b>Until an app or download finishes</b><span>Nothing downloading, rendering or mining right now</span></span>
        </div>
      {/each}
    </div>

    {#if ka.active}
      <div class="disp">
        <span><Icon name="screen" size={16} stroke={2} />Keep display on</span>
        <Switch checked={ka.display} tint="accent" disabled={busy} label="Keep display on" onchange={current} />
      </div>
    {/if}
  </div>
</Card>

<style>
  .ka {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .top {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .r-ic {
    display: grid;
    place-items: center;
    color: var(--label-3);
  }
  .r-ic.on {
    color: var(--warn);
  }
  .t {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .t b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .t span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .chips {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }
  .chips :global(.chip) {
    min-height: 40px;
    min-width: 0;
    padding: 0 2px;
    display: grid !important;
    place-items: center;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .chips :global(.chip.on) {
    background: var(--warn);
    color: #1a1200;
  }
  .ulist {
    display: flex;
    flex-direction: column;
    border-radius: var(--r-control);
    background: var(--fill-3);
    overflow: hidden;
  }
  .ulist :global(.uopt) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 6px 14px 6px 10px;
    color: var(--label);
    text-align: left;
  }
  .ulist :global(.uopt + .uopt) {
    border-top: 0.5px solid var(--separator);
  }
  .ulist :global(.uopt.on) {
    background: color-mix(in srgb, var(--warn) 16%, transparent);
  }
  .ulist :global(.uopt.on > svg) {
    color: var(--warn);
  }
  .uopt.none {
    opacity: 0.55;
  }
  .u-ic {
    width: 28px;
    height: 28px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }
  .none .u-ic {
    color: var(--label-3);
    background: var(--fill-2);
  }
  .u-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.3;
  }
  .u-t b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .u-t span {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .disp {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    padding-top: var(--sp-2);
    margin-top: calc(var(--sp-2) * -1);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-body);
    color: var(--label);
    animation: ao-fade-in 220ms var(--ease-out) backwards;
  }
  .disp span {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .disp span :global(svg) {
    color: var(--label-3);
  }
</style>
