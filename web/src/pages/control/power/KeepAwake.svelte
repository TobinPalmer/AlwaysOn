<!--
  Keep Awake card. The duration chips double as the start button: while it's off none is
  selected and tapping one starts keep-awake for that long; while it's on the chosen one is
  highlighted and tapping another changes it. The switch toggles with the last duration.
  "Until…" keeps it awake until a job finishes or an app quits (gap: `until` on
  POST /power/keep-awake). Starting a timed keep-awake asks once for notification permission so
  the page can say when it ends (AwakePill).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { duration, timeOfDay } from '$lib/core/format';
  import { ticker } from './clock.svelte.js';
  import { jobPhrase, upFor, whenAt, type PowerX, type PowerJob, type KeepUntil } from '../power';

  interface Props {
    st: PowerX;
    stale?: boolean;
    jobs?: PowerJob[] | null;
    onstate: (s: unknown) => void;
  }
  let { st, stale = false, jobs = null, onstate }: Props = $props();

  const power = topic<PowerX>('power');
  const ka = $derived(st.keep_awake);
  const OPTS = [
    { value: 30, label: '30 min' },
    { value: 60, label: '1 hr' },
    { value: 120, label: '2 hr' },
    { value: 240, label: '4 hr' },
    { value: 0, label: 'Until off' },
  ];
  const span = $derived(ka.active && ka.until_ms && ka.since_ms ? ka.until_ms - ka.since_ms : null);
  // which chip is lit: derived from the server state so it's right after a reload too
  const lit = $derived(!ka.active ? null : ka.until ? -2 : span == null ? 0 : (OPTS.find((o) => o.value && Math.abs(o.value * 60e3 - span) < 90e3)?.value ?? -1));
  let lastMin = $state(60);
  let busy = $state(false);
  let untilOpen = $state(false);

  /** "until" targets: each running job finishing, or its app quitting */
  const UNTILS = $derived<KeepUntil[]>(
    (jobs ?? []).flatMap((j) => [
      { kind: 'job', job_id: j.id, app: j.app, title: j.title } as KeepUntil,
      { kind: 'process', app: j.app, title: j.app.replace(/\.exe$/i, '').replace(/^\w/, (c) => c.toUpperCase()) } as KeepUntil,
    ]),
  );
  const untilText = (u: KeepUntil) => (u.kind === 'job' ? `${jobPhrase(u.title)} finishes` : `${u.title} quits`);
  const untilJob = $derived(ka.until?.kind === 'job' ? (jobs?.find((j) => j.id === (ka.until as { job_id: string }).job_id) ?? null) : null);

  const clock = ticker(() => !!(ka.active && ka.until_ms));
  const left = $derived(ka.active && ka.until_ms ? Math.max(0, Math.round((ka.until_ms - clock.now) / 1000)) : null);
  const frac = $derived(ka.active && ka.until_ms && span ? Math.min(1, (ka.until_ms - clock.now) / span) : ka.active ? 1 : 0);

  async function set(enabled: boolean, minutes = lastMin, display = ka.display, until: KeepUntil | null = null) {
    busy = true;
    const before = st;
    const optimistic = { active: enabled, since_ms: enabled ? Date.now() : null, until_ms: enabled && minutes && !until ? Date.now() + minutes * 60e3 : null, display: enabled && display, until: enabled ? until : null };
    power.patch((v) => ({ ...v, keep_awake: optimistic }));
    onstate({ ...st, keep_awake: optimistic });
    // ask once, so the page can notify when a timed keep-awake ends
    if (enabled && (minutes || until) && typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    try {
      onstate(await api.post('/power/keep-awake', { enabled, minutes: enabled && minutes && !until ? minutes : undefined, display: enabled ? display : undefined, until: enabled && until ? until : undefined }));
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
  function pick(min: number) {
    lastMin = min;
    untilOpen = false;
    set(true, min);
  }
  function pickUntil(u: KeepUntil) {
    untilOpen = false;
    set(true, 0, ka.display, u);
  }
</script>

<Card title="Keep Awake" icon="sun" tint="warn" {stale}>
  {#snippet accessory()}
    <Switch checked={ka.active} disabled={busy} label="Keep awake" onchange={(on) => set(on)} />
  {/snippet}
  <div class="ka">
    <div class="top">
      <Ring value={frac} size={46} stroke={5} color={ka.active ? 'var(--warn)' : 'var(--fill)'} label="Keep awake remaining">
        <span class="r-ic" class:on={ka.active}><Icon name={ka.active ? 'sun' : 'moon'} size={17} stroke={2.1} /></span>
      </Ring>
      <div class="t">
        {#if ka.active && ka.until}
          <b>Until {untilText(ka.until)}</b>
          <span>{untilJob?.eta_s != null ? `About ${upFor(untilJob.eta_s)} left · ≈ ${whenAt(Date.now() + untilJob.eta_s * 1000)}` : ka.until.kind === 'process' ? 'Then the PC can sleep again' : 'Then the PC can sleep again'}</span>
        {:else if ka.active}
          <b class="metric">{left != null ? `${duration(left, 2)} left` : 'Until you turn it off'}</b>
          <span>{left != null && ka.until_ms ? `Can sleep again at ${timeOfDay(ka.until_ms)}` : ka.display ? 'PC and display stay on' : 'The display may still turn off'}</span>
        {:else}
          <b>Off</b>
          <span>Tap a duration to keep the PC awake</span>
        {/if}
      </div>
    </div>
    <div class="chips" class:idle={!ka.active} role="group" aria-label="Keep awake for">
      {#each OPTS as o (o.value)}
        <Pressable class="chip {lit === o.value ? 'on' : ''}" pressed={lit === o.value} haptic="select" disabled={busy} label={o.value ? `Keep awake for ${o.label}` : 'Keep awake until turned off'} onclick={() => pick(o.value)}>{o.label}</Pressable>
      {/each}
    </div>
    {#if UNTILS.length}
      <Pressable class="until {lit === -2 ? 'on' : ''}" haptic="select" disabled={busy} pressed={untilOpen} label="Keep awake until a job finishes or an app quits" onclick={() => (untilOpen = !untilOpen)}>
        <Icon name="download" size={15} stroke={2.1} />
        <span>{ka.until ? `Until ${untilText(ka.until)}` : 'Until a download, render or app is done…'}</span>
        <Icon name={untilOpen ? 'chevron-up' : 'chevron-down'} size={14} stroke={2.4} />
      </Pressable>
      {#if untilOpen}
        <div class="ulist" role="listbox" aria-label="Keep awake until">
          {#each UNTILS as u (u.kind + u.app)}
            {@const on = !!ka.until && ka.until.kind === u.kind && ka.until.app === u.app}
            <Pressable class="uopt {on ? 'on' : ''}" role="option" selected={on} haptic="select" feedback="highlight" onclick={() => pickUntil(u)}>
              <span>Until {untilText(u)}</span>
              {#if on}<Icon name="check" size={16} stroke={2.6} />{/if}
            </Pressable>
          {/each}
        </div>
      {/if}
    {/if}
    <div class="disp" class:off={!ka.active}>
      <div class="row">
        <span><Icon name="screen" size={16} stroke={2} />Keep display on</span>
        <Switch checked={ka.active && ka.display} tint="accent" disabled={busy || !ka.active} label="Keep display on" onchange={(on) => set(true, lit && lit > 0 ? lit : lit === 0 ? 0 : lastMin, on, ka.until ?? null)} />
      </div>
      {#if !ka.active}<p class="foot">Turn on Keep Awake first.</p>{/if}
    </div>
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
    grid-template-columns: repeat(4, 1fr) 1.45fr;
    gap: 6px;
  }
  .chips :global(.chip) {
    min-height: 36px;
    display: grid !important;
    place-items: center;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .chips.idle :global(.chip) {
    color: var(--label-2);
  }
  .chips :global(.chip.on) {
    background: var(--warn);
    color: #1a1200;
  }
  .ka :global(.until) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-2);
    min-height: 40px;
    margin-top: calc(var(--sp-2) * -1);
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    text-align: left;
  }
  .ka :global(.until span) {
    flex: 1;
    min-width: 0;
  }
  .ka :global(.until.on) {
    background: var(--warn);
    color: #1a1200;
  }
  .ulist {
    display: flex;
    flex-direction: column;
    margin-top: calc(var(--sp-2) * -1);
    border-radius: var(--r-control);
    background: var(--fill-3);
    overflow: hidden;
  }
  .ulist :global(.uopt) {
    display: flex !important;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    padding: 0 14px;
    font-size: var(--fs-subhead);
    color: var(--label);
    text-align: left;
  }
  .ulist :global(.uopt + .uopt) {
    border-top: 0.5px solid var(--separator);
  }
  .ulist :global(.uopt.on) {
    color: var(--accent);
  }
  .disp {
    border-top: 0.5px solid var(--separator);
    padding-top: var(--sp-2);
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: var(--fs-body);
    color: var(--label);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  /* standard disabled look on the whole row (the switch inside is not dimmed twice) */
  .disp.off .row {
    opacity: 0.4;
  }
  .disp.off .row :global(.switch.disabled) {
    opacity: 1;
  }
  .foot {
    margin: 2px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .row span {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .row span :global(svg) {
    color: var(--label-3);
  }
</style>
