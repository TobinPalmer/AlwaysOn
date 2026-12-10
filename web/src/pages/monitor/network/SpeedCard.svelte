<!--
  Speed test card. Idle: one compact row with the last result (912 ↓ · 41 ↑ · 12 ms; "Mb/s · Cloudflare"; the
  time sits once, in the header meta),
  a 20-result trend and a "vs usual" verdict, plus Run test. Running (and for a while after): the
  gauge springs in with live ping/down/up and a Cancel button. History sheet lists every result
  and holds the nightly-test switch. Nightly (scheduled) runs are drawn as dimmer bars with a moon
  under them in the sheet, manual runs solid, so a dip at 3 AM reads differently from one you saw.
  Past times are clamped to now, so a clock skew never reads "in 3 hr.".
  Data: `speed` (topic network.speedtest), GET /network/speedtest/history, POST /network/speedtest,
  POST /network/speedtest/cancel.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import SpeedGauge from '../SpeedGauge.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago, dayDate, timeOfDay } from '$lib/core/format';
  import type { SpeedState } from '$lib/types/system';
  import { isUnsupported, mb, median, unsupported, type SpeedResult } from './net';

  interface Props {
    speed: SpeedState | null;
    online: boolean;
    /** start a test as soon as the card mounts (?speedtest=run) */
    autostart?: boolean;
    /** nightly test automation state (null = automations unavailable) */
    scheduled?: boolean | null;
    onschedule?: (on: boolean) => void;
    ondiagnose?: () => void;
  }
  let { speed, online, autostart = false, scheduled = null, onschedule, ondiagnose }: Props = $props();

  /** "Cloudflare SJC (San Jose)" → "Cloudflare": the provider is enough on the idle row */
  const shortServer = (s: string) => s.split(/\s+[(·–-]|\s+[A-Z]{3}\b/)[0].trim() || s;

  // ------------------------------------------------------------------ history
  let hist = $state<SpeedResult[]>([]);
  let histLoaded = $state(false);
  async function loadHistory() {
    if (unsupported.has('speedtest.history')) return;
    try {
      const r = await api.get<{ results: SpeedResult[] } | SpeedResult[]>('/network/speedtest/history');
      hist = (Array.isArray(r) ? r : (r?.results ?? [])).slice(-20).sort((a, b) => a.ts - b.ts);
    } catch (e) {
      if (isUnsupported(e)) unsupported.add('speedtest.history');
    } finally {
      histLoaded = true;
    }
  }
  $effect(() => {
    loadHistory();
  });

  /** history with the live result appended if the server's list doesn't have it yet */
  const results = $derived.by(() => {
    const s = speed;
    const list = hist.slice();
    if (s?.phase === 'done' && s.finished_ms && s.down_mbps != null && !list.some((r) => Math.abs(r.ts - s.finished_ms!) < 5000)) {
      list.push({ ts: s.finished_ms, down_mbps: s.down_mbps, up_mbps: s.up_mbps ?? 0, ping_ms: s.ping_ms ?? 0, jitter_ms: s.jitter_ms ?? 0, server: s.server });
    }
    return list.slice(-20);
  });
  const last = $derived(results.at(-1) ?? null);
  /** median download of everything before the latest result, rounded to a friendly 10 */
  const usual = $derived.by(() => {
    const m = median(results.slice(0, -1).map((r) => r.down_mbps));
    return m == null || results.length < 4 ? null : m >= 100 ? Math.round(m / 10) * 10 : Math.round(m);
  });
  const vs = $derived.by(() => {
    if (!last || usual == null) return null;
    const pct = Math.round(((last.down_mbps - usual) / usual) * 100);
    if (pct <= -20) return { tone: 'warn' as const, text: `Download is ${-pct}% below your usual ${usual} Mb/s`, icon: 'trending-down' as const };
    if (pct >= 10) return { tone: 'good' as const, text: `Download is ${pct}% above your usual ${usual} Mb/s`, icon: 'trending-up' as const };
    return { tone: 'good' as const, text: `In line with your usual ${usual} Mb/s`, icon: 'check-circle' as const };
  });
  const barMax = $derived(Math.max(1, ...results.map((r) => r.down_mbps)));
  const dip = (r: SpeedResult) => usual != null && r.down_mbps < usual * 0.8;
  const nightly = (r: SpeedResult) => r.trigger === 'scheduled';
  const anyNightly = $derived(results.some(nightly));
  /** relative time for a past result, never "in 3 hr." */
  const past = (ts: number) => ago(Math.min(ts, Date.now()));
  let sel = $state<number | null>(null);
  const selR = $derived(sel != null ? (results[sel] ?? null) : null);

  // ------------------------------------------------------------------ run / cancel
  let starting = $state(false);
  let cancelling = $state(false);
  /** keep the gauge open after a run until this time (ms) */
  let holdOpen = $state(0);
  let tick = $state(Date.now());
  const running = $derived(!!speed?.running);
  const expanded = $derived(running || starting || holdOpen > tick);

  async function run() {
    if (running || starting) return;
    starting = true;
    holdOpen = Date.now() + 60e3;
    sel = null;
    haptic('medium');
    try {
      await api.post('/network/speedtest', {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) toast.show('A speed test is already running', { icon: 'speedtest' });
      else {
        holdOpen = 0;
        haptic('error');
        toast.error(e);
      }
    } finally {
      starting = false;
    }
  }
  async function cancel() {
    if (cancelling) return;
    cancelling = true;
    haptic('light');
    try {
      await api.post('/network/speedtest/cancel', {});
      holdOpen = 0;
      toast.show('Speed test cancelled', { icon: 'stop', duration: 1600 });
    } catch (e) {
      if (isUnsupported(e)) unsupported.add('speedtest.cancel');
      toast.error(e);
    } finally {
      cancelling = false;
    }
  }
  function collapse() {
    haptic('light');
    holdOpen = 0;
  }

  // phase haptics + keep open for 15 s after finishing, then fold back to the compact row
  let lastPhase = '';
  $effect(() => {
    const p = speed?.phase ?? '';
    if (p === lastPhase) return;
    const prev = lastPhase;
    lastPhase = p;
    if (!prev) return;
    if (p === 'done') {
      haptic('success');
      holdOpen = Date.now() + 15e3;
      loadHistory();
    } else if (p === 'error') {
      haptic('error');
      holdOpen = Date.now() + 15e3;
    } else if (p === 'down' || p === 'up') haptic('tick');
    else if (p === 'idle') holdOpen = 0;
    else if (p === 'ping') holdOpen = Math.max(holdOpen, Date.now() + 60e3);
  });
  $effect(() => {
    if (!expanded || running) return;
    const t = setInterval(() => (tick = Date.now()), 1000);
    return () => clearInterval(t);
  });
  $effect(() => {
    tick = Date.now();
    void holdOpen;
  });

  let auto = false;
  $effect(() => {
    if (autostart && !auto && online && speed) {
      auto = true;
      if (!speed.running) run();
      // deep link (?speedtest=run): bring the gauge on screen once it has expanded
      setTimeout(() => expEl?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }), 450);
    }
  });
  let expEl = $state<HTMLElement | null>(null);

  const gauge = $derived.by(() => {
    const s = speed;
    if (starting || !s || s.phase === 'idle' || s.phase === 'ping') return { value: null, color: 'var(--accent)', caption: s?.phase === 'ping' ? 'Measuring latency' : 'Connecting' };
    if (s.phase === 'up') return { value: s.up_mbps, color: 'var(--good)', caption: 'Upload' };
    if (s.phase === 'error') return { value: null, color: 'var(--bad)', caption: 'Test failed' };
    if (s.phase === 'done') return { value: s.down_mbps, color: 'var(--accent)', caption: 'Download' };
    return { value: s.down_mbps, color: 'var(--accent)', caption: 'Download' };
  });
  const phaseText = $derived(
    starting ? 'Starting…' : speed?.phase === 'ping' ? 'Measuring latency…' : speed?.phase === 'down' ? 'Testing download…' : speed?.phase === 'up' ? 'Testing upload…' : '',
  );
  // after a run: verdict for the fresh result
  const doneVerdict = $derived(speed?.phase === 'done' && last && speed.finished_ms && Math.abs(last.ts - speed.finished_ms) < 5000 ? vs : null);

  let histOpen = $state(false);
  const fmtWhen = (ts: number) => `${dayDate(Math.min(ts, Date.now()))} · ${timeOfDay(ts)}`;
  const kind = (r: SpeedResult) => (nightly(r) ? 'Nightly' : 'Manual');
</script>

<Card title="Speed test" icon="speedtest" meta={!expanded && last ? past(last.ts) : undefined}>
  {#if expanded}
    <div class="exp" aria-live="polite" bind:this={expEl}>
      <div class="gaugewrap">
        <SpeedGauge value={gauge.value} color={gauge.color} caption={gauge.caption} idle={speed?.phase === 'error'} size={220} />
        {#if running || starting}
          <div class="prog" aria-hidden="true"><span style="transform:scaleX({speed?.running ? speed.progress : 0})"></span></div>
        {/if}
      </div>
      <div class="results">
        <div class:live={speed?.phase === 'ping'}>
          <span class="rl">Ping</span>
          <span class="rv num">{#if speed?.ping_ms != null && (running || speed.phase === 'done')}{Math.round(speed.ping_ms)}<small>ms</small>{:else}<span class="nil">–</span>{/if}</span>
          {#if speed?.jitter_ms != null && (running || speed.phase === 'done')}<span class="rs num">±{speed.jitter_ms.toFixed(1)} jitter</span>{/if}
        </div>
        <div class:live={speed?.phase === 'down'}>
          <span class="rl"><Icon name="arrow-down" size={12} stroke={2.6} /> Download</span>
          <span class="rv num">{#if speed?.down_mbps != null && (running || speed.phase === 'done')}{mb(speed.down_mbps)}<small>Mb/s</small>{:else}<span class="nil">–</span>{/if}</span>
        </div>
        <div class:live={speed?.phase === 'up'}>
          <span class="rl"><Icon name="arrow-up" size={12} stroke={2.6} /> Upload</span>
          <span class="rv num">{#if speed?.up_mbps != null && (running || speed.phase === 'done')}{mb(speed.up_mbps)}<small>Mb/s</small>{:else}<span class="nil">–</span>{/if}</span>
        </div>
      </div>
      {#if speed?.phase === 'error' && speed.error}
        <p class="verdict bad"><Icon name="warning" size={14} stroke={2.2} /> {speed.error}</p>
      {:else if doneVerdict}
        <p class="verdict {doneVerdict.tone}"><Icon name={doneVerdict.icon} size={14} stroke={2.2} /> {doneVerdict.text}</p>
      {/if}
      <div class="go">
        {#if running || starting}
          <span class="phase">{phaseText}</span>
          {#if !unsupported.has('speedtest.cancel')}
            <Button variant="gray" icon="stop" loading={cancelling} disabled={starting} onclick={cancel}>Cancel</Button>
          {/if}
        {:else}
          <Button variant="gray" onclick={collapse}>Done</Button>
          <Button variant="tinted" icon="refresh" disabled={!online} onclick={run}>Test again</Button>
        {/if}
      </div>
    </div>
  {:else}
    <div class="idle">
      <div class="last">
        {#if last}
          <div class="nums" aria-label="Last result: {Math.round(last.down_mbps)} megabits down, {Math.round(last.up_mbps)} up, {Math.round(last.ping_ms)} milliseconds ping">
            <span class="n"><b class="metric">{mb(last.down_mbps)}</b><Icon name="arrow-down" size={13} stroke={2.6} /></span>
            <span class="sep" aria-hidden="true">·</span>
            <span class="n up"><b class="metric">{mb(last.up_mbps)}</b><Icon name="arrow-up" size={13} stroke={2.6} /></span>
            <span class="sep" aria-hidden="true">·</span>
            <span class="n"><b class="metric">{Math.round(last.ping_ms)}</b><small>ms</small></span>
          </div>
          <!-- time lives in the card header; the full server name in the history sheet -->
          <span class="sub" title={last.server ?? undefined}>Mb/s{last.server ? ` · ${shortServer(last.server)}` : ''}</span>
        {:else if !histLoaded}
          <Skeleton w="70%" h="26px" />
          <Skeleton w="45%" h="13px" />
        {:else}
          <span class="none">No tests yet</span>
          <span class="sub">Uses Cloudflare · about 20 seconds</span>
        {/if}
      </div>
      <Button variant="filled" icon="speedtest" disabled={!online} loading={starting} onclick={run}>Run test</Button>
    </div>

    {#if results.length >= 3}
      <button class="trend interactive-child" onclick={() => (histOpen = true)} aria-label="Speed test history, {results.length} results">
        <div
          class="bars"
          role="presentation"
          onpointerleave={() => (sel = null)}
        >
          {#each results as r, i (r.ts)}
            <span
              class="bar"
              role="presentation"
              class:dip={dip(r)}
              class:sched={nightly(r)}
              class:latest={i === results.length - 1}
              class:sel={sel === i}
              style="--h:{Math.max(0.08, r.down_mbps / barMax)}; animation-delay:{i * 18}ms"
              onpointerenter={() => (sel = i)}
            ></span>
          {/each}
        </div>
        <span class="tline">
          {#if selR}
            <span class="num">{anyNightly ? `${kind(selR)} · ` : ''}{fmtWhen(selR.ts)} · {mb(selR.down_mbps)} ↓ · {mb(selR.up_mbps)} ↑ · {Math.round(selR.ping_ms)} ms</span>
          {:else if vs}
            <span class="vs {vs.tone}"><Icon name={vs.icon} size={14} stroke={2.2} /> {vs.text}</span>
          {:else}
            <span>Last {results.length} tests</span>
          {/if}
          <Icon name="chevron-right" size={14} stroke={2.4} />
        </span>
      </button>
      {#if vs?.tone === 'warn' && ondiagnose}
        <div class="diag"><Button variant="tinted" size="sm" icon="sparkle" onclick={ondiagnose}>Why is it slow?</Button></div>
      {/if}
    {/if}
  {/if}
</Card>

<Sheet bind:open={histOpen} title="Speed history" subtitle={results.length ? `Last ${results.length} tests${usual ? ` · usually ${usual} Mb/s` : ''}` : undefined} closeButton detents={['medium', 'large']}>
  <div class="sheet">
    {#if results.length}
      <div class="bigbars" role="img" aria-label="Download speed of the last {results.length} tests">
        {#if usual}
          <span class="usual" style="--u:{usual / barMax}"><span>usual</span></span>
        {/if}
        {#each results as r, i (r.ts)}
          <span class="bb" class:dip={dip(r)} class:sched={nightly(r)} class:latest={i === results.length - 1} style="--h:{Math.max(0.05, r.down_mbps / barMax)}; animation-delay:{i * 22}ms"></span>
        {/each}
      </div>
      {#if anyNightly}
        <div class="marks" aria-hidden="true">
          {#each results as r (r.ts)}<span>{#if nightly(r)}<Icon name="moon" size={10} stroke={2.4} />{/if}</span>{/each}
        </div>
        <div class="legend">
          <span><i class="sw"></i>Manual</span>
          <span><i class="sw sched"></i><Icon name="moon" size={11} stroke={2.4} /> Nightly at 3 AM</span>
          {#if usual}<span><i class="sw warnsw"></i>Below usual</span>{/if}
        </div>
      {/if}
    {/if}
    {#if scheduled != null}
      <ListGroup footer="Creates an automation that runs a speed test every night at 3 AM, so slowdowns from your ISP show up here. Manage it in Automations.">
        <ListRow title="Test every night" subtitle="3:00 AM" icon="clock" iconTint="accent">
          {#snippet accessory()}
            <Switch checked={scheduled} onchange={(v: boolean) => onschedule?.(v)} label="Test every night" />
          {/snippet}
        </ListRow>
      </ListGroup>
    {/if}
    {#if results.length}
      <ListGroup header="Results">
        {#each results.slice().reverse() as r (r.ts)}
          <ListRow title="{mb(r.down_mbps)} ↓  ·  {mb(r.up_mbps)} ↑ Mb/s" subtitle="{anyNightly ? `${kind(r)} · ` : ''}{fmtWhen(r.ts)}{r.server ? ` · ${r.server}` : ''}" value="{Math.round(r.ping_ms)} ms" icon={dip(r) ? 'trending-down' : nightly(r) ? 'moon' : 'speedtest'} iconTint={dip(r) ? 'warn' : 'neutral'} />
        {/each}
      </ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  /* ---- idle */
  .idle {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .last {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .nums {
    display: flex;
    align-items: baseline;
    gap: 6px;
    white-space: nowrap;
  }
  .n {
    display: inline-flex;
    align-items: baseline;
    gap: 2px;
    color: var(--accent);
  }
  .n.up {
    color: var(--good);
  }
  .n:last-child {
    color: var(--label);
  }
  .n b {
    font-size: var(--fs-title2);
    line-height: 1.1;
    color: var(--label);
  }
  .n small {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .sep {
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .none {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }

  .trend {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    margin-top: var(--sp-4);
    padding: var(--sp-3) 0 0;
    border: 0;
    border-top: 0.5px solid var(--separator);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 34px;
  }
  .bar {
    flex: 1;
    height: 100%;
    border-radius: 3px;
    background: color-mix(in oklch, var(--accent) 38%, transparent);
    transform: scaleY(var(--h));
    transform-origin: bottom;
    animation: grow 520ms var(--spring-smooth) both;
    transition: background-color 150ms;
  }
  .bar.sched {
    background: color-mix(in oklch, var(--accent) 20%, transparent);
  }
  .bar.dip {
    background: var(--warn);
  }
  .bar.dip.sched {
    background: color-mix(in oklch, var(--warn) 50%, transparent);
  }
  .bar.latest {
    background: var(--accent);
  }
  .bar.sel {
    background: var(--label);
  }
  .tline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-height: 22px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .tline > span:first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vs {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-weight: var(--w-medium, 500);
  }
  .vs.good {
    color: var(--label-2);
  }
  .vs.good :global(svg) {
    color: var(--good);
  }
  .vs.warn {
    color: var(--warn);
  }
  .diag {
    margin-top: var(--sp-2);
  }
  @keyframes grow {
    from {
      transform: scaleY(0);
    }
  }

  /* ---- expanded */
  .exp {
    transform-origin: 50% 20%;
    animation: pop var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(10px) scale(0.9);
    }
  }
  .gaugewrap {
    position: relative;
  }
  .prog {
    position: absolute;
    left: 50%;
    bottom: 4px;
    width: 96px;
    height: 3px;
    margin-left: -48px;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .prog span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 250ms linear;
  }
  .results {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-2);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .results > div {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
  }
  .rl {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .rv {
    font-family: var(--font-rounded);
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
  }
  .rv small {
    font-size: 0.6em;
    margin-left: 2px;
    color: var(--label-3);
  }
  .live .rv {
    color: var(--accent);
  }
  .rs {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .nil {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .verdict {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
    animation: ao-fade-in 300ms both;
  }
  .verdict.good :global(svg) {
    color: var(--good);
  }
  .verdict.warn,
  .verdict.bad {
    color: var(--warn);
  }
  .verdict.bad {
    color: var(--bad);
  }
  .go {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    flex-wrap: wrap;
  }
  .phase {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }

  /* ---- sheet */
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .bigbars {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 4px;
    height: 120px;
    padding: 0 var(--sp-1);
  }
  .bb {
    flex: 1;
    height: 100%;
    border-radius: 4px;
    background: color-mix(in oklch, var(--accent) 40%, transparent);
    transform: scaleY(var(--h));
    transform-origin: bottom;
    animation: grow 600ms var(--spring-smooth) both;
  }
  .bb.sched {
    background: color-mix(in oklch, var(--accent) 20%, transparent);
  }
  .bb.dip {
    background: var(--warn);
  }
  .bb.dip.sched {
    background: color-mix(in oklch, var(--warn) 50%, transparent);
  }
  .marks {
    display: flex;
    gap: 4px;
    padding: 0 var(--sp-1);
    margin-top: calc(-1 * var(--sp-4) + 4px);
    color: var(--label-3);
  }
  .marks span {
    flex: 1;
    display: flex;
    justify-content: center;
    min-width: 0;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-4);
    padding: 0 var(--sp-1);
    margin-top: calc(-1 * var(--sp-4) + 8px);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .sw {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    background: color-mix(in oklch, var(--accent) 40%, transparent);
  }
  .sw.sched {
    background: color-mix(in oklch, var(--accent) 20%, transparent);
  }
  .sw.warnsw {
    background: var(--warn);
  }
  .bb.latest {
    background: var(--accent);
  }
  .usual {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(var(--u) * 100%);
    border-top: 1px dashed var(--label-3);
    pointer-events: none;
  }
  .usual span {
    position: absolute;
    right: 0;
    top: -16px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
</style>
