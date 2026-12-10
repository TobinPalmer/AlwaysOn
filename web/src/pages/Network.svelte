<!--
  Network: connection status (Wi-Fi/Ethernet, signal, latency, IPs), live throughput, an animated
  speed test (Cloudflare), a ping tool, Wi-Fi details, every interface (tap for addresses),
  public IP, and Wake-on-LAN for saved + discovered devices.
  Data: topics `network`, `network.speedtest`, `system` (throughput); GET /network/devices,
  POST /network/ping, POST /network/speedtest, POST /network/wol.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { IconName } from '$lib/ui/icons';
  import SpeedGauge from './monitor/SpeedGauge.svelte';
  import { LiveHistory } from './monitor/history.svelte';
  import { axisRate, copyText, mbps, pref } from './monitor/util';
  import { topic } from '$lib/core/live.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { ago, rate } from '$lib/core/format';
  import type { ArpEntry, Iface, IfaceKind, NetworkStatus, PingResult, SpeedState, SystemSample, WolResult } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const net = topic<NetworkStatus>('network');
  const speedT = topic<SpeedState>('network.speedtest');
  const sys = topic<SystemSample>('system');
  const hist = new LiveHistory(120);
  const has = (c: string) => !caps.known || caps.has(c);

  $effect(() => {
    hist.load();
    loadSpeed();
    if (has('wol')) loadDevices();
  });
  $effect(() => {
    const v = sys.value;
    if (v) hist.push(v);
  });

  const n = $derived(net.value);
  const wifi = $derived(n?.wifi ?? null);
  const defIface = $derived(n?.interfaces.find((i) => i.name === n.default_interface) ?? n?.interfaces.find((i) => i.default) ?? null);
  const onWifi = $derived(defIface ? defIface.kind === 'wifi' : !!(n?.ssid ?? wifi?.ssid));
  const signal = $derived(n?.signal ?? wifi?.signal ?? null);
  const bars = $derived(signal == null ? 0 : signal >= 75 ? 4 : signal >= 50 ? 3 : signal >= 25 ? 2 : 1);
  const signalWord = $derived(signal == null ? '' : signal >= 75 ? 'Excellent' : signal >= 50 ? 'Good' : signal >= 25 ? 'Fair' : 'Weak');
  const latencyColor = (ms: number | null | undefined) => (ms == null ? 'var(--label-3)' : ms < 40 ? 'var(--good)' : ms < 100 ? 'var(--warn)' : 'var(--bad)');
  const ip4 = (cidr: string) => cidr.split('/')[0];

  // ------------------------------------------------------------------ throughput
  const pts = $derived(hist.points);
  const series = $derived([
    { label: 'Down', values: pts.map((p) => p.rx_bps / 8), color: 'var(--accent)' },
    { label: 'Up', values: pts.map((p) => p.tx_bps / 8), color: 'var(--good)', fill: false },
  ]);
  const rx = $derived(sys.value ? sys.value.net.rx_bps / 8 : null);
  const tx = $derived(sys.value ? sys.value.net.tx_bps / 8 : null);

  // ------------------------------------------------------------------ speed test
  let speedInit = $state<SpeedState | null>(null);
  const speed = $derived(speedT.value ?? speedInit);
  let starting = $state(false);
  async function loadSpeed() {
    if (!has('speedtest')) return;
    try {
      speedInit = await api.get<SpeedState>('/network/speedtest');
    } catch {
      /* first run: nothing yet */
    }
  }
  async function runSpeed() {
    if (speed?.running || starting) return;
    starting = true;
    haptic('medium');
    try {
      await api.post('/network/speedtest', {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) toast.show('A speed test is already running', { icon: 'speedtest' });
      else {
        haptic('error');
        toast.error(e);
      }
    } finally {
      starting = false;
    }
  }
  let lastPhase = '';
  $effect(() => {
    const p = speed?.phase ?? '';
    if (p !== lastPhase) {
      if (lastPhase && p === 'done') haptic('success');
      if (lastPhase && p === 'error') haptic('error');
      if (lastPhase && (p === 'down' || p === 'up')) haptic('tick');
      lastPhase = p;
    }
  });
  const gauge = $derived.by(() => {
    const s = speed;
    if (!s || s.phase === 'idle') return { value: null, color: 'var(--accent)', caption: 'Ready', idle: true };
    if (s.phase === 'ping') return { value: null, color: 'var(--accent)', caption: 'Measuring latency', idle: false };
    if (s.phase === 'down') return { value: s.down_mbps, color: 'var(--accent)', caption: 'Download', idle: false };
    if (s.phase === 'up') return { value: s.up_mbps, color: 'var(--good)', caption: 'Upload', idle: false };
    if (s.phase === 'error') return { value: null, color: 'var(--bad)', caption: 'Test failed', idle: true };
    return { value: s.down_mbps, color: 'var(--accent)', caption: 'Download', idle: false };
  });
  const verdict = $derived.by(() => {
    const d = speed?.phase === 'done' ? speed.down_mbps : null;
    if (d == null) return '';
    if (d >= 500) return 'Fast enough for anything — 4K streams on every screen in the house.';
    if (d >= 100) return 'Great for 4K streaming, big downloads and video calls at the same time.';
    if (d >= 25) return 'Fine for HD streaming and calls; large downloads will take a while.';
    return 'Slow. Expect buffering on video and sluggish downloads.';
  });

  // ------------------------------------------------------------------ ping
  let host = $state('1.1.1.1');
  let pinging = $state(false);
  let pingRes = $state<PingResult | null>(null);
  let pingErr = $state<string | null>(null);
  const quick = $derived(
    [
      { label: 'Cloudflare', host: '1.1.1.1' },
      { label: 'Google', host: 'google.com' },
      ...(n?.gateway ? [{ label: 'Router', host: n.gateway }] : []),
    ] as { label: string; host: string }[],
  );
  async function doPing(h = host) {
    const target = h.trim();
    if (!target || pinging) return;
    host = target;
    pinging = true;
    pingErr = null;
    haptic('light');
    try {
      pingRes = await api.post<PingResult>('/network/ping', { host: target, count: 6 }, { timeoutMs: 20000 });
      haptic(pingRes.received ? 'success' : 'warning');
    } catch (e) {
      pingRes = null;
      pingErr = e instanceof ApiError ? e.message : ((e as Error)?.message ?? 'Ping failed');
      haptic('error');
    } finally {
      pinging = false;
    }
  }
  const pingMax = $derived(pingRes ? Math.max(1, ...pingRes.times_ms) : 1);

  // ------------------------------------------------------------------ interfaces
  const KIND: Record<IfaceKind, { icon: IconName; tint: 'accent' | 'good' | 'cool' | 'neutral' | 'warn' }> = {
    wifi: { icon: 'wifi', tint: 'accent' },
    ethernet: { icon: 'ethernet', tint: 'good' },
    cellular: { icon: 'phone', tint: 'good' },
    vpn: { icon: 'vpn', tint: 'cool' },
    virtual: { icon: 'server', tint: 'neutral' },
    loopback: { icon: 'restart', tint: 'neutral' },
    other: { icon: 'network', tint: 'neutral' },
  };
  const ifaces = $derived(
    (n?.interfaces ?? []).filter((i) => i.kind !== 'loopback').slice().sort((a, b) => Number(b.default) - Number(a.default) || Number(b.up) - Number(a.up)),
  );
  let ifaceOpen = $state(false);
  let ifaceSel = $state<Iface | null>(null);
  function openIface(i: Iface) {
    ifaceSel = i;
    ifaceOpen = true;
  }
  async function copy(v: string | null | undefined, what: string) {
    if (!v) return;
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${what} copied`, { icon: 'copy', duration: 1400 });
    }
  }

  // ------------------------------------------------------------------ wake on LAN
  interface Saved {
    name: string;
    mac: string;
  }
  const savedPref = pref<Saved[]>('network.wol', []);
  let saved = $state<Saved[]>(savedPref.get());
  let devices = $state<ArpEntry[]>([]);
  let devLoaded = $state(false);
  let devFailed = $state(false);
  let waking = $state<string | null>(null);
  let woke = $state<string | null>(null);

  const OUI: Record<string, string> = {
    'A4:83:E7': 'Apple',
    '3C:22:FB': 'Apple',
    'F0:18:98': 'Apple',
    '00:11:32': 'Synology',
    'DC:A6:32': 'Raspberry Pi',
    'B8:27:EB': 'Raspberry Pi',
    '00:D9:D1': 'Sony',
    '48:A6:B8': 'Sonos',
    'F4:F5:D8': 'Google',
    '24:0A:C4': 'Espressif',
    '04:D9:F5': 'ASUS',
    '00:15:5D': 'Hyper-V',
    'B4:2E:99': 'Gigabyte',
    '9C:6B:00': 'ASRock',
  };
  // "1,201 / 864 Mbps" — fits a row value where two full mbps() strings would truncate
  const linkSpeed = (rx: number | null | undefined, tx: number | null | undefined) => {
    const f = (n: number | null | undefined) => (n == null ? '–' : Math.round(n).toLocaleString());
    return rx != null && tx != null && Math.round(rx) === Math.round(tx) ? mbps(rx) : `${f(rx)} / ${f(tx)} Mbps`;
  };
  const norm = (mac: string) => mac.toUpperCase().replace(/-/g, ':');
  const vendor = (mac: string) => OUI[norm(mac).slice(0, 8)] ?? null;
  const special = (d: ArpEntry) => {
    const m = norm(d.mac);
    const first = parseInt(m.slice(0, 2), 16);
    return m === 'FF:FF:FF:FF:FF:FF' || m === '00:00:00:00:00:00' || (first & 1) === 1 || /\.255$/.test(d.ip) || /^2(2[4-9]|3\d)\./.test(d.ip);
  };
  // virtual adapters (Hyper-V / WSL switches) sink to the bottom — they're rarely what you want to wake
  const virt = (d: ArpEntry) => (vendor(d.mac) === 'Hyper-V' || /vethernet|wsl|hyper-v|virtual/i.test(d.iface ?? '') ? 1 : 0);
  const discovered = $derived(
    devices
      .filter((d) => !special(d) && !saved.some((s) => norm(s.mac) === norm(d.mac)))
      .sort((a, b) => virt(a) - virt(b) || a.ip.localeCompare(b.ip, undefined, { numeric: true })),
  );
  async function loadDevices() {
    try {
      const r = await api.get<{ devices: ArpEntry[] } | ArpEntry[]>('/network/devices');
      devices = Array.isArray(r) ? r : (r?.devices ?? []);
      devFailed = false;
    } catch {
      devFailed = true;
    } finally {
      devLoaded = true;
    }
  }
  async function wake(mac: string, name: string) {
    if (waking) return;
    waking = mac;
    haptic('medium');
    try {
      await api.post<WolResult>('/network/wol', { mac });
      haptic('success');
      woke = mac;
      toast.success(`Magic packet sent to ${name}`);
      setTimeout(() => {
        if (woke === mac) woke = null;
      }, 2500);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      waking = null;
    }
  }

  let addOpen = $state(false);
  let draftName = $state('');
  let draftMac = $state('');
  const macOk = $derived(/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(draftMac.trim()));
  function openAdd(d?: ArpEntry) {
    draftMac = d ? norm(d.mac) : '';
    draftName = d ? (vendor(d.mac) ? `${vendor(d.mac)} device` : d.ip) : '';
    addOpen = true;
  }
  function saveDevice() {
    if (!macOk) return;
    const mac = norm(draftMac.trim());
    const name = draftName.trim() || mac;
    saved = [...saved.filter((s) => norm(s.mac) !== mac), { name, mac }];
    savedPref.set(saved);
    haptic('success');
    addOpen = false;
    toast.show(`${name} saved`, { icon: 'check' });
  }
  function removeSaved(s: Saved) {
    const before = saved;
    saved = saved.filter((x) => x !== s);
    savedPref.set(saved);
    toast.undo(`Removed ${s.name}`, () => {
      saved = before;
      savedPref.set(saved);
    });
  }

  const aiData = $derived(
    n
      ? {
          online: n.online,
          kind: defIface?.kind,
          ssid: n.ssid,
          signal,
          latency_ms: n.latency_ms,
          down_now: rx != null ? rate(rx) : null,
          speedtest: speed?.phase === 'done' ? { down: speed.down_mbps, up: speed.up_mbps, ping: speed.ping_ms } : null,
        }
      : null,
  );

  async function refresh() {
    await Promise.all([hist.load(), loadSpeed(), has('wol') ? loadDevices() : null]);
  }
</script>

<Page title="Network" subtitle={n ? (n.online ? (onWifi ? (n.ssid ?? wifi?.ssid ?? 'Wi-Fi') : (defIface?.name ?? 'Connected')) : 'Offline') : undefined} onrefresh={refresh}>
  <div class="stack">
    <!-- status -->
    <Card title="Connection" icon={onWifi ? 'wifi' : 'ethernet'} tint={n && !n.online ? 'bad' : 'accent'} stale={net.stale} ai={{ topic: 'network', title: 'Network', data: aiData }}>
      {#if n}
        <div class="status">
          <div class="disc" class:off={!n.online}>
            {#if onWifi}
              <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
                {#each [0, 1, 2] as i (i)}
                  <path
                    d={['M8.5 15.2a5 5 0 0 1 7 0', 'M5.3 12a9.5 9.5 0 0 1 13.4 0', 'M2 8.8a14 14 0 0 1 20 0'][i]}
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.2"
                    stroke-linecap="round"
                    opacity={bars >= i + 2 ? 1 : 0.28}
                  />
                {/each}
                <circle cx="12" cy="18.6" r="1.6" fill="currentColor" />
              </svg>
            {:else}
              <Icon name={n.online ? 'ethernet' : 'network'} size={28} stroke={2} />
            {/if}
          </div>
          <div class="stext">
            <h2 class="t-title3">{n.online ? (onWifi ? (n.ssid ?? wifi?.ssid ?? 'Wi-Fi') : (defIface?.description ?? defIface?.name ?? 'Ethernet')) : 'Not connected'}</h2>
            <p class="t-subhead t-secondary">
              {#if !n.online}
                Your PC can't reach the internet.
              {:else if onWifi}
                {signalWord} signal{signal != null ? ` · ${signal}%` : ''}{wifi?.band ? ` · ${wifi.band}` : ''}
              {:else}
                Wired{defIface?.speed_mbps ? ` · ${mbps(defIface.speed_mbps)}` : ''}
              {/if}
            </p>
          </div>
        </div>
        <div class="strip">
          <button class="cell interactive-child" onclick={() => copy(n.local_ip, 'Local IP')} aria-label="Copy local IP">
            <span class="t-caption t-tertiary">Local IP</span>
            <span class="mono cellv">{n.local_ip ?? '–'}</span>
          </button>
          <div class="cell">
            <span class="t-caption t-tertiary">Latency</span>
            <span class="num cellv" style="color:{latencyColor(n.latency_ms)}">{n.latency_ms == null ? '–' : `${Math.round(n.latency_ms)} ms`}</span>
          </div>
          <button class="cell interactive-child" onclick={() => copy(n.public?.ip ?? n.public_ip, 'Public IP')} aria-label="Copy public IP">
            <span class="t-caption t-tertiary">Public IP</span>
            <span class="mono cellv">{n.public?.ip ?? n.public_ip ?? '–'}</span>
          </button>
        </div>
      {:else}
        <div class="status"><Skeleton w="56px" h="56px" r="50%" /><div class="stext"><Skeleton w="60%" h="20px" /><Skeleton w="40%" h="14px" /></div></div>
        <div class="strip"><Skeleton h="36px" /></div>
      {/if}
    </Card>

    <!-- throughput -->
    <Card title="Traffic" icon="activity" stale={sys.stale}>
      <div class="tp">
        <div><span class="tpl"><span class="dot" style="background:var(--accent)"></span>Down</span><span class="metric tpv">{rate(rx)}</span></div>
        <div><span class="tpl"><span class="dot" style="background:var(--good)"></span>Up</span><span class="metric tpv">{rate(tx)}</span></div>
      </div>
      <div class="chart">
        {#if pts.length >= 2}
          <AreaChart {series} height={120} format={axisRate} xLabel={hist.label} label="Network traffic" />
        {:else}
          <Skeleton h="120px" r="12px" />
        {/if}
      </div>
    </Card>

    <!-- speed test -->
    {#if has('speedtest')}
      <Card title="Speed test" icon="speedtest" meta={speed?.finished_ms && !speed.running ? ago(speed.finished_ms) : undefined}>
        <div class="gaugewrap">
          <SpeedGauge value={gauge.value} color={gauge.color} caption={gauge.caption} idle={gauge.idle} size={250} />
          {#if speed?.running}
            <div class="prog" aria-hidden="true"><span style="transform:scaleX({speed.progress})"></span></div>
          {/if}
        </div>
        <div class="results">
          <div>
            <span class="rl">Ping</span>
            <span class="rv num">{#if speed?.ping_ms != null}{Math.round(speed.ping_ms)}<small>ms</small>{:else}<span class="nil">–</span>{/if}</span>
            {#if speed?.jitter_ms != null}<span class="rs num">±{speed.jitter_ms.toFixed(1)} jitter</span>{/if}
          </div>
          <div class:live={speed?.phase === 'down'}>
            <span class="rl"><Icon name="arrow-down" size={12} stroke={2.6} /> Download</span>
            <span class="rv num">{#if speed?.down_mbps != null}{speed.down_mbps >= 100 ? Math.round(speed.down_mbps) : speed.down_mbps.toFixed(1)}<small>Mbps</small>{:else}<span class="nil">–</span>{/if}</span>
          </div>
          <div class:live={speed?.phase === 'up'}>
            <span class="rl"><Icon name="arrow-up" size={12} stroke={2.6} /> Upload</span>
            <span class="rv num">{#if speed?.up_mbps != null}{speed.up_mbps >= 100 ? Math.round(speed.up_mbps) : speed.up_mbps.toFixed(1)}<small>Mbps</small>{:else}<span class="nil">–</span>{/if}</span>
          </div>
        </div>
        {#if speed?.phase === 'error' && speed.error}
          <p class="verdict bad">{speed.error}</p>
        {:else if verdict}
          <p class="verdict">{verdict}</p>
        {/if}
        <div class="go">
          <Button
            variant={speed?.running ? 'gray' : 'filled'}
            full
            icon={speed?.running ? undefined : speed?.phase === 'done' ? 'refresh' : 'speedtest'}
            loading={starting}
            disabled={!!speed?.running || !n?.online}
            onclick={runSpeed}>{speed?.running ? (speed.phase === 'ping' ? 'Measuring latency…' : speed.phase === 'up' ? 'Testing upload…' : 'Testing download…') : speed?.phase === 'done' ? 'Test again' : 'Start test'}</Button>
          <span class="server">{speed?.server ? `Server: ${speed.server}` : 'Uses Cloudflare · about 20 seconds'}</span>
        </div>
      </Card>
    {/if}

    <!-- ping -->
    <Card title="Ping" icon="activity" tint="cool">
      <form
        class="pingform"
        onsubmit={(e) => {
          e.preventDefault();
          doPing();
        }}
      >
        <input class="field interactive-child" bind:value={host} placeholder="Host or IP" autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="url" enterkeyhint="go" aria-label="Host to ping" />
        <Button variant="tinted" loading={pinging} disabled={!host.trim()} onclick={() => doPing()}>Ping</Button>
      </form>
      <div class="quick">
        {#each quick as q (q.host)}
          <button class="qchip interactive-child" class:on={host === q.host} onclick={() => doPing(q.host)}>{q.label}</button>
        {/each}
      </div>
      {#if pingErr}
        <p class="pingerr"><Icon name="warning" size={14} stroke={2.2} /> {pingErr}</p>
      {:else if pingRes}
        <div class="pingres">
          <div class="pingsum">
            <div>
              <span class="metric pingavg" style="color:{pingRes.received ? latencyColor(pingRes.avg_ms) : 'var(--bad)'}">{pingRes.avg_ms != null ? Math.round(pingRes.avg_ms) : '–'}<small>ms</small></span>
              <span class="rs">average to {pingRes.ip && pingRes.ip !== pingRes.host ? `${pingRes.host} (${pingRes.ip})` : pingRes.host}</span>
            </div>
            <div class="pingmeta num">
              <span>min {pingRes.min_ms != null ? pingRes.min_ms.toFixed(1) : '–'}</span>
              <span>max {pingRes.max_ms != null ? pingRes.max_ms.toFixed(1) : '–'}</span>
              <span style="color:{pingRes.loss_pct > 0 ? 'var(--bad)' : 'var(--label-3)'}">{pingRes.loss_pct}% loss</span>
            </div>
          </div>
          <div class="pbars" role="img" aria-label="Reply times">
            {#each Array(pingRes.sent) as _, i (i)}
              {@const t = pingRes.times_ms[i]}
              <div class="pbar">
                {#if t != null}
                  <span class="pfill" style="transform:scaleY({Math.max(0.06, t / pingMax)});background:{latencyColor(t)};animation-delay:{i * 60}ms"></span>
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
    </Card>

    <!-- Wi-Fi -->
    {#if wifi && wifi.ssid}
      <ListGroup header="Wi-Fi">
        <ListRow title="Network" value={wifi.ssid} />
        {#if wifi.signal != null}<ListRow title="Signal" value="{wifi.signal}% · {signalWord}" />{/if}
        {#if wifi.band || wifi.channel}<ListRow title="Band" value={[wifi.band, wifi.channel ? `channel ${wifi.channel}` : null].filter(Boolean).join(' · ')} />{/if}
        {#if wifi.radio}<ListRow title="Standard" value={wifi.radio} />{/if}
        {#if wifi.rx_mbps || wifi.tx_mbps}<ListRow title="Link speed" value={linkSpeed(wifi.rx_mbps, wifi.tx_mbps)} />{/if}
        {#if wifi.auth}<ListRow title="Security" value={wifi.auth} />{/if}
        {#if wifi.bssid}<ListRow title="BSSID" value={wifi.bssid} mono onclick={() => copy(wifi.bssid, 'BSSID')} chevron={false} />{/if}
      </ListGroup>
    {/if}

    <!-- internet -->
    {#if n}
      <ListGroup header="Internet">
        <ListRow title="Public IP" value={n.public?.ip ?? n.public_ip ?? 'Unknown'} mono onclick={() => copy(n.public?.ip ?? n.public_ip, 'Public IP')} chevron={false} />
        {#if n.public?.country || n.public?.colo}<ListRow title="Location" value={[n.public.country, n.public.colo ? `via ${n.public.colo}` : null].filter(Boolean).join(' · ')} />{/if}
        {#if n.gateway}<ListRow title="Router" value={n.gateway} mono onclick={() => copy(n.gateway, 'Router address')} chevron={false} />{/if}
        {#if n.dns.length}<ListRow title="DNS" value={n.dns.slice(0, 2).join(', ')} mono />{/if}
      </ListGroup>
    {/if}

    <!-- interfaces -->
    {#if ifaces.length}
      <ListGroup header="Interfaces">
        {#each ifaces as i (i.name)}
          <ListRow
            title={i.name}
            subtitle={i.up ? (i.ipv4[0] ? ip4(i.ipv4[0]) : (i.description ?? 'Connected')) : 'Not connected'}
            value={i.default ? 'In use' : i.up && i.speed_mbps ? mbps(i.speed_mbps) : ''}
            icon={KIND[i.kind]?.icon ?? 'network'}
            iconTint={i.up ? (KIND[i.kind]?.tint ?? 'neutral') : 'neutral'}
            onclick={() => openIface(i)}
          />
        {/each}
      </ListGroup>
    {/if}

    <!-- wake on LAN -->
    {#if has('wol')}
      <ListGroup header="Wake on LAN" footer="Sends a magic packet so a sleeping PC, NAS or console on this network turns on.">
        {#snippet action()}
          <Button variant="plain" size="sm" icon="plus" onclick={() => openAdd()}>Add</Button>
        {/snippet}
        {#each saved as s (s.mac)}
          <ListRow title={s.name} subtitle={s.mac} icon="power" iconTint="good" onlongpress={() => removeSaved(s)}>
            {#snippet accessory()}
              <Button variant={woke === s.mac ? 'gray' : 'tinted'} size="sm" icon={woke === s.mac ? 'check' : undefined} loading={waking === s.mac} onclick={() => wake(s.mac, s.name)}>{woke === s.mac ? 'Sent' : 'Wake'}</Button>
            {/snippet}
          </ListRow>
        {:else}
          <ListRow title="No saved devices" subtitle="Add one, or pick from the devices below" icon="power" iconTint="neutral" onclick={() => openAdd()} />
        {/each}
      </ListGroup>

      <ListGroup header="On this network" footer={discovered.length ? 'Tap a device to save it for Wake on LAN.' : undefined}>
        {#snippet action()}
          <Button variant="plain" size="sm" icon="refresh" onclick={() => { devLoaded = false; loadDevices(); }}>Rescan</Button>
        {/snippet}
        {#if !devLoaded}
          {#each [0, 1, 2] as k (k)}<ListRow title=" "><Skeleton w="55%" h="14px" /></ListRow>{/each}
        {:else if devFailed}
          <ListRow title="Couldn't scan the network" subtitle="Pull down to try again" icon="warning" iconTint="warn" />
        {:else if !discovered.length}
          <ListRow title="No other devices seen yet" subtitle="Devices appear after they talk on the network" icon="devices" iconTint="neutral" />
        {:else}
          {#each discovered as d (d.mac)}
            <ListRow title={vendor(d.mac) ?? 'Unknown device'} subtitle="{d.ip} · {norm(d.mac)}" icon={d.ip === n?.gateway ? 'network' : 'devices'} iconTint={d.ip === n?.gateway ? 'accent' : 'neutral'} value={d.ip === n?.gateway ? 'Router' : ''} onclick={() => openAdd(d)} />
          {/each}
        {/if}
      </ListGroup>
    {/if}
  </div>
</Page>

<!-- interface detail -->
<Sheet bind:open={ifaceOpen} title={ifaceSel?.name ?? ''} subtitle={ifaceSel?.description ?? undefined} closeButton detents={['medium', 'large']}>
  {#if ifaceSel}
    {@const i = ifaceSel}
    <div class="sheet">
      <ListGroup>
        <ListRow title="Status" value={i.up ? (i.default ? 'Connected · in use' : 'Connected') : 'Not connected'} />
        {#if i.speed_mbps}<ListRow title="Link speed" value={mbps(i.speed_mbps)} />{/if}
        {#if i.mac}<ListRow title="MAC address" value={i.mac} mono onclick={() => copy(i.mac, 'MAC address')} chevron={false} />{/if}
      </ListGroup>
      {#if i.ipv4.length || i.ipv6.length}
        <ListGroup header="Addresses" footer="Tap to copy.">
          {#each i.ipv4 as a (a)}<ListRow title="IPv4" value={a} mono onclick={() => copy(ip4(a), 'IPv4 address')} chevron={false} />{/each}
          {#each i.ipv6 as a (a)}<ListRow title="IPv6" subtitle={a} onclick={() => copy(a.split('/')[0], 'IPv6 address')} chevron={false} />{/each}
          {#if i.gateway}<ListRow title="Gateway" value={i.gateway} mono onclick={() => copy(i.gateway, 'Gateway')} chevron={false} />{/if}
          {#each i.dns as d (d)}<ListRow title="DNS" value={d} mono onclick={() => copy(d, 'DNS server')} chevron={false} />{/each}
        </ListGroup>
      {:else}
        <EmptyState compact icon="network" title="No addresses" body={i.up ? 'This adapter is up but has no IP yet.' : 'Plug in a cable or connect to turn this adapter on.'} />
      {/if}
    </div>
  {/if}
</Sheet>

<!-- add WoL device -->
<Sheet bind:open={addOpen} title="Add device" closeButton>
  <form
    class="sheet"
    onsubmit={(e) => {
      e.preventDefault();
      saveDevice();
    }}
  >
    <label class="fl">
      <span>Name</span>
      <input class="field" bind:value={draftName} placeholder="Living room PC" autocomplete="off" />
    </label>
    <label class="fl">
      <span>MAC address</span>
      <input class="field mono" bind:value={draftMac} placeholder="AA:BB:CC:DD:EE:FF" autocapitalize="characters" autocomplete="off" spellcheck="false" />
      {#if draftMac && !macOk}<small class="bad">Six pairs of hex digits, e.g. 3C:22:FB:8E:19:A7</small>{/if}
    </label>
    <p class="hint">Wake on LAN has to be enabled in the device's BIOS or network adapter settings.</p>
    <Button variant="filled" full disabled={!macOk} onclick={saveDevice}>Save device</Button>
  </form>
</Sheet>

<style>
  .nil {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
    margin-top: var(--sp-3);
  }

  /* status */
  .status {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .disc {
    width: 56px;
    height: 56px;
    flex-shrink: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .disc.off {
    background: color-mix(in oklch, var(--bad) 16%, transparent);
    color: var(--bad);
  }
  .stext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .stext h2,
  .stext p {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .strip {
    display: grid;
    grid-template-columns: 1.15fr 0.8fr 1.15fr;
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .cell {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
    min-height: 44px;
    padding: 0;
    text-align: left;
    color: inherit;
    background: none;
    border: 0;
    font: inherit;
  }
  .cell:nth-child(2) {
    align-items: center;
  }
  .cell:nth-child(3) {
    align-items: flex-end;
    text-align: right;
  }
  button.cell:active {
    opacity: 0.5;
  }
  .cellv {
    font-size: var(--fs-subhead);
    font-weight: 500;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* throughput */
  .tp {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .tp > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tpl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .tpv {
    font-size: var(--fs-title2);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .chart {
    margin-top: var(--sp-3);
  }

  /* speed test */
  .gaugewrap {
    position: relative;
    padding-top: var(--sp-2);
  }
  .prog {
    position: absolute;
    left: 50%;
    bottom: 6px;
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
    background: var(--label-3);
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
    transition: opacity 200ms;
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
  .rv small,
  .pingavg small {
    font-size: 0.6em;
    margin-left: 2px;
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .live .rv {
    color: var(--accent);
  }
  .rs {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .verdict {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
    line-height: 1.4;
  }
  .verdict.bad {
    color: var(--bad);
  }
  .go {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
  .server {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  /* ping */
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
    outline: none;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .quick {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    flex-wrap: wrap;
  }
  .qchip {
    min-height: 32px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label-2);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition: transform 150ms var(--ease-out);
  }
  .qchip:active {
    transform: scale(0.95);
  }
  .qchip.on {
    background: var(--accent-soft);
    color: var(--accent);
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
  .pingres {
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .pingsum {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: var(--sp-3);
  }
  .pingsum > div:first-child {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .pingsum .rs {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pingavg {
    font-size: var(--fs-title1);
    line-height: 1.1;
  }
  .pingmeta {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .pbars {
    display: flex;
    gap: 6px;
    height: 44px;
    margin-top: var(--sp-3);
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

  /* sheets */
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .fl {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .fl > span {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .fl .field {
    flex: none;
  }
  .fl small.bad {
    color: var(--bad);
    font-size: var(--fs-caption1);
  }
  .hint {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
