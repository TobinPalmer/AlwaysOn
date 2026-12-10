<!--
  Power: uptime / boot / last-wake line; a Gemini restart suggestion; a Live-Activity countdown for
  a scheduled action (and a compact nav-bar pill once it scrolls away); Control-Center tiles for
  lock / display off / sleep / hibernate / restart / shut down (hold-to-confirm sheet with "or
  later"); schedules (timer, time of day, "when…" and recurring — the last two via automations);
  keep awake; wake & startup (Wake-on-LAN, wake timer); power mode (performance, Windows power
  plan, battery link) and sign out.

  Deep links (Siri Shortcuts / Assistant hand-off):
    ?op=shutdown|restart|sleep|hibernate|logout|lock|display_off   confirm sheet
    ?op=shutdown&in=30                                            schedule sheet, 30 min timer
    ?op=restart&at=04:00 | &mode=repeat | &when=idle|gpu|miner|job schedule sheet preset
    ?sheet=schedule | plan | wake
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Banner from './control/power/Banner.svelte';
  import ScheduledPill from './control/power/ScheduledPill.svelte';
  import ScheduleSheet from './control/power/ScheduleSheet.svelte';
  import KeepAwake from './control/power/KeepAwake.svelte';
  import Suggestion from './control/power/Suggestion.svelte';
  import Schedules from './control/power/Schedules.svelte';
  import WakeGroup from './control/power/WakeGroup.svelte';
  import PowerMode from './control/power/PowerMode.svelte';
  import { ticker } from './control/power/clock.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { duration, timeOfDay } from '$lib/core/format';
  import {
    OPS, DELAYS, SCHEDULABLE, WAKE_LABEL, isOp, nextAt, hm, dayWord, upFor, bigClock, parseHhmm, automationOp, TEMPLATE_EVERY,
    type OpMeta, type PowerX, type Mode, type Extra, type WhenKind,
  } from './control/power';
  import type { PerfState, PowerOp, SystemSample, SystemStatic } from '$lib/types/system';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { Automation, AutomationsTopic } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const power = topic<PowerX>('power');
  const perf = topic<PerfState>('perf');
  const system = topic<SystemSample>('system');
  const pkgs = topic<PackagesTopic>('packages');
  const autoT = topic<AutomationsTopic>('automations');

  // ------------------------------------------------------------------ state
  let fetched = $state<PowerX | null>(null);
  let loadErr = $state<string | null>(null);
  const st = $derived(power.value ?? fetched);
  const can = (op: PowerOp) => !st || st.actions.includes(op);

  async function load() {
    try {
      fetched = await api.get<PowerX>('/power');
      loadErr = null;
    } catch (e) {
      if (!power.value) loadErr = e instanceof Error ? e.message : String(e);
    }
  }
  $effect(() => {
    if (!power.value && !fetched) untrack(load);
  });

  let stat = $state<SystemStatic | null>(null);
  $effect(() => {
    api.get<SystemStatic>('/system/static').then((s) => (stat = s), () => {});
  });

  function adopt(r: unknown) {
    const s = r as Partial<PowerX> | null;
    if (s && 'keep_awake' in s && s.actions) {
      fetched = s as PowerX;
      power.patch(() => s as PowerX);
    }
  }
  const patch = (fn: (v: PowerX) => PowerX) => {
    power.patch(fn);
    if (fetched) fetched = fn(fetched);
  };

  // ------------------------------------------------------------------ uptime / boot / wake line
  const uptime = $derived(system.value?.uptime_s ?? (stat?.boot_time_ms ? (Date.now() - stat.boot_time_ms) / 1000 : null));
  const bootMs = $derived(system.value?.uptime_s != null ? Date.now() - system.value.uptime_s * 1000 : (stat?.boot_time_ms ?? null));
  const wake = $derived(st?.wake ?? null);
  const woke = $derived(wake?.last_wake && (!bootMs || wake.last_wake.ts > bootMs + 60e3) ? wake.last_wake : null);

  // ------------------------------------------------------------------ countdown (1 s clock only while scheduled + visible)
  const sched = $derived(st?.scheduled ?? null);
  const clock = ticker(() => !!sched);
  const remain = $derived(sched ? Math.max(0, Math.round((sched.at_ms - clock.now) / 1000)) : 0);

  let bannerEl = $state<HTMLElement | null>(null);
  let bannerVisible = $state(true);
  $effect(() => {
    const el = bannerEl;
    if (!el) return void (bannerVisible = true);
    const io = new IntersectionObserver(([e]) => (bannerVisible = e.isIntersecting), { rootMargin: '-110px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  });
  function toBanner() {
    const reduce = document.documentElement.dataset.motion === 'reduce';
    bannerEl?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  // ------------------------------------------------------------------ actions
  let busy = $state<PowerOp | null>(null);
  let confirmOp = $state<OpMeta | null>(null);
  let confirmOpen = $state(false);
  let wakeOn = $state(false);
  let wakeMin = $state(7 * 60);

  async function run(op: PowerOp, extra: Extra = {}) {
    busy = op;
    try {
      adopt(await api.post('/power/' + op, extra));
      const m = OPS[op];
      haptic(m.danger ? 'heavy' : 'medium');
      toast.show(extra.wake_at_ms ? `${m.done} Wakes at ${timeOfDay(extra.wake_at_ms)}.` : m.done, { icon: m.icon });
      confirmOpen = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  function tap(m: OpMeta) {
    if (busy) return;
    if (m.instant) return run(m.op);
    openConfirm(m.op);
  }
  function openConfirm(op: PowerOp) {
    confirmOp = OPS[op];
    wakeOn = false;
    wakeMin = 7 * 60;
    schedOpen = false;
    confirmOpen = true;
    haptic('light');
  }
  const wakeAllowed = $derived(!!wake?.timers_allowed);

  /** Delay an op. Returns success so sheets can close themselves. */
  async function schedule(op: PowerOp, delay_s: number, extra: Extra = {}, announce = true): Promise<boolean> {
    const s = Math.max(60, Math.round(delay_s));
    busy = op;
    try {
      adopt(await api.post('/power/' + op, { delay_s: s, ...extra }));
      haptic('success');
      const at = Date.now() + s * 1000;
      toast[announce ? 'success' : 'show'](`${OPS[op].label} ${dayWord(at)} at ${timeOfDay(at)}${extra.require_idle_s ? ', once you’re away' : ''}`, { icon: 'clock' });
      confirmOpen = false;
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      busy = null;
    }
  }

  let cancelling = $state(false);
  let extending = $state(false);
  async function cancel() {
    if (!sched) return;
    cancelling = true;
    const prev = sched;
    try {
      adopt(await api.post('/power/cancel'));
      patch((v) => ({ ...v, scheduled: null }));
      haptic('success');
      toast.undo(`${OPS[prev.action].label} cancelled`, () => {
        schedule(prev.action, (prev.at_ms - Date.now()) / 1000, { require_idle_s: prev.require_idle_s ?? undefined, wake_at_ms: prev.wake_at_ms ?? undefined }, false);
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      cancelling = false;
    }
  }
  async function extend() {
    if (!sched) return;
    extending = true;
    haptic('light');
    await schedule(sched.action, remain + 900, { require_idle_s: sched.require_idle_s ?? undefined, wake_at_ms: sched.wake_at_ms ?? undefined }, false);
    extending = false;
  }

  // ------------------------------------------------------------------ schedule sheet
  let schedOpen = $state(false);
  let schedOp = $state<PowerOp>('shutdown');
  let schedMode = $state<Mode>('timer');
  let schedMin = $state(60);
  let schedAt = $state(60);
  let schedWhen = $state<WhenKind>('idle');
  const schedOps = $derived(SCHEDULABLE.filter(can));
  function openSchedule(o: { op?: PowerOp; mode?: Mode; minutes?: number; at?: number; when?: WhenKind } = {}) {
    schedOp = o.op && schedOps.includes(o.op) ? o.op : (sched?.action ?? schedOps[0] ?? 'shutdown');
    schedMode = o.mode ?? 'timer';
    if (o.minutes) schedMin = Math.min(7 * 1440, Math.max(5, Math.round(o.minutes)));
    schedAt = o.at ?? (schedMode === 'repeat' ? 240 : 60);
    if (o.when) schedWhen = o.when;
    confirmOpen = false;
    schedOpen = true;
    haptic('light');
  }

  // ------------------------------------------------------------------ deep links
  let planOpen = $state(false);
  let wakeTimerOpen = $state(false);
  const MODES: Mode[] = ['timer', 'at', 'when', 'repeat'];
  const WHENS: WhenKind[] = ['idle', 'gpu', 'miner', 'shell', 'packages', 'job'];
  $effect(() => {
    const p = params; // a fresh object per navigation, so repeated links re-open
    untrack(() => {
      const op = isOp(p.op) ? p.op : undefined;
      const minutes = Number(p.in) || undefined;
      const at = parseHhmm(p.at) ?? undefined;
      const when = WHENS.includes(p.when as WhenKind) ? (p.when as WhenKind) : undefined;
      const mode = MODES.includes(p.mode as Mode) ? (p.mode as Mode) : at != null ? 'at' : when ? 'when' : undefined;
      if (p.sheet === 'plan') planOpen = true;
      else if (p.sheet === 'wake') wakeTimerOpen = true;
      else if (p.sheet === 'schedule' || (op && SCHEDULABLE.includes(op) && (minutes || mode))) openSchedule({ op, mode: mode ?? 'timer', minutes, at, when });
      else if (op) openConfirm(op);
    });
  });

  // ------------------------------------------------------------------ automations (power schedules)
  let overrides = $state<Record<string, Automation>>({});
  let autoFetched = $state<Automation[] | null>(null);
  $effect(() => {
    if (has('automations') && !autoT.value && !autoFetched)
      untrack(() => api.get<AutomationsTopic>('/automations').then((r) => (autoFetched = r.automations), () => (autoFetched = [])));
  });
  const automations = $derived(
    (autoT.value?.automations ?? autoFetched ?? []).map((a) => (overrides[a.id] && overrides[a.id].updated_ms >= a.updated_ms ? overrides[a.id] : a)),
  );
  const powerAutos = $derived(automations.filter((a) => automationOp(a)));
  const nightly = $derived(powerAutos.find((a) => a.enabled && a.template === TEMPLATE_EVERY && automationOp(a) === 'restart'));

  // ------------------------------------------------------------------ suggestion
  const winup = $derived(pkgs.value?.managers.find((m) => m.id === 'winupdate')?.updates.length ?? 0);
  const otherUpdates = $derived(Math.max(0, (pkgs.value?.total_updates ?? 0) - winup));
  const SNOOZE = 'ao.power.restart-snooze';
  let snoozed = $state(Number(globalThis.localStorage?.getItem(SNOOZE) ?? 0) > Date.now());
  const showSugg = $derived(can('restart') && !!st && !sched && !nightly && !snoozed && uptime != null && uptime >= 2 * 86400 && (winup > 0 || uptime >= 7 * 86400));
  function snooze() {
    haptic('light');
    snoozed = true;
    try {
      localStorage.setItem(SNOOZE, String(Date.now() + 86400e3));
    } catch {
      /* private mode */
    }
    toast.show('Hidden until tomorrow', { icon: 'clock', action: { label: 'Undo', run: () => ((snoozed = false), localStorage.removeItem(SNOOZE)) } });
  }

  // ------------------------------------------------------------------ tiles
  const p = $derived(perf.value);
  function subFor(m: OpMeta): string {
    if (sched?.action === m.op) return `In ${bigClock(remain)}`;
    if (m.op === 'sleep' && wake?.timer) return `Wakes ${dayWord(wake.timer.at_ms)} ${timeOfDay(wake.timer.at_ms)}`;
    if (m.op === 'shutdown' && wake?.wol.armed) return 'Wake-on-LAN ready';
    if (m.op === 'restart' && winup) return `Installs ${winup} update${winup === 1 ? '' : 's'}`;
    return m.blurb;
  }
  const tiles = $derived((['lock', 'display_off', 'sleep', 'hibernate', 'restart', 'shutdown'] as PowerOp[]).filter(can).map((o) => OPS[o]));
  const toneOf = (m: OpMeta) => (m.tone === 'bad' ? 'bad' : m.tone === 'warn' ? 'warn' : 'accent');
</script>

<Page title="Power" onrefresh={load}>
  {#snippet actions()}
    <ScheduledPill onPower show={!bannerVisible} onclick={toBanner} />
  {/snippet}
  {#snippet header()}
    {#if uptime != null && st}
      <p class="meta">
        <span><Icon name="clock" size={13} stroke={2.2} />Up {upFor(uptime)}</span>
        {#if bootMs}<span>Booted {dayWord(bootMs)} {timeOfDay(bootMs)}</span>{/if}
        {#if woke}<span><Icon name="sunrise" size={13} stroke={2.2} />Woke by {WAKE_LABEL[woke.source]}</span>{/if}
      </p>
    {/if}
  {/snippet}

  {#if !has('power') || st?.supported === false}
    <EmptyState icon="power" title="Power Controls Unavailable" body="The agent on this PC can’t lock, sleep or shut it down." />
  {:else if !st && loadErr}
    <EmptyState icon="power" tone="bad" title="Can’t Reach the PC" body={loadErr} action={{ label: 'Try Again', icon: 'refresh', onclick: load }} />
  {:else}
    <div class="stack">
      {#if sched}
        <Banner {sched} now={clock.now} {wake} {cancelling} {extending} onextend={extend} oncancel={cancel} bind:el={bannerEl} />
      {/if}

      {#if showSugg && uptime != null}
        <Suggestion uptime_s={uptime} winupdates={winup} updates={otherUpdates} idle_s={system.value?.idle_s ?? null} busy={busy === 'restart'} onaccept={(d) => schedule('restart', d, { require_idle_s: 900 })} ondismiss={snooze} />
      {/if}

      {#if !st}
        <div class="tiles">{#each Array(6) as _, i (i)}<Skeleton h={68} r="var(--r-card)" />{/each}</div>
      {:else}
        <div class="tiles" role="group" aria-label="Power actions">
          {#each tiles as m (m.op)}
            {@const on = sched?.action === m.op}
            <Pressable
              class="tile surface tone-{m.tone} {on ? 'on' : ''}"
              label="{m.label}. {subFor(m)}"
              haptic={false}
              disabled={!!busy}
              onclick={() => tap(m)}
              onlongpress={m.schedulable ? () => openSchedule({ op: m.op }) : undefined}
            >
              <span class="t-ic">{#if busy === m.op}<Spinner size={18} />{:else}<Icon name={m.icon} size={20} stroke={2.1} />{/if}</span>
              <span class="t-tx">
                <b>{m.label}</b>
                <span class:metric={on}>{subFor(m)}</span>
              </span>
            </Pressable>
          {/each}
        </div>
      {/if}

      {#if st && schedOps.length}
        <Schedules
          automations={powerAutos}
          title={sched ? 'Change Schedule…' : 'Schedule…'}
          sub={has('automations') ? 'Later, at a time, when idle, or every night' : 'Shut down, restart or sleep later'}
          onopen={() => openSchedule()}
          onchange={(a) => (overrides = { ...overrides, [a.id]: a })}
        />
      {/if}

      {#if st}
        <KeepAwake {st} stale={power.stale} onstate={adopt} />
      {/if}

      {#if wake}
        <WakeGroup {wake} onstate={adopt} bind:timerOpen={wakeTimerOpen} />
      {/if}

      {#if st}
        <PowerMode perf={p ?? null} bind:planOpen />
      {/if}

      {#if st && can('logout')}
        <ListGroup>
          <ListRow title="Sign Out…" subtitle="End the Windows session" icon="sign-out" iconTint="warn" chevron onclick={() => openConfirm('logout')} />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<!-- confirm sheet -->
<Sheet bind:open={confirmOpen} title={confirmOp ? `${confirmOp.label}?` : ''}>
  {#if confirmOp}
    {@const m = confirmOp}
    {@const sleepy = m.op === 'sleep' || m.op === 'hibernate'}
    <div class="confirm">
      <span class="c-ic tone-{m.tone}"><Icon name={m.icon} size={34} stroke={1.9} /></span>
      {#if m.instant}
        <p>{m.op === 'lock' ? 'Locks Windows right away. Apps keep running.' : 'Turns the screen off. Apps keep running.'}</p>
        <Button variant="filled" size="lg" full icon={m.icon} loading={busy === m.op} onclick={() => run(m.op)}>{m.label}</Button>
      {:else}
        <p>{m.warning}</p>
        {#if m.op === 'shutdown' && wake}
          <p class="note" class:ok={wake.wol.armed}>
            <Icon name={wake.wol.armed ? 'check-circle' : 'warning'} size={15} stroke={2.2} />
            {wake.wol.armed ? `Wake-on-LAN is ready — turn it back on from AlwaysOn${wake.wol.relay ? ', even away from home' : ''}.` : 'Wake-on-LAN is off — someone will need to press the power button.'}
          </p>
        {:else if m.op === 'restart' && winup}
          <p class="note ok"><Icon name="package" size={15} stroke={2.2} />Installs {winup} pending Windows update{winup === 1 ? '' : 's'}.</p>
        {/if}
        {#if sleepy && wake}
          <div class="wrow" class:dim={!wakeAllowed}>
            <span><Icon name="sunrise" size={16} stroke={2} />Wake up at</span>
            {#if wakeOn}<Stepper bind:value={wakeMin} min={0} max={1425} step={15} label="wake time" format={hm} size="sm" />{/if}
            <Switch checked={wakeOn} disabled={!wakeAllowed} label="Wake up automatically" onchange={(v) => (wakeOn = v)} />
          </div>
        {/if}
        <HoldButton
          label="Hold to {m.label}"
          holdingLabel="Keep holding…"
          icon={m.icon}
          tone={toneOf(m)}
          full
          busy={busy === m.op}
          onconfirm={() => run(m.op, sleepy && wakeOn ? { wake_at_ms: nextAt(wakeMin) } : {})}
        />
        {#if m.schedulable}
          <div class="later">
            <span>Or later</span>
            {#each DELAYS.slice(0, 3) as d (d.min)}
              <Pressable class="chip" haptic="select" onclick={() => schedule(m.op, d.min * 60, sleepy && wakeOn ? { wake_at_ms: nextAt(wakeMin, Date.now() + d.min * 60e3) } : {})}>{d.label}</Pressable>
            {/each}
            <Pressable class="chip" haptic="select" onclick={() => openSchedule({ op: m.op })}>More…</Pressable>
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</Sheet>

<ScheduleSheet
  bind:open={schedOpen}
  bind:op={schedOp}
  bind:mode={schedMode}
  bind:minutes={schedMin}
  bind:atMin={schedAt}
  bind:when={schedWhen}
  ops={schedOps}
  {st}
  onschedule={(op, d, extra) => schedule(op, d, extra)}
/>

<style>
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px var(--sp-3);
    margin: calc(var(--sp-1) * -1) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .meta span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  .meta span + span::before {
    content: '·';
    margin-right: var(--sp-2);
    color: var(--label-3);
  }
  .meta :global(svg) {
    color: var(--label-3);
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-2);
  }

  /* Control Center tiles: icon left, title + live subtitle right */
  .tiles {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  @media (min-width: 600px) {
    .tiles {
      grid-template-columns: repeat(3, 1fr);
    }
  }
  .tiles :global(.tile) {
    --c: var(--accent);
    display: flex !important;
    align-items: center;
    gap: 10px;
    min-height: 68px;
    padding: 0 12px;
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    text-align: left;
    transition: background var(--dur-ui) var(--ease-out);
  }
  .tiles :global(.tile.tone-warn) { --c: var(--warn); }
  .tiles :global(.tile.tone-bad) { --c: var(--bad); }
  .tiles :global(.tile.tone-cool) { --c: var(--cool); }
  .tiles :global(.tile.tone-neutral) { --c: var(--label-2); }
  .tiles :global(.tile.on) {
    background: color-mix(in srgb, var(--c) 14%, var(--surface));
  }
  .t-ic {
    width: 38px;
    height: 38px;
    flex: none;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--c) 16%, transparent);
    color: var(--c);
  }
  .tiles :global(.tile.on .t-ic) {
    background: var(--c);
    color: var(--on-accent, #fff);
  }
  .t-tx {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .t-tx b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .t-tx span {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .t-tx span.metric {
    color: var(--c);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
  }

  /* confirm */
  .confirm {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-4);
    padding: var(--sp-2) 0 var(--sp-4);
  }
  .c-ic {
    --c: var(--accent);
    width: 76px;
    height: 76px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 15%, transparent);
    animation: ao-rise-in 380ms var(--ease-out) backwards;
  }
  .c-ic.tone-warn { --c: var(--warn); }
  .c-ic.tone-bad { --c: var(--bad); }
  .c-ic.tone-cool { --c: var(--cool); }
  .confirm p {
    margin: 0 var(--sp-2);
    color: var(--label-2);
    font-size: var(--fs-subhead);
    line-height: 1.4;
  }
  .confirm p.note {
    display: inline-flex;
    align-items: flex-start;
    gap: 6px;
    margin-top: calc(var(--sp-2) * -1);
    font-size: var(--fs-footnote);
    color: var(--warn);
    text-align: left;
  }
  .confirm p.note.ok {
    color: var(--label-3);
  }
  .confirm p.note :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .confirm p.note.ok :global(svg) {
    color: var(--good);
  }
  .wrow {
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 4px var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .wrow.dim {
    opacity: 0.5;
  }
  .wrow > span {
    flex: 1;
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    text-align: left;
    color: var(--label);
  }
  .wrow > span :global(svg) {
    color: var(--label-3);
  }
  .later {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .later :global(.chip) {
    min-height: 36px;
    padding: 0 14px;
    display: inline-flex !important;
    align-items: center;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label);
    font-weight: var(--w-semibold);
    font-size: var(--fs-footnote);
  }
</style>
