<!--
  Process / app detail sheet (processes?pid=…). Live stats, 60 s CPU + memory sparklines
  (GET /processes/{pid}/history, falling back to samples collected while the sheet is open),
  quick actions (Suspend/Resume, Efficiency mode, Restart, Open file location, Priority),
  "What is this?",
  details from GET /processes/{pid} (command line, parent, start time, I/O, threads), the child
  PIDs of an app group, and a hold-to-end. Fields the agent doesn't send are simply not shown.
  The hero shows the app's real icon and friendly product name, with the exe name underneath.
  An app above its own baseline gets one amber card (no separate pill) that carries the fix right
  next to the AI: Ask why (streams / scrolls to the explanation) and Efficiency mode.
  Store apps Windows parks on its own read "Suspended by Windows" (no Resume).
  The parent owns every mutation (kill / priority / suspend / efficiency / restart) so the list and the sheet
  stay in step; this component only fetches what it displays.
-->
<script lang="ts" module>
  export interface Caps {
    suspend: boolean;
    restart: boolean;
    priority: boolean;
    /** POST /processes/{pid}/efficiency (gap) */
    efficiency: boolean;
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { duration } from '$lib/core/format';
  import type { Proposal } from '$lib/types/ai';
  import { copyText, poll } from '../util';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Insight from './Insight.svelte';
  import AppIcon from './AppIcon.svelte';
  import { signatureFor } from './signatures';
  import { times, memParts, pctShort, PRIORITY_LABEL, PRIORITY_SHORT, rateLong, type Anomaly, type Baseline, type HistPoint, type Priority, type ProcDetails, type ProcHistory, type Row } from './model';

  interface Props {
    open?: boolean;
    row: Row | null;
    anomaly: Anomaly | null;
    baseline: Baseline | undefined;
    /** stream the AI explanation straight away (What is this? / ai=1 / Unusual badge) */
    forceAi: boolean;
    busy: boolean;
    caps: Caps;
    onkill: (row: Row, all: boolean) => unknown;
    onsuspend: (row: Row, on: boolean) => void;
    onrestart: (row: Row) => void;
    onreveal: (row: Row) => void;
    onpriority: (row: Row) => void;
    onefficiency: (row: Row, on: boolean) => unknown;
    /** set a priority directly (the AI answer's "Lower priority" chip) */
    onsetpriority?: (row: Row, p: Priority) => unknown;
    /** open another process (parent / child PID) */
    onopenpid: (pid: number) => void;
    onexecuted: (p: Proposal) => void;
  }
  let { open = $bindable(false), row, anomaly, baseline, forceAi, busy, caps, onkill, onsuspend, onrestart, onreveal, onpriority, onefficiency, onsetpriority, onopenpid, onexecuted }: Props = $props();

  const key = $derived(row?.key ?? null);
  const mainPid = $derived(row?.pids[0] ?? null);

  // ------------------------------------------------------------------ details (GET /processes/{pid})
  let details = $state.raw<ProcDetails | null>(null);
  let detailsReady = $state(false);
  let detailsGone = false;
  $effect(() => {
    const pid = mainPid;
    if (!open || pid == null) return;
    details = null;
    detailsReady = false;
    detailsGone = false;
    let alive = true;
    const load = async () => {
      if (detailsGone) return;
      try {
        const d = await api.get<ProcDetails>(`/processes/${pid}`);
        if (alive) details = d;
      } catch (e) {
        // 404/501: the agent doesn't serve details (or the process just exited) → stop asking
        if (e instanceof ApiError && (e.unsupported || e.status === 404)) detailsGone = true;
      } finally {
        if (alive) detailsReady = true;
      }
    };
    void load();
    const stop = poll(load, 4000);
    return () => {
      alive = false;
      stop();
    };
  });

  // ------------------------------------------------------------------ 60 s history
  const WINDOW = 60_000;
  let hist = $state.raw<HistPoint[]>([]);
  let histKey: string | null = null;
  $effect(() => {
    const k = key;
    const r = row;
    if (!open || !k || !r) return;
    if (k !== histKey) {
      histKey = k;
      hist = [{ ts: Date.now(), cpu: r.cpu, mem: r.mem }];
      void loadHistory(k, r.pids.slice(0, 12));
    }
  });
  // live samples: every list poll hands us a new row object
  $effect(() => {
    const r = row;
    if (!open || !r || r.key !== histKey) return;
    const t = Date.now();
    const h = untrack(() => hist);
    const last = h[h.length - 1];
    const pt = { ts: t, cpu: r.cpu, mem: r.mem };
    // the newest point always mirrors the row, so the chart's end matches the big numbers
    if (last && t - last.ts < 1500) hist = [...h.slice(0, -1), { ...pt, ts: last.ts }];
    else hist = [...h.filter((p) => p.ts > t - WINDOW), pt];
  });
  $effect(() => {
    if (!open) histKey = null;
  });

  async function loadHistory(k: string, pids: number[]) {
    try {
      const all = await Promise.all(pids.map((p) => api.get<ProcHistory>(`/processes/${p}/history`, { query: { window_ms: WINDOW } }).catch(() => null)));
      const ok = all.filter((h): h is ProcHistory => !!h && Array.isArray(h.points) && h.points.length > 1);
      if (!ok.length || histKey !== k) return;
      // sum the group's PIDs, aligned from the newest sample backwards
      const n = Math.max(...ok.map((h) => h.points.length));
      const out: HistPoint[] = [];
      for (let i = 0; i < n; i++) {
        let cpu = 0;
        let mem = 0;
        let ts = 0;
        for (const h of ok) {
          const p = h.points[h.points.length - n + i];
          if (!p) continue;
          cpu += p.cpu;
          mem += p.mem;
          ts = Math.max(ts, p.ts);
        }
        out.push({ ts, cpu: Math.round(cpu * 10) / 10, mem });
      }
      const cur = untrack(() => row);
      const tail = cur ? [{ ts: Date.now(), cpu: cur.cpu, mem: cur.mem }] : [];
      hist = [...out.slice(0, -1), ...tail].filter((p) => p.ts > Date.now() - WINDOW - 2000);
    } catch {
      /* keep the locally collected samples */
    }
  }
  const cpuSeries = $derived(hist.map((p) => p.cpu));
  const memSeries = $derived(hist.map((p) => p.mem));
  const cpuPeak = $derived(cpuSeries.length ? Math.max(...cpuSeries) : 0);
  const memPeak = $derived(memSeries.length ? memParts(Math.max(...memSeries)) : null);

  // ------------------------------------------------------------------ helpers
  let killAll = $state(true);
  let killKey: string | null = null;
  $effect(() => {
    if (key !== killKey) {
      killKey = key;
      killAll = true;
    }
  });

  let now = $state(Date.now());
  $effect(() => {
    if (!open) return;
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });

  async function copy(v: string, what: string) {
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${what} copied`, { icon: 'copy', duration: 1400 });
    }
  }

  function started(ms: number): string {
    const d = new Date(ms);
    const today = new Date().toDateString() === d.toDateString();
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return today ? t : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${t}`;
  }

  const sig = $derived(row ? signatureFor(row.name) : null);
  const start = $derived(details?.start_time_ms ?? row?.start ?? null);
  const priority = $derived(row?.priority ?? details?.priority ?? null);
  const gpu = $derived(row?.gpu ?? details?.gpu ?? null);
  const diskR = $derived(details?.disk_read_bytes_s ?? null);
  const diskW = $derived(details?.disk_write_bytes_s ?? null);
  const netRx = $derived(details?.net_rx_bytes_s ?? null);
  const netTx = $derived(details?.net_tx_bytes_s ?? null);
  const dir = $derived(row?.exe ? row.exe.replace(/[\\/][^\\/]*$/, '') : null);
  const parentPid = $derived(details?.parent ?? row?.parent ?? null);
  const memNow = $derived(row ? memParts(row.mem) : null);
  /** signer / publisher line, skipped when it only repeats the name ("BzMiner / BzMiner") */
  const publisher = $derived.by(() => {
    const p = details?.signer || sig?.publisher || null;
    if (!p || !row) return p;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    return norm(p) === norm(row.title) ? null : p;
  });

  interface QA {
    id: string;
    label: string;
    sub?: string;
    icon: IconName;
    run: () => void;
    disabled?: boolean;
  }
  const quick = $derived.by<QA[]>(() => {
    if (!row) return [];
    const r = row;
    const locked = !!r.prot;
    const out: QA[] = [];
    // Windows suspends Store apps (Start, Search…) by itself: nothing to resume or suspend there
    if (caps.suspend && !r.winSuspended) out.push(r.suspended ? { id: 'resume', label: 'Resume', icon: 'play', run: () => onsuspend(r, false), disabled: locked } : { id: 'suspend', label: 'Suspend', icon: 'pause', run: () => onsuspend(r, true), disabled: locked });
    if (caps.efficiency) out.push({ id: 'eco', label: 'Efficiency', sub: r.eco ? 'On' : 'Off', icon: 'leaf', run: () => onefficiency(r, !r.eco), disabled: locked });
    if (caps.restart) out.push({ id: 'restart', label: 'Restart', icon: 'restart', run: () => onrestart(r), disabled: locked || !r.exe });
    if (r.exe) out.push({ id: 'reveal', label: 'Location', icon: 'folder', run: () => onreveal(r) });
    if (caps.priority) out.push({ id: 'prio', label: 'Priority', sub: priority ? PRIORITY_SHORT[priority] : undefined, icon: 'sliders', run: () => onpriority(r), disabled: locked });
    return out;
  });

  // ------------------------------------------------------------------ anomaly card actions
  let insight = $state<{ why: () => void }>();
  let insightEl = $state<HTMLElement>();
  /** the card offers efficiency mode itself (so the AI section doesn't repeat it as a chip) */
  const cardEco = $derived(!!anomaly && !!row && caps.efficiency && !row.prot && row.eco === false);
  function askWhy() {
    insight?.why();
    insightEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
</script>

<Sheet
  bind:open
  detents={['medium', 'large']}
  closeButton
  title={row ? (row.count > 1 ? 'App details' : 'Process details') : ''}
>
  {#if row}
    <div class="sheet">
      <div class="hero">
        <AppIcon name={row.name} title={row.title} inline={row.icon} size={56} />
        <div class="who">
          <span class="nm">{row.title}</span>
          {#if publisher}
            <span class="pub">{publisher}</span>
          {:else if details && details.signer === null && !sig}
            <span class="pub"><span class="unsigned">Unsigned</span></span>
          {/if}
          <span class="pub">
            {row.name} · {#if row.count > 1}{row.count} processes{:else}PID <span class="mono pidv">{row.pids[0]}</span>{/if}
          </span>
          {#if row.winSuspended}
            <span class="pub winsus">Suspended by Windows</span>
          {/if}
          {#if (row.suspended && !row.winSuspended) || row.prot || row.eco}
            <span class="badges">
              {#if row.eco}<span class="tag eco"><Icon name="leaf" size={10} stroke={2.6} />Efficiency mode</span>{/if}
              {#if row.suspended && !row.winSuspended}<span class="tag paused"><Icon name="pause" size={10} stroke={3} />Suspended</span>{/if}
              {#if row.prot}<span class="tag prot"><Icon name="lock" size={10} stroke={2.6} />Protected</span>{/if}
            </span>
          {/if}
        </div>
      </div>

      {#if anomaly}
        <div class="callout" role="note" aria-label="Unusual activity">
          <p class="cl-say">
            <span class="adot" aria-hidden="true"></span>
            <span>
              {row.title} is using <strong class="num">{times(anomaly.ratio)}</strong> its usual {anomaly.kind === 'cpu' ? 'CPU' : 'memory'}: now
              <strong class="num">{anomaly.kind === 'cpu' ? pctShort(row.cpu) : memNow?.f(memNow.n)}</strong>, {anomaly.usual}.
            </span>
          </p>
          <div class="cl-acts">
            <Button variant="filled" size="md" icon="sparkle" onclick={askWhy}>Ask why</Button>
            {#if cardEco}
              <Button variant="gray" size="md" icon="leaf" class="ecobtn" onclick={() => onefficiency(row, true)}>Efficiency mode</Button>
            {/if}
          </div>
        </div>
      {/if}

      <div class="stats">
        <div><span class="metric sv"><NumberRoll value={row.cpu} format={pctShort} /></span><span class="sl">CPU</span></div>
        <div><span class="metric sv">{#if memNow}<NumberRoll value={memNow.n} format={memNow.f} />{/if}</span><span class="sl">Memory</span></div>
        {#if gpu != null}
          <div><span class="metric sv"><NumberRoll value={gpu} format={pctShort} /></span><span class="sl">GPU</span></div>
        {:else if row.count > 1}
          <div><span class="metric sv">{row.count}</span><span class="sl">Processes</span></div>
        {/if}
      </div>

      <div class="charts" role="group" aria-label="Last 60 seconds">
        <div class="chart">
          <div class="ch"><span>CPU</span><span class="num">peak {pctShort(cpuPeak)}</span></div>
          <Sparkline data={cpuSeries} min={0} max={Math.max(5, cpuPeak * 1.15)} height={44} label="CPU over the last minute" />
        </div>
        <div class="chart">
          <div class="ch"><span>Memory</span>{#if memPeak}<span class="num">peak {memPeak.f(memPeak.n)}</span>{/if}</div>
          <Sparkline data={memSeries} color="var(--cool)" height={44} label="Memory over the last minute" />
        </div>
        <p class="window">Last 60 seconds</p>
      </div>

      {#if quick.length}
        <div class="quick" style="--n:{quick.length}">
          {#each quick as q (q.id)}
            <button
              class="qa"
              disabled={q.disabled}
              onclick={() => {
                haptic('tick');
                q.run();
              }}
            >
              <span class="qi"><Icon name={q.icon} size={20} stroke={2} /></span>
              <span class="ql">{q.label}</span>
              {#if q.sub}<span class="qs">{q.sub}</span>{/if}
            </button>
          {/each}
        </div>
      {/if}

      {#key row.key}
        <div class="insw" bind:this={insightEl}>
        <Insight
          bind:this={insight}
          {row}
          {details}
          ready={detailsReady}
          {anomaly}
          {baseline}
          force={forceAi}
          {caps}
          {priority}
          {onexecuted}
          {onefficiency}
          {onsetpriority}
          {onkill}
          skipEco={cardEco}
        />
        </div>
      {/key}

      <ListGroup header="Details">
        {#if start}
          <ListRow title="Started" value="{started(start)} · up {duration(Math.max(0, (now - start) / 1000), 1)}" chevron={false} />
        {/if}
        {#if parentPid != null && parentPid > 0}
          <ListRow
            title="Parent"
            subtitle={details?.parent_name ? `PID ${parentPid}` : undefined}
            value={details?.parent_name ? details.parent_name.replace(/\.exe$/i, '') : `PID ${parentPid}`}
            chevron
            onclick={() => onopenpid(parentPid)}
          />
        {/if}
        {#if priority}<ListRow title="Priority" value={PRIORITY_LABEL[priority]} onclick={row.prot || !caps.priority ? undefined : () => onpriority(row)} chevron={!row.prot && caps.priority} />{/if}
        {#if caps.efficiency && row.eco !== null}
          <ListRow title="Efficiency mode" subtitle={row.eco ? 'Low power, runs last when busy' : 'Windows runs it at low power, last in line'}>
            {#snippet accessory()}
              <Switch checked={!!row.eco} disabled={!!row.prot} label="Efficiency mode for {row.title}" tint="good" onchange={(on) => onefficiency(row, on)} />
            {/snippet}
          </ListRow>
        {/if}
        {#if row.user}<ListRow title="User" value={row.user} chevron={false} />{/if}
        {#if gpu != null}<ListRow title="GPU" value={pctShort(gpu)} chevron={false} />{/if}
        {#if diskR != null || diskW != null}
          <ListRow title="Disk" value="↓ {rateLong(diskR ?? 0)}  ↑ {rateLong(diskW ?? 0)}" chevron={false} />
        {:else if row.disk != null}
          <ListRow title="Disk" value={rateLong(row.disk)} chevron={false} />
        {/if}
        {#if netRx != null || netTx != null}<ListRow title="Network" value="↓ {rateLong(netRx ?? 0)}  ↑ {rateLong(netTx ?? 0)}" chevron={false} />{/if}
        {#if details?.threads != null}<ListRow title="Threads" value={details.threads + (details.handles ? ` · ${details.handles.toLocaleString()} handles` : '')} chevron={false} />{/if}
        <ListRow
          title={row.count > 1 ? 'PIDs' : 'PID'}
          value={row.pids.slice(0, 5).join(', ') + (row.pids.length > 5 ? ` +${row.pids.length - 5}` : '')}
          mono
          onclick={() => copy(row.pids.join(' '), row.count > 1 ? 'PIDs' : 'PID')}
          chevron={false}
        />
      </ListGroup>

      {#if row.exe || details?.cmdline}
        <ListGroup header="Location">
          {#if row.exe}
            <button class="path" onclick={() => onreveal(row)} aria-label="Open file location: {row.exe}">
              <span class="mono">{row.exe}</span>
              <Icon name="folder" size={17} stroke={2} />
            </button>
          {/if}
          {#if details?.cmdline}
            <button class="path" onclick={() => copy(details!.cmdline!, 'Command line')} aria-label="Copy command line">
              <span class="cmdk">Command line</span>
              <span class="mono cmd">{details.cmdline}</span>
              <Icon name="copy" size={16} stroke={2} />
            </button>
          {/if}
        </ListGroup>
      {/if}

      {#if row.children}
        <ListGroup header="{row.count} processes">
          {#each row.children.slice(0, 24) as c (c.key)}
            <ListRow title={c.main ? `${c.title} (main)` : c.title} subtitle="PID {c.pids[0]}" value={pctShort(c.cpu) + ' · ' + memParts(c.mem).f(memParts(c.mem).n)} onclick={() => onopenpid(c.pids[0])} />
          {/each}
        </ListGroup>
      {/if}

      {#if row.prot}
        <p class="protnote"><Icon name="lock" size={14} stroke={2.2} /> {row.prot}. Windows needs it to keep running, so it can't be ended or changed from here.</p>
      {:else}
        <div class="killzone">
          {#if row.count > 1}
            <Segmented
              options={[
                { value: 'all', label: `All ${row.count}` },
                { value: 'one', label: 'Main process only' },
              ]}
              value={killAll ? 'all' : 'one'}
              onchange={(v) => (killAll = v === 'all')}
              size="sm"
              label="What to end"
            />
          {/if}
          <HoldButton
            full
            tone="bad"
            icon="trash"
            label={row.count > 1 && killAll ? `Hold to end all ${row.count}` : `Hold to end ${row.title}`}
            holdingLabel="Keep holding…"
            {busy}
            onconfirm={async () => {
              await onkill(row, killAll && row.count > 1);
            }}
          />
          <p class="killnote">Unsaved work in {row.title} will be lost.</p>
        </div>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .hero {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .who {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .nm {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .pub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .unsigned {
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .badges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    line-height: 1.4;
  }
  .paused {
    background: var(--fill);
    color: var(--label-2);
  }
  .eco {
    background: var(--good-bg);
    color: var(--good);
  }
  .prot {
    background: var(--fill);
    color: var(--label-3);
  }
  .adot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--warn);
    flex-shrink: 0;
  }
  .winsus {
    color: var(--label-3);
  }
  /* the anomaly, and right under it the two things to do about it */
  .callout {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    border-radius: var(--r-card);
    background: var(--warn-bg);
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.4;
  }
  .cl-say {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 0;
  }
  .callout .adot {
    transform: translateY(-1px);
  }
  .cl-acts {
    display: flex;
    gap: var(--sp-2);
  }
  .cl-acts > :global(.btn) {
    flex: 1;
  }
  .cl-acts > :global(.btn.ecobtn) {
    color: var(--good);
  }
  .insw {
    scroll-margin-top: var(--sp-4);
  }
  .callout strong {
    font-weight: var(--w-semibold);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .stats > div {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .sv {
    font-size: var(--fs-title2);
    white-space: nowrap;
  }
  .sl {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .charts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
  }
  .window {
    grid-column: 1 / -1;
    margin: calc(var(--sp-1) * -1) 0 0 var(--sp-1);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .chart {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: var(--sp-3);
    border-radius: var(--r-card);
    background: var(--surface);
    min-width: 0;
  }
  .ch {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .ch .num {
    font-weight: var(--w-regular);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .quick {
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .qa {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 64px;
    padding: var(--sp-2) 4px;
    border-radius: var(--r-card);
    background: var(--surface);
    color: var(--accent);
    -webkit-tap-highlight-color: transparent;
    transition: transform 160ms var(--ease-out), opacity 160ms;
  }
  .qa:active:not(:disabled) {
    transform: scale(0.96);
    opacity: 0.75;
  }
  .qa:disabled {
    color: var(--label-4);
  }
  .ql {
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .qa:disabled .ql {
    color: var(--label-3);
  }
  .qs {
    margin-top: -4px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .pidv {
    font-size: 0.94em;
    color: inherit;
  }
  .path {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    position: relative;
    width: 100%;
    min-height: 44px;
    padding: 11px 44px 11px var(--sp-4);
    text-align: left;
    -webkit-tap-highlight-color: transparent;
  }
  .path + .path {
    border-top: 0.5px solid var(--separator);
  }
  .path:active {
    background: var(--fill-3);
  }
  .path :global(svg) {
    position: absolute;
    right: var(--sp-4);
    top: 50%;
    transform: translateY(-50%);
    color: var(--accent);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    color: var(--label);
    overflow-wrap: anywhere;
    user-select: text;
  }
  .cmd {
    color: var(--label-2);
    display: -webkit-box;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .cmdk {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .protnote {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 0 var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .protnote :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }
  .killzone {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .killnote {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
