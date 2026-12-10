<!--
  Ping tool. Continuous (default): one ping a second for 30 s with a live latency/jitter strip and
  packet loss; Once: a 6-ping burst. Targets are one single-line segmented control (Router /
  1.1.1.1 / Google / Custom); Custom focuses the host field, and typing a host selects it. Under the
  result: DNS lookup
  timing per resolver and a traceroute sheet.
  Data: POST /network/ping {host,count}, POST /network/dns {host}, POST /network/traceroute {host}.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import LatencyStrip from './LatencyStrip.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import type { PingResult } from '$lib/types/system';
  import { errText, isIp, isUnsupported, latencyColor, unsupported, type DnsResult, type TraceResult } from './net';

  interface Props {
    gateway: string | null;
    online: boolean;
    /** start a continuous ping to 1.1.1.1 on mount */
    autostart?: boolean;
  }
  let { gateway, online, autostart = true }: Props = $props();

  const WINDOW = 30;
  let mode = $state<'live' | 'once'>('live');
  let host = $state('1.1.1.1');
  type Pick = 'router' | 'cf' | 'google' | 'custom';
  const presets = $derived<Record<Exclude<Pick, 'custom'>, string | null>>({ router: gateway, cf: '1.1.1.1', google: 'google.com' });
  const targetOpts = $derived<{ value: Pick; label: string }[]>([
    ...(gateway ? [{ value: 'router' as const, label: 'Router' }] : []),
    { value: 'cf', label: '1.1.1.1' },
    { value: 'google', label: 'Google' },
    { value: 'custom', label: 'Custom' },
  ]);
  let customPick = $state(false);
  let field = $state<HTMLInputElement | null>(null);
  const pick = $derived.by<Pick>(() => {
    if (customPick) return 'custom';
    const h = host.trim();
    for (const k of ['router', 'cf', 'google'] as const) if (presets[k] && presets[k] === h) return k;
    return 'custom';
  });
  function choose(v: Pick) {
    if (v === 'custom') {
      customPick = true;
      stop();
      host = '';
      // focus after the segmented thumb starts moving so the keyboard doesn't fight the animation
      requestAnimationFrame(() => field?.focus());
      return;
    }
    customPick = false;
    const h = presets[v];
    if (!h) return;
    if (mode === 'live') startLive(h);
    else doOnce(h);
  }

  // ------------------------------------------------------------------ continuous
  let samples = $state<{ ms: number | null }[]>([]);
  let liveHost = $state('');
  let liveIp = $state<string | null>(null);
  let live = $state(false);
  let ctl: AbortController | null = null;

  async function startLive(h = host) {
    const target = h.trim();
    if (!target) return;
    stop();
    host = target;
    liveHost = target;
    liveIp = null;
    samples = [];
    err = null;
    once = null;
    live = true;
    haptic('light');
    const c = new AbortController();
    ctl = c;
    runDns(target);
    for (let i = 0; i < WINDOW && !c.signal.aborted; i++) {
      const t0 = performance.now();
      try {
        const r = await api.post<PingResult>('/network/ping', { host: target, count: 1 }, { timeoutMs: 4000, signal: c.signal });
        if (c.signal.aborted) break;
        if (r.ip) liveIp = r.ip;
        samples = [...samples, { ms: r.received ? (r.times_ms[0] ?? r.avg_ms) : null }];
      } catch (e) {
        if (c.signal.aborted) break;
        if (e instanceof ApiError && (e.status === 400 || e.status === 404 || e.status === 501)) {
          err = errText(e, 'Ping failed');
          haptic('error');
          break;
        }
        samples = [...samples, { ms: null }];
      }
      const wait = 1000 - (performance.now() - t0);
      if (wait > 0 && i < WINDOW - 1) await new Promise((r) => setTimeout(r, wait));
    }
    if (ctl === c) {
      ctl = null;
      live = false;
      if (samples.length >= WINDOW) haptic(stats && stats.loss > 0 ? 'warning' : 'success');
    }
  }
  function stop() {
    ctl?.abort();
    ctl = null;
    live = false;
  }
  onDestroy(stop);
  // pause the loop when the page is hidden; it resumes with a fresh window on return
  $effect(() => {
    const vis = () => {
      if (document.hidden && live) stop();
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  });

  const stats = $derived.by(() => {
    if (!samples.length) return null;
    const ok = samples.map((s) => s.ms).filter((v): v is number => v != null);
    const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
    let j = 0;
    for (let i = 1; i < ok.length; i++) j += Math.abs(ok[i] - ok[i - 1]);
    return {
      avg,
      jitter: ok.length > 1 ? j / (ok.length - 1) : null,
      loss: Math.round(((samples.length - ok.length) / samples.length) * 100),
      min: ok.length ? Math.min(...ok) : null,
      max: ok.length ? Math.max(...ok) : null,
      n: samples.length,
      got: ok.length,
    };
  });

  // ------------------------------------------------------------------ once
  let pinging = $state(false);
  let once = $state<PingResult | null>(null);
  let err = $state<string | null>(null);
  async function doOnce(h = host) {
    const target = h.trim();
    if (!target || pinging) return;
    stop();
    host = target;
    pinging = true;
    err = null;
    samples = [];
    haptic('light');
    runDns(target);
    try {
      once = await api.post<PingResult>('/network/ping', { host: target, count: 6 }, { timeoutMs: 20000 });
      haptic(once.received ? 'success' : 'warning');
    } catch (e) {
      once = null;
      err = errText(e, 'Ping failed');
      haptic('error');
    } finally {
      pinging = false;
    }
  }
  const onceMax = $derived(once ? Math.max(1, ...once.times_ms) : 1);

  function go(h = host) {
    if (mode === 'live') {
      if (live && h === liveHost) stop();
      else startLive(h);
    } else doOnce(h);
  }
  function setMode(m: 'live' | 'once') {
    mode = m;
    stop();
    haptic('select');
  }

  let auto = false;
  $effect(() => {
    if (autostart && !auto && online) {
      auto = true;
      startLive('1.1.1.1');
    }
  });

  // ------------------------------------------------------------------ DNS timing
  let dns = $state<DnsResult | null>(null);
  let dnsBusy = $state(false);
  let dnsErr = $state<string | null>(null);
  let dnsSeq = 0;
  async function runDns(target: string) {
    if (unsupported.has('dns')) return;
    const name = isIp(target) ? 'google.com' : target;
    if (dns?.host === name && !dnsErr) return;
    const seq = ++dnsSeq;
    dnsBusy = true;
    dnsErr = null;
    try {
      const r = await api.post<DnsResult>('/network/dns', { host: name }, { timeoutMs: 10000 });
      if (seq === dnsSeq) dns = r;
    } catch (e) {
      if (isUnsupported(e)) unsupported.add('dns');
      else if (seq === dnsSeq) dnsErr = errText(e, 'Lookup failed');
      if (seq === dnsSeq) dns = null;
    } finally {
      if (seq === dnsSeq) dnsBusy = false;
    }
  }
  const dnsBest = $derived(dns ? Math.min(...dns.results.map((r) => r.ms ?? Infinity)) : Infinity);

  // ------------------------------------------------------------------ traceroute
  let traceOpen = $state(false);
  let trace = $state<TraceResult | null>(null);
  let tracing = $state(false);
  let traceErr = $state<string | null>(null);
  let traceCtl: AbortController | null = null;
  async function runTrace() {
    const target = (live || samples.length ? liveHost : host).trim() || host.trim();
    if (!target) return;
    traceCtl?.abort();
    const c = new AbortController();
    traceCtl = c;
    traceOpen = true;
    tracing = true;
    trace = null;
    traceErr = null;
    haptic('light');
    try {
      trace = await api.post<TraceResult>('/network/traceroute', { host: target, max_hops: 20 }, { timeoutMs: 60000, signal: c.signal });
      haptic('success');
    } catch (e) {
      if (c.signal.aborted) return;
      if (isUnsupported(e)) {
        unsupported.add('traceroute');
        traceErr = "Traceroute isn't available on this PC yet.";
      } else traceErr = errText(e, 'Traceroute failed');
      haptic('error');
    } finally {
      if (traceCtl === c) tracing = false;
    }
  }
  const hopAvg = (h: { rtt_ms: number[] | null }) => (h.rtt_ms?.length ? h.rtt_ms.reduce((a, b) => a + b, 0) / h.rtt_ms.length : null);
  const target = $derived(samples.length || live ? liveHost : once?.host ?? host);
</script>

<Card title="Ping" icon="activity" tint="cool">
  {#snippet accessory()}
    <Segmented options={[{ value: 'live', label: 'Continuous' }, { value: 'once', label: 'Once' }]} value={mode} onchange={setMode} size="sm" label="Ping mode" />
  {/snippet}
  <form
    class="pingform"
    onsubmit={(e) => {
      e.preventDefault();
      go();
    }}
  >
    <input class="field interactive-child" bind:this={field} bind:value={host} oninput={() => (customPick = false)} placeholder="Host or IP" autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="url" enterkeyhint="go" aria-label="Host to ping" />
    {#if mode === 'live' && live}
      <Button variant="gray" icon="stop" onclick={stop}>Stop</Button>
    {:else}
      <Button variant="tinted" icon={mode === 'live' ? 'play' : undefined} loading={pinging} disabled={!host.trim() || !online} onclick={() => go()}>{mode === 'live' ? 'Start' : 'Ping'}</Button>
    {/if}
  </form>
  <div class="quick" class:off={!online}>
    <Segmented options={targetOpts} value={pick} onchange={choose} label="Ping target" />
  </div>

  {#if err}
    <p class="pingerr"><Icon name="warning" size={14} stroke={2.2} /> {err}</p>
  {:else if mode === 'live' && (live || samples.length)}
    <div class="res">
      <div class="sum">
        <div class="big">
          <span class="metric avg" style="color:{stats?.got ? latencyColor(stats.avg) : stats ? 'var(--bad)' : 'var(--label-3)'}">{stats?.avg != null ? Math.round(stats.avg) : '–'}<small>ms</small></span>
          <span class="rs">
            {#if live}<span class="livedot" aria-hidden="true"></span>{/if}
            {live ? 'Live' : `${stats?.n ?? 0} s`} · {liveIp && liveIp !== liveHost ? `${liveHost} (${liveIp})` : liveHost}
          </span>
        </div>
        <div class="kv num">
          <span><b>{stats?.jitter != null ? stats.jitter.toFixed(1) : '–'}</b> ms jitter</span>
          <span style="color:{stats && stats.loss > 0 ? 'var(--bad)' : ''}"><b>{stats?.loss ?? 0}%</b> loss</span>
          <span>{stats?.min != null ? stats.min.toFixed(0) : '–'}–{stats?.max != null ? stats.max.toFixed(0) : '–'} ms</span>
        </div>
      </div>
      <LatencyStrip {samples} slots={WINDOW} />
      <div class="legend">
        <span><i class="sw bar"></i>Latency</span>
        <span><i class="sw dash"></i>Jitter</span>
        <span><i class="sw lost"></i>Lost</span>
        <span class="grow"></span>
        {#if !live}
          <button class="again interactive-child" onclick={() => startLive(liveHost)}><Icon name="refresh" size={13} stroke={2.4} /> Run again</button>
        {:else}
          <span class="num">{samples.length}/{WINDOW} s</span>
        {/if}
      </div>
    </div>
  {:else if mode === 'once' && once}
    <div class="res">
      <div class="sum">
        <div class="big">
          <span class="metric avg" style="color:{once.received ? latencyColor(once.avg_ms) : 'var(--bad)'}">{once.avg_ms != null ? Math.round(once.avg_ms) : '–'}<small>ms</small></span>
          <span class="rs">average to {once.ip && once.ip !== once.host ? `${once.host} (${once.ip})` : once.host}</span>
        </div>
        <div class="kv num">
          <span>min <b>{once.min_ms != null ? once.min_ms.toFixed(1) : '–'}</b></span>
          <span>max <b>{once.max_ms != null ? once.max_ms.toFixed(1) : '–'}</b></span>
          <span style="color:{once.loss_pct > 0 ? 'var(--bad)' : ''}"><b>{once.loss_pct}%</b> loss</span>
        </div>
      </div>
      <div class="pbars" role="img" aria-label="Reply times">
        {#each Array(once.sent) as _, i (i)}
          {@const t = once.times_ms[i]}
          <div class="pbar">
            {#if t != null}
              <span class="pfill" style="transform:scaleY({Math.max(0.06, t / onceMax)});background:{latencyColor(t)};animation-delay:{i * 60}ms"></span>
            {:else}
              <span class="plost"><Icon name="close" size={12} stroke={2.6} /></span>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {:else if pinging}
    <div class="pinging"><Spinner size={16} /> Pinging {host}…</div>
  {/if}

  {#if (samples.length || once || live) && !err}
    <div class="tools">
      {#if !unsupported.has('dns')}
        <div class="dns">
          <span class="tl"><Icon name="globe" size={14} stroke={2.2} /> DNS lookup<span class="th">{dns?.host ?? ''}</span></span>
          {#if dnsBusy && !dns}
            <div class="dv num" aria-busy="true">
              {#each [0, 1, 2] as k (k)}<span class="dchip sk"><span class="dl">&nbsp;</span><b>&nbsp;</b></span>{/each}
            </div>
          {:else if dnsErr}
            <span class="bad">{dnsErr}</span>
          {:else if dns}
            <div class="dv num">
              {#each dns.results as r (r.server)}
                <span class="dchip" class:best={r.ms === dnsBest} title={r.server}>
                  <span class="dl">{r.label ?? r.server}</span>
                  <b style="color:{r.ms == null ? 'var(--bad)' : r.ms === dnsBest ? 'var(--good)' : ''}">{r.ms == null ? 'Failed' : `${Math.round(r.ms)} ms`}</b>
                </span>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
      {#if !unsupported.has('traceroute')}
        <button class="trace interactive-child" onclick={runTrace}>
          <Icon name="timeline" size={16} stroke={2.2} />
          <span>Trace route to {target}</span>
          <Icon name="chevron-right" size={14} stroke={2.4} />
        </button>
      {/if}
    </div>
  {/if}
</Card>

<Sheet bind:open={traceOpen} title="Traceroute" subtitle={trace ? `${trace.hops.length} hops to ${trace.host}${trace.ip && trace.ip !== trace.host ? ` (${trace.ip})` : ''}` : tracing ? `Tracing ${target}…` : undefined} closeButton detents={['medium', 'large']}>
  <div class="sheet">
    {#if traceErr}
      <EmptyState compact icon="warning" tone="warn" title="Couldn't trace" body={traceErr} />
    {:else if !trace}
      <div class="tracing">
        <Spinner size={18} />
        <span>Following packets hop by hop… this takes a few seconds.</span>
      </div>
    {:else}
      <ol class="hops">
        {#each trace.hops as h, i (h.hop)}
          {@const avg = hopAvg(h)}
          <li style="animation-delay:{i * 70}ms">
            <span class="hn num">{h.hop}</span>
            <span class="hm">
              <span class="hh">{h.host ?? h.ip ?? 'No reply'}</span>
              {#if h.host && h.ip}<span class="hi num">{h.ip}</span>{:else if !h.ip}<span class="hi">Router didn't answer (normal)</span>{/if}
            </span>
            <span class="hv num" style="color:{avg == null ? 'var(--label-3)' : latencyColor(avg)}">{avg == null ? '*' : `${avg.toFixed(avg < 10 ? 1 : 0)} ms`}</span>
          </li>
        {/each}
      </ol>
      <Button variant="gray" full icon="refresh" loading={tracing} onclick={runTrace}>Trace again</Button>
    {/if}
  </div>
</Sheet>

<style>
  .pingform {
    display: flex;
    gap: var(--sp-2);
  }
  .field {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-control);
    background: var(--fill);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    font-variant-numeric: tabular-nums;
    outline: none;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .quick {
    margin-top: var(--sp-3);
  }
  .quick.off {
    opacity: 0.5;
    pointer-events: none;
  }
  .pingerr {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--bad);
  }
  .pinging {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .res {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    animation: ao-fade-in 240ms both;
  }
  .sum {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: var(--sp-3);
  }
  .big {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .avg {
    font-size: var(--fs-title1);
    line-height: 1.1;
    transition: color 300ms;
  }
  .avg small {
    font-size: 0.55em;
    margin-left: 2px;
    color: var(--label-3);
  }
  .rs {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .livedot {
    width: 7px;
    height: 7px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--good);
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .kv {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 1px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
  }
  .kv b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .legend {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    font-size: var(--fs-caption1);
    color: var(--label-3);
    min-height: 28px;
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .grow {
    flex: 1;
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .sw.bar {
    background: var(--good);
  }
  .sw.dash {
    height: 0;
    border-top: 2px dashed var(--label-2);
    border-radius: 0;
  }
  .sw.lost {
    background: color-mix(in oklch, var(--bad) 22%, transparent);
    border-top: 3px solid var(--bad);
  }
  .again {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    margin: -8px -4px -8px 0;
    padding: 0 4px;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .pbars {
    display: flex;
    gap: 6px;
    height: 44px;
  }
  .pbar {
    position: relative;
    flex: 1;
    border-radius: 4px;
    background: var(--track);
    overflow: hidden;
  }
  .pfill {
    position: absolute;
    inset: 0;
    border-radius: 4px;
    transform-origin: bottom;
    animation: grow 500ms var(--ease-out) both;
  }
  .plost {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--bad);
  }
  @keyframes grow {
    from {
      opacity: 0;
      translate: 0 100%;
    }
  }

  .tools {
    margin-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .dns {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-height: 44px;
    padding: var(--sp-2) 0;
    border-bottom: 0.5px solid var(--separator);
  }
  .tl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label);
    min-width: 0;
  }
  .tl :global(svg) {
    color: var(--label-3);
  }
  .th {
    color: var(--label-3);
    font-size: var(--fs-footnote);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 140px;
  }
  .dv {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .dchip {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    min-width: 0;
    padding: 6px 8px;
    border-radius: 10px;
    background: var(--fill);
    animation: ao-fade-in 240ms both;
  }
  .dchip.sk {
    animation: ao-pulse 1.4s var(--ease-in-out) infinite;
  }
  .dl {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (prefers-reduced-motion: reduce) {
    .dchip.sk {
      animation: none;
    }
  }
  .dchip b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .dchip.best {
    background: color-mix(in oklch, var(--good) 14%, transparent);
  }
  .bad {
    color: var(--bad);
  }
  .trace {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    text-align: left;
  }
  .trace span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trace > :global(svg:last-child) {
    color: var(--label-3);
  }
  .trace:active {
    opacity: 0.5;
  }

  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .tracing {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-6) var(--sp-2);
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .hops {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .hops li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 8px var(--sp-4);
    animation: ao-rise-in 360ms var(--spring-smooth) both;
  }
  .hops li + li {
    border-top: 0.5px solid var(--separator);
  }
  .hn {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--fill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .hm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .hh {
    font-size: var(--fs-subhead);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hi {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .hv {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    flex-shrink: 0;
  }
</style>
