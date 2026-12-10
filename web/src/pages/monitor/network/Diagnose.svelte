<!--
  AI network diagnosis ("Why is it slow?" / "Something's wrong"): runs a live checklist — Wi-Fi
  signal, ping to the router and to 1.1.1.1, DNS timing, what's using the line, a short speed
  test — then streams a Gemini verdict over the measurements with confirmable fixes
  (ProposalChips; dangerous ones need a hold).
  Data: POST /network/ping, POST /network/dns, GET /network/apps, POST /network/speedtest
  {duration_s:5} + topic network.speedtest, GET /network/speedtest/history, POST /ai/ask
  {topic:'network.diagnose'}.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api, ApiError } from '$lib/core/api';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { listActions } from '$lib/core/actions';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { procLabel } from '../util';
  import type { NetworkStatus, PingResult, SpeedState } from '$lib/types/system';
  import { bitrate, isUnsupported, median, unsupported, type AppUsage, type DnsResult, type SpeedResult } from './net';

  interface Props {
    open?: boolean;
    complaint?: 'slow' | 'broken';
    net: NetworkStatus | null;
    speed: SpeedState | null;
    canSpeedtest?: boolean;
  }
  let { open = $bindable(false), complaint = 'slow', net, speed, canSpeedtest = true }: Props = $props();

  type St = 'wait' | 'run' | 'ok' | 'warn' | 'bad' | 'skip';
  interface Step {
    id: string;
    title: string;
    icon: IconName;
    st: St;
    detail: string;
  }
  const blank = (): Step[] => [
    { id: 'wifi', title: 'Wi-Fi signal', icon: 'wifi', st: 'wait', detail: '' },
    { id: 'gw', title: 'Ping your router', icon: 'router', st: 'wait', detail: '' },
    { id: 'net', title: 'Ping the internet (1.1.1.1)', icon: 'globe', st: 'wait', detail: '' },
    { id: 'dns', title: 'DNS lookup time', icon: 'server', st: 'wait', detail: '' },
    { id: 'apps', title: "What's using the network", icon: 'apps', st: 'wait', detail: '' },
    { id: 'speed', title: 'Short speed test', icon: 'speedtest', st: 'wait', detail: '' },
  ];
  let steps = $state<Step[]>(blank());
  let phase = $state<'idle' | 'checks' | 'ai' | 'done'>('idle');
  let aiErr = $state<string | null>(null);
  let proposals = $state<ProposedAction[]>([]);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  const tw = new Typewriter();
  let ctl: AbortController | null = null;
  let lastData: Record<string, unknown> = {};

  const set = (id: string, st: St, detail = '') => {
    const s = steps.find((x) => x.id === id);
    if (s) {
      s.st = st;
      s.detail = detail;
    }
  };
  const ms = (v: number | null | undefined) => (v == null ? '–' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);

  async function pingStep(id: string, host: string | null, good: number, c: AbortController) {
    if (!host) return set(id, 'skip', 'No router found'), null;
    set(id, 'run', 'Sending 4 pings…');
    try {
      const r = await api.post<PingResult>('/network/ping', { host, count: 4 }, { timeoutMs: 15000, signal: c.signal });
      if (!r.received) set(id, 'bad', 'No reply');
      else set(id, r.loss_pct > 0 || (r.avg_ms ?? 0) > good * 3 ? 'bad' : (r.avg_ms ?? 0) > good ? 'warn' : 'ok', `${ms(r.avg_ms)}${r.loss_pct ? ` · ${r.loss_pct}% lost` : ''}`);
      return r;
    } catch (e) {
      if (!c.signal.aborted) set(id, 'bad', e instanceof ApiError ? e.message : 'Failed');
      return null;
    }
  }

  async function waitSpeed(c: AbortController): Promise<SpeedState | null> {
    const t0 = Date.now();
    let seenRun = false;
    while (!c.signal.aborted && Date.now() - t0 < 45000) {
      const s = speed;
      if (s?.running) {
        seenRun = true;
        if (s.phase === 'down' && s.down_mbps != null) set('speed', 'run', `${Math.round(s.down_mbps)} Mbps ↓…`);
        else if (s.phase === 'up' && s.up_mbps != null) set('speed', 'run', `${Math.round(s.down_mbps ?? 0)} ↓ · ${Math.round(s.up_mbps)} Mbps ↑…`);
        else set('speed', 'run', 'Measuring…');
      } else if (seenRun || (s?.finished_ms && s.finished_ms > t0)) return s;
      await new Promise((r) => setTimeout(r, 200));
    }
    return null;
  }

  async function start() {
    ctl?.abort();
    const c = new AbortController();
    ctl = c;
    steps = blank();
    tw.reset();
    aiErr = null;
    proposals = [];
    status = {};
    phase = 'checks';
    haptic('medium');
    // opened from a deep link the network topic may not have arrived yet — give it a moment
    if (!net) {
      set('wifi', 'run', 'Reading connection…');
      const t0 = Date.now();
      while (!net && !c.signal.aborted && Date.now() - t0 < 6000) await new Promise((r) => setTimeout(r, 150));
      if (c.signal.aborted) return;
    }
    const n = net;
    const data: Record<string, unknown> = { complaint };

    // 1 — Wi-Fi
    const wifi = n?.wifi ?? null;
    const sig = n?.signal ?? wifi?.signal ?? null;
    const def = n?.interfaces.find((i) => i.name === n.default_interface) ?? n?.interfaces.find((i) => i.default);
    if (!n) set('wifi', 'skip', 'Not reported');
    else if (!n.online) set('wifi', 'bad', 'Offline');
    else if (def && def.kind !== 'wifi') set('wifi', 'skip', `Wired · ${def.name}`);
    else if (sig != null) set('wifi', sig >= 60 ? 'ok' : sig >= 35 ? 'warn' : 'bad', `${sig}%${wifi?.band ? ` · ${wifi.band}` : ''}`);
    else set('wifi', 'skip', 'Not reported');
    Object.assign(data, { signal: sig, band: wifi?.band ?? null, channel: wifi?.channel ?? null, link_mbps: wifi?.rx_mbps ?? def?.speed_mbps ?? null, kind: def?.kind ?? null });
    await new Promise((r) => setTimeout(r, 250));
    if (c.signal.aborted) return;

    // 2/3 — pings (sequential so they don't skew each other)
    const gw = await pingStep('gw', n?.gateway ?? null, 8, c);
    if (c.signal.aborted) return;
    const inet = await pingStep('net', '1.1.1.1', 35, c);
    if (c.signal.aborted) return;
    Object.assign(data, { gateway_ms: gw?.avg_ms ?? null, gateway_loss: gw?.loss_pct ?? null, internet_ms: inet?.avg_ms ?? null, internet_loss: inet?.loss_pct ?? null });
    if (inet?.times_ms.length && inet.times_ms.length > 1) {
      let j = 0;
      for (let i = 1; i < inet.times_ms.length; i++) j += Math.abs(inet.times_ms[i] - inet.times_ms[i - 1]);
      data.jitter_ms = Math.round((j / (inet.times_ms.length - 1)) * 10) / 10;
    }

    // 4 — DNS
    if (unsupported.has('dns')) set('dns', 'skip', 'Not available');
    else {
      set('dns', 'run', 'Resolving google.com…');
      try {
        const r = await api.post<DnsResult>('/network/dns', { host: 'google.com' }, { timeoutMs: 10000, signal: c.signal });
        const sys = r.results[0];
        const best = r.results.reduce((a, b) => ((b.ms ?? 1e9) < (a.ms ?? 1e9) ? b : a), r.results[0]);
        set('dns', (sys?.ms ?? 0) > 80 ? 'warn' : 'ok', `${ms(sys?.ms)}${best && best !== sys ? ` · ${best.label ?? best.server} ${ms(best.ms)}` : ''}`);
        Object.assign(data, { dns_ms: sys?.ms ?? null, dns_best: best ? { server: best.label ?? best.server, ms: best.ms } : null });
      } catch (e) {
        if (c.signal.aborted) return;
        if (isUnsupported(e)) unsupported.add('dns');
        set('dns', 'skip', 'Not available');
      }
    }
    if (c.signal.aborted) return;

    // 5 — top talkers
    if (unsupported.has('apps')) set('apps', 'skip', 'Not available');
    else {
      set('apps', 'run', 'Checking…');
      try {
        const r = await api.get<{ apps: AppUsage[] }>('/network/apps', { signal: c.signal });
        const top = (r.apps ?? []).slice().sort((a, b) => b.rx_bps + b.tx_bps - (a.rx_bps + a.tx_bps));
        const t = top[0];
        if (t) set('apps', t.rx_bps + t.tx_bps > 20e6 ? 'warn' : 'ok', `${procLabel(t.name)} · ${bitrate(t.rx_bps + t.tx_bps)}`);
        else set('apps', 'ok', 'Nothing busy');
        data.top_app = t?.name ?? null;
        data.apps = top.slice(0, 4).map((a) => ({ name: a.name, rx_bps: a.rx_bps, tx_bps: a.tx_bps }));
      } catch (e) {
        if (c.signal.aborted) return;
        if (isUnsupported(e)) unsupported.add('apps');
        set('apps', 'skip', 'Not available');
      }
    }
    if (c.signal.aborted) return;

    // 6 — short speed test (+ usual from history)
    if (!canSpeedtest || n?.online === false) set('speed', 'skip', n?.online === false ? 'Offline' : 'Not available');
    else {
      set('speed', 'run', 'Starting…');
      try {
        if (!unsupported.has('speedtest.history')) {
          const h = await api.get<{ results: SpeedResult[] }>('/network/speedtest/history', { signal: c.signal }).catch(() => null);
          const m = median((h?.results ?? []).map((x) => x.down_mbps));
          data.usual_down_mbps = m == null ? null : Math.round(m);
        }
        try {
          await api.post('/network/speedtest', { duration_s: 5 }, { signal: c.signal });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
        }
        const s = await waitSpeed(c);
        if (c.signal.aborted) return;
        if (!s || s.phase !== 'done' || s.down_mbps == null) set('speed', 'bad', s?.error ?? 'Did not finish');
        else {
          const usual = data.usual_down_mbps as number | null;
          set('speed', usual && s.down_mbps < usual * 0.8 ? 'warn' : 'ok', `${Math.round(s.down_mbps)} ↓ · ${Math.round(s.up_mbps ?? 0)} ↑ Mbps`);
          Object.assign(data, { down_mbps: s.down_mbps, up_mbps: s.up_mbps, test_ping_ms: s.ping_ms });
        }
      } catch (e) {
        if (c.signal.aborted) return;
        set('speed', 'bad', e instanceof ApiError ? e.message : 'Failed');
      }
    }
    if (c.signal.aborted) return;
    haptic(steps.some((s) => s.st === 'bad') ? 'warning' : 'success');
    lastData = data;
    await verdict(data, c);
  }

  async function verdict(data: Record<string, unknown>, c: AbortController) {
    phase = 'ai';
    const q =
      complaint === 'slow'
        ? 'My internet feels slow. Using these measurements, say where the bottleneck is (Wi-Fi, router, ISP, or something on this PC hogging bandwidth) and what to do. Be brief.'
        : "Something seems wrong with my connection. Using these measurements, say what's broken (if anything) and the fix. Be brief.";
    let got: ProposedAction[] = [];
    try {
      for await (const t of ask(q, { topic: 'network.diagnose', title: 'Network diagnosis', data }, c.signal, { onActions: (a) => (got = a) })) {
        if (c.signal.aborted) return;
        tw.push(t);
      }
      tw.end();
      proposals = got.length ? got : await fallback(data);
      phase = 'done';
    } catch (e) {
      if (c.signal.aborted) return;
      tw.end();
      aiErr = e instanceof ApiError && e.unsupported ? "AI isn't set up on this PC — the checks above still tell the story." : e instanceof Error ? e.message : 'The assistant ran into a problem.';
      proposals = await fallback(data);
      phase = 'done';
    }
  }

  /** client-side suggestions when the model returns none (only actions this PC actually has) */
  async function fallback(d: Record<string, unknown>): Promise<ProposedAction[]> {
    let ids = new Set<string>();
    try {
      ids = new Set((await listActions()).map((a) => a.id));
    } catch {
      return [];
    }
    const out: ProposedAction[] = [];
    const band = String(d.band ?? '');
    if (band && !/6/.test(band) && ids.has('network.wifi_band')) out.push({ id: 'band6', action: 'network.wifi_band', title: 'Switch to 6 GHz', args: { band: '6 GHz' }, reason: 'Less crowded band' });
    const apps = (d.apps ?? []) as { name: string }[];
    if (apps.some((a) => /miner/i.test(a.name)) && ids.has('miner.pause')) out.push({ id: 'minerpause', action: 'miner.pause', title: 'Pause miner pool traffic', args: {} });
    if (ids.has('network.restart_adapter')) out.push({ id: 'restart', action: 'network.restart_adapter', title: 'Restart Wi-Fi adapter', args: { name: 'Wi-Fi' }, dangerous: true, reason: 'Offline for a few seconds' });
    return out;
  }

  function followUp() {
    const q = `About my network diagnosis: ${complaint === 'slow' ? 'why is it slow' : "what's wrong"}? Measurements: ${JSON.stringify(lastData)}`;
    open = false;
    nav.push('assistant', { ask: q });
  }

  $effect(() => {
    if (open && phase === 'idle') start();
  });
  $effect(() => {
    if (!open) {
      ctl?.abort();
      ctl = null;
      if (phase !== 'done') phase = 'idle';
    }
  });

  const done = $derived(steps.filter((s) => s.st !== 'wait' && s.st !== 'run').length);
  const ICON: Record<St, IconName> = { wait: 'clock', run: 'clock', ok: 'check-circle', warn: 'warning', bad: 'error', skip: 'minus' };
</script>

<Sheet bind:open title={complaint === 'slow' ? 'Why is it slow?' : "What's wrong?"} subtitle={phase === 'checks' ? `Checking ${done + 1} of ${steps.length}…` : phase === 'ai' ? 'Gemini is reading the results…' : phase === 'done' ? 'Diagnosis' : undefined} closeButton detents={['large']}>
  <div class="sheet">
    <ol class="checks" aria-live="polite">
      {#each steps as s, i (s.id)}
        <li class="st-{s.st}" style="animation-delay:{i * 50}ms">
          <span class="si">
            {#if s.st === 'run'}<Spinner size={16} />{:else if s.st === 'wait'}<span class="ring"></span>{:else}<Icon name={ICON[s.st]} size={18} stroke={2.2} />{/if}
          </span>
          <span class="sn">{s.title}</span>
          <span class="sd num">{s.detail}</span>
        </li>
      {/each}
    </ol>

    {#if phase === 'ai' || phase === 'done'}
      <section class="verdict" aria-live="polite">
        <h3><Icon name="sparkle" size={15} stroke={2.2} /> Verdict</h3>
        {#if aiErr}
          <p class="err"><Icon name="warning" size={15} stroke={2.2} /> {aiErr}</p>
        {:else if !tw.shown}
          <div class="shimmer" aria-label="Thinking" aria-busy="true"><span style="width:92%"></span><span style="width:80%"></span><span style="width:54%"></span></div>
        {:else}
          <div class="answer" class:typing={!tw.done}>{@html md(tw.shown)}</div>
        {/if}
        {#if phase === 'done' && proposals.length}
          <div class="props">
            <ProposalChips
              actions={proposals}
              bind:status
              onran={(a) => toast.success(a.title === 'Pause miner pool traffic' ? 'Miner paused' : `${a.title} — done`)}
              onerror={(_a, m) => toast.error(m)}
            />
          </div>
        {/if}
      </section>
    {/if}

    {#if phase === 'done'}
      <div class="foot">
        <Button variant="gray" icon="refresh" onclick={start}>Run again</Button>
        <Button variant="tinted" icon="sparkle" onclick={followUp}>Ask a follow-up</Button>
      </div>
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .checks {
    list-style: none;
    margin: 0;
    padding: 0;
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .checks li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 50px;
    padding: 8px var(--sp-4);
    animation: ao-rise-in 320ms var(--spring-smooth) both;
  }
  .checks li + li {
    border-top: 0.5px solid var(--separator);
  }
  .si {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
  }
  .ring {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 1.5px solid var(--label-4, var(--separator));
  }
  .st-ok .si {
    color: var(--good);
  }
  .st-warn .si {
    color: var(--warn);
  }
  .st-bad .si {
    color: var(--bad);
  }
  .st-skip .si {
    color: var(--label-3);
  }
  .st-ok .si,
  .st-warn .si,
  .st-bad .si {
    animation: pop var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  .sn {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .st-wait .sn {
    color: var(--label-3);
  }
  .sd {
    flex-shrink: 0;
    max-width: 52%;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .st-warn .sd {
    color: var(--warn);
  }
  .st-bad .sd {
    color: var(--bad);
  }
  .st-skip .sd {
    color: var(--label-3);
  }
  .verdict {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    animation: ao-rise-in 360ms var(--spring-smooth) both;
  }
  .verdict h3 {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .answer {
    font-size: var(--fs-subhead);
    line-height: 1.5;
    color: var(--label);
  }
  .answer :global(p) {
    margin: 0 0 0.7em;
  }
  .answer :global(p:last-child) {
    margin-bottom: 0;
  }
  .answer.typing :global(p:last-child)::after {
    content: '';
    display: inline-block;
    width: 7px;
    height: 1em;
    margin-left: 2px;
    vertical-align: -2px;
    border-radius: 2px;
    background: var(--accent);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .shimmer span {
    height: 12px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--fill) 25%, var(--fill-2, var(--track)) 50%, var(--fill) 75%);
    background-size: 200% 100%;
    animation: ao-shimmer 1.4s linear infinite;
  }
  .err {
    display: flex;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .err :global(svg) {
    flex-shrink: 0;
    color: var(--warn);
    margin-top: 2px;
  }
  .props {
    margin-top: var(--sp-3);
    animation: ao-fade-in 300ms both;
  }
  .foot {
    display: flex;
    gap: var(--sp-3);
    justify-content: center;
    flex-wrap: wrap;
  }
</style>
