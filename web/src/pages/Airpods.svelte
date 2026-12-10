<!--
  Bluetooth: AirPods hero (L / R / case battery rings, ear detection, noise control), "Use for PC
  audio" with undo, Automatic Ear Detection (pause / resume PC media as the buds come out / go back
  in — client-side while this page is open, see media/airpods/earPause.svelte.ts), 24 h battery history + drain forecast + AI forecast, low-battery alerts, and the
  PC's other Bluetooth devices (connect / disconnect, auto-connect, forget, pair new).
  Params: ?sheet=pair opens the pairing sheet, ?device=<address|airpods> opens a device's details
  (add &sound=left|right|both to start Play Sound on the AirPods).
  Caps: `airpods` (hero), `bluetooth` (device list), `bluetooth_connect` (connect, pair, forget).
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { topic, hub } from '$lib/core/live.svelte.js';
  import { api, ApiError } from '$lib/core/api';
  import { ago } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps, session } from '$lib/core/session.svelte.js';
  import type { AudioState, MediaState } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';
  import { shortName } from './media/audio';
  import NoiseControl from './media/airpods/NoiseControl.svelte';
  import BatteryHistory from './media/airpods/BatteryHistory.svelte';
  import DeviceSheet from './media/airpods/DeviceSheet.svelte';
  import PairSheet from './media/airpods/PairSheet.svelte';
  import BatteryLevel from './media/airpods/BatteryLevel.svelte';
  import { earPause } from './media/airpods/earPause.svelte.js';
  import { iconFor, isPods, kindLabel, lastConnected } from './media/airpods/device';
  import type { Alerts, Anc, BtTopic, Device, Pods } from './media/airpods/types';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const hasPods = $derived(has('airpods'));
  const hasBt = $derived(has('bluetooth'));
  const canConnect = $derived(has('bluetooth_connect'));
  /** pair / forget / auto-connect (new endpoints; also gated on `bluetooth_connect`) */
  let manageUnsupported = $state(false);
  const canManage = $derived(canConnect && !manageUnsupported);

  const pt = topic<Pods>('airpods');
  const bt = topic<BtTopic>('bluetooth');
  const at = topic<AudioState>('audio');
  const mt = topic<MediaState>('media');
  const pods = $derived<Pods | null>(pt.value ?? bt.value?.airpods ?? null);
  const devices = $derived<Device[]>(bt.value?.devices ?? []);
  const audio = $derived(at.value);
  const media = $derived(mt.value);
  /** "Midnight City · M83" — or which app is paused */
  const nowPlaying = $derived.by(() => {
    const m = media;
    if (!m?.active || !m.title) return 'Nothing playing on your PC';
    const what = m.artist ? `${m.title} · ${m.artist}` : m.title;
    return m.playing ? what : `Paused · ${what}`;
  });
  const pcName = $derived(session.info?.name || session.info?.hostname || 'your PC');
  const offline = $derived(hub.status === 'offline' || hub.status === 'reconnecting');
  const stale = $derived(offline || (pt.value != null && pt.stale && bt.stale));

  const podsDevice = $derived(devices.find(isPods) ?? null);
  let alerts = $state<Alerts | null>(null);
  let alertsUnsupported = $state(false);
  /** the AirPods get the hero; the list shows everything else */
  const showHero = $derived(hasPods && (pods != null || podsDevice != null));
  const others = $derived(showHero ? devices.filter((d) => d !== podsDevice) : devices);
  const connectedCount = $derived(devices.filter((d) => d.connected).length);

  // ------------------------------------------------------------------ battery rings
  type Bud = { key: 'left' | 'right' | 'case'; label: string; percent: number | null; charging: boolean };
  const buds = $derived.by<Bud[]>(() => {
    if (!pods?.connected) return [];
    const out: Bud[] = [];
    for (const [key, label] of [['left', 'Left'], ['right', 'Right'], ['case', 'Case']] as const) {
      const b = pods[key];
      if (b) out.push({ key, label, percent: b.percent, charging: b.charging });
    }
    return out;
  });
  const threshold = $derived(alerts?.low_battery.enabled ? alerts.low_battery.threshold : 20);
  const budLow = $derived.by(() => {
    if (!pods?.connected) return null;
    const ear = [pods.left, pods.right].filter((b) => b && b.percent != null && !b.charging) as { percent: number }[];
    const min = pods.min_percent ?? (ear.length ? Math.min(...ear.map((b) => b.percent)) : null);
    return min != null && min < threshold ? min : null;
  });
  const ringColor = (b: Bud) =>
    b.charging ? 'var(--good)' : b.percent == null ? 'var(--label-4)' : b.percent < 10 ? 'var(--bad)' : b.percent < threshold ? 'var(--warn)' : 'var(--good)';

  // ------------------------------------------------------------------ PC audio output
  const podsOut = $derived(audio?.devices.find((d) => /airpods/i.test(d.name)) ?? null);
  const fallbackOut = $derived(audio?.devices.find((d) => !/airpods/i.test(d.name)) ?? null);
  const currentOut = $derived(audio?.devices.find((d) => d.default) ?? null);
  let outBusy = $state(false);

  async function setOutput(id: string, opts: { undo?: string } = {}) {
    if (!audio || outBusy) return;
    const target = audio.devices.find((d) => d.id === id);
    if (!target) return;
    const prev = audio.devices.find((d) => d.default) ?? null;
    outBusy = true;
    const before = audio.devices;
    at.patch((v) => ({ ...v, devices: before.map((d) => ({ ...d, default: d.id === id })) }));
    try {
      await api.post('/audio/device', { id });
      haptic('success');
      if (opts.undo !== undefined && prev && prev.id !== id) {
        toast.undo(`PC audio now plays on ${shortName(target.name)}`, () => setOutput(prev.id), { icon: /airpods/i.test(target.name) ? 'airpods' : 'speaker' });
      }
    } catch (e) {
      at.patch((v) => ({ ...v, devices: before }));
      haptic('error');
      toast.error(e, { action: { label: 'Retry', run: () => setOutput(id, opts) }, duration: 6000 });
    } finally {
      outBusy = false;
    }
  }
  function usePods(on: boolean) {
    const target = on ? podsOut : fallbackOut;
    // the switch tap already gave iOS its native tick; this adds the heavier "route changed" thump
    haptic('medium', true);
    if (target) setOutput(target.id, { undo: '' });
  }
  /** PC audio row copy: always the current state and what it means */
  const outName = $derived(currentOut ? shortName(currentOut.name) : 'another output');
  const pcAudioSub = $derived(podsOut?.default ? 'Calls, games and music play on your AirPods' : `On ${outName} · AirPods are idle`);

  // ------------------------------------------------------------------ automatic ear detection
  const ear = earPause();
  /** the PC can pause / resume its media and the buds report ear detection */
  const earAvail = $derived(has('media') && pods?.connected === true && pods.in_ear != null);
  $effect(() => {
    ear.observe({ pods, playing: media?.playing, routed: podsOut?.default });
  });

  // ------------------------------------------------------------------ noise control
  const ancSupported = $derived(pods?.connected === true && pods.anc != null);
  function patchPods(fn: (p: Pods) => Pods) {
    if (pt.value) pt.patch(fn);
    if (bt.value?.airpods) bt.patch((v) => ({ ...v, airpods: v.airpods ? fn(v.airpods) : v.airpods }));
  }
  let ancSeq = 0;
  async function setAnc(mode: Anc) {
    const before = pods?.anc ?? null;
    const seq = ++ancSeq;
    patchPods((p) => ({ ...p, anc: mode }));
    try {
      const r = await api.post<{ ok: boolean; anc: Anc }>('/airpods/anc', { mode });
      if (seq === ancSeq && r?.anc) patchPods((p) => ({ ...p, anc: r.anc }));
    } catch (e) {
      if (seq !== ancSeq) return;
      patchPods((p) => ({ ...p, anc: before }));
      haptic('error');
      toast.error(e, { action: { label: 'Retry', run: () => setAnc(mode) }, duration: 6000 });
    }
  }

  // ------------------------------------------------------------------ ear detection / in use
  /** matches the "Use for PC Audio" switch: idle while the PC plays elsewhere (drives text + dot) */
  const idle = $derived(podsOut != null && !podsOut.default);
  /** audio from the PC is reaching the buds right now (green dot) */
  const streaming = $derived(!idle && !!pods?.in_use);
  const earLine = $derived.by(() => {
    if (!pods?.connected) return '';
    const e = pods.in_ear;
    const where = !e ? '' : e.left && e.right ? 'In both ears' : e.left ? 'In your left ear' : e.right ? 'In your right ear' : 'Out of your ears';
    const state = idle ? (where ? 'Idle' : 'Connected · Idle') : streaming ? 'Playing from PC' : podsOut ? 'PC audio' : 'Connected to your PC';
    return where ? `${where} · ${state}` : state;
  });

  // ------------------------------------------------------------------ connect / disconnect
  let busy = $state<Record<string, 'connect' | 'disconnect' | 'forget'>>({});
  function setBusy(a: string, v: 'connect' | 'disconnect' | 'forget' | null) {
    const { [a]: _, ...rest } = busy;
    busy = v ? { ...rest, [a]: v } : rest;
  }
  async function setConnected(d: Device, on: boolean) {
    if (busy[d.address]) return;
    setBusy(d.address, on ? 'connect' : 'disconnect');
    try {
      await api.post(on ? '/bluetooth/connect' : '/bluetooth/disconnect', { address: d.address }, { timeoutMs: 20_000 });
      haptic('success');
      if (!on) toast.show(`Disconnected ${d.name}`, { icon: iconFor(d) });
      await reload();
    } catch (e) {
      haptic('error');
      toast.error(e, { action: { label: 'Retry', run: () => setConnected(d, on) }, duration: 6000 });
    } finally {
      setBusy(d.address, null);
    }
  }

  const unsupportedErr = (e: unknown) => e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 501);

  // ------------------------------------------------------------------ auto-connect
  async function setAutoConnect(d: Device, on: boolean) {
    const patch = (v: boolean) => bt.patch((t) => ({ ...t, devices: t.devices.map((x) => (x.address === d.address ? { ...x, auto_connect: v } : x)) }));
    patch(on);
    try {
      await api.put(`/bluetooth/devices/${encodeURIComponent(d.address)}`, { auto_connect: on });
    } catch (e) {
      patch(!on);
      haptic('error');
      if (unsupportedErr(e)) {
        manageUnsupported = true;
        toast.warning('This PC can’t manage Bluetooth devices remotely yet.');
      } else toast.error(e, { action: { label: 'Retry', run: () => setAutoConnect(d, on) } });
    }
  }

  // ------------------------------------------------------------------ forget
  async function forget(d: Device) {
    setBusy(d.address, 'forget');
    const before = bt.value?.devices ?? [];
    try {
      await api.post('/bluetooth/forget', { address: d.address }, { timeoutMs: 15_000 });
      bt.patch((t) => ({ ...t, devices: t.devices.filter((x) => x.address !== d.address) }));
      detailOpen = false;
      toast.show(`${d.name} was removed from ${pcName}`, { icon: 'trash' });
      await reload();
    } catch (e) {
      bt.patch((t) => ({ ...t, devices: before }));
      haptic('error');
      if (unsupportedErr(e)) {
        manageUnsupported = true;
        toast.warning('Forget it in Windows Settings › Bluetooth & devices — this PC can’t do it remotely yet.');
      } else toast.error(e, { action: { label: 'Retry', run: () => forget(d) } });
    } finally {
      setBusy(d.address, null);
    }
  }

  // ------------------------------------------------------------------ detail sheet
  let detailAddr = $state<string | null>(null);
  let detailOpen = $state(false);
  const detail = $derived(detailAddr ? (devices.find((d) => d.address === detailAddr) ?? null) : null);
  function openDetail(d: Device) {
    detailAddr = d.address;
    detailOpen = true;
  }

  // ------------------------------------------------------------------ pairing
  let pairOpen = $state(false);
  async function paired(d: Device) {
    if (d?.address) bt.patch((t) => (t.devices.some((x) => x.address === d.address) ? t : { ...t, devices: [...t.devices, d] }));
    await reload();
  }

  // deep links: ?sheet=pair, ?device=<address|airpods>
  let linked = false;
  $effect(() => {
    if (params.sheet === 'pair') pairOpen = true;
  });
  $effect(() => {
    if (linked || !params.device || !devices.length) return;
    const d = params.device === 'airpods' ? podsDevice : devices.find((x) => x.address.toLowerCase() === params.device.toLowerCase());
    if (d) openDetail(d);
    linked = true;
  });

  // ------------------------------------------------------------------ low-battery alerts
  async function loadAlerts() {
    try {
      alerts = await api.get<Alerts>('/bluetooth/alerts');
    } catch (e) {
      if (unsupportedErr(e)) alertsUnsupported = true;
    }
  }
  let alertTimer: ReturnType<typeof setTimeout> | undefined;
  async function saveAlerts(next: Alerts['low_battery'], before: Alerts['low_battery'], debounce = 0) {
    alerts = { low_battery: next };
    clearTimeout(alertTimer);
    const run = async () => {
      try {
        const r = await api.put<Alerts>('/bluetooth/alerts', { low_battery: next });
        if (r?.low_battery && alerts?.low_battery === next) alerts = r;
      } catch (e) {
        alerts = { low_battery: before };
        haptic('error');
        toast.error(e, { action: { label: 'Retry', run: () => saveAlerts(next, before) } });
      }
    };
    if (debounce) alertTimer = setTimeout(run, debounce);
    else await run();
  }
  let thresholdBefore: Alerts['low_battery'] | null = null;
  function setThreshold(v: number) {
    if (!alerts) return;
    thresholdBefore ??= alerts.low_battery;
    const before = thresholdBefore;
    saveAlerts({ ...alerts.low_battery, threshold: v }, before, 600);
    clearTimeout(thresholdReset);
    thresholdReset = setTimeout(() => (thresholdBefore = null), 700);
  }
  let thresholdReset: ReturnType<typeof setTimeout> | undefined;

  // ------------------------------------------------------------------ refresh / load
  let scanning = $state(false);
  let loadError = $state<string | null>(null);
  async function reload() {
    const [b, p] = await Promise.allSettled([hasBt ? api.get<BtTopic>('/bluetooth') : Promise.reject(null), hasPods ? api.get<Pods>('/airpods') : Promise.reject(null)]);
    if (b.status === 'fulfilled') hub.inject('bluetooth', b.value);
    if (p.status === 'fulfilled') hub.inject('airpods', p.value);
    if (b.status === 'rejected' && p.status === 'rejected' && !bt.value && !pt.value) {
      const e = (b.reason ?? p.reason) as unknown;
      loadError = e instanceof ApiError && e.offline ? 'Can’t reach your PC right now.' : e instanceof Error ? e.message : 'Couldn’t load Bluetooth devices.';
    } else loadError = null;
  }
  async function refresh() {
    scanning = true;
    try {
      const b = await api.post<BtTopic>('/bluetooth/refresh', {}, { timeoutMs: 15_000 }).catch(() => null);
      if (b?.devices) hub.inject('bluetooth', b);
      await Promise.all([reload(), loadAlerts()]);
      historyKey++;
    } finally {
      scanning = false;
    }
  }
  $effect(() => {
    if (bt.value == null && pt.value == null) reload();
    loadAlerts();
  });

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });
  const updated = $derived(bt.value?.updated_ms ? `Updated ${ago(bt.value.updated_ms, now)}` : '');

  // ------------------------------------------------------------------ device rows
  let historyKey = $state(0);
  let historyUnsupported = $state(false);
  function subtitleFor(d: Device) {
    const b = busy[d.address];
    if (b === 'connect') return 'Connecting…';
    if (b === 'disconnect') return 'Disconnecting…';
    if (b === 'forget') return 'Forgetting…';
    if (!d.connected) return lastConnected(d.last_connected_ms, now) ?? (d.auto_connect ? 'Not connected · Connects automatically' : 'Not connected');
    if (d.charging) return 'Connected · Charging';
    if (d.battery == null) return 'Connected';
    return d.battery < threshold ? 'Connected · Charge soon' : 'Connected';
  }
  function menuFor(d: Device): MenuItem[] {
    const items: MenuItem[] = [];
    if (canConnect) items.push(d.connected ? { label: 'Disconnect', icon: 'bluetooth', run: () => setConnected(d, false) } : { label: 'Connect', icon: 'bluetooth', run: () => setConnected(d, true) });
    if (canManage && d.auto_connect !== undefined) items.push({ label: 'Connect Automatically', icon: 'refresh', checked: !!d.auto_connect, run: () => setAutoConnect(d, !d.auto_connect) });
    items.push({ label: 'Details', icon: 'info', run: () => openDetail(d) });
    if (canManage) items.push({ label: 'Forget This Device…', icon: 'trash', destructive: true, run: () => openDetail(d) });
    return items;
  }

  const podsLive = $derived({ left: pods?.left?.percent ?? null, right: pods?.right?.percent ?? null, case: pods?.case?.percent ?? null });
  const aiData = $derived({ left: podsLive.left, right: podsLive.right, case: podsLive.case, case_charging: pods?.case?.charging, in_ear: pods?.in_ear, threshold });

  const loading = $derived(pt.value == null && bt.value == null && !loadError);
  const unsupported = $derived(caps.known && !caps.has('airpods') && !caps.has('bluetooth'));
  const subtitle = $derived(connectedCount ? `${connectedCount} device${connectedCount === 1 ? '' : 's'} connected` : bt.value ? 'No devices connected' : undefined);
</script>

{#snippet deviceRow(d: Device)}
  {@const b = busy[d.address]}
  <ContextMenu items={menuFor(d)} title={d.name}>
    <ListRow
      title={d.name}
      subtitle={subtitleFor(d)}
      icon={iconFor(d)}
      iconTint={d.connected ? (d.battery != null && d.battery < threshold && !d.charging ? 'warn' : 'accent') : 'neutral'}
      onclick={() => (!d.connected && canConnect && !b ? setConnected(d, true) : openDetail(d))}
      chevron={d.connected && !b}
      haptic="light"
    >
      {#snippet accessory()}
        {#if b}
          <Spinner size={18} />
        {:else if d.connected && d.battery != null}
          <BatteryLevel percent={d.battery} charging={!!d.charging} {threshold} label="{d.name} battery {d.battery}%{d.charging ? ', charging' : ''}" />
        {:else if !d.connected && canConnect}
          <span class="connect">Connect</span>
        {/if}
      {/snippet}
    </ListRow>
  </ContextMenu>
{/snippet}

<Page title="Bluetooth" {subtitle} onrefresh={refresh}>
  {#snippet actions()}
    {#if hasBt && canManage}
      <Button variant="plain" icon="plus" round label="Pair new device" onclick={() => (pairOpen = true)} />
    {:else}
      <Button variant="plain" icon="refresh" round label="Refresh" loading={scanning} onclick={refresh} />
    {/if}
  {/snippet}

  {#if unsupported}
    <EmptyState icon="bluetooth" title="Bluetooth isn’t available" body="This PC doesn’t report Bluetooth devices to AlwaysOn." />
  {:else if loadError && !bt.value && !pt.value}
    <EmptyState icon={offline ? 'wifi-off' : 'warning'} tone="warn" title={offline ? 'Your PC is offline' : 'Couldn’t load Bluetooth'} body={loadError} action={{ label: 'Try Again', onclick: () => reload() }} />
  {:else if loading}
    <section class="hero" aria-busy="true">
      <div class="rings">
        {#each [0, 1, 2] as i (i)}<Skeleton w="76px" h="76px" r="50%" />{/each}
      </div>
      <Skeleton w="140px" h="20px" />
      <Skeleton w="200px" h="14px" />
      <Skeleton h="62px" r="14px" />
    </section>
    <ListGroup header="My devices">
      <div class="skel"><Skeleton lines={3} /></div>
    </ListGroup>
  {:else}
    {#if stale}
      <p class="stale-banner"><Icon name="wifi-off" size={14} /> Showing the last known status — your PC is offline.</p>
    {/if}

    <!-- ------------------------------------------------------------ AirPods hero -->
    {#if showHero}
      <section class="hero" class:off={!pods?.connected} class:dim={stale}>
        {#if pods?.connected}
          <div class="rings" role="group" aria-label="{pods.name ?? 'AirPods'} battery">
            {#each buds as b (b.key)}
              <div class="bud">
                <Ring value={(b.percent ?? 0) / 100} size={76} stroke={6} color={ringColor(b)} label="{b.label} {b.percent ?? 'unknown'}%{b.charging ? ', charging' : ''}">
                  <span class="pct">
                    {#if b.percent == null}–{:else}<NumberRoll value={b.percent} /><small>%</small>{/if}
                  </span>
                </Ring>
                <span class="lbl">
                  {#if b.charging}<span class="bolt"><Icon name="bolt" size={12} stroke={2.4} /></span>{/if}
                  {b.label}
                </span>
              </div>
            {/each}
          </div>
          <Pressable class="name" label="{pods.name ?? 'AirPods'} details" onclick={() => podsDevice && openDetail(podsDevice)} haptic="light">
            <h2>{pods.name ?? 'AirPods'} <span class="info"><Icon name="chevron-right" size={16} stroke={2.4} /></span></h2>
            <p class="status"><span class="live-dot" class:idle={!streaming} aria-hidden="true"></span>{earLine}</p>
          </Pressable>

          {#if ancSupported && pods.anc}
            <NoiseControl value={pods.anc} disabled={stale} onchange={setAnc} />
          {:else}
            <p class="foot">Noise control isn’t available from this PC yet — change it on your iPhone.</p>
          {/if}

          {#if budLow != null}
            <p class="hint warn"><Icon name="battery" size={16} /> Buds are at {budLow}% — pop them in the case soon.</p>
          {/if}
        {:else}
          <div class="glyph"><Icon name="airpods" size={44} stroke={1.5} /></div>
          <div class="name static">
            <h2>{pods?.name ?? podsDevice?.name ?? 'AirPods'} not connected</h2>
            <p class="status">{pods?.error ?? 'Open the case near your PC, then connect.'}</p>
          </div>
          {#if podsDevice && canConnect}
            <Button icon="bluetooth" loading={busy[podsDevice.address] === 'connect'} onclick={() => podsDevice && setConnected(podsDevice, true)}>Connect to {pcName}</Button>
          {:else if !podsDevice}
            <p class="hint">Pair your AirPods with this PC first.</p>
          {/if}
        {/if}
      </section>
    {/if}

    <!-- ------------------------------------------------------------ PC audio -->
    {#if pods?.connected && (podsOut || earAvail)}
      <ListGroup>
        {#if podsOut}
          <ListRow title="Use for PC Audio" icon="volume" iconTint={podsOut.default ? 'accent' : 'neutral'} subtitle={pcAudioSub}>
            {#snippet accessory()}
              <Switch checked={podsOut.default} disabled={outBusy || (audio != null && audio.can_switch === false)} label="Use AirPods for PC audio" onchange={(v: boolean) => usePods(v)} />
            {/snippet}
          </ListRow>
        {/if}
        {#if earAvail}
          <ListRow title="Automatic Ear Detection" icon="airpods" iconTint={ear.enabled ? 'accent' : 'neutral'} subtitle="Pause PC audio when you take them out">
            {#snippet accessory()}
              <Switch checked={ear.enabled} label="Automatic ear detection: pause PC audio when you take your AirPods out" onchange={(v: boolean) => ear.set(v)} />
            {/snippet}
          </ListRow>
        {/if}
      </ListGroup>
      {#if podsOut && audio && audio.can_switch === false}
        <p class="note">This PC can’t switch outputs remotely.</p>
      {/if}
    {/if}
    {#if pods?.connected && podsOut}
      <ListGroup>
        <ListRow
          title="Now Playing"
          subtitle={nowPlaying}
          icon="music"
          iconTint={media?.playing ? 'accent' : 'neutral'}
          to="media"
          chevron
        />
      </ListGroup>
    {/if}

    <!-- ------------------------------------------------------------ battery history -->
    {#if pods?.connected && podsDevice && !historyUnsupported}
      <div class="battery-card">
      <Card title="Battery" icon="battery" tint="good" meta="Last 24 hours" ai={{ topic: 'bluetooth.battery', title: 'AirPods battery', data: aiData }} stale={stale}>
        {#key historyKey}
          <BatteryHistory address={podsDevice.address} mode="pods" name={pods.name ?? 'AirPods'} live={podsLive} threshold={alerts?.low_battery.enabled ? alerts.low_battery.threshold : null} ai onunsupported={() => (historyUnsupported = true)} />
        {/key}
      </Card>
      </div>
    {/if}

    <!-- ------------------------------------------------------------ alerts -->
    {#if alerts && !alertsUnsupported}
      {@const lb = alerts.low_battery}
      <ListGroup header="Notifications" footer={lb.enabled ? `Get a notification on this iPhone when your AirPods or any device drops below ${lb.threshold}%.` : 'Low-battery notifications are off.'}>
        <ListRow title="Low Battery Alerts" icon="bell" iconTint="bad">
          {#snippet accessory()}
            <Switch checked={lb.enabled} label="Low battery alerts" onchange={(v: boolean) => saveAlerts({ ...lb, enabled: v }, lb)} />
          {/snippet}
        </ListRow>
        {#if lb.enabled}
          <ListRow title="Alert Below" icon="battery" iconTint="warn">
            {#snippet accessory()}
              <Stepper label="Alert threshold" value={lb.threshold} min={5} max={50} step={5} unit="%" onchange={setThreshold} />
            {/snippet}
          </ListRow>
        {/if}
      </ListGroup>
    {/if}

    <!-- ------------------------------------------------------------ devices -->
    {#if hasBt}
      {#if others.length || canManage}
        <ListGroup
          header={showHero ? 'Other devices' : 'My devices'}
          footer={canConnect ? updated : `${updated}${updated ? ' · ' : ''}Connecting from your phone isn’t supported on this PC.`}
        >
          {#each others as d (d.address)}{@render deviceRow(d)}{/each}
          {#if canManage}
            <ListRow title="Pair New Device…" icon="plus" iconTint="none" onclick={() => (pairOpen = true)} haptic="light" />
          {/if}
        </ListGroup>
      {:else if !showHero}
        <EmptyState compact icon="bluetooth" title="No paired devices" body="Pair devices in Windows Settings › Bluetooth & devices and they’ll show up here." />
      {/if}
    {/if}
  {/if}
</Page>

<DeviceSheet
  bind:open={detailOpen}
  device={detail}
  {pods}
  autoplay={params.sound === 'left' || params.sound === 'right' || params.sound === 'both' ? params.sound : null}
  busy={detail ? (busy[detail.address] ?? null) : null}
  {canConnect}
  {canManage}
  threshold={alerts?.low_battery.enabled ? alerts.low_battery.threshold : null}
  {pcName}
  onconnect={(d, on) => setConnected(d, on)}
  onforget={(d) => forget(d)}
  onautoconnect={(d, on) => setAutoConnect(d, on)}
/>

{#if canManage}
  <PairSheet bind:open={pairOpen} onpaired={paired} />
{/if}

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-4);
    padding: var(--sp-5) var(--sp-4);
    margin-bottom: var(--sp-5);
    background: var(--surface);
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .hero.dim {
    opacity: 0.6;
  }
  .rings {
    display: flex;
    justify-content: center;
    gap: var(--sp-5);
  }
  .bud {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
  }
  .pct {
    display: inline-flex;
    align-items: baseline;
    font-family: var(--font-rounded);
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label);
  }
  .pct small {
    font-size: var(--fs-caption2);
    color: var(--label-2);
    margin-left: 1px;
  }
  .lbl {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bolt {
    display: inline-flex;
    color: var(--good);
  }
  .hero :global(.name) {
    display: flex;
    flex-direction: column;
    align-items: center;
    border-radius: var(--r-control);
    padding: 2px var(--sp-3);
  }
  .hero h2 {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .info {
    display: inline-flex;
    color: var(--label-3);
  }
  .status {
    margin: 4px 0 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .live-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--good);
  }
  .live-dot.idle {
    background: var(--label-3);
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 84px;
    height: 84px;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-3);
  }
  .foot {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .hint {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .hint.warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .note {
    margin: calc(var(--sp-3) * -1) var(--sp-4) var(--sp-5);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .stale-banner {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 var(--sp-1) var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  /* iOS grouped spacing: ~35px from the card to the next section's header text */
  .battery-card {
    margin-bottom: 27px; /* + header's own padding ≈ 35px iOS grouped gap */
  }
  .skel {
    padding: var(--sp-4);
  }
  .connect {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
</style>
