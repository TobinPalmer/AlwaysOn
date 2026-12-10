<!--
  Power: lock / display off instantly; sleep, hibernate, restart, shut down and sign out behind a
  hold-to-confirm sheet (with "later" shortcuts); a scheduled-action countdown with +15 min / cancel;
  keep-awake with a duration and "keep display on"; and the performance / Windows power mode.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { duration, timeOfDay } from '$lib/core/format';
  import { MODE_META } from './control/curve';
  import { OPS, DELAYS, type OpMeta } from './control/power';
  import type { PerfState, PowerOp, PowerState } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const power = topic<PowerState>('power');
  const perf = topic<PerfState>('perf');
  const has = (c: string) => !caps.known || caps.has(c);

  let fetched = $state<PowerState | null>(null);
  const st = $derived(power.value ?? fetched);
  const can = (op: PowerOp) => !st || st.actions.includes(op);

  async function load() {
    try {
      fetched = await api.get<PowerState>('/power');
    } catch (e) {
      if (!power.value) toast.error(e);
    }
  }
  $effect(() => {
    if (!power.value && !fetched) load();
  });

  // one clock for both countdowns
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  function adopt(r: unknown) {
    const s = r as Partial<PowerState> | null;
    if (s && 'keep_awake' in s && s.actions) {
      fetched = s as PowerState;
      power.patch(() => s as PowerState);
    }
  }

  // ------------------------------------------------------------------ actions
  let busy = $state<PowerOp | null>(null);
  let confirmOp = $state<OpMeta | null>(null);
  let confirmOpen = $state(false);

  async function run(op: PowerOp, delay_s?: number) {
    busy = op;
    try {
      const r = await api.post('/power/' + op, delay_s ? { delay_s } : {});
      adopt(r);
      const m = OPS[op];
      if (delay_s) {
        haptic('success');
        toast.success(`${m.label} in ${duration(delay_s, 2)}`, { icon: 'clock' });
      } else {
        haptic(m.danger ? 'heavy' : 'medium');
        toast.show(m.done, { icon: m.icon });
      }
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
    confirmOp = m;
    confirmOpen = true;
    haptic('light');
  }

  // ------------------------------------------------------------------ scheduled
  const sched = $derived(st?.scheduled ?? null);
  const remain = $derived(sched ? Math.max(0, Math.round((sched.at_ms - now) / 1000)) : 0);
  // the API doesn't report the original delay — remember it locally per schedule
  let total = $state<{ at: number; s: number } | null>(null);
  $effect(() => {
    if (!sched) return;
    if (total?.at === sched.at_ms) return;
    const saved = Number(localStorage.getItem('ao.power.sched.' + sched.at_ms));
    total = { at: sched.at_ms, s: saved || Math.max(sched.in_s, remain, 1) };
  });
  const frac = $derived(sched && total ? Math.min(1, remain / total.s) : 0);
  const big = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  let cancelling = $state(false);
  async function cancel() {
    cancelling = true;
    const prev = sched;
    try {
      adopt(await api.post('/power/cancel'));
      fetched = fetched ? { ...fetched, scheduled: null } : fetched;
      power.patch((v) => ({ ...v, scheduled: null }));
      haptic('success');
      toast.undo(`${prev ? OPS[prev.action].label : 'Action'} cancelled`, () => prev && schedule(prev.action, Math.max(60, Math.round((prev.at_ms - Date.now()) / 1000))));
    } catch (e) {
      toast.error(e);
    } finally {
      cancelling = false;
    }
  }
  async function extend(by: number) {
    if (!sched) return;
    haptic('light');
    await schedule(sched.action, remain + by, false);
  }
  async function schedule(op: PowerOp, delay_s: number, announce = true) {
    const s = Math.round(delay_s);
    try {
      localStorage.setItem('ao.power.sched.' + (Date.now() + s * 1000), String(s));
    } catch {
      /* private mode */
    }
    if (announce) return run(op, s);
    try {
      adopt(await api.post('/power/' + op, { delay_s: s }));
      toast.show(`${OPS[op].label} at ${timeOfDay(Date.now() + s * 1000)}`, { icon: 'clock' });
    } catch (e) {
      toast.error(e);
    }
  }

  // schedule sheet
  let schedOpen = $state(false);
  let schedOp = $state<PowerOp>('shutdown');
  let schedMin = $state(60);
  function openSchedule(op: PowerOp = 'shutdown') {
    schedOp = op;
    schedOpen = true;
    confirmOpen = false;
    haptic('light');
  }
  const schedOps = $derived((['shutdown', 'restart', 'sleep', 'hibernate'] as PowerOp[]).filter(can));

  // ------------------------------------------------------------------ keep awake
  const ka = $derived(st?.keep_awake ?? null);
  const KA_OPTS = [
    { value: 30, label: '30m' },
    { value: 60, label: '1h' },
    { value: 120, label: '2h' },
    { value: 240, label: '4h' },
    { value: 0, label: '∞' },
  ];
  let kaMin = $state(60);
  let kaDisplay = $state(false);
  let kaBusy = $state(false);
  let kaSeeded = false;
  $effect(() => {
    if (!ka || kaSeeded) return;
    kaSeeded = true;
    kaDisplay = ka.display;
    if (ka.active) kaMin = ka.until_ms && ka.since_ms ? (KA_OPTS.find((o) => o.value && Math.abs(o.value * 60e3 - (ka.until_ms! - ka.since_ms!)) < 90e3)?.value ?? 60) : 0;
  });
  const kaLeft = $derived(ka?.active && ka.until_ms ? Math.max(0, Math.round((ka.until_ms - now) / 1000)) : null);
  const kaFrac = $derived(ka?.active && ka.until_ms && ka.since_ms ? Math.min(1, (ka.until_ms - now) / (ka.until_ms - ka.since_ms)) : ka?.active ? 1 : 0);

  async function setAwake(enabled: boolean, minutes = kaMin, display = kaDisplay) {
    kaBusy = true;
    const before = st;
    const optimistic = { active: enabled, since_ms: enabled ? Date.now() : null, until_ms: enabled && minutes ? Date.now() + minutes * 60e3 : null, display: enabled && display };
    power.patch((v) => ({ ...v, keep_awake: optimistic }));
    if (fetched) fetched = { ...fetched, keep_awake: optimistic };
    try {
      adopt(await api.post('/power/keep-awake', { enabled, minutes: enabled && minutes ? minutes : undefined, display: enabled ? display : undefined }));
      haptic(enabled ? 'success' : 'light');
    } catch (e) {
      if (before) {
        power.patch(() => before);
        fetched = before;
      }
      haptic('error');
      toast.error(e);
    } finally {
      kaBusy = false;
    }
  }
  function pickKa(m: number) {
    kaMin = m;
    if (ka?.active) setAwake(true, m);
  }
  function pickDisplay(on: boolean) {
    kaDisplay = on;
    if (ka?.active) setAwake(true, kaMin, on);
  }

  const p = $derived(perf.value);
  const instant = $derived(Object.values(OPS).filter((m) => m.instant && can(m.op)));
  const tiles = $derived((['sleep', 'hibernate', 'restart', 'shutdown'] as PowerOp[]).filter(can).map((o) => OPS[o]));
</script>

<Page title="Power" onrefresh={load}>
  {#if !has('power') || st?.supported === false}
    <EmptyState icon="power" title="Power controls unavailable" body="The agent on this PC can’t lock, sleep or shut it down." />
  {:else}
    <div class="stack">
      <!-- scheduled countdown -->
      {#if sched}
        <section class="sched surface" aria-live="polite">
          <Ring value={frac} size={100} stroke={8} color={OPS[sched.action].danger ? 'var(--bad)' : 'var(--accent)'} label="Time remaining">
            <span class="r-ic" style="color:{OPS[sched.action].danger ? 'var(--bad)' : 'var(--accent)'}"><Icon name={OPS[sched.action].icon} size={30} stroke={2} /></span>
          </Ring>
          <div class="s-body">
            <span class="s-k">{OPS[sched.action].label} in</span>
            <span class="s-t metric">{big(remain)}</span>
            <span class="s-at">at {timeOfDay(sched.at_ms)}</span>
          </div>
          <div class="s-acts">
            <Button variant="gray" icon="plus" onclick={() => extend(900)}>15 min</Button>
            <Button variant="tinted" icon="close" loading={cancelling} onclick={cancel}>Cancel</Button>
          </div>
        </section>
      {/if}

      <!-- quick actions -->
      {#if !st}
        <div class="quick">{#each Array(2) as _, i (i)}<Skeleton h={64} r="var(--r-card)" />{/each}</div>
        <div class="grid">{#each Array(4) as _, i (i)}<Skeleton h={112} r="var(--r-card)" />{/each}</div>
      {:else}
        {#if instant.length}
          <div class="quick" role="group" aria-label="Quick actions">
            {#each instant as m (m.op)}
              <Pressable class="q surface tone-{m.tone}" label={m.label} haptic={false} disabled={!!busy} onclick={() => tap(m)}>
                <span class="a-ic sm">{#if busy === m.op}<Spinner size={18} />{:else}<Icon name={m.icon} size={20} stroke={2.1} />{/if}</span>
                <span class="a-l">{m.label}</span>
              </Pressable>
            {/each}
          </div>
        {/if}
        <div class="grid" role="group" aria-label="Sleep and shut down">
          {#each tiles as m (m.op)}
            <Pressable class="act surface tone-{m.tone}" label={m.label} haptic={false} disabled={!!busy} onclick={() => tap(m)}>
              <span class="a-ic">{#if busy === m.op}<Spinner size={20} />{:else}<Icon name={m.icon} size={24} stroke={2} />{/if}</span>
              <span class="a-l">{m.label}</span>
              <span class="a-s">{m.blurb}</span>
            </Pressable>
          {/each}
        </div>
      {/if}

      <!-- schedule + sign out -->
      {#if st && (schedOps.length || can('logout'))}
        <ListGroup>
          {#if schedOps.length}
            <ListRow title={sched ? 'Change Schedule…' : 'Schedule…'} subtitle="Shut down, restart or sleep later" icon="clock" iconTint="accent" chevron onclick={() => openSchedule(sched?.action ?? 'shutdown')} />
          {/if}
          {#if can('logout')}
            <ListRow title="Sign Out…" subtitle="End the Windows session" icon="user" iconTint="warn" chevron onclick={() => tap(OPS.logout)} />
          {/if}
        </ListGroup>
      {/if}

      <!-- keep awake -->
      {#if st}
        <Card title="Keep Awake" icon="sun" tint="warn" stale={power.stale}>
          {#snippet accessory()}
            <Switch checked={!!ka?.active} disabled={kaBusy} label="Keep awake" onchange={(on) => setAwake(on)} />
          {/snippet}
          <div class="ka">
            <div class="ka-top">
              <Ring value={kaFrac} size={52} stroke={6} color={ka?.active ? 'var(--warn)' : 'var(--fill)'} label="Keep awake remaining">
                <Icon name={ka?.active ? 'sun' : 'moon'} size={18} stroke={2.1} />
              </Ring>
              <div class="ka-t">
                {#if ka?.active}
                  <b>{kaLeft != null ? `${duration(kaLeft, 2)} left` : 'Until you turn it off'}</b>
                  <span>{kaLeft != null && ka.until_ms ? `The PC can sleep again at ${timeOfDay(ka.until_ms)}` : ka.display ? 'PC and display stay on' : 'The display may still turn off'}</span>
                {:else}
                  <b>Off</b>
                  <span>The PC follows its normal sleep settings</span>
                {/if}
              </div>
            </div>
            <Segmented options={KA_OPTS.map((o) => ({ value: String(o.value), label: o.label }))} value={String(kaMin)} onchange={(v) => pickKa(Number(v))} label="Keep awake for" size="sm" />
            <div class="ka-row">
              <span><Icon name="screen" size={16} stroke={2} />Keep display on</span>
              <Switch checked={kaDisplay} tint="accent" disabled={kaBusy} label="Keep display on" onchange={pickDisplay} />
            </div>
          </div>
        </Card>
      {/if}

      <!-- power mode -->
      {#if p && has('perf')}
        <ListGroup header="Power Mode">
          <ListRow title="Performance Mode" icon="gauge" iconTint="accent" value={p.mode ? MODE_META[p.mode].label : '—'} to="performance" />
          {#if p.os_power_mode}
            <ListRow title="Windows Power Mode" icon="bolt" iconTint="warn" value={MODE_META[p.os_power_mode].label} subtitle={p.sync_windows_power_mode ? 'Follows the performance mode' : undefined} />
          {/if}
          {#if p.charge_limit_supported}
            <ListRow title="Battery Charge Limit" icon="battery-charging" iconTint="good" value={p.charge_limit != null ? `${p.charge_limit}%` : 'Off'} to="battery" />
          {/if}
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<!-- confirm sheet -->
<Sheet bind:open={confirmOpen} title={confirmOp ? `${confirmOp.label}?` : ''}>
  {#if confirmOp}
    {@const m = confirmOp}
    <div class="confirm">
      <span class="c-ic tone-{m.tone}"><Icon name={m.icon} size={34} stroke={1.9} /></span>
      <p>{m.warning}</p>
      <HoldButton label="Hold to {m.label}" holdingLabel="Keep holding…" icon={m.icon} tone={m.tone === 'bad' ? 'bad' : m.tone === 'warn' ? 'warn' : 'accent'} full busy={busy === m.op} onconfirm={() => run(m.op)} />
      {#if m.schedulable}
        <div class="later">
          <span>Or later</span>
          {#each DELAYS.slice(0, 3) as d (d.min)}
            <Pressable class="chip" haptic="select" onclick={() => schedule(m.op, d.min * 60)}>{d.label}</Pressable>
          {/each}
          <Pressable class="chip" haptic="select" onclick={() => openSchedule(m.op)}>More…</Pressable>
        </div>
      {/if}
    </div>
  {/if}
</Sheet>

<!-- schedule sheet -->
<Sheet bind:open={schedOpen} title="Schedule" subtitle={sched ? `Replaces: ${OPS[sched.action].label} at ${timeOfDay(sched.at_ms)}` : undefined}>
  <div class="sch">
    <Segmented options={schedOps.map((o) => ({ value: o, label: OPS[o].short }))} bind:value={schedOp} label="Action" size="sm" />
    <div class="when">
      <span class="w-big metric">{duration(schedMin * 60, 2)}</span>
      <span class="w-at">{OPS[schedOp].label} at {timeOfDay(now + schedMin * 60e3)}</span>
    </div>
    <div class="delays" role="listbox" aria-label="Delay">
      {#each DELAYS as d (d.min)}
        <Pressable class="delay {schedMin === d.min ? 'on' : ''}" haptic="select" selected={schedMin === d.min} role="option" onclick={() => (schedMin = d.min)}>{d.label}</Pressable>
      {/each}
    </div>
    <div class="nudge">
      <Button variant="gray" round icon="minus" label="5 minutes less" disabled={schedMin <= 5} onclick={() => (schedMin = Math.max(5, schedMin - 5))} />
      <span>Adjust by 5 minutes</span>
      <Button variant="gray" round icon="plus" label="5 minutes more" onclick={() => (schedMin = Math.min(7 * 1440, schedMin + 5))} />
    </div>
    <Button variant="filled" size="lg" full icon="clock" loading={busy === schedOp} onclick={async () => { await schedule(schedOp, schedMin * 60); schedOpen = false; }}>
      Schedule {OPS[schedOp].short}
    </Button>
  </div>
</Sheet>

<style>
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

  /* scheduled */
  .sched {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: var(--sp-4) var(--sp-5);
    padding: var(--card-pad);
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    animation: ao-rise-in 420ms var(--ease-out) both;
  }
  .r-ic {
    display: grid;
    place-items: center;
  }
  .s-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .s-k {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .s-t {
    font-size: var(--fs-large);
    line-height: 1.05;
    font-variant-numeric: tabular-nums;
  }
  .s-at {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .s-acts {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
  }

  /* action grid */
  .quick {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  .quick :global(.q) {
    --c: var(--accent);
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 64px;
    padding: 0 14px;
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
  }
  .quick :global(.q.tone-neutral) { --c: var(--label-2); }
  .quick .a-l {
    margin: 0;
  }
  .a-ic.sm {
    width: 36px;
    height: 36px;
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  .grid :global(.act) {
    --c: var(--accent);
    display: flex !important;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    padding: 14px 14px 12px;
    min-height: 112px;
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    text-align: left;
  }
  .grid :global(.act.tone-warn) { --c: var(--warn); }
  .grid :global(.act.tone-bad) { --c: var(--bad); }
  .grid :global(.act.tone-cool) { --c: var(--cool); }
  .grid :global(.act.tone-neutral) { --c: var(--label-2); }
  .a-ic {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--c) 16%, transparent);
    color: var(--c);
    margin-bottom: auto;
  }
  .a-l {
    margin-top: var(--sp-3);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .a-s {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  /* keep awake */
  .ka {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .ka-top {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .ka-top :global(svg) {
    color: var(--label-2);
  }
  .ka-t {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .ka-t b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ka-t span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .ka-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    border-top: 0.5px solid var(--separator);
    padding-top: var(--sp-2);
    font-size: var(--fs-body);
    color: var(--label);
  }
  .ka-row span {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .ka-row span :global(svg) {
    color: var(--label-3);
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
    animation: ao-rise-in 380ms var(--ease-out) both;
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

  /* schedule sheet */
  .sch {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding-bottom: var(--sp-4);
  }
  .when {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }
  .w-big {
    font-size: var(--fs-large);
    line-height: 1.1;
  }
  .w-at {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .delays {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .delays :global(.delay) {
    min-height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .delays :global(.delay.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .nudge {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
