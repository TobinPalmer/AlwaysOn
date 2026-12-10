<!--
  AI network diagnosis: one entry point. The sheet first asks what's wrong (Slow / Keeps dropping /
  No internet / Can't reach a site) so the checks and the model start from the right hypothesis,
  then runs a live checklist tailored to it and streams a Gemini verdict with confirmable fixes
  (ProposalChips; dangerous ones need a hold). When the symptom is Slow/Dropping on weak Wi-Fi (or
  a stronger saved network is in range) it offers the Wi-Fi networks sheet via `onwifi`.
    slow:    Wi-Fi signal, ping router ×4, ping 1.1.1.1 ×4, DNS, top talkers, 5 s speed test
    drop:    Wi-Fi signal, ping router ×10, ping 1.1.1.1 ×10, DNS
    offline: network link, ping router, ping 1.1.1.1, DNS
    site:    ping 1.1.1.1 (baseline), DNS lookup of the site, ping the site
  Data: POST /network/ping, POST /network/dns, GET /network/apps, POST /network/speedtest
  {duration_s:5} + topic network.speedtest, GET /network/speedtest/history, GET /network/wifi,
  POST /ai/ask {topic:'network.diagnose', data.complaint}.
  Sizing: fits its content (detent 'auto'), so the checklist opens compact and the sheet grows to
  full height as the verdict streams in. Every finished run is handed to `onresult` (the page keeps
  it as a "Last check" row); passing it back as `restore` reopens that result without re-running.
-->
<script lang="ts" module>
  import type { IconName as _IconName } from '$lib/ui/icons';
  import type { ProposedAction as _ProposedAction } from '$lib/core/ai';
  export type Symptom = 'slow' | 'drop' | 'offline' | 'site';
  /** A finished diagnosis, small enough to keep in localStorage. */
  export interface LastCheck {
    sym: Symptom;
    host: string;
    steps: { id: string; title: string; icon: _IconName; st: 'wait' | 'run' | 'ok' | 'warn' | 'bad' | 'skip'; detail: string }[];
    text: string;
    err: string | null;
    /** first bold sentence of the verdict (or the worst check), for the page row */
    headline: string;
    tone: 'ok' | 'warn' | 'bad';
    proposals: _ProposedAction[];
    data: Record<string, unknown>;
    ts: number;
  }
</script>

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
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { ago } from '$lib/core/format';
  import { mdStream } from '../streammd';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { mbps, procLabel } from '../util';
  import type { NetworkStatus, PingResult, SpeedState } from '$lib/types/system';
  import { bitrate, isUnsupported, median, unsupported, type AppUsage, type DnsResult, type SpeedResult } from './net';
  import { betterKnown, barsOf, loadWifi, wifi } from './wifi.svelte.js';
  import WifiGlyph from './WifiGlyph.svelte';

  interface Props {
    open?: boolean;
    /** symptom to start with; null/undefined = ask first */
    symptom?: Symptom | null;
    /** host for symptom 'site' (deep link) */
    site?: string | null;
    net: NetworkStatus | null;
    speed: SpeedState | null;
    canSpeedtest?: boolean;
    /** open the Wi-Fi networks sheet (this sheet closes first) */
    onwifi?: () => void;
    /** a stored result to show when opened without a symptom (the page's "Last check" row) */
    restore?: LastCheck | null;
    /** every finished run, for the page to keep */
    onresult?: (r: LastCheck) => void;
  }
  let { open = $bindable(false), symptom = null, site = null, net, speed, canSpeedtest = true, onwifi, restore = null, onresult }: Props = $props();

  const SYMPTOMS: { id: Symptom; title: string; sub: string; icon: IconName; tint: string }[] = [
    { id: 'slow', title: 'Slow', sub: 'Pages crawl, video buffers, downloads drag', icon: 'speedtest', tint: 'accent' },
    { id: 'drop', title: 'Keeps dropping', sub: 'Calls cut out, games lag spike, it comes and goes', icon: 'activity', tint: 'warn' },
    { id: 'offline', title: 'No internet', sub: 'Nothing loads at all', icon: 'wifi-off', tint: 'bad' },
    { id: 'site', title: "Can't reach a site", sub: 'One site or app won\u2019t load, the rest is fine', icon: 'globe', tint: 'cool' },
  ];
  const TITLE: Record<Symptom, string> = { slow: 'Why is it slow?', drop: 'Why does it keep dropping?', offline: 'Why is there no internet?', site: "Can't reach a site" };

  type St = 'wait' | 'run' | 'ok' | 'warn' | 'bad' | 'skip';
  interface Step {
    id: string;
    title: string;
    icon: IconName;
    st: St;
    detail: string;
  }
  function blank(s: Symptom, host: string): Step[] {
    const w = (id: string, title: string, icon: IconName): Step => ({ id, title, icon, st: 'wait', detail: '' });
    if (s === 'drop') return [w('wifi', 'Wi-Fi signal', 'wifi'), w('gw', 'Ping your router \u00d7 10', 'router'), w('net', 'Ping the internet \u00d7 10', 'globe'), w('dns', 'DNS lookup time', 'server')];
    if (s === 'offline') return [w('wifi', 'Network link', 'wifi'), w('gw', 'Reach your router', 'router'), w('net', 'Reach the internet (1.1.1.1)', 'globe'), w('dns', 'Look up names (DNS)', 'server')];
    if (s === 'site') return [w('net', 'Internet connection', 'globe'), w('sdns', `Look up ${host}`, 'server'), w('sping', `Ping ${host}`, 'activity')];
    return [w('wifi', 'Wi-Fi signal', 'wifi'), w('gw', 'Ping your router', 'router'), w('net', 'Ping the internet (1.1.1.1)', 'globe'), w('dns', 'DNS lookup time', 'server'), w('apps', "What's using the network", 'apps'), w('speed', 'Short speed test', 'speedtest')];
  }

  /** one line under the running step: why it's worth the wait */
  function whyOf(id: string, s: Symptom | null): string {
    const W: Record<string, string> = {
      wifi: s === 'offline' ? 'Is the PC connected to a network at all?' : 'A weak signal is the most common cause of slow or patchy Wi-Fi.',
      gw: s === 'drop' ? 'Lost replies here mean the problem is between the PC and the router.' : 'If the router is slow to answer, the problem is inside your home.',
      net: s === 'drop' ? 'Drops past the router point to your internet provider.' : 'Separates a home network problem from an internet provider one.',
      dns: 'Slow name lookups make every site feel slow to start loading.',
      apps: 'A big download or cloud sync can use the whole connection.',
      speed: 'Measures what you actually get, compared with your usual speed.',
      sdns: 'Checks the name resolves, so the address itself isn\u2019t the problem.',
      sping: 'Checks whether the site\u2019s server answers from here.',
    };
    return W[id] ?? '';
  }

  let sym = $state<Symptom | null>(null);
  let host = $state('');
  let siteField = $state<HTMLInputElement | null>(null);
  let siteOpen = $state(false);
  let steps = $state<Step[]>([]);
  let phase = $state<'pick' | 'idle' | 'checks' | 'ai' | 'done'>('idle');
  let aiErr = $state<string | null>(null);
  let proposals = $state<ProposedAction[]>([]);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  const tw = new Typewriter();
  let ctl: AbortController | null = null;
  let lastData: Record<string, unknown> = {};
  /** full verdict text as it arrived (the typewriter only holds what's shown) */
  let full = '';
  /** when showing a stored result: when it ran */
  let restoredTs = $state<number | null>(null);

  const set = (id: string, st: St, detail = '') => {
    const s = steps.find((x) => x.id === id);
    if (s) {
      s.st = st;
      s.detail = detail;
    }
  };
  const ms = (v: number | null | undefined) => (v == null ? '\u2013' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);
  const cleanHost = (h: string) => h.trim().replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase();

  async function pingStep(id: string, target: string | null, good: number, c: AbortController, count = 4) {
    if (!target) return set(id, 'skip', 'No router found'), null;
    set(id, 'run', `Sending ${count} pings\u2026`);
    try {
      const r = await api.post<PingResult>('/network/ping', { host: target, count }, { timeoutMs: 4000 + count * 1500, signal: c.signal });
      if (!r.received) set(id, 'bad', 'No reply');
      else set(id, r.loss_pct > 0 || (r.avg_ms ?? 0) > good * 3 ? 'bad' : (r.avg_ms ?? 0) > good ? 'warn' : 'ok', `${ms(r.avg_ms)}${r.loss_pct ? ` \u00b7 ${r.loss_pct}% lost` : count >= 10 ? ' \u00b7 none lost' : ''}`);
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
        if (s.phase === 'down' && s.down_mbps != null) set('speed', 'run', `${mbps(s.down_mbps)} \u2193\u2026`);
        else if (s.phase === 'up' && s.up_mbps != null) set('speed', 'run', `${mbps(s.down_mbps ?? 0)} \u2193 \u00b7 ${mbps(s.up_mbps)} \u2191\u2026`);
        else set('speed', 'run', 'Measuring\u2026');
      } else if (seenRun || (s?.finished_ms && s.finished_ms > t0)) return s;
      await new Promise((r) => setTimeout(r, 200));
    }
    return null;
  }

  const sleep = (t: number) => new Promise((r) => setTimeout(r, t));

  function choose(s: Symptom) {
    if (s === 'site') {
      siteOpen = true;
      haptic('select');
      requestAnimationFrame(() => siteField?.focus());
      return;
    }
    run(s);
  }
  function run(s: Symptom) {
    if (s === 'site') {
      const h = cleanHost(host);
      if (!h) {
        siteField?.focus();
        haptic('warning');
        return;
      }
      host = h;
    }
    sym = s;
    start();
  }
  function repick() {
    ctl?.abort();
    ctl = null;
    tw.reset();
    phase = 'pick';
    siteOpen = sym === 'site';
    haptic('select');
  }

  async function start() {
    const s = sym;
    if (!s) return;
    ctl?.abort();
    const c = new AbortController();
    ctl = c;
    steps = blank(s, host);
    tw.reset();
    full = '';
    restoredTs = null;
    aiErr = null;
    proposals = [];
    status = {};
    phase = 'checks';
    haptic('medium');
    if (s !== 'site') loadWifi();
    // opened from a deep link the network topic may not have arrived yet; give it a moment
    if (!net && s !== 'site') {
      set('wifi', 'run', 'Reading connection\u2026');
      const t0 = Date.now();
      while (!net && !c.signal.aborted && Date.now() - t0 < 6000) await sleep(150);
      if (c.signal.aborted) return;
    }
    const n = net;
    const data: Record<string, unknown> = { complaint: s, online: n?.online ?? null };

    if (s === 'site') await siteChecks(data, c);
    else await lineChecks(s, n, data, c);
    if (c.signal.aborted) return;

    const better = s === 'slow' || s === 'drop' ? betterKnown(wifi.data) : null;
    if (better) data.better_network = better.ssid;
    haptic(steps.some((x) => x.st === 'bad') ? 'warning' : 'success');
    lastData = data;
    await verdict(s, data, c);
  }

  async function lineChecks(s: Symptom, n: NetworkStatus | null, data: Record<string, unknown>, c: AbortController) {
    // 1. Wi-Fi / link
    const w = n?.wifi ?? null;
    const sig = n?.signal ?? w?.signal ?? null;
    const def = n?.interfaces.find((i) => i.name === n.default_interface) ?? n?.interfaces.find((i) => i.default);
    if (!n) set('wifi', 'skip', 'Not reported');
    else if (!n.online) set('wifi', 'bad', wifi.data && !wifi.data.enabled ? 'Wi-Fi is off' : 'Not connected');
    else if (def && def.kind !== 'wifi') set('wifi', s === 'offline' ? 'ok' : 'skip', `Wired \u00b7 ${def.name}`);
    else if (sig != null) set('wifi', sig >= 60 ? 'ok' : sig >= 35 ? 'warn' : 'bad', `${sig}%${w?.band ? ` \u00b7 ${w.band}` : ''}${s === 'offline' && n.ssid ? ` \u00b7 ${n.ssid}` : ''}`);
    else set('wifi', s === 'offline' ? 'ok' : 'skip', s === 'offline' ? 'Connected' : 'Not reported');
    Object.assign(data, { signal: sig, band: w?.band ?? null, channel: w?.channel ?? null, ssid: n?.ssid ?? null, link_mbps: w?.rx_mbps ?? def?.speed_mbps ?? null, kind: def?.kind ?? null });
    await sleep(250);
    if (c.signal.aborted) return;

    // 2/3. pings (sequential so they don't skew each other)
    const count = s === 'drop' ? 10 : s === 'offline' ? 3 : 4;
    if (s === 'offline' && n && !n.online) {
      for (const id of ['gw', 'net', 'dns']) set(id, 'skip', 'Needs a network link');
      return;
    }
    const gw = await pingStep('gw', n?.gateway ?? null, 8, c, count);
    if (c.signal.aborted) return;
    const inet = await pingStep('net', '1.1.1.1', 35, c, count);
    if (c.signal.aborted) return;
    Object.assign(data, { gateway_ms: gw?.avg_ms ?? null, gateway_loss: gw?.loss_pct ?? null, internet_ms: inet?.avg_ms ?? null, internet_loss: inet?.loss_pct ?? null });
    if (inet?.times_ms.length && inet.times_ms.length > 1) {
      let j = 0;
      for (let i = 1; i < inet.times_ms.length; i++) j += Math.abs(inet.times_ms[i] - inet.times_ms[i - 1]);
      data.jitter_ms = Math.round((j / (inet.times_ms.length - 1)) * 10) / 10;
    }

    // 4. DNS
    if (unsupported.has('dns')) set('dns', 'skip', 'Not available');
    else {
      set('dns', 'run', 'Resolving google.com\u2026');
      try {
        const r = await api.post<DnsResult>('/network/dns', { host: 'google.com' }, { timeoutMs: 10000, signal: c.signal });
        const sys = r.results[0];
        const best = r.results.reduce((a, b) => ((b.ms ?? 1e9) < (a.ms ?? 1e9) ? b : a), r.results[0]);
        set('dns', sys?.ms == null ? 'bad' : sys.ms > 80 ? 'warn' : 'ok', sys?.ms == null ? 'No answer' : `${ms(sys?.ms)}${best && best !== sys ? ` \u00b7 ${best.label ?? best.server} ${ms(best.ms)}` : ''}`);
        Object.assign(data, { dns_ms: sys?.ms ?? null, dns_best: best ? { server: best.label ?? best.server, ms: best.ms } : null });
      } catch (e) {
        if (c.signal.aborted) return;
        if (isUnsupported(e)) {
          unsupported.add('dns');
          set('dns', 'skip', 'Not available');
        } else set('dns', 'bad', e instanceof ApiError ? e.message : 'Failed');
      }
    }
    if (c.signal.aborted || s !== 'slow') return;

    // 5. top talkers
    if (unsupported.has('apps')) set('apps', 'skip', 'Not available');
    else {
      set('apps', 'run', 'Checking\u2026');
      try {
        const r = await api.get<{ apps: AppUsage[] }>('/network/apps', { signal: c.signal });
        const top = (r.apps ?? []).slice().sort((a, b) => b.rx_bps + b.tx_bps - (a.rx_bps + a.tx_bps));
        const t = top[0];
        if (t) set('apps', t.rx_bps + t.tx_bps > 20e6 ? 'warn' : 'ok', `${procLabel(t.name)} \u00b7 ${bitrate(t.rx_bps + t.tx_bps)}`);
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

    // 6. short speed test (+ usual from history)
    if (!canSpeedtest || n?.online === false) set('speed', 'skip', n?.online === false ? 'Offline' : 'Not available');
    else {
      set('speed', 'run', 'Starting\u2026');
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
        const sp = await waitSpeed(c);
        if (c.signal.aborted) return;
        if (!sp || sp.phase !== 'done' || sp.down_mbps == null) set('speed', 'bad', sp?.error ?? 'Did not finish');
        else {
          const usual = data.usual_down_mbps as number | null;
          set('speed', usual && sp.down_mbps < usual * 0.8 ? 'warn' : 'ok', `${mbps(sp.down_mbps)} \u2193 \u00b7 ${mbps(sp.up_mbps ?? 0)} \u2191`);
          Object.assign(data, { down_mbps: sp.down_mbps, up_mbps: sp.up_mbps, test_ping_ms: sp.ping_ms });
        }
      } catch (e) {
        if (c.signal.aborted) return;
        set('speed', 'bad', e instanceof ApiError ? e.message : 'Failed');
      }
    }
  }

  async function siteChecks(data: Record<string, unknown>, c: AbortController) {
    const h = host;
    data.site = h;
    const inet = await pingStep('net', '1.1.1.1', 35, c, 3);
    if (c.signal.aborted) return;
    Object.assign(data, { internet_ms: inet?.avg_ms ?? null, internet_loss: inet?.loss_pct ?? null });
    if (inet && inet.received) set('net', 'ok', `Working \u00b7 ${ms(inet.avg_ms)}`);

    set('sdns', 'run', 'Resolving\u2026');
    let resolved = false;
    try {
      const r = await api.post<DnsResult>('/network/dns', { host: h }, { timeoutMs: 10000, signal: c.signal });
      const ok = r.results.find((x) => x.ms != null && x.addresses.length);
      if (ok) {
        resolved = true;
        set('sdns', (ok.ms ?? 0) > 120 ? 'warn' : 'ok', `${ok.addresses[0]} \u00b7 ${ms(ok.ms)}`);
        data.site_dns_ms = ok.ms;
        data.site_ip = ok.addresses[0];
      } else set('sdns', 'bad', r.results[0]?.error ?? "Doesn't resolve");
    } catch (e) {
      if (c.signal.aborted) return;
      set('sdns', 'bad', e instanceof ApiError && e.status !== 404 ? e.message : "Doesn't resolve");
    }
    if (c.signal.aborted) return;
    if (!resolved) {
      data.site_dns_ms = null;
      set('sping', 'skip', 'Needs an address');
      return;
    }
    const p = await pingStep('sping', h, 80, c, 4);
    if (p && !p.received) set('sping', 'warn', 'No reply (many sites block ping)');
    Object.assign(data, { site_ms: p?.avg_ms ?? null, site_loss: p?.loss_pct ?? null });
  }

  async function verdict(s: Symptom, data: Record<string, unknown>, c: AbortController) {
    phase = 'ai';
    const Q: Record<Symptom, string> = {
      slow: 'My internet feels slow. Using these measurements, say where the bottleneck is (Wi-Fi, router, ISP, or something on this PC hogging bandwidth) and what to do. Be brief.',
      drop: 'My connection keeps dropping out. Using these measurements (10-ping runs to the router and the internet), say whether the drops are on the Wi-Fi hop, the router, or the ISP, and what to do. Be brief.',
      offline: "My PC says there's no internet. Using these checks, say where the chain breaks (adapter/link, router, ISP, or DNS) and the fix. Be brief.",
      site: `I can't reach ${host}. Using these checks, say whether it's my connection, DNS, or the site itself, and what to try. Be brief.`,
    };
    let got: ProposedAction[] = [];
    try {
      for await (const t of ask(Q[s], { topic: 'network.diagnose', title: 'Network diagnosis', data }, c.signal, { onActions: (a) => (got = a) })) {
        if (c.signal.aborted) return;
        full += t;
        tw.push(t);
      }
      tw.end();
      proposals = got.length ? got : await fallback(s, data);
      phase = 'done';
    } catch (e) {
      if (c.signal.aborted) return;
      tw.end();
      aiErr = e instanceof ApiError && e.unsupported ? "AI isn't set up on this PC. The checks above still tell the story." : e instanceof Error ? e.message : 'The assistant ran into a problem.';
      proposals = await fallback(s, data);
      phase = 'done';
    }
    emit(s, data);
  }

  /** hand the finished run to the page so it survives closing the sheet */
  function emit(s: Symptom, data: Record<string, unknown>) {
    const tone = steps.some((x) => x.st === 'bad') ? 'bad' : steps.some((x) => x.st === 'warn') ? 'warn' : 'ok';
    const worst = steps.find((x) => x.st === 'bad') ?? steps.find((x) => x.st === 'warn');
    const bold = /\*\*(.+?)\*\*/.exec(full)?.[1];
    const first = full.replace(/[*_`#>]/g, '').split(/(?<=[.!?])\s/)[0];
    const headline = (bold ?? (first || (worst ? `${worst.title}: ${worst.detail}` : 'Everything checked out'))).trim().replace(/[.!]$/, '');
    onresult?.({
      sym: s,
      host,
      steps: steps.map((x) => ({ ...x })),
      text: full,
      err: aiErr,
      headline,
      tone,
      proposals: $state.snapshot(proposals) as ProposedAction[],
      data,
      ts: Date.now(),
    });
  }

  /** show a stored result as if it had just finished (no re-run) */
  function showStored(r: LastCheck) {
    ctl?.abort();
    ctl = null;
    sym = r.sym;
    host = r.host;
    steps = r.steps.map((x) => ({ ...x }));
    tw.reset();
    full = r.text;
    if (r.text) {
      tw.push(r.text);
      tw.end();
      tw.flush();
    }
    aiErr = r.err;
    proposals = r.proposals ?? [];
    status = {};
    lastData = r.data ?? {};
    restoredTs = r.ts;
    phase = 'done';
  }

  /** client-side suggestions when the model returns none (only actions this PC actually has) */
  async function fallback(s: Symptom, d: Record<string, unknown>): Promise<ProposedAction[]> {
    if (s === 'site') return [];
    let ids = new Set<string>();
    try {
      ids = new Set((await listActions()).map((a) => a.id));
    } catch {
      return [];
    }
    const out: ProposedAction[] = [];
    const band = String(d.band ?? '');
    if (s !== 'offline' && band && !/6/.test(band) && ids.has('network.wifi_band')) out.push({ id: 'band6', action: 'network.wifi_band', title: 'Switch to 6 GHz', args: { band: '6 GHz' }, reason: 'Less crowded band' });
    const apps = (d.apps ?? []) as { name: string }[];
    if (apps.some((a) => /miner/i.test(a.name)) && ids.has('miner.pause')) out.push({ id: 'minerpause', action: 'miner.pause', title: 'Pause miner pool traffic', args: {} });
    if (ids.has('network.restart_adapter')) out.push({ id: 'restart', action: 'network.restart_adapter', title: 'Restart Wi-Fi adapter', args: { name: 'Wi-Fi' }, dangerous: true, reason: 'Offline for a few seconds' });
    return out;
  }

  function followUp() {
    const what: Record<Symptom, string> = { slow: 'why is it slow', drop: 'why does it keep dropping', offline: 'why is there no internet', site: `why can't I reach ${host}` };
    const q = `About my network diagnosis: ${what[sym ?? 'slow']}? Measurements: ${JSON.stringify(lastData)}`;
    open = false;
    nav.push('assistant', { ask: q });
  }

  // ---------------------------------------------------------------- Wi-Fi suggestion
  const onWifi = $derived(!!net?.online && (net.interfaces.find((i) => i.name === net.default_interface)?.kind ?? (net.wifi ? 'wifi' : null)) === 'wifi');
  const better = $derived(betterKnown(wifi.data));
  const curSig = $derived(wifi.data?.current?.signal_pct ?? net?.signal ?? null);
  const wifiTip = $derived.by(() => {
    if (!onwifi || wifi.gone || !sym || phase === 'pick' || phase === 'idle') return null;
    if (sym === 'offline' && net && !net.online) return { title: 'Join a Wi-Fi network', sub: wifi.data && !wifi.data.enabled ? 'Wi-Fi is off. Turn it on and pick a network.' : 'Pick a saved network to get this PC back online.', bars: 0 };
    if (sym !== 'slow' && sym !== 'drop') return null;
    if (!onWifi) return null;
    if (better) return { title: `Switch to ${better.ssid}`, sub: `Saved \u00b7 ${better.signal_pct}%${better.band ? ` \u00b7 ${better.band}` : ''}${curSig != null ? `, vs ${curSig}% now` : ''}`, bars: barsOf(better.signal_pct) };
    if (curSig != null && curSig < 60) return { title: 'Weak Wi-Fi signal', sub: `${curSig}% here. See other networks in range.`, bars: barsOf(curSig) };
    return null;
  });
  function goWifi() {
    haptic('light');
    open = false;
    onwifi?.();
  }

  // ---------------------------------------------------------------- open / close
  let wasOpen = false;
  $effect(() => {
    const o = open;
    if (o && !wasOpen) {
      wasOpen = true;
      const want = symptom ?? null;
      if (want === 'site' && site) host = cleanHost(site);
      if (!want && restore) showStored(restore);
      else if (!want || (want === 'site' && !host)) {
        phase = 'pick';
        siteOpen = want === 'site';
        if (!net || !wifi.data) loadWifi();
      } else if (want !== sym || phase !== 'done') {
        sym = want;
        queueMicrotask(start);
      }
    } else if (!o && wasOpen) {
      wasOpen = false;
      ctl?.abort();
      ctl = null;
      if (phase !== 'done') phase = 'idle';
    }
  });

  const done = $derived(steps.filter((s) => s.st !== 'wait' && s.st !== 'run').length);
  const ICON: Record<St, IconName> = { wait: 'clock', run: 'clock', ok: 'check-circle', warn: 'warning', bad: 'error', skip: 'minus' };
  const connLine = $derived.by(() => {
    if (!net) return null;
    if (!net.online) return 'Offline right now';
    const def = net.interfaces.find((i) => i.name === net.default_interface);
    if (def && def.kind !== 'wifi') return `${def.name}${def.speed_mbps ? ` \u00b7 ${mbps(def.speed_mbps)}` : ''}`;
    return `Wi-Fi \u00b7 ${net.ssid ?? 'connected'}${net.signal != null ? ` \u00b7 ${net.signal}%` : ''}`;
  });
</script>

<Sheet
  bind:open
  title={phase === 'pick' || !sym ? 'Diagnose' : sym === 'site' ? `Can't reach ${host}` : TITLE[sym]}
  subtitle={phase === 'pick' ? (connLine ?? undefined) : phase === 'checks' ? `Checking ${Math.min(done + 1, steps.length)} of ${steps.length}\u2026` : phase === 'ai' ? 'Gemini is reading the results\u2026' : phase === 'done' ? (restoredTs ? `Checked ${ago(Math.min(restoredTs, Date.now()))}` : 'Diagnosis') : undefined}
  closeButton
  detents={['auto']}
>
  <div class="sheet">
    {#if phase === 'pick'}
      <p class="lead">What's going on? The checks and the AI start from what you pick.</p>
      <div class="pick" role="list">
        {#each SYMPTOMS as s, i (s.id)}
          <div class="popt-wrap" role="listitem" style="animation-delay:{i * 40}ms">
            <button class="popt interactive-child" class:on={s.id === 'site' && siteOpen} onclick={() => choose(s.id)} aria-expanded={s.id === 'site' ? siteOpen : undefined}>
              <span class="pi tint-{s.tint}"><Icon name={s.icon} size={20} stroke={2} /></span>
              <span class="pt">
                <span class="pn">{s.title}</span>
                <span class="ps">{s.sub}</span>
              </span>
              <span class="pc" class:down={s.id === 'site' && siteOpen}><Icon name={s.id === 'site' ? 'chevron-down' : 'chevron-right'} size={16} stroke={2.4} /></span>
            </button>
            {#if s.id === 'site' && siteOpen}
              <form
                class="siteform"
                onsubmit={(e) => {
                  e.preventDefault();
                  run('site');
                }}
              >
                <input
                  class="field"
                  bind:this={siteField}
                  bind:value={host}
                  placeholder="netflix.com"
                  autocapitalize="off"
                  autocomplete="off"
                  spellcheck="false"
                  inputmode="url"
                  enterkeyhint="go"
                  aria-label="Site or app address"
                />
                <Button variant="filled" disabled={!host.trim()} onclick={() => run('site')}>Check</Button>
              </form>
            {/if}
          </div>
        {/each}
      </div>
      <p class="fine">Runs a few pings, a DNS lookup and, for Slow, a 5-second speed test. Nothing changes until you confirm a fix.</p>
    {:else}
      <ol class="checks" aria-live="polite">
        {#each steps as s, i (s.id)}
          <li class="st-{s.st}" style="animation-delay:{i * 50}ms">
            <span class="si">
              {#if s.st === 'run'}<Spinner size={16} />{:else if s.st === 'wait'}<span class="ring"></span>{:else}<Icon name={ICON[s.st]} size={18} stroke={2.2} />{/if}
            </span>
            <span class="sm">
              <span class="sn">{s.title}</span>
              {#if s.st === 'run' && whyOf(s.id, sym)}<span class="sw">{whyOf(s.id, sym)}</span>{/if}
            </span>
            <span class="sd num">{s.detail}</span>
          </li>
        {/each}
      </ol>

      {#if wifiTip && (phase === 'ai' || phase === 'done')}
        <button class="wtip interactive-child" onclick={goWifi}>
          <span class="wg"><WifiGlyph bars={wifiTip.bars} size={20} /></span>
          <span class="pt">
            <span class="pn">{wifiTip.title}</span>
            <span class="ps">{wifiTip.sub}</span>
          </span>
          <span class="wl">Wi-Fi networks<Icon name="chevron-right" size={14} stroke={2.4} /></span>
        </button>
      {/if}

      {#if phase === 'ai' || phase === 'done'}
        <section class="verdict" aria-live="polite">
          <h3><Icon name="sparkle" size={15} stroke={2.2} /> Verdict</h3>
          {#if aiErr}
            <p class="err"><Icon name="warning" size={15} stroke={2.2} /> {aiErr}</p>
          {:else if !tw.shown}
            <div class="shimmer" aria-label="Thinking" aria-busy="true"><span style="width:92%"></span><span style="width:80%"></span><span style="width:54%"></span></div>
          {:else}
            <div class="answer" class:typing={!tw.done}>{@html mdStream(tw.shown, tw.done)}</div>
          {/if}
          {#if phase === 'done' && proposals.length}
            <div class="props">
              <ProposalChips
                actions={proposals}
                bind:status
                onran={(a) => toast.success(a.title === 'Pause miner pool traffic' ? 'Miner paused' : `${a.title}: done`)}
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
      {#if phase !== 'idle'}
        <button class="other interactive-child" onclick={repick}>Different problem?</button>
      {/if}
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
  .lead {
    margin: 0;
    padding: 0 var(--sp-1);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .pick {
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .popt-wrap {
    animation: ao-rise-in 320ms var(--spring-smooth) both;
  }
  .popt-wrap + .popt-wrap {
    border-top: 0.5px solid var(--separator);
  }
  .popt,
  .wtip {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 64px;
    padding: 10px var(--sp-4);
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    transition: opacity 160ms;
  }
  .popt:active,
  .wtip:active {
    opacity: 0.55;
  }
  .pi {
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 10px;
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-warn {
    background: color-mix(in oklch, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .tint-bad {
    background: color-mix(in oklch, var(--bad) 16%, transparent);
    color: var(--bad);
  }
  .tint-cool {
    background: color-mix(in oklch, var(--cool) 18%, transparent);
    color: var(--cool);
  }
  .pt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pn {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ps {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.3;
  }
  .pc {
    flex-shrink: 0;
    color: var(--label-3);
    transition: transform 240ms var(--spring-snappy);
  }
  .siteform {
    display: flex;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-3) calc(var(--sp-4) + 36px + var(--sp-3));
    animation: ao-fade-in 200ms both;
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
    outline: none;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .fine {
    margin: 0;
    padding: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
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
  .sm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sw {
    font-size: var(--fs-caption1);
    line-height: 1.3;
    color: var(--label-3);
    text-wrap: pretty;
    animation: ao-fade-in 200ms both;
  }
  .sn {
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
  .wtip {
    border-radius: var(--r-card);
    background: var(--surface);
    animation: ao-rise-in 360ms var(--spring-smooth) both;
  }
  .wg {
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .wl {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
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
  .other {
    align-self: center;
    min-height: 44px;
    padding: 0 var(--sp-4);
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
  }
  .other:active {
    opacity: 0.55;
  }
  @media (prefers-reduced-motion: reduce) {
    .popt-wrap,
    .checks li,
    .wtip,
    .verdict,
    .st-ok .si,
    .st-warn .si,
    .st-bad .si {
      animation: none;
    }
  }
</style>
