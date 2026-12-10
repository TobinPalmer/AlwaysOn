<!--
  Network: connection status (Wi-Fi/Ethernet, signal, latency, IPs) with ONE AI "Diagnose" entry (the sheet
  asks for the symptom first), Wi-Fi network switching (known/nearby networks, prefer Ethernet), live
  throughput (5 min / 1 h / 24 h, scrubbable), a compact speed test with history and a nightly schedule,
  problem watches (automations), an on-demand ping burst (DNS timing + traceroute under "More tools"),
  live per-app bandwidth and data totals, and Wake on LAN (with LAN scan). Wi-Fi / Internet details
  and every interface live in a Details sheet opened from the Connection card.
  Params: `speedtest=run` starts a test; `diagnose=slow|broken|drop|offline|site|1` opens the diagnosis
  (1 = symptom picker; broken maps to drop/offline), `site=<host>` for the site symptom; `wifi=1` opens
  the Wi-Fi sheet; `details=1` opens Details; `wake=<mac>` wakes a device. The last diagnosis stays on the Connection card as a
  dismissible "Last check" row (localStorage) that reopens the stored result.
  Data: topics `network`, `network.speedtest`, `system`; GET /system/history, /network/speedtest,
  /network/wifi, /automations; the cards below fetch their own endpoints.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { LiveHistory, RANGES, type RangeKey } from './monitor/history.svelte.js';
  import { copyText, mbps, pref } from './monitor/util';
  import SpeedCard from './monitor/network/SpeedCard.svelte';
  import PingCard from './monitor/network/PingCard.svelte';
  import AppsCard from './monitor/network/AppsCard.svelte';
  import Diagnose, { type LastCheck, type Symptom } from './monitor/network/Diagnose.svelte';
  import WifiSheet from './monitor/network/WifiSheet.svelte';
  import WifiGlyph from './monitor/network/WifiGlyph.svelte';
  import { wifi as wifiStore, loadWifi, wifiSummary } from './monitor/network/wifi.svelte.js';
  import WolSection from './monitor/network/WolSection.svelte';
  import { axisBits, bitrate, findWatch, latencyColor, listAutomations, setWatch, type WatchKey } from './monitor/network/net';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import { caps } from '$lib/core/session.svelte.js';
  import type { Iface, IfaceKind, NetworkStatus, SpeedState, SystemSample } from '$lib/types/system';
  import type { Automation } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const net = topic<NetworkStatus>('network');
  const speedT = topic<SpeedState>('network.speedtest');
  const sys = topic<SystemSample>('system');
  const has = (c: string) => !caps.known || caps.has(c);

  // ------------------------------------------------------------------ throughput
  const rangePref = pref<RangeKey>('network.range', '5m');
  const range0: RangeKey = rangePref.get() in RANGES ? rangePref.get() : '5m';
  let range = $state<RangeKey>(range0);
  const hist = new LiveHistory(RANGES[range0].ms);
  function setRange(k: RangeKey) {
    range = k;
    rangePref.set(k);
    haptic('select');
    hist.setWindow(RANGES[k].ms);
  }
  $effect(() => {
    hist.load();
    loadSpeed();
    loadWifi();
    if (has('automations')) loadWatches();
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
  const ip4 = (cidr: string) => cidr.split('/')[0];
  const publicIp = $derived(n?.public?.ip ?? n?.public_ip ?? null);

  // system.net rates are bits/s
  const pts = $derived(hist.points);
  const series = $derived([
    { label: 'Down', values: pts.map((p) => p.rx_bps), color: 'var(--accent)' },
    { label: 'Up', values: pts.map((p) => p.tx_bps), color: 'var(--good)', fill: false },
  ]);
  const rx = $derived(sys.value ? sys.value.net.rx_bps : null);
  const tx = $derived(sys.value ? sys.value.net.tx_bps : null);
  const peak = $derived(pts.length ? Math.max(...pts.map((p) => p.rx_bps)) : null);

  // ------------------------------------------------------------------ speed test
  let speedInit = $state<SpeedState | null>(null);
  const speed = $derived(speedT.value ?? speedInit);
  async function loadSpeed() {
    if (!has('speedtest')) return;
    try {
      speedInit = await api.get<SpeedState>('/network/speedtest');
    } catch {
      /* first run: nothing yet */
    }
  }

  // ------------------------------------------------------------------ watches (automations)
  let autos = $state<Automation[] | null>(null);
  let watchBusy = $state<WatchKey | null>(null);
  const watchOn = (k: WatchKey) => (autos ? !!findWatch(autos, k)?.enabled : false);
  async function loadWatches() {
    try {
      autos = await listAutomations();
    } catch {
      autos = null;
    }
  }
  async function toggleWatch(k: WatchKey, on: boolean) {
    if (!autos || watchBusy) return;
    const before = autos;
    const cur = findWatch(autos, k);
    // optimistic
    if (cur) autos = autos.map((a) => (a.id === cur.id ? { ...a, enabled: on } : a));
    watchBusy = k;
    try {
      const res = await setWatch(before, k, on);
      if (res) autos = [...(autos ?? []).filter((a) => a.id !== res.id), res];
      haptic(on ? 'success' : 'light');
      toast.show(
        k === 'speedtest' ? (on ? 'Speed test scheduled nightly at 3 AM' : 'Nightly speed test off') : on ? "You'll be alerted when latency spikes" : 'Latency alerts off',
        { icon: on ? 'automation' : 'bell-off', duration: 2200 },
      );
    } catch (e) {
      autos = before;
      haptic('error');
      toast.error(e);
    } finally {
      watchBusy = null;
    }
  }

  // ------------------------------------------------------------------ diagnose
  // One entry point. Deep links keep working: `slow` → slow, legacy `broken` → offline when the PC is
  // offline (else drop), `1` → symptom picker.
  const diag0 = untrack(() => params.diagnose);
  const SYMPTOMS: readonly Symptom[] = ['slow', 'drop', 'offline', 'site'];
  const sym0: Symptom | null =
    diag0 === 'broken' ? (untrack(() => net.value)?.online === false ? 'offline' : 'drop') : SYMPTOMS.includes(diag0 as Symptom) ? (diag0 as Symptom) : null;
  let diagOpen = $state(!!sym0 || diag0 === '1');
  let diagSymptom = $state<Symptom | null>(sym0);
  function diagnose(s: Symptom | null) {
    diagRestore = null;
    diagSymptom = s;
    haptic('medium');
    diagOpen = true;
  }
  // the last finished diagnosis, kept across closes and visits
  const lastPref = pref<LastCheck | null>('network.lastcheck', null);
  let lastCheck = $state<LastCheck | null>(lastPref.get());
  let diagRestore = $state<LastCheck | null>(null);
  function saveCheck(r: LastCheck) {
    lastCheck = r;
    lastPref.set(r);
  }
  function reopenCheck() {
    if (!lastCheck) return;
    haptic('light');
    diagRestore = lastCheck;
    diagSymptom = null;
    diagOpen = true;
  }
  function dismissCheck() {
    haptic('light');
    lastCheck = null;
    lastPref.set(null);
  }
  /** re-render "2 h ago" once a minute */
  let clock = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (clock = Date.now()), 60e3);
    return () => clearInterval(t);
  });
  const LAST_SYM: Record<Symptom, string> = { slow: 'Slow', drop: 'Dropping', offline: 'No internet', site: 'Site' };

  // ------------------------------------------------------------------ Wi-Fi switching
  let wifiOpen = $state(untrack(() => params.wifi) === '1');
  function openWifi() {
    haptic('light');
    wifiOpen = true;
  }
  const wifiSub = $derived(wifiSummary());
  /** hide the switcher only when the PC has no Wi-Fi radio at all (501) and isn't on Wi-Fi */
  const showWifiRow = $derived(!(wifiStore.noAdapter && !onWifi));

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
  const ifaceIcon = (i: Iface): IconName => (/tailscale/i.test(`${i.name} ${i.description ?? ''}`) ? 'tailscale' : (KIND[i.kind]?.icon ?? 'network'));
  const ifaceStatus = (i: Iface) => (!i.up ? 'Not connected' : i.default || i.name === n?.default_interface ? 'In use' : 'Connected');
  /** "802.11be" → "Wi-Fi 7"; falls back to the adapter name ("Intel(R) Wi-Fi 7 BE200") */
  const STD: Record<string, string> = { be: 'Wi-Fi 7', ax: 'Wi-Fi 6', ac: 'Wi-Fi 5', n: 'Wi-Fi 4' };
  function wifiStd(radio: string | null | undefined, desc: string | null | undefined) {
    const r = /802\.11([a-z]+)/i.exec(radio ?? '')?.[1]?.toLowerCase();
    if (r && STD[r]) return r === 'ax' && /6 ?GHz/i.test(wifi?.band ?? '') ? 'Wi-Fi 6E' : STD[r];
    if (radio && /wi-?fi \d/i.test(radio)) return radio;
    return /wi-?fi \d+e?/i.exec(desc ?? '')?.[0] ?? null;
  }
  /** "1201" → "1.2 Gb/s", "866" → "866 Mb/s" (the shared formatter) */
  const link = (m: number | null | undefined) => (m == null ? null : mbps(m));
  /** one short line per adapter: Wi-Fi 6 · 5 GHz · 1.2 Gb/s; the adapter name and MAC live in the detail view */
  function ifaceSub(i: Iface): string | undefined {
    if (i.kind === 'wifi') {
      const live = i.up && (i.default || i.name === n?.default_interface || !!wifi?.ssid);
      const parts = [wifiStd(live ? wifi?.radio : null, i.description), live ? wifi?.band : null, i.up ? link(i.speed_mbps) : null];
      return parts.filter(Boolean).join(' \u00b7 ') || (i.up ? undefined : 'Wi-Fi');
    }
    const word = i.kind === 'ethernet' ? 'Wired' : i.kind === 'vpn' ? 'VPN' : i.kind === 'virtual' ? 'Virtual' : i.kind === 'cellular' ? 'Cellular' : null;
    if (!i.up) return word ?? undefined;
    return [word, i.kind === 'ethernet' ? link(i.speed_mbps) : null, i.ipv4[0] ? ip4(i.ipv4[0]) : null].filter(Boolean).join(' \u00b7 ') || undefined;
  }
  const ifaces = $derived(
    (n?.interfaces ?? []).filter((i) => i.kind !== 'loopback').slice().sort((a, b) => Number(b.default) - Number(a.default) || Number(b.up) - Number(a.up)),
  );
  // Details sheet: Wi-Fi, Internet and Interfaces; an interface pushes its own view inside the sheet
  let detailsOpen = $state(untrack(() => params.details) === '1');
  let ifaceSel = $state<Iface | null>(null);
  function openDetails() {
    haptic('light');
    ifaceSel = null;
    detailsOpen = true;
  }
  function openIface(i: Iface) {
    haptic('select');
    ifaceSel = i;
  }
  $effect(() => {
    if (!detailsOpen) ifaceSel = null;
  });
  const linkWord = $derived(!n ? 'Connection' : !n.online ? 'Connection' : onWifi ? 'Wi-Fi' : defIface?.kind === 'ethernet' ? 'Ethernet' : defIface?.kind === 'cellular' ? 'Cellular' : 'Connection');
  const wifiStdNow = $derived(wifiStd(wifi?.radio, defIface?.kind === 'wifi' ? defIface.description : null));
  async function copy(v: string | null | undefined, what: string) {
    if (!v) return;
    if (await copyText(v)) {
      haptic('success');
      toast.show(`${what} copied`, { icon: 'copy', duration: 1400 });
    }
  }
  // "1,201 / 864 Mb/s" — fits a row value where two full mbps() strings would truncate
  const linkSpeed = (r: number | null | undefined, t: number | null | undefined) => {
    const f = (v: number | null | undefined) => (v == null ? '–' : Math.round(v).toLocaleString());
    return r != null && t != null && Math.round(r) === Math.round(t) ? mbps(r) : `${f(r)} / ${f(t)} Mb/s`;
  };

  let apps = $state<AppsCard>();
  let wol = $state<WolSection>();
  async function refresh() {
    await Promise.all([hist.load(), loadSpeed(), loadWifi(), has('automations') ? loadWatches() : null, has('wol') ? wol?.load() : null]);
    apps?.refresh();
  }
</script>

<Page title="Network" subtitle={n ? (n.online ? (onWifi ? (n.ssid ?? wifi?.ssid ?? 'Wi-Fi') : (defIface?.description ?? defIface?.name ?? 'Connected')) : 'Offline') : undefined} onrefresh={refresh}>
  <div class="stack">
    <!-- status -->
    <!-- the SSID / adapter name is the page subtitle; the card says what kind of link it is -->
    <Card title={linkWord} icon={onWifi ? 'wifi' : 'ethernet'} tint={n && !n.online ? 'bad' : 'accent'} stale={net.stale}>
      {#if n}
        <div class="status">
          <div class="disc" class:off={!n.online}>
            {#if onWifi && n.online}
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
              <Icon name={n.online ? 'ethernet' : onWifi ? 'wifi-off' : 'network'} size={28} stroke={2} />
            {/if}
          </div>
          <div class="stext">
            <h2 class="t-title3">{!n.online ? 'Not connected' : onWifi ? (signalWord ? `${signalWord} signal` : 'Connected') : 'Connected by cable'}</h2>
            <p class="t-subhead t-secondary tnum">
              {#if !n.online}
                Your PC can't reach the internet.
              {:else if onWifi}
                {[signal != null ? `${signal}%` : null, wifi?.band, wifiStdNow].filter(Boolean).join(' \u00b7 ') || 'Wi-Fi'}
              {:else}
                {defIface?.speed_mbps ? `${mbps(defIface.speed_mbps)} link` : 'Wired'}
              {/if}
            </p>
          </div>
        </div>
        <div class="strip">
          <button class="cell" onclick={() => copy(n.local_ip, 'Local IP')} aria-label="Copy local IP">
            <span class="t-caption t-tertiary">Local IP</span>
            <span class="cellv tnum">{n.local_ip ?? '–'}</span>
          </button>
          <div class="cell">
            <span class="t-caption t-tertiary">Latency</span>
            <span class="cellv tnum" style="color:{latencyColor(n.latency_ms)}">{n.latency_ms == null ? '–' : `${Math.round(n.latency_ms)} ms`}</span>
          </div>
          <button class="cell" onclick={() => copy(publicIp, 'Public IP')} aria-label="Copy public IP">
            <span class="t-caption t-tertiary">Public IP</span>
            <span class="cellv tnum">{publicIp ?? '–'}</span>
          </button>
        </div>
        <div class="diag">
          <button class="dbtn" class:warn={!n.online} onclick={() => diagnose(n.online ? null : 'offline')}>
            <Icon name="sparkle" size={16} stroke={2.2} />
            <span>Diagnose</span>
          </button>
        </div>
        {#if lastCheck}
          {@const lc = lastCheck}
          <div class="lastc tone-{lc.tone}">
            <button class="lcm interactive-child" onclick={reopenCheck} aria-label="Last check: {lc.headline}, {ago(Math.min(lc.ts, clock))}. Open the result">
              <span class="lci"><Icon name={lc.tone === 'ok' ? 'check-circle' : lc.tone === 'warn' ? 'warning' : 'error'} size={16} stroke={2.2} /></span>
              <span class="lct">
                <span class="lcc num">Last check \u00b7 {LAST_SYM[lc.sym]} \u00b7 {ago(Math.min(lc.ts, clock))}</span>
                <span class="lch">{lc.headline}</span>
              </span>
              <Icon name="chevron-right" size={14} stroke={2.4} />
            </button>
            <button class="lcx interactive-child" onclick={dismissCheck} aria-label="Dismiss last check"><Icon name="close" size={14} stroke={2.4} /></button>
          </div>
        {/if}
        <div class="crows">
          {#if showWifiRow}
            <button class="crow interactive-child" onclick={openWifi} aria-label="Wi-Fi networks{wifiSub ? `, ${wifiSub}` : ''}">
              <span class="cri" class:muted={wifiStore.gone || wifiStore.data?.enabled === false}><WifiGlyph bars={wifiStore.gone || wifiStore.data?.enabled === false ? 0 : 4} size={17} stroke={2.4} /></span>
              <span class="crt">
                <span class="crn">Wi-Fi networks</span>
                {#if wifiSub}<span class="crs" class:warn={wifiStore.gone && !wifiStore.noAdapter}>{wifiSub}</span>{:else}<span class="crs"><Skeleton w="96px" h="11px" /></span>{/if}
              </span>
              <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
            </button>
          {/if}
          <button class="crow interactive-child" onclick={openDetails} aria-label="Connection details">
            <span class="cri"><Icon name="info" size={17} stroke={2.2} /></span>
            <span class="crt">
              <span class="crn">Details</span>
              <span class="crs tnum">{[n.gateway ? `Router ${n.gateway}` : null, ifaces.length ? `${ifaces.length} adapter${ifaces.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' \u00b7 ') || 'Router, DNS and adapters'}</span>
            </span>
            <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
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
        <div><span class="tpl"><span class="dot" style="background:var(--accent)"></span>Down</span><span class="metric tpv">{bitrate(rx)}</span></div>
        <div><span class="tpl"><span class="dot" style="background:var(--good)"></span>Up</span><span class="metric tpv">{bitrate(tx)}</span></div>
      </div>
      <div class="seg">
        <Segmented
          size="sm"
          label="Range"
          value={range}
          options={(Object.keys(RANGES) as RangeKey[]).map((k) => ({ value: k, label: RANGES[k].label }))}
          onchange={setRange}
        />
      </div>
      <div class="chart">
        {#if pts.length >= 2}
          <AreaChart {series} height={132} format={axisBits} xLabel={hist.label} label="Network traffic, {RANGES[range].title}" />
        {:else if hist.failed}
          <EmptyState compact icon="activity" title="No history" body="Live traffic appears here as it arrives." />
        {:else}
          <Skeleton h="132px" r="12px" />
        {/if}
      </div>
      <p class="hintline">
        <span>{peak ? `Peak ${bitrate(peak)}` : RANGES[range].title}</span>
      </p>
    </Card>

    <!-- speed test -->
    {#if has('speedtest')}
      <SpeedCard
        {speed}
        online={!!n?.online}
        autostart={params.speedtest === 'run'}
        scheduled={has('automations') && autos ? watchOn('speedtest') : null}
        onschedule={(on) => toggleWatch('speedtest', on)}
        ondiagnose={() => diagnose('slow')}
      />
    {/if}

    <!-- watches -->
    {#if has('automations') && autos}
      <ListGroup header="Watch for problems" footer="Runs as automations on your PC, even when this app is closed. Results land in Speed history and Timeline.">
        {#if has('speedtest')}
          <ListRow title="Nightly speed test" subtitle="3 AM · catches ISP slowdowns" icon="speedtest" iconTint="accent">
            {#snippet accessory()}
              <Switch checked={watchOn('speedtest')} disabled={watchBusy === 'speedtest'} label="Nightly speed test" onchange={(on) => toggleWatch('speedtest', on)} />
            {/snippet}
          </ListRow>
        {/if}
        <ListRow title="Latency spike alerts" subtitle="Over 100 ms for a minute" icon="bell" iconTint="warn">
          {#snippet accessory()}
            <Switch checked={watchOn('latency')} disabled={watchBusy === 'latency'} label="Latency spike alerts" onchange={(on) => toggleWatch('latency', on)} />
          {/snippet}
        </ListRow>
      </ListGroup>
    {/if}

    <!-- ping -->
    <PingCard gateway={n?.gateway ?? null} online={n?.online ?? true} />

    <!-- per-app bandwidth + totals -->
    <AppsCard bind:this={apps} />

    <!-- wake on LAN -->
    {#if has('wol')}
      <WolSection bind:this={wol} gateway={n?.gateway ?? null} wake={params.wake ?? null} />
    {/if}
  </div>
</Page>

<Diagnose
  bind:open={diagOpen}
  symptom={diagSymptom}
  site={params.site ?? null}
  net={n ?? null}
  {speed}
  canSpeedtest={has('speedtest')}
  onwifi={() => setTimeout(() => (wifiOpen = true), 320)}
  restore={diagRestore}
  onresult={saveCheck}
/>

<WifiSheet bind:open={wifiOpen} net={n ?? null} />

<!-- details: Wi-Fi, Internet, Interfaces (an interface pushes its own view) -->
<Sheet
  bind:open={detailsOpen}
  title={ifaceSel ? ifaceSel.name : 'Details'}
  subtitle={ifaceSel ? ifaceSub(ifaceSel) : undefined}
  closeButton
  detents={['large']}
>
  {#snippet leading()}
    {#if ifaceSel}
      <button class="back interactive-child" onclick={() => {
          haptic('light');
          ifaceSel = null;
        }} aria-label="Back to details">
        <Icon name="chevron-left" size={20} stroke={2.4} />
      </button>
    {/if}
  {/snippet}
  {#if ifaceSel}
    {@const i = ifaceSel}
    <div class="sheet">
      <ListGroup>
        <ListRow title="Status" value={ifaceStatus(i)} />
        {#if i.description}<ListRow title="Adapter" subtitle={i.description} />{/if}
        {#if i.kind === 'wifi' && i.up && wifi?.radio}<ListRow title="Standard" value="{wifiStd(wifi.radio, i.description) ?? wifi.radio} ({wifi.radio})" />{/if}
        {#if i.up && i.speed_mbps}<ListRow title="Link speed" value={mbps(i.speed_mbps)} />{/if}
        {#if i.kind === 'virtual' || i.kind === 'vpn'}<ListRow title="Type" value={i.kind === 'vpn' ? 'VPN tunnel' : 'Virtual adapter'} />{/if}
        {#if i.mac}<ListRow title="MAC address" value={i.mac} onclick={() => copy(i.mac, 'MAC address')} chevron={false} />{/if}
      </ListGroup>
      {#if (i.kind === 'virtual' || i.kind === 'vpn') && i.speed_mbps}
        <p class="note">Virtual adapters report a nominal link speed; your real speed is set by the physical connection.</p>
      {/if}
      {#if i.ipv4.length || i.ipv6.length}
        <ListGroup header="Addresses">
          {#each i.ipv4 as a (a)}<ListRow title="IPv4" value={a} onclick={() => copy(ip4(a), 'IPv4 address')} chevron={false} />{/each}
          {#each i.ipv6 as a (a)}<ListRow title="IPv6" subtitle={a} onclick={() => copy(a.split('/')[0], 'IPv6 address')} chevron={false} />{/each}
          {#if i.gateway}<ListRow title="Gateway" value={i.gateway} onclick={() => copy(i.gateway, 'Gateway')} chevron={false} />{/if}
          {#each i.dns as d (d)}<ListRow title="DNS" value={d} onclick={() => copy(d, 'DNS server')} chevron={false} />{/each}
        </ListGroup>
      {:else}
        <EmptyState compact icon="network" title="No addresses" body={i.up ? 'This adapter is up but has no IP yet.' : 'Plug in a cable or connect to turn this adapter on.'} />
      {/if}
    </div>
  {:else if n}
    <div class="sheet">
      <!-- network name and signal are on the card / page title; this is the rest -->
      {#if wifi && wifi.ssid}
        <ListGroup header="Wi-Fi">
          {#if wifi.band || wifi.channel}<ListRow title="Band" value={[wifi.band, wifi.channel ? `channel ${wifi.channel}` : null].filter(Boolean).join(' \u00b7 ')} />{/if}
          {#if wifi.radio}<ListRow title="Standard" value={wifiStdNow && wifiStdNow !== wifi.radio ? `${wifiStdNow} (${wifi.radio})` : wifi.radio} />{/if}
          {#if wifi.rx_mbps || wifi.tx_mbps}<ListRow title="Link speed" value={linkSpeed(wifi.rx_mbps, wifi.tx_mbps)} />{/if}
          {#if wifi.auth}<ListRow title="Security" value={wifi.auth} />{/if}
          {#if wifi.bssid}<ListRow title="BSSID" value={wifi.bssid} onclick={() => copy(wifi.bssid, 'BSSID')} chevron={false} />{/if}
        </ListGroup>
      {/if}
      <!-- public IP is in the card's strip -->
      {#if n.public?.country || n.public?.colo || n.gateway || n.dns.length}
        <ListGroup header="Internet">
          {#if n.public?.country || n.public?.colo}<ListRow title="Location" value={[n.public.country, n.public.colo ? `via ${n.public.colo}` : null].filter(Boolean).join(' \u00b7 ')} />{/if}
          {#if n.gateway}<ListRow title="Router" value={n.gateway} onclick={() => copy(n.gateway, 'Router address')} chevron={false} />{/if}
          {#if n.dns.length}<ListRow title="DNS" value={n.dns.slice(0, 2).join(', ')} />{/if}
        </ListGroup>
      {/if}
      {#if ifaces.length}
        <ListGroup header="Interfaces">
          {#each ifaces as i (i.name)}
            <ListRow
              title={i.name}
              subtitle={ifaceSub(i)}
              value={ifaceStatus(i)}
              icon={ifaceIcon(i)}
              iconTint={i.up ? (KIND[i.kind]?.tint ?? 'neutral') : 'neutral'}
              onclick={() => openIface(i)}
              chevron
            />
          {/each}
        </ListGroup>
      {/if}
    </div>
  {/if}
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
    margin-top: var(--sp-3);
  }
  .tnum {
    font-variant-numeric: tabular-nums;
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
    justify-content: center;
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
  button.cell {
    transition: opacity 150ms;
  }
  button.cell:active {
    opacity: 0.5;
  }
  .cellv {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .diag {
    display: grid;
    margin-top: var(--sp-3);
  }
  .dbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    min-height: 44px;
    padding: 0 var(--sp-2);
    border: 0;
    border-radius: var(--r-control);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    transition: transform 160ms var(--ease-out);
    -webkit-tap-highlight-color: transparent;
  }
  .dbtn span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dbtn :global(svg) {
    flex-shrink: 0;
  }
  .dbtn:active {
    transform: scale(0.96);
  }
  .dbtn.warn {
    background: color-mix(in oklch, var(--bad) 16%, transparent);
    color: var(--bad);
  }
  /* Wi-Fi networks + Details: two chevron rows at the foot of the card */
  .crows {
    display: flex;
    flex-direction: column;
    margin: var(--sp-3) calc(var(--card-pad) * -1) calc(var(--card-pad) * -1);
  }
  .crow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 6px var(--card-pad);
    border: 0;
    border-top: 0.5px solid var(--separator);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 150ms;
  }
  .crow:active {
    background: var(--fill);
  }
  .crow:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .cri {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .cri.muted {
    background: var(--fill);
    color: var(--label-3);
  }
  .crt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .crn {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .crs {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .crs.warn {
    color: var(--warn);
  }
  .chev {
    display: flex;
    flex-shrink: 0;
    color: var(--label-3);
  }
  .back {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-left: -10px;
    border: 0;
    background: none;
    color: var(--accent);
    -webkit-tap-highlight-color: transparent;
  }
  .back:active {
    opacity: 0.5;
  }

  /* last diagnosis */
  .lastc {
    display: flex;
    align-items: center;
    margin-top: var(--sp-3);
    border-radius: 12px;
    background: var(--fill);
    --lc: var(--good);
  }
  .lastc.tone-warn {
    --lc: var(--warn);
  }
  .lastc.tone-bad {
    --lc: var(--bad);
  }
  .lcm {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 6px 0 6px var(--sp-3);
    border: 0;
    background: none;
    color: var(--label-3);
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
  }
  .lcm:active {
    opacity: 0.55;
  }
  .lci {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 50%;
    background: color-mix(in oklch, var(--lc) 16%, transparent);
    color: var(--lc);
  }
  .lct {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .lcc {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lch {
    font-size: var(--fs-subhead);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lcx {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    border: 0;
    background: none;
    color: var(--label-3);
    -webkit-tap-highlight-color: transparent;
  }
  .lcx:active {
    opacity: 0.5;
  }
  .lcm:focus-visible,
  .lcx:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 12px;
  }
  .dbtn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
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
  .seg {
    margin-top: var(--sp-3);
  }
  .chart {
    margin-top: var(--sp-3);
  }
  .hintline {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    white-space: nowrap;
  }
  .hintline span:first-child {
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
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
  .note {
    margin: calc(var(--sp-2) * -1) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
