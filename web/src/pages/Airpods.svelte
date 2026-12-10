<!--
  AirPods & Bluetooth: L / R / case battery rings, "use for PC audio", and the PC's paired
  Bluetooth devices with connect / disconnect (gated on the `bluetooth_connect` capability).
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { topic, hub } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { ago } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import type { AudioState } from '$lib/types/desktop';
  import type { AirPodsTopic, BluetoothDevice, BluetoothTopic } from '$lib/types/extras';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canConnect = $derived(has('bluetooth_connect'));

  const pt = topic<AirPodsTopic>('airpods');
  const bt = topic<BluetoothTopic>('bluetooth');
  const at = topic<AudioState>('audio');
  const pods = $derived(pt.value ?? bt.value?.airpods ?? null);
  const devices = $derived(bt.value?.devices ?? []);
  const audio = $derived(at.value);

  const isPods = (d: { name: string }) => /airpods/i.test(d.name);
  const podsDevice = $derived(devices.find(isPods) ?? null);
  const others = $derived(devices.filter((d) => d !== podsDevice));
  const connectedCount = $derived(devices.filter((d) => d.connected).length);

  // ------------------------------------------------------------------ battery rings
  type Bud = { key: string; label: string; percent: number | null; charging: boolean };
  const buds = $derived.by<Bud[]>(() => {
    if (!pods?.connected) return [];
    const row = (key: string, label: string, b?: { percent: number | null; charging: boolean } | null): Bud[] =>
      b ? [{ key, label, percent: b.percent, charging: b.charging }] : [];
    return [...row('l', 'Left', pods.left), ...row('r', 'Right', pods.right), ...row('c', 'Case', pods.case)];
  });
  const budLow = $derived.by(() => {
    if (!pods?.connected) return null;
    const ear = [pods.left, pods.right].filter((b) => b && b.percent != null && !b.charging) as { percent: number }[];
    const min = pods.min_percent ?? (ear.length ? Math.min(...ear.map((b) => b.percent)) : null);
    return min != null && min < 20 ? min : null;
  });
  const ringColor = (b: Bud) =>
    b.charging ? 'var(--good)' : b.percent == null ? 'var(--label-4)' : b.percent < 10 ? 'var(--bad)' : b.percent < 20 ? 'var(--warn)' : 'var(--good)';

  // ------------------------------------------------------------------ PC audio output
  const podsOut = $derived(audio?.devices.find(isPods) ?? null);
  const fallbackOut = $derived(audio?.devices.find((d) => !isPods(d)) ?? null);
  let outBusy = $state(false);
  async function usePods(on: boolean) {
    const target = on ? podsOut : fallbackOut;
    if (!target || !audio) return;
    outBusy = true;
    const before = audio.devices;
    at.patch((v) => ({ ...v, devices: before.map((d) => ({ ...d, default: d.id === target.id })) }));
    try {
      await api.post('/audio/device', { id: target.id });
      haptic('success');
    } catch (e) {
      at.patch((v) => ({ ...v, devices: before }));
      toast.error(e);
    } finally {
      outBusy = false;
    }
  }

  // ------------------------------------------------------------------ connect / disconnect
  let busy = $state<Record<string, 'connect' | 'disconnect'>>({});
  async function setConnected(d: BluetoothDevice, on: boolean) {
    if (busy[d.address]) return;
    busy = { ...busy, [d.address]: on ? 'connect' : 'disconnect' };
    haptic('light');
    try {
      await api.post(on ? '/bluetooth/connect' : '/bluetooth/disconnect', { address: d.address }, { timeoutMs: 20_000 });
      haptic('success');
      if (!on) toast.show(`Disconnected ${d.name}`, { icon: 'bluetooth' });
      await reload();
    } catch (e) {
      haptic('error');
      toast.error(e, on ? { duration: 6000 } : {});
    } finally {
      const { [d.address]: _, ...rest } = busy;
      busy = rest;
    }
  }

  let detail = $state<BluetoothDevice | null>(null);
  let detailOpen = $state(false);
  const detailLive = $derived(detail ? (devices.find((d) => d.address === detail!.address) ?? detail) : null);
  function openDetail(d: BluetoothDevice) {
    detail = d;
    detailOpen = true;
  }
  async function disconnectFromSheet() {
    const d = detailLive;
    if (!d) return;
    detailOpen = false;
    await setConnected(d, false);
  }

  // ------------------------------------------------------------------ refresh
  let scanning = $state(false);
  async function reload() {
    const [b, p] = await Promise.allSettled([api.get<BluetoothTopic>('/bluetooth'), api.get<AirPodsTopic>('/airpods')]);
    if (b.status === 'fulfilled') hub.inject('bluetooth', b.value);
    if (p.status === 'fulfilled') hub.inject('airpods', p.value);
  }
  async function refresh() {
    scanning = true;
    try {
      const b = await api.post<BluetoothTopic>('/bluetooth/refresh', {}, { timeoutMs: 15_000 }).catch(() => null);
      if (b?.devices) hub.inject('bluetooth', b);
      await reload();
    } catch (e) {
      toast.error(e);
    } finally {
      scanning = false;
    }
  }

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(id);
  });
  const updated = $derived(bt.value?.updated_ms ? `Updated ${ago(bt.value.updated_ms, now)}` : '');

  // ------------------------------------------------------------------ device presentation
  function iconFor(d: BluetoothDevice): IconName {
    const n = d.name.toLowerCase();
    if (/airpods/.test(n)) return 'airpods';
    if (/(wh-|wf-|bose|headphone|buds|beats|jabra|qc\d|sony)/.test(n)) return 'headphones';
    if (/(mouse|mx master|mx anywhere|trackpad|magic mouse)/.test(n)) return 'mouse';
    if (/(keyboard|keychron|k\d+ pro|mx keys|magic keyboard)/.test(n)) return 'keyboard';
    if (/(phone|iphone|pixel|galaxy)/.test(n)) return 'phone';
    if (/(speaker|soundlink|jbl|sonos|echo)/.test(n)) return 'volume';
    return 'devices';
  }
  function subtitleFor(d: BluetoothDevice) {
    const b = busy[d.address];
    if (b === 'connect') return 'Connecting…';
    if (b === 'disconnect') return 'Disconnecting…';
    if (!d.connected) return 'Not connected';
    return d.battery != null ? `Connected · ${d.battery}% battery` : 'Connected';
  }
  const batteryTone = (p: number) => (p < 10 ? 'bad' : p < 20 ? 'warn' : 'ok');

  const loading = $derived(pt.value == null && bt.value == null);
  const unsupported = $derived(caps.known && !caps.has('airpods') && !caps.has('bluetooth'));
</script>

{#snippet deviceRow(d: BluetoothDevice)}
  {@const b = busy[d.address]}
  <ListRow
    title={d.name}
    subtitle={subtitleFor(d)}
    icon={iconFor(d)}
    iconTint={d.connected ? 'accent' : 'neutral'}
    onclick={() => (d.connected ? openDetail(d) : canConnect && !b ? setConnected(d, true) : openDetail(d))}
    chevron={d.connected && !b}
    haptic={false}
  >
    {#snippet accessory()}
      {#if b}
        <Spinner size={18} />
      {:else if d.connected && d.battery != null}
        <span class="batt tone-{batteryTone(d.battery)}" aria-hidden="true">
          <span class="cell"><span class="fill" style="transform:scaleX({Math.max(0.06, d.battery / 100)})"></span></span>
        </span>
      {:else if !d.connected && canConnect}
        <span class="connect">Connect</span>
      {/if}
    {/snippet}
  </ListRow>
{/snippet}

<Page title="AirPods" subtitle={connectedCount ? `${connectedCount} Bluetooth device${connectedCount === 1 ? '' : 's'} connected` : undefined} onrefresh={refresh}>
  {#snippet actions()}
    <Button variant="plain" icon="refresh" round label="Scan for devices" loading={scanning} onclick={refresh} />
  {/snippet}

  {#if unsupported}
    <EmptyState icon="bluetooth" title="Bluetooth isn't available" body="This PC doesn't report Bluetooth devices to AlwaysOn." />
  {:else if loading}
    <section class="hero" aria-busy="true">
      <div class="rings">
        {#each [0, 1, 2] as i (i)}<Skeleton w="76px" h="76px" r="50%" />{/each}
      </div>
      <Skeleton w="160px" h="18px" />
    </section>
    <ListGroup header="Bluetooth devices">
      <div class="skel"><Skeleton lines={3} /></div>
    </ListGroup>
  {:else}
    <!-- ------------------------------------------------------------ hero -->
    <section class="hero" class:off={!pods?.connected}>
      {#if pods?.connected}
        <div class="rings" role="group" aria-label="{pods.name ?? 'AirPods'} battery">
          {#each buds as b (b.key)}
            <div class="bud">
              <Ring value={(b.percent ?? 0) / 100} size={76} stroke={6} color={ringColor(b)} label="{b.label} {b.percent ?? 'unknown'}%{b.charging ? ', charging' : ''}">
                <span class="pct">
                  {#if b.percent == null}–{:else}{b.percent}<small>%</small>{/if}
                </span>
              </Ring>
              <span class="lbl">
                {#if b.charging}<span class="bolt"><Icon name="bolt" size={12} stroke={2.4} /></span>{/if}
                {b.label}
              </span>
            </div>
          {/each}
        </div>
        <div class="name">
          <h2>{pods.name ?? 'AirPods'}</h2>
          <p>
            <span class="live-dot" aria-hidden="true"></span>
            Connected to your PC
          </p>
        </div>
        {#if budLow != null}
          <p class="hint warn">
            <Icon name="battery" size={16} />
            Buds are at {budLow}% — pop them in the case soon.
          </p>
        {:else if pods.case?.charging}
          <p class="hint">
            <Icon name="battery-charging" size={16} />
            Case is charging
          </p>
        {/if}
      {:else}
        <div class="glyph"><Icon name="airpods" size={44} stroke={1.5} /></div>
        <div class="name">
          <h2>{pods?.name ?? 'AirPods'} not connected</h2>
          <p>{pods?.error ?? 'Open the case near your PC, then connect.'}</p>
        </div>
        {#if podsDevice && canConnect}
          <Button
            icon="bluetooth"
            loading={busy[podsDevice.address] === 'connect'}
            onclick={() => podsDevice && setConnected(podsDevice, true)}
          >
            Connect to PC
          </Button>
        {:else if !podsDevice}
          <p class="hint">Pair your AirPods in Windows Bluetooth settings first.</p>
        {/if}
      {/if}
    </section>

    <!-- ------------------------------------------------------------ PC audio -->
    {#if pods?.connected && podsOut}
      <ListGroup footer={podsOut.default ? 'Everything your PC plays — music, calls, alerts — goes to your AirPods.' : 'Switch your PC\u2019s sound output to your AirPods.'}>
        <ListRow title="Use for PC audio" icon="volume" iconTint="accent" subtitle={podsOut.default ? undefined : fallbackOut ? `Now playing on ${fallbackOut.name}` : undefined}>
          {#snippet accessory()}
            <Switch
              checked={podsOut.default}
              label="Use AirPods for PC audio"
              onchange={(v: boolean) => usePods(v)}
            />
          {/snippet}
        </ListRow>
        <ListRow title="Now Playing" icon="music" iconTint="neutral" to="media" chevron />
      </ListGroup>
      {#if audio && !audio.can_switch}
        <p class="note">This PC can't switch outputs remotely.</p>
      {/if}
    {/if}

    <!-- ------------------------------------------------------------ devices -->
    {#if devices.length}
      <ListGroup
        header="Bluetooth devices"
        footer={canConnect ? `${updated}${updated ? ' · ' : ''}Pull down to rescan.` : `${updated}${updated ? ' · ' : ''}Connecting from your phone isn't supported on this PC.`}
      >
        {#if podsDevice}{@render deviceRow(podsDevice)}{/if}
        {#each others as d (d.address)}{@render deviceRow(d)}{/each}
      </ListGroup>
    {:else}
      <EmptyState compact icon="bluetooth" title="No paired devices" body="Pair devices in Windows Bluetooth settings and they'll show up here." />
    {/if}
  {/if}
</Page>

<Sheet bind:open={detailOpen} title={detailLive?.name} subtitle={detailLive ? subtitleFor(detailLive) : undefined} closeButton>
  {#if detailLive}
    <div class="sheet-body">
      <ListGroup>
        <ListRow title="Status" value={detailLive.connected ? 'Connected' : 'Not connected'} icon={iconFor(detailLive)} iconTint={detailLive.connected ? 'accent' : 'neutral'} />
        {#if detailLive.battery != null}
          <ListRow title="Battery" value="{detailLive.battery}%" icon="battery" iconTint={detailLive.battery < 20 ? 'warn' : 'good'} />
        {/if}
        <ListRow title="Type" value={detailLive.kind === 'le' ? 'Bluetooth LE' : 'Bluetooth Classic'} icon="bluetooth" iconTint="cool" />
        <ListRow title="Address" value={detailLive.address} mono icon="info" iconTint="neutral" />
      </ListGroup>
      {#if canConnect}
        {#if detailLive.connected}
          <Button variant="destructive" full size="lg" loading={busy[detailLive.address] === 'disconnect'} onclick={disconnectFromSheet}>
            Disconnect
          </Button>
          <p class="note">It stays paired — you can reconnect any time.</p>
        {:else}
          <Button full size="lg" icon="bluetooth" loading={busy[detailLive.address] === 'connect'} onclick={() => detailLive && setConnected(detailLive, true)}>
            Connect
          </Button>
        {/if}
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-4);
    padding: var(--sp-5) var(--sp-4) var(--sp-6);
    margin-bottom: var(--sp-5);
    background: var(--surface);
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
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
  .name h2 {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .name p {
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
  .glyph {
    display: grid;
    place-items: center;
    width: 84px;
    height: 84px;
    border-radius: 50%;
    background: var(--fill-3);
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
  .sheet-body .note {
    margin: var(--sp-2) 0 0;
    text-align: center;
  }
  .sheet-body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-4);
  }
  .skel {
    padding: var(--sp-4);
  }
  .connect {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }

  /* compact battery glyph next to connected devices */
  .batt {
    --c: var(--label-2);
    display: inline-flex;
    align-items: center;
    margin-right: var(--sp-1);
  }
  .batt.tone-warn {
    --c: var(--warn);
  }
  .batt.tone-bad {
    --c: var(--bad);
  }
  .cell {
    position: relative;
    width: 22px;
    height: 11px;
    border: 1.5px solid color-mix(in srgb, var(--c) 55%, transparent);
    border-radius: 3.5px;
    padding: 1px;
    box-sizing: border-box;
  }
  .cell::after {
    content: '';
    position: absolute;
    right: -3.5px;
    top: 3px;
    width: 2px;
    height: 3px;
    border-radius: 0 1px 1px 0;
    background: color-mix(in srgb, var(--c) 55%, transparent);
  }
  .fill {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 1.5px;
    background: var(--c);
    transform-origin: left center;
  }
  .batt.tone-ok .fill {
    background: var(--label);
  }
</style>
