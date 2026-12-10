<!--
  Power: uptime / boot / last-wake line; a restart suggestion (local heuristic over real signals:
  pending reboot, memory trend, uptime); a Live-Activity countdown for a scheduled action (and a
  compact nav-bar pill once it scrolls away, plus a keep-awake pill); Control-Center tiles for
  lock / display off / sleep / hibernate / restart / shut down (hold-to-confirm sheet with "now or
  in 15 min / 30 min / 1 hour"); schedules (timer, time of day, "when…" and recurring — the last two
  via automations); keep awake (for a time or until a job/app is done); wake & startup (Wake-on-LAN
  with a test, wake timer, recurring "wake, do X, sleep"); power mode; Siri/Shortcuts links; sign out.

  Deep links (Siri Shortcuts / Assistant hand-off — see ShortcutsSheet):
    ?op=shutdown|restart|sleep|hibernate|logout|lock|display_off   confirm sheet
    ?op=restart&in=30                                             confirm sheet, "30 min" preselected
    ?op=restart&at=04:00 | &mode=repeat | &when=idle|gpu|miner|job schedule sheet preset
    ?awake=60 | ?awake=until                                      keep awake 60 min / until the download finishes
    ?sheet=schedule | plan | wake | wol | shortcuts               open that sheet (&task=updates&repeat=daily for wake)
-->
<script lang="ts" module>
  /** params objects whose action links already ran (a remount of the same stack entry must not repeat them) */
  const doneLinks = new WeakSet<object>();
</script>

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
  import AwakePill from './control/power/AwakePill.svelte';
  import ScheduleSheet from './control/power/ScheduleSheet.svelte';
  import KeepAwake from './control/power/KeepAwake.svelte';
  import Suggestion from './control/power/Suggestion.svelte';
  import Schedules from './control/power/Schedules.svelte';
  import WakeGroup from './control/power/WakeGroup.svelte';
  import PowerMode from './control/power/PowerMode.svelte';
  import ShortcutsSheet from './control/power/ShortcutsSheet.svelte';
  import type { WakePreset, Repeat } from './control/power/WakeSheet.svelte';
  import { ticker } from './control/power/clock.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import { hrefFor } from '$lib/router/router.svelte.js';
  import {
    OPS, SCHEDULABLE, WAKE_LABEL, isOp, nextAt, hm, minOfDay, dayWord, upFor, bigClock, parseHhmm, automationOp, isWakeAutomation, memSlope, restartSignals, jobPhrase, relDur, relParts, relWhen, TEMPLATE_EVERY,
    type OpMeta, type PowerX, type Mode, type Extra, type WhenKind, type PowerJob, type KeepUntil, type WakeTask,
  } from './control/power';
  import type { HistPoint, PerfState, PowerOp, SystemSample, SystemStatic } from '$lib/types/system';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { MinerStatus } from '$lib/types/miner';
  import type { Automation, AutomationsTopic } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const power = topic<PowerX>('power');
  const perf = topic<PerfState>('perf');
  const system = topic<SystemSample>('system');
  const pkgs = topic<PackagesTopic>('packages');
  const autoT = topic<AutomationsTopic>('automations');
  const miner = topic<MinerStatus>('miner');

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
    loadJobs();
  }
  $effect(() => {
    if (!power.value && !fetched) untrack(load);
  });

  let stat = $state<SystemStatic | null>(null);
  $effect(() => {
    api.get<SystemStatic>('/system/static').then((s) => (stat = s), () => {});
  });

  // long-running jobs (gap: GET /power/jobs) — for "when the download finishes" estimates and keep-awake "until"
  let jobs = $state<PowerJob[] | null>(null);
  function loadJobs() {
    api.get<{ jobs: PowerJob[] }>('/power/jobs').then((r) => (jobs = r.jobs ?? []), () => (jobs = []));
  }
  $effect(() => {
    if (has('power')) untrack(loadJobs);
  });
  // a day of memory samples (real GET /system/history) — fallback for the memory-trend signal
  let hist = $state<HistPoint[] | null>(null);
  $effect(() => {
    api.get<{ points: HistPoint[] }>('/system/history?window_ms=86400000&points=48').then((r) => (hist = r.points ?? []), () => (hist = []));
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
  const reduce = () => document.documentElement.dataset.motion === 'reduce';
  function toBanner() {
    bannerEl?.scrollIntoView({ behavior: reduce() ? 'auto' : 'smooth', block: 'start' });
  }
  let kaEl = $state<HTMLElement | null>(null);
  function toAwake() {
    kaEl?.scrollIntoView({ behavior: reduce() ? 'auto' : 'smooth', block: 'center' });
  }

  // ------------------------------------------------------------------ actions
  let busy = $state<PowerOp | null>(null);
  let confirmOp = $state<OpMeta | null>(null);
  let confirmOpen = $state(false);
  /** minutes from now for the confirm sheet (0 = now) */
  let confirmDelay = $state(0);
  let wakeOn = $state(false);
  let wakeMin = $state(7 * 60);
  const CHIPS = [0, 15, 30, 60];
  /** compact chip label so Now / 15 m / 30 m / 1 h / More… always fit one row */
  const chipLabel = (m: number) => (m === 0 ? 'Now' : m < 60 ? `${m} m` : m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} m`);
  const customDelay = $derived(!CHIPS.includes(confirmDelay));

  async function run(op: PowerOp, extra: Extra = {}) {
    busy = op;
    try {
      adopt(await api.post('/power/' + op, extra));
      const m = OPS[op];
      haptic('success');
      toast.show(extra.wake_at_ms ? `${m.done} Wakes at ${timeOfDay(extra.wake_at_ms)}.` : m.done, { icon: m.icon });
      confirmOpen = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  /** Tile press: the Pressable already gave a light tap; completion buzzes success / error. */
  function tap(m: OpMeta) {
    if (busy) return;
    if (m.instant) return run(m.op);
    openConfirm(m.op);
  }
  /** the usual wake time for "wake up at": the timer, else last wake rounded to 5 min, else 7:00 */
  function likelyWake(): number {
    if (wake?.timer) return Math.round(new Date(wake.timer.at_ms).getHours() * 60 + new Date(wake.timer.at_ms).getMinutes());
    const lw = wake?.last_wake?.ts;
    if (lw) {
      const d = new Date(lw);
      const m = Math.round((d.getHours() * 60 + d.getMinutes()) / 15) * 15;
      if (m >= 240 && m <= 660) return m;
    }
    return 7 * 60;
  }
  function openConfirm(op: PowerOp, minutes = 0) {
    confirmOp = OPS[op];
    confirmDelay = OPS[op].schedulable ? Math.max(0, Math.min(7 * 1440, Math.round(minutes))) : 0;
    wakeOn = false;
    wakeMin = likelyWake();
    schedOpen = false;
    confirmOpen = true;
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
      toast[announce ? 'success' : 'show'](`${OPS[op].label} ${relWhen(at)}${extra.require_idle_s ? ', once you’re away' : ''}`, { icon: 'clock' });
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
  function confirmGo(m: OpMeta) {
    const sleepy = m.op === 'sleep' || m.op === 'hibernate';
    const at = Date.now() + confirmDelay * 60e3;
    const extra: Extra = sleepy && wakeOn ? { wake_at_ms: nextAt(wakeMin, at) } : {};
    return confirmDelay ? schedule(m.op, confirmDelay * 60, extra) : run(m.op, extra);
  }
  /** the restart suggestion: next 4:00 AM, postponed until the user has been away 15 min (same as the Suggestion card) */
  const SUGGEST_AT = 240;
  function acceptSuggestion() {
    return schedule('restart', (nextAt(SUGGEST_AT) - Date.now()) / 1000, { require_idle_s: 900 });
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
  }

  // ------------------------------------------------------------------ keep awake (deep link ?awake=)
  async function keepAwake(minutes: number | 'until') {
    let until: KeepUntil | null = null;
    if (minutes === 'until') {
      const list = jobs ?? (await api.get<{ jobs: PowerJob[] }>('/power/jobs').then((r) => r.jobs ?? [], () => []));
      const j = list.find((x) => x.kind === 'download') ?? list[0];
      if (!j) return toast.show('Nothing is downloading right now', { icon: 'sun' });
      until = { kind: 'job', job_id: j.id, app: j.app, title: j.title };
    }
    try {
      adopt(await api.post('/power/keep-awake', { enabled: true, minutes: until ? undefined : minutes, until: until ?? undefined }));
      haptic('success');
      toast.success(until ? `Keeping the PC awake until ${jobPhrase(until.title)} finishes` : `Keeping the PC awake for ${relDur((minutes as number) * 60e3)}`, { icon: 'sun' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ deep links
  let planOpen = $state(false);
  let wakeTimerOpen = $state(false);
  let wolOpen = $state(false);
  let shortcutsOpen = $state(false);
  let wakePreset = $state<WakePreset | null>(null);
  const MODES: Mode[] = ['timer', 'at', 'when', 'repeat'];
  const WHENS: WhenKind[] = ['idle', 'gpu', 'miner', 'shell', 'packages', 'job'];
  const TASKS: WakeTask[] = ['none', 'updates', 'mine', 'shortcut'];
  const REPEATS: Repeat[] = ['once', 'weekdays', 'daily', 'weekends'];
  $effect(() => {
    const p = params; // a fresh object per navigation, so repeated links re-open
    untrack(() => {
      const op = isOp(p.op) ? p.op : undefined;
      const minutes = Number(p.in) || undefined;
      const at = parseHhmm(p.at) ?? undefined;
      const when = WHENS.includes(p.when as WhenKind) ? (p.when as WhenKind) : undefined;
      const mode = MODES.includes(p.mode as Mode) ? (p.mode as Mode) : at != null ? 'at' : when ? 'when' : undefined;
      // links that *do* something (not just open a sheet) run once per navigation, then leave the URL
      const fresh = !doneLinks.has(p);
      doneLinks.add(p);
      const ran: string[] = [];
      if (p.sheet === 'plan') planOpen = true;
      else if (p.sheet === 'wake') {
        wakePreset = { task: TASKS.includes(p.task as WakeTask) ? (p.task as WakeTask) : undefined, repeat: REPEATS.includes(p.repeat as Repeat) ? (p.repeat as Repeat) : undefined, at };
        wakeTimerOpen = true;
      } else if (p.sheet === 'wol') wolOpen = true;
      else if (p.sheet === 'shortcuts') shortcutsOpen = true;
      else if (p.sheet === 'schedule' || (op && SCHEDULABLE.includes(op) && mode)) openSchedule({ op, mode: mode ?? 'timer', minutes, at, when });
      else if (op && (OPS[op].instant || (p.run === '1' && !OPS[op].danger && !minutes))) {
        // harmless ops (lock, display off; sleep/hibernate with &run=1) run straight from Siri / a shortcut
        if (fresh) run(op);
        ran.push('op', 'run');
      } else if (op) openConfirm(op, minutes);
      if (p.awake) {
        if (fresh) keepAwake(p.awake === 'until' ? 'until' : Math.max(5, Math.min(1440, Number(p.awake) || 60)));
        ran.push('awake');
      }
      const wakeMin = parseHhmm(p.wake);
      if (wakeMin != null) {
        if (fresh) wakeAtLink(wakeMin);
        ran.push('wake');
      }
      if (ran.length) {
        const rest = Object.fromEntries(Object.entries(p).filter(([k]) => !ran.includes(k)));
        history.replaceState(history.state, '', hrefFor('power', rest));
      }
    });
  });

  /** ?wake=07:00 — arm the wake timer for the next 7:00 (POST /power/wake-timer, gap) and confirm with a toast */
  async function wakeAtLink(min: number) {
    const at_ms = nextAt(min);
    if (wake && !wake.timers_allowed) {
      haptic('warning');
      return toast.show('Wake timers are off in this power plan', { icon: 'sunrise', action: { label: 'Wake-on-LAN', run: () => (wolOpen = true) } });
    }
    try {
      adopt(await api.post('/power/wake-timer', { at_ms }));
      haptic('success');
      toast.success(`Wake timer set — wakes ${relWhen(at_ms)}`, { icon: 'sunrise', action: { label: 'Change', run: () => ((wakePreset = { at: min }), (wakeTimerOpen = true)) } });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ automations (power schedules + wakes)
  let overrides = $state<Record<string, Automation>>({});
  let autoFetched = $state<Automation[] | null>(null);
  $effect(() => {
    if (has('automations') && !autoT.value && !autoFetched)
      untrack(() => api.get<AutomationsTopic>('/automations').then((r) => (autoFetched = r.automations), () => (autoFetched = [])));
  });
  const automations = $derived.by(() => {
    const list = (autoT.value?.automations ?? autoFetched ?? []).map((a) => (overrides[a.id] && overrides[a.id].updated_ms >= a.updated_ms ? overrides[a.id] : a));
    // automations created here but not yet in the topic
    for (const o of Object.values(overrides)) if (!list.some((a) => a.id === o.id)) list.push(o);
    return list;
  });
  const powerAutos = $derived(automations.filter((a) => automationOp(a) && !isWakeAutomation(a)));
  const wakeAutos = $derived(automations.filter(isWakeAutomation));
  const nightly = $derived(powerAutos.find((a) => a.enabled && a.template === TEMPLATE_EVERY && automationOp(a) === 'restart'));
  const onAuto = (a: Automation) => (overrides = { ...overrides, [a.id]: a });

  // ------------------------------------------------------------------ suggestion (local heuristic over real signals)
  const winup = $derived(pkgs.value?.managers.find((m) => m.id === 'winupdate')?.updates.length ?? 0);
  const signals = $derived(
    restartSignals({ reboot: st?.reboot ?? null, winupdates: winup, uptime_s: uptime, mem: st?.mem_trend ?? memSlope(hist ?? []), memPct: system.value?.mem?.percent ?? null }),
  );
  const SNOOZE = 'ao.power.restart-snooze';
  let snoozed = $state(Number(globalThis.localStorage?.getItem(SNOOZE) ?? 0) > Date.now());
  const showSugg = $derived(can('restart') && !!st && !sched && !nightly && !snoozed && signals.some((s) => s.applies));
  /** the op sheet offers the suggested 4:00 AM restart as a chip whenever a restart is suggested or pending (even if the card is snoozed) */
  const suggestRestart = $derived(can('restart') && !!st && sched?.action !== 'restart' && !nightly && (signals.some((s) => s.applies) || !!st.reboot?.pending));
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
    if (m.op === 'sleep' && wake?.timer) return `Wakes ${hm(minOfDay(wake.timer.at_ms))}`;
    if (m.op === 'shutdown' && wake?.wol.armed) return 'Remote wake on';
    if (m.op === 'restart' && (st?.reboot?.pending || winup)) return 'Finishes updates';
    return m.blurb;
  }
  const tiles = $derived((['lock', 'display_off', 'sleep', 'hibernate', 'restart', 'shutdown'] as PowerOp[]).filter(can).map((o) => OPS[o]));
  const toneOf = (m: OpMeta) => (m.tone === 'bad' ? 'bad' : m.tone === 'warn' ? 'warn' : 'accent');
  const pending = $derived(st?.reboot?.pending ? st.reboot.updates.length : winup);
</script>

<Page title="Power" onrefresh={load}>
  {#snippet actions()}
    <AwakePill ka={st?.keep_awake ?? null} onclick={toAwake} />
    <ScheduledPill onPower show={!bannerVisible} onclick={toBanner} />
  {/snippet}
  {#snippet header()}
    {#if uptime != null && st}
      <p class="meta">
        <span><Icon name="clock" size={13} stroke={2.2} />Up {upFor(uptime)}</span>
        {#if bootMs}<span>Booted {dayWord(bootMs)} {timeOfDay(bootMs)}</span>{/if}
        {#if woke}<span><Icon name="sunrise" size={13} stroke={2.2} />Woke by {WAKE_LABEL[woke.source]}</span>{/if}
      </p>
    {:else if !loadErr}
      <p class="meta sk" aria-hidden="true"><Skeleton w={220} h={13} delay={0} /></p>
    {/if}
  {/snippet}

  {#if !has('power') || st?.supported === false}
    <EmptyState icon="power" title="Power Controls Unavailable" body="The agent on this PC can’t lock, sleep or shut it down." />
  {:else if !st && loadErr}
    <EmptyState icon="power" tone="bad" title="Can’t Reach the PC" body={loadErr} action={{ label: 'Try Again', icon: 'refresh', onclick: load }} />
  {:else if !st}
    <!-- page shell while the first payload loads: never a blank body -->
    <div class="stack" aria-busy="true" aria-label="Loading power controls">
      <div class="tiles">{#each Array(6) as _, i (i)}<Skeleton h={68} r="var(--r-card)" delay={0} />{/each}</div>
      <div class="sk-group"><Skeleton w={90} h={12} delay={0} /><Skeleton h={132} r="var(--r-card)" delay={0} /></div>
      <Skeleton h={168} r="var(--r-card)" delay={0} />
      <div class="sk-group"><Skeleton w={120} h={12} delay={0} /><Skeleton h={104} r="var(--r-card)" delay={0} /></div>
    </div>
  {:else}
    <div class="stack">
      {#if sched}
        <Banner {sched} now={clock.now} {wake} {cancelling} {extending} onextend={extend} oncancel={cancel} bind:el={bannerEl} />
      {/if}

      {#if showSugg}
        <Suggestion {signals} uptime_s={uptime} idle_s={system.value?.idle_s ?? null} at={SUGGEST_AT} busy={busy === 'restart'} onaccept={acceptSuggestion} ondismiss={snooze} />
      {/if}

      <div class="tiles" role="group" aria-label="Power actions">
        {#each tiles as m (m.op)}
          {@const on = sched?.action === m.op}
          <Pressable
            class="tile surface tone-{m.tone} {on ? 'on' : ''}"
            label="{m.label}. {subFor(m)}"
            haptic="light"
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

      {#if schedOps.length}
        <Schedules
          automations={powerAutos}
          title={sched ? 'Change Schedule…' : 'Schedule…'}
          sub={has('automations') ? 'Later, at a time, when a download or the GPU is done, or every night' : 'Shut down, restart or sleep later'}
          {jobs}
          idle_s={system.value?.idle_s ?? null}
          gpu={system.value?.gpu?.[0]?.usage ?? null}
          mining={miner.value ? miner.value.state === 'mining' : null}
          onopen={() => openSchedule()}
          onchange={onAuto}
        />
      {/if}

      <div bind:this={kaEl}>
        <KeepAwake {st} {jobs} stale={power.stale} onstate={adopt} />
      </div>

      {#if wake}
        <WakeGroup {wake} automations={wakeAutos} onstate={adopt} onchange={onAuto} bind:timerOpen={wakeTimerOpen} bind:wolOpen bind:preset={wakePreset} />
      {/if}

      <PowerMode perf={p ?? null} bind:planOpen />

      <ListGroup>
        <ListRow title="Add to Siri & Shortcuts" subtitle="Lock, restart or sleep by voice" icon="shortcut" iconTint="accent" chevron onclick={() => (shortcutsOpen = true)} />
        {#if can('logout')}
          <ListRow title="Sign Out…" subtitle="End the Windows session" icon="sign-out" iconTint="warn" chevron onclick={() => openConfirm('logout')} />
        {/if}
      </ListGroup>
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
        {:else if m.op === 'restart' && pending}
          <p class="note ok"><Icon name="package" size={15} stroke={2.2} />Finishes installing {pending} pending update{pending === 1 ? '' : 's'}.</p>
        {/if}
        {#if m.schedulable}
          {#if m.op === 'restart' && suggestRestart}
            <Pressable class="sugg-chip" haptic="light" disabled={!!busy} label="Restart at {hm(SUGGEST_AT)}, once I’m away — suggested" onclick={acceptSuggestion}>
              <Icon name="clock" size={15} stroke={2.2} />
              <span>{hm(SUGGEST_AT)}, once I’m away</span>
              <em>Suggested</em>
            </Pressable>
          {/if}
          <div class="later" role="listbox" aria-label="When">
            {#each CHIPS as d (d)}
              <Pressable class="chip {confirmDelay === d ? 'on' : ''}" role="option" selected={confirmDelay === d} label={d ? `In ${relDur(d * 60e3)}` : 'Now'} haptic="select" onclick={() => (confirmDelay = d)}>{chipLabel(d)}</Pressable>
            {/each}
            <Pressable class="chip {customDelay ? 'on' : ''}" role="option" selected={customDelay} label={customDelay ? `In ${relDur(confirmDelay * 60e3)}. More times` : 'More times'} haptic="select" onclick={() => openSchedule({ op: m.op, minutes: confirmDelay || 60 })}>{customDelay ? chipLabel(confirmDelay) : 'More…'}</Pressable>
          </div>
          {#if confirmDelay}
            {@const w = relParts(Date.now() + confirmDelay * 60e3)}
            <p class="when">{m.label} {w.lead}{w.sep}<b>{w.time}</b><span>You can cancel until then.</span></p>
          {/if}
        {/if}
        {#if sleepy && wake}
          <div class="wrow" class:dim={!wakeAllowed}>
            <span><Icon name="sunrise" size={16} stroke={2} />Wake up at</span>
            {#if wakeOn}<Stepper bind:value={wakeMin} min={0} max={1425} step={15} label="wake time" format={hm} size="sm" />{/if}
            <Switch checked={wakeOn} disabled={!wakeAllowed} label="Wake up automatically" onchange={(v) => (wakeOn = v)} />
          </div>
        {/if}
        <HoldButton
          label={confirmDelay ? `Hold to ${m.label} in ${relDur(confirmDelay * 60e3)}` : `Hold to ${m.label}`}
          holdingLabel="Keep holding…"
          icon={confirmDelay ? 'clock' : m.icon}
          tone={toneOf(m)}
          full
          busy={busy === m.op}
          onconfirm={() => confirmGo(m)}
        />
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

<ShortcutsSheet bind:open={shortcutsOpen} />

<style>
  /* Separators belong to the item they precede and sit in its left padding; the row is pulled
     left by that padding and clipped, so an item that wraps to the start of a line loses its dot
     (no dangling "·" at a line end, none leading the next line). */
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    row-gap: 2px;
    /* the pulled-out 14px (where a line-leading dot sits) is clipped away */
    clip-path: inset(-4px -4px -4px 14px);
    margin: calc(var(--sp-1) * -1) 0 0 -14px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .meta span {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding-left: 14px;
    white-space: nowrap;
  }
  .meta span::before {
    content: '·';
    position: absolute;
    left: 0;
    width: 14px;
    text-align: center;
    color: var(--label-3);
  }
  .meta.sk {
    margin-left: 0;
    clip-path: none;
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
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--gap);
  }
  @media (min-width: 600px) {
    .tiles {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  .tiles :global(.tile) {
    --c: var(--accent);
    display: flex !important;
    align-items: center;
    gap: 10px;
    min-width: 0;
    overflow: hidden;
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
    flex: 1;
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
    line-height: 1.3;
    color: var(--label-3);
    /* copy is written to fit one line on a 390 pt phone; a long live value may take a second */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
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
    align-self: stretch;
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }
  .later :global(.chip) {
    min-height: 40px;
    min-width: 0;
    padding: 0 4px;
    display: grid !important;
    place-items: center;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label);
    font-weight: var(--w-semibold);
    font-size: var(--fs-footnote);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .later :global(.chip.on) {
    background: var(--accent);
    color: var(--on-accent, #fff);
  }
  /* the suggested restart: one tap schedules it (same as the Suggestion card) */
  .confirm :global(.sugg-chip) {
    align-self: stretch;
    display: flex !important;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--warn) 14%, transparent);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    text-align: left;
  }
  .confirm :global(.sugg-chip svg) {
    flex: none;
    color: var(--warn);
  }
  .confirm :global(.sugg-chip span) {
    flex: 1;
    min-width: 0;
  }
  .confirm :global(.sugg-chip em) {
    flex: none;
    font-style: normal;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--warn);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .confirm p.when {
    margin-top: calc(var(--sp-2) * -1);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .when {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .when span {
    display: block;
    color: var(--label-3);
  }
  .when b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .sk-group {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
</style>

