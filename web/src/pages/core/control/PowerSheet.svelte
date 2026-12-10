<!--
  Hold-to-confirm sheet for power actions that cut off remote access (Sleep, Display Off, Restart,
  Shut Down). Explains the consequence in plain words, offers "Now / Later" (in 15 min, 1 h, 3 h,
  tonight at 3 AM, or a custom time → POST /power/{op} {delay_s}) and fires only after a hold.
    <PowerSheet bind:open op="sleep" awake={awake} wol={caps.has('wol')} onrun={(op, delay) => …} />
-->
<script lang="ts" module>
  export type SheetOp = 'sleep' | 'display_off' | 'restart' | 'shutdown';
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { duration, timeOfDay } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import type { IconName } from '$lib/ui/icons';
  import type { PowerScheduled } from '$lib/types/system';
  import type { PackagesTopic } from '$lib/types/packages';

  interface Props {
    open?: boolean;
    op: SheetOp;
    /** keep-awake currently on */
    awake?: boolean;
    /** agent reports Wake-on-LAN (cap `wol`) */
    wol?: boolean;
    /** miner is running (sleep pauses it) */
    mining?: boolean;
    /** existing schedule (a new one replaces it) */
    scheduled?: PowerScheduled | null;
    /** start in "Later" mode */
    later?: boolean;
    onrun: (op: SheetOp, delay_s: number) => Promise<unknown> | void;
    onkeepawake?: () => void;
  }
  let { open = $bindable(false), op, awake = false, wol = false, mining = false, scheduled = null, later: startLater = false, onrun, onkeepawake }: Props = $props();

  interface Meta {
    title: string;
    verb: string;
    icon: IconName;
    tone: 'accent' | 'warn' | 'bad';
    schedulable: boolean;
    lead: string;
  }
  const META: Record<SheetOp, Meta> = {
    sleep: { title: 'Sleep', verb: 'Sleep', icon: 'sleep', tone: 'accent', schedulable: true, lead: 'Low power. Your apps stay open and resume when it wakes.' },
    display_off: { title: 'Turn Display Off', verb: 'Turn Off Display', icon: 'display-off', tone: 'accent', schedulable: false, lead: 'The screen goes dark. Your PC keeps running.' },
    restart: { title: 'Restart', verb: 'Restart', icon: 'restart', tone: 'warn', schedulable: true, lead: 'Windows closes everything and starts again.' },
    shutdown: { title: 'Shut Down', verb: 'Shut Down', icon: 'power', tone: 'bad', schedulable: true, lead: 'Every app closes and the PC turns off.' },
  };
  const meta = $derived(META[op]);

  interface Point {
    icon: IconName;
    text: string;
    tone?: 'bad' | 'warn' | 'good';
  }
  const points = $derived.by((): Point[] => {
    switch (op) {
      case 'sleep':
        return [
          { icon: 'wifi-off', text: 'You’ll lose remote access until the PC wakes.', tone: 'warn' },
          wol
            ? { icon: 'bolt', text: 'Wake-on-LAN is set up — tap Wake PC in AlwaysOn to bring it back.', tone: 'good' as const }
            : { icon: 'hand', text: 'No Wake-on-LAN: someone will need to press a key on the PC to wake it.' },
        ];
      case 'display_off':
        return [
          { icon: 'screen', text: 'Screen viewing keeps working — the monitor just stops lighting up.' },
          awake
            ? { icon: 'coffee', text: 'Keep Awake is on, so the PC stays reachable.', tone: 'good' }
            : { icon: 'wifi-off', text: 'Some PCs slip into Modern Standby a few minutes later, which cuts remote access.', tone: 'warn' },
        ];
      case 'restart':
        return [
          { icon: 'warning', text: 'Every app closes. Unsaved work may be lost.', tone: 'warn' },
          { icon: 'clock', text: 'AlwaysOn reconnects about a minute after Windows is back.' },
        ];
      case 'shutdown':
        return [
          { icon: 'warning', text: 'Every app closes. Unsaved work may be lost.', tone: 'warn' },
          wol
            ? { icon: 'bolt', text: 'Wake-on-LAN may start it again if your PC supports waking from shutdown.' }
            : { icon: 'wifi-off', text: 'You won’t be able to turn it back on from your phone.', tone: 'bad' },
        ];
    }
  });

  // ------------------------------------------------------------------ when
  type When = 'now' | 'later';
  let when = $state<When>('now');
  type Preset = 'm15' | 'h1' | 'h3' | 'night' | 'custom';
  let preset = $state<Preset>('night');
  let custom = $state('23:30');
  let now = $state(Date.now());

  $effect(() => {
    if (!open) return;
    when = startLater && meta.schedulable ? 'later' : 'now';
    now = Date.now();
    const id = setInterval(() => (now = Date.now()), 15000);
    return () => clearInterval(id);
  });

  /** seconds until the next HH:MM (today or tomorrow) */
  function untilClock(hhmm: string, from: number): number {
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(from);
    d.setHours(h || 0, m || 0, 0, 0);
    if (d.getTime() <= from + 30_000) d.setDate(d.getDate() + 1);
    return Math.round((d.getTime() - from) / 1000);
  }
  const PRESETS = $derived<{ id: Preset; label: string; sub: string; delay: number }[]>([
    { id: 'm15', label: '15 min', sub: 'from now', delay: 900 },
    { id: 'h1', label: '1 hour', sub: 'from now', delay: 3600 },
    { id: 'h3', label: '3 hours', sub: 'from now', delay: 10800 },
    { id: 'night', label: '3:00 AM', sub: 'tonight', delay: untilClock('03:00', now) },
  ]);
  const delay = $derived(when === 'now' || !meta.schedulable ? 0 : preset === 'custom' ? untilClock(custom, now) : (PRESETS.find((p) => p.id === preset)?.delay ?? 0));
  const atLabel = $derived(delay ? timeOfDay(now + delay * 1000) : '');
  const verbPast: Record<SheetOp, string> = { sleep: 'Sleeps', display_off: 'Display turns off', restart: 'Restarts', shutdown: 'Shuts down' };

  const holdLabel = $derived(delay ? `Hold to Schedule ${meta.title === 'Turn Display Off' ? 'Display Off' : meta.title}` : `Hold to ${meta.verb}`);
  const opNames: Record<string, string> = { sleep: 'sleep', restart: 'restart', shutdown: 'shut down', hibernate: 'hibernate', display_off: 'display off', lock: 'lock', logout: 'sign out' };

  // ------------------------------------------------------------------ what's still running (inline warning)
  // Real: miner state (prop) + the packages topic's running jobs. Gap: GET /power/jobs (long-running
  // apps such as renders/downloads) — fetched when the sheet opens, silently ignored if unsupported.
  const pkgs = topic<PackagesTopic>('packages');
  interface PcJob {
    id: string;
    title: string;
    detail?: string;
    eta_s?: number | null;
  }
  let pcJobs = $state<PcJob[]>([]);
  $effect(() => {
    if (!open || op === 'display_off') return;
    let live = true;
    api
      .get<{ jobs: PcJob[] }>('/power/jobs', { retries: 0 })
      .then((r) => live && (pcJobs = r?.jobs ?? []))
      .catch(() => live && (pcJobs = []));
    return () => {
      live = false;
    };
  });
  const updating = $derived.by(() => {
    const p = pkgs.value;
    if (!p) return 0;
    const run = p.jobs.filter((j) => j.status === 'running');
    const n = run.reduce((a, j) => a + Math.max(1, j.steps_total - j.steps_done), 0);
    return n || (p.upgrade_all_running || p.job?.status === 'running' ? Math.max(1, (p.job?.steps_total ?? 1) - (p.job?.steps_done ?? 0)) : 0);
  });
  const cuts = $derived(op === 'restart' || op === 'shutdown');
  const running = $derived.by(() => {
    if (op === 'display_off') return { head: '', rows: [] as { icon: IconName; text: string }[] };
    const parts: string[] = [];
    const rows: { icon: IconName; text: string }[] = [];
    if (mining) {
      parts.push(cuts ? 'Miner will stop' : 'Miner will pause');
      rows.push({ icon: 'pickaxe', text: op === 'restart' ? 'Mining stops for the restart. Unpaid earnings are safe on the pool.' : op === 'shutdown' ? 'Mining stops until the PC is turned back on.' : 'Mining pauses until the PC wakes.' });
    }
    if (updating) {
      parts.push(`${updating} ${updating === 1 ? 'update' : 'updates'} in progress`);
      rows.push({ icon: 'download', text: cuts ? 'Installing updates will be interrupted and may need to start over.' : 'Updates pause while it sleeps.' });
    }
    for (const j of pcJobs.slice(0, 2)) rows.push({ icon: 'activity', text: `${j.title}${j.eta_s ? ` · about ${duration(j.eta_s)} left` : j.detail ? ` · ${j.detail}` : ''}` });
    if (pcJobs.length) parts.push(`${pcJobs.length} ${pcJobs.length === 1 ? 'task' : 'tasks'} running`);
    return { head: parts.join(' · '), rows };
  });
  function laterInstead() {
    haptic('select');
    when = 'later';
    preset = 'night';
  }

  async function confirm() {
    await onrun(op, delay);
    open = false;
  }
  function pick(p: Preset) {
    preset = p;
    haptic('select');
  }
</script>

<Sheet bind:open title={meta.title} detents={['auto']}>
  <div class="ps tone-{meta.tone}">
    <div class="hero">
      <span class="badge"><Icon name={meta.icon} size={30} stroke={2} /></span>
      <p class="lead">{meta.lead}</p>
    </div>

    {#if running.head}
      <div class="busy" role="alert">
        <div class="bh">
          <span class="bi"><Icon name="warning" size={16} stroke={2.3} /></span>
          <b>{running.head}</b>
        </div>
        <ul class="brows">
          {#each running.rows as r (r.text)}
            <li><Icon name={r.icon} size={14} stroke={2.1} /><span>{r.text}</span></li>
          {/each}
        </ul>
        {#if meta.schedulable && when === 'now'}
          <Pressable class="instead" haptic={false} onclick={laterInstead}>
            <Icon name="clock" size={14} stroke={2.3} />Do it at 3:00 AM instead
          </Pressable>
        {/if}
      </div>
    {/if}

    <ul class="points surface" aria-label="What happens">
      {#each points as p (p.text)}
        <li class="pt {p.tone ?? ''}">
          <span class="pi"><Icon name={p.icon} size={18} stroke={2} /></span>
          <span class="ptx">{p.text}</span>
        </li>
      {/each}
      {#if op === 'display_off' && !awake && onkeepawake}
        <li class="pt fix">
          <Pressable class="keep" haptic="select" onclick={onkeepawake}>
            <Icon name="coffee" size={17} stroke={2} />Turn on Keep Awake first
          </Pressable>
        </li>
      {/if}
    </ul>

    {#if meta.schedulable}
      <div class="when">
        <Segmented
          bind:value={when}
          label="When"
          options={[
            { value: 'now', label: 'Now' },
            { value: 'later', label: 'Later' },
          ]}
        />
        {#if when === 'later'}
          <div class="presets" role="radiogroup" aria-label="Schedule">
            {#each PRESETS as p (p.id)}
              <Pressable class="pre {preset === p.id ? 'sel' : ''}" role="option" selected={preset === p.id} haptic={false} onclick={() => pick(p.id)}>
                <span class="pl num">{p.label}</span>
                <span class="psub">{p.sub}</span>
              </Pressable>
            {/each}
            <label class="pre custom {preset === 'custom' ? 'sel' : ''}">
              <span class="psub">At</span>
              <input type="time" bind:value={custom} onfocus={() => pick('custom')} oninput={() => (preset = 'custom')} aria-label="Custom time" />
            </label>
          </div>
          <p class="sum" aria-live="polite">
            <Icon name="clock" size={15} stroke={2} />
            <span><b>{verbPast[op]} at {atLabel}</b> · in {duration(delay)}</span>
          </p>
        {/if}
      </div>
    {/if}

    {#if scheduled && delay}
      <p class="replace">Replaces the scheduled {opNames[scheduled.action] ?? scheduled.action} at {timeOfDay(scheduled.at_ms)}.</p>
    {/if}

    <HoldButton label={holdLabel} holdingLabel="Keep holding…" icon={meta.icon} tone={meta.tone} full onconfirm={confirm} />
    <p class="foot">{delay ? 'You can cancel it any time before then.' : 'Press and hold to confirm.'}</p>
  </div>
</Sheet>

<style>
  .ps {
    --tone: var(--accent);
    --tone-bg: var(--accent-soft);
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-2);
  }
  .tone-warn {
    --tone: var(--warn);
    --tone-bg: var(--warn-bg);
  }
  .tone-bad {
    --tone: var(--bad);
    --tone-bg: var(--bad-bg);
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-3);
    text-align: center;
    padding-top: var(--sp-1);
  }
  .badge {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--tone-bg);
    color: var(--tone);
  }
  .lead {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    max-width: 30ch;
    text-wrap: balance;
  }
  .points {
    list-style: none;
    margin: 0;
    padding: 4px 0;
    border-radius: var(--r-card);
  }
  .busy {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px;
    border-radius: var(--r-card);
    background: var(--warn-bg);
    box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--warn) 28%, transparent);
  }
  .bh {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .bh b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .bi {
    display: grid;
    place-items: center;
    color: var(--warn);
    flex: none;
  }
  .brows {
    list-style: none;
    margin: 0;
    padding: 0 0 0 24px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .brows li {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .brows li :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .busy :global(.instead) {
    align-self: flex-start;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    margin: 2px 0 -2px 18px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    color: var(--label);
    background: color-mix(in oklch, var(--warn) 22%, transparent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .pt {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 10px 16px;
    font-size: var(--fs-subhead);
    line-height: 1.35;
  }
  .pt + .pt {
    border-top: 0.5px solid var(--separator);
  }
  .pi {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 22px;
    height: 20px;
    color: var(--label-2);
  }
  .pt.warn .pi {
    color: var(--warn);
  }
  .pt.bad .pi {
    color: var(--bad);
  }
  .pt.good .pi {
    color: var(--good);
  }
  .pt.fix {
    padding-top: 6px;
    padding-bottom: 10px;
    border-top: none;
    padding-left: 50px;
  }
  .pt.fix :global(.keep) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .when {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .presets {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 6px;
  }
  .presets :global(.pre),
  .pre {
    min-height: 56px;
    border-radius: var(--r-control);
    background: var(--surface);
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    box-shadow: inset 0 0 0 1.5px transparent;
    transition: box-shadow var(--dur-ui) var(--ease-out), background-color var(--dur-ui) var(--ease-out);
  }
  .presets :global(.pre.sel),
  .pre.sel {
    background: var(--tone-bg);
    box-shadow: inset 0 0 0 1.5px var(--tone);
  }
  .pl {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .psub {
    font-size: var(--fs-caption2);
    color: var(--label-2);
  }
  .custom {
    cursor: pointer;
    padding: 0 2px;
  }
  .custom input {
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    text-align: center;
    padding: 0;
    min-height: 22px;
  }
  .custom input::-webkit-calendar-picker-indicator {
    display: none;
  }
  .sum {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .sum b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .replace {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--warn);
    margin-top: calc(-1 * var(--sp-2));
  }
  .foot {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    margin-top: calc(-1 * var(--sp-2));
  }
</style>
