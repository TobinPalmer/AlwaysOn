<!--
  Device detail sheet. Header: kind · status (or "Last connected 2 days ago") · charging, with a
  battery level on the right for every device that reports one. AirPods: Left / Right / Case battery
  rows + a Find My-style "Play Sound" (left / both / right, stop, auto-stops after 2 min; asks to
  confirm when the chosen buds are in your ears). Other devices: battery history chart.
  Then details, "Connect automatically", connect/disconnect and hold-to-forget.
  Connection mutations are callbacks so the page owns optimism + rollback; Play Sound talks to
  POST /bluetooth/devices/{address}/play-sound {side} and …/stop-sound itself (backend gap).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import BatteryHistory from './BatteryHistory.svelte';
  import BatteryLevel from './BatteryLevel.svelte';
  import { iconFor, isPods, kindLabel, lastConnected } from './device';
  import type { Device, Pods } from './types';

  type SoundSide = 'left' | 'both' | 'right';

  interface Props {
    open?: boolean;
    device: Device | null;
    /** live AirPods state (for the Left / Right / Case rows and ear detection) */
    pods?: Pods | null;
    busy?: 'connect' | 'disconnect' | 'forget' | null;
    canConnect: boolean;
    canManage: boolean;
    threshold?: number | null;
    pcName: string;
    /** deep link: start playing a sound on open (?sound=left|right|both) */
    autoplay?: SoundSide | null;
    onconnect: (d: Device, on: boolean) => void;
    onforget: (d: Device) => Promise<unknown> | void;
    onautoconnect: (d: Device, on: boolean) => void;
  }
  let { open = $bindable(false), device, pods = null, busy = null, canConnect, canManage, threshold = null, pcName, autoplay = null, onconnect, onforget, onautoconnect }: Props = $props();

  let noHistory = $state(false);
  $effect(() => {
    void device?.address;
    noHistory = false;
  });

  const status = (d: Device) => (busy === 'connect' ? 'Connecting…' : busy === 'disconnect' ? 'Disconnecting…' : d.connected ? 'Connected' : 'Not connected');
  /** "Last connected 2 days ago" from the PC's Bluetooth history, when the agent sends it */
  const lastSeen = (d: Device) => (d.connected ? null : lastConnected(d.last_connected_ms));

  // ------------------------------------------------------------------ header: kind · status · charging + battery
  const headBattery = $derived.by<{ percent: number; charging: boolean; label: string } | null>(() => {
    if (!device?.connected) return null;
    if (isPods(device) && pods?.connected) {
      const buds = [pods.left, pods.right].filter((b) => b && b.percent != null) as { percent: number; charging: boolean }[];
      if (!buds.length) return null;
      const lo = Math.min(...buds.map((b) => b.percent));
      const charging = buds.every((b) => b.charging);
      return { percent: lo, charging, label: `AirPods ${lo}%${charging ? ', charging' : ''}` };
    }
    if (device.battery == null) return null;
    return { percent: device.battery, charging: !!device.charging, label: `${device.name} ${device.battery}%${device.charging ? ', charging' : ''}` };
  });
  const headSub = $derived.by(() => {
    if (!device) return undefined;
    const st = busy ? status(device) : (lastSeen(device) ?? status(device));
    // AirPods name themselves, so skip "Earbuds" and leave room for the case's charging state
    const bits = isPods(device) ? [st] : [kindLabel(device), st];
    if (device.connected && !busy) {
      if (isPods(device) && pods?.connected && pods.case?.charging) bits.push('Case charging');
      else if (!isPods(device) && device.charging) bits.push('Charging');
    }
    return bits.join(' · ');
  });

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('light');
      toast.show('Address copied', { icon: 'copy' });
    } catch {
      /* clipboard blocked */
    }
  }

  // ------------------------------------------------------------------ AirPods battery rows
  type Part = { key: 'left' | 'right' | 'case'; label: string; percent: number | null; charging: boolean; note: string };
  const parts = $derived.by<Part[]>(() => {
    if (!device || !isPods(device) || !pods?.connected) return [];
    const ear = pods.in_ear;
    const out: Part[] = [];
    for (const [key, label] of [['left', 'Left'], ['right', 'Right'], ['case', 'Case']] as const) {
      const b = pods[key];
      if (!b) continue;
      const inEar = key !== 'case' && ear ? ear[key] : null;
      const note = b.charging ? 'Charging' : inEar === true ? 'In ear' : inEar === false ? 'Out of ear' : '';
      out.push({ key, label, percent: b.percent, charging: b.charging, note });
    }
    return out;
  });

  // ------------------------------------------------------------------ play sound (Find My style)
  let side = $state<SoundSide>('both');
  let playing = $state<SoundSide | null>(null);
  let soundBusy = $state(false);
  let soundUnsupported = $state(false);
  /** the chosen buds are in someone's ears — Play Sound asks first */
  let confirming = $state(false);
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const where = (s: SoundSide) => (s === 'both' ? 'both AirPods' : `the ${s} AirPod`);
  function earWarning(s: SoundSide): string | null {
    const e = pods?.in_ear;
    if (!e) return null;
    const l = s !== 'right' && e.left;
    const r = s !== 'left' && e.right;
    return l && r ? 'Both AirPods are in your ears' : l ? 'Your left AirPod is in your ear' : r ? 'Your right AirPod is in your ear' : null;
  }
  const warning = $derived(earWarning(side));

  /** Play Sound, but confirm first when the chosen buds are in-ear (the chime gets loud) */
  function request(s: SoundSide = side) {
    if (earWarning(s)) {
      confirming = true;
      haptic('warning');
    } else play(s);
  }

  async function play(s: SoundSide = side) {
    if (!device || soundBusy) return;
    const d = device;
    confirming = false;
    soundBusy = true;
    try {
      const r = await api.post<{ ok: boolean; until_ms?: number }>(`/bluetooth/devices/${encodeURIComponent(d.address)}/play-sound`, { side: s });
      playing = s;
      soundAddr = d.address;
      haptic('success');
      clearTimeout(stopTimer);
      const ms = r?.until_ms ? Math.max(5_000, r.until_ms - Date.now()) : 120_000;
      stopTimer = setTimeout(() => (playing = null), ms);
    } catch (e) {
      haptic('error');
      if (e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 501)) {
        soundUnsupported = true;
        toast.warning('This PC can’t play a sound on your AirPods yet — use Find My on your iPhone.');
      } else toast.error(e, { action: { label: 'Retry', run: () => play(s) } });
    } finally {
      soundBusy = false;
    }
  }
  async function stop(address: string | null = device?.address ?? null) {
    if (!address) return;
    clearTimeout(stopTimer);
    playing = null; // optimistic: silence matters more than the round-trip
    haptic('medium');
    try {
      await api.post(`/bluetooth/devices/${encodeURIComponent(address)}/stop-sound`, {});
    } catch (e) {
      toast.error(e, { action: { label: 'Retry', run: () => stop(address) } });
    }
  }
  function pickSide(s: SoundSide) {
    side = s;
    if (playing) play(s); // Find My lets you narrow it down while it's chiming
    else if (confirming && !earWarning(s)) confirming = false;
  }

  // stop when the sheet closes or shows another device
  let soundAddr: string | null = null;
  $effect(() => {
    const isOpen = open;
    const addr = device?.address ?? null;
    untrack(() => {
      confirming = false;
      if (playing && (!isOpen || (soundAddr && addr !== soundAddr))) stop(soundAddr);
    });
  });
  $effect(() => () => clearTimeout(stopTimer));

  let autoplayed = false;
  $effect(() => {
    if (!autoplay || autoplayed || !open || !device || !isPods(device) || !device.connected) return;
    autoplayed = true;
    side = autoplay;
    untrack(() => request(autoplay));
  });
</script>

<Sheet bind:open title={device?.name} subtitle={headSub} closeButton>
  {#snippet leading()}
    {#if device}
      <span class="chip" class:on={device.connected}><Icon name={iconFor(device)} size={20} stroke={1.8} /></span>
    {/if}
  {/snippet}
  {#snippet trailing()}
    {#if headBattery}
      <span class="head-batt"><BatteryLevel percent={headBattery.percent} charging={headBattery.charging} {threshold} label={headBattery.label} /></span>
    {/if}
  {/snippet}

  {#if device}
    <div class="body">
      {#if parts.length}
        <ListGroup header="Battery">
          {#each parts as p (p.key)}
            <ListRow title={p.label} subtitle={p.note || undefined}>
              {#snippet accessory()}
                {#if p.percent == null}
                  <span class="unknown">—</span>
                {:else}
                  <BatteryLevel percent={p.percent} charging={p.charging} threshold={p.key === 'case' ? 10 : threshold} label="{p.label} {p.percent}%{p.charging ? ', charging' : ''}" />
                {/if}
              {/snippet}
            </ListRow>
          {/each}
        </ListGroup>
      {:else if !isPods(device) && !noHistory && (device.battery != null || device.connected === false)}
        <section class="surface hist">
          <h3>Battery · last 24 hours</h3>
          <BatteryHistory address={device.address} mode="device" name={device.name} live={{ percent: device.battery }} {threshold} height={96} onunsupported={() => (noHistory = true)} />
        </section>
      {/if}

      {#if isPods(device) && device.connected && !soundUnsupported}
        <section class="find">
          <h3 class="t-eyebrow">Find</h3>
          <div class="surface card" class:live={playing}>
            <div class="find-head">
              <span class="sound" class:on={playing} class:warn={confirming && !playing && warning} aria-hidden="true">
                <Icon name={playing ? 'speaker-wave' : confirming && warning ? 'warning' : 'volume'} size={20} stroke={2} />
              </span>
              <p class="find-cap" class:strong={confirming && !playing && warning} aria-live="polite">
                {#if playing}
                  Chiming on {where(playing)} · stops in 2 min
                {:else if confirming && warning}
                  {warning} — play anyway? It starts quiet, then gets loud.
                {:else}
                  A chime that starts quiet and gets gradually louder.
                {/if}
              </p>
            </div>
            <Segmented
              size="sm"
              label="Which AirPod"
              options={[
                { value: 'left', label: 'Left' },
                { value: 'both', label: 'Both' },
                { value: 'right', label: 'Right' },
              ]}
              value={side}
              onchange={pickSide}
            />
            {#if playing}
              <Button full variant="destructive" icon="stop" onclick={() => stop()}>Stop Sound</Button>
            {:else if confirming && warning}
              <div class="confirm">
                <Button variant="gray" onclick={() => ((confirming = false), haptic('light'))}>Cancel</Button>
                <Button variant="destructive" icon="play" loading={soundBusy} onclick={() => play()}>Play Anyway</Button>
              </div>
            {:else}
              <Button full variant="tinted" icon="play" loading={soundBusy} onclick={() => request()}>Play Sound</Button>
            {/if}
          </div>
          <p class="gf">Plays from {pcName} over Bluetooth, like Find My.</p>
        </section>
      {/if}

      <ListGroup>
        <ListRow title="Status" value={status(device)} subtitle={lastSeen(device) ?? undefined} />
        {#if device.battery != null && !parts.length}
          <ListRow title="Battery" subtitle={device.charging ? 'Charging' : undefined}>
            {#snippet accessory()}
              <BatteryLevel percent={device.battery ?? 0} charging={!!device.charging} {threshold} />
            {/snippet}
          </ListRow>
        {/if}
        <ListRow title="Type" value="{kindLabel(device)} · {device.kind === 'le' ? 'Bluetooth LE' : 'Bluetooth Classic'}" />
        <ListRow title="Address" value={device.address} mono onclick={() => copy(device.address)} haptic={false} />
      </ListGroup>

      {#if canManage && device.auto_connect !== undefined}
        <ListGroup footer="Reconnects to {pcName} when it wakes from sleep or restarts.">
          <ListRow title="Connect Automatically" icon="refresh" iconTint="cool">
            {#snippet accessory()}
              <Switch checked={!!device.auto_connect} label="Connect {device.name} automatically" onchange={(v: boolean) => onautoconnect(device, v)} />
            {/snippet}
          </ListRow>
        </ListGroup>
      {/if}

      {#if canConnect}
        {#if device.connected}
          <Button variant="gray" full size="lg" icon="bluetooth" loading={busy === 'disconnect'} onclick={() => onconnect(device, false)}>Disconnect</Button>
        {:else}
          <Button full size="lg" icon="bluetooth" loading={busy === 'connect'} onclick={() => onconnect(device, true)}>Connect</Button>
        {/if}
      {:else}
        <p class="note">Connecting from your phone isn’t supported on this PC yet.</p>
      {/if}

      {#if canManage}
        <div class="forget">
          <HoldButton label="Hold to Forget This Device" holdingLabel="Keep holding…" icon="trash" tone="bad" full busy={busy === 'forget'} onconfirm={() => onforget(device)} />
          <p class="note">You’ll need to pair it again to use it with {pcName}.</p>
        </div>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-6);
  }
  .chip {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .chip.on {
    background: var(--accent);
    color: var(--on-accent);
  }
  .unknown {
    color: var(--label-3);
  }
  .hist {
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    margin-bottom: var(--sp-2);
  }
  .hist h3 {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .find {
    margin-bottom: var(--sp-3);
  }
  .find h3 {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .find-head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .sound {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .sound.on {
    background: var(--accent);
    color: var(--on-accent);
  }
  .sound.on::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid var(--accent);
    animation: chime 1.4s var(--ease-out) infinite;
  }
  @keyframes chime {
    from {
      transform: scale(1);
      opacity: 0.6;
    }
    to {
      transform: scale(1.6);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .sound.on::after {
    animation: none;
    opacity: 0;
  }
  .find-cap {
    margin: 0;
    min-width: 0;
    font-size: var(--fs-subhead);
    line-height: 1.3;
    color: var(--label-2);
  }
  .find-cap.strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .sound.warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .confirm {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: var(--sp-2);
  }
  .head-batt {
    display: inline-flex;
    align-items: center;
    margin-right: var(--sp-1);
  }
  .gf {
    margin: 7px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .forget {
    margin-top: var(--sp-4);
  }
  .note {
    margin: var(--sp-2) var(--sp-4) 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
