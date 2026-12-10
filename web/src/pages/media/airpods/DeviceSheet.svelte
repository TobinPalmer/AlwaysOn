<!--
  Device detail sheet. AirPods: Left / Right / Case battery rows + a Find My-style "Play Sound"
  (left / both / right, stop, auto-stops after 2 min). Other devices: battery history chart.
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
  import { toast } from '$lib/core/toast.svelte';
  import BatteryHistory from './BatteryHistory.svelte';
  import BatteryLevel from './BatteryLevel.svelte';
  import { iconFor, isPods, kindLabel } from './device';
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
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const inEar = $derived(!!(pods?.in_ear && (pods.in_ear.left || pods.in_ear.right)));
  const where = (s: SoundSide) => (s === 'both' ? 'both AirPods' : `the ${s} AirPod`);

  async function play(s: SoundSide = side) {
    if (!device || soundBusy) return;
    const d = device;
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
  }

  // stop when the sheet closes or shows another device
  let soundAddr: string | null = null;
  $effect(() => {
    const isOpen = open;
    const addr = device?.address ?? null;
    untrack(() => {
      if (playing && (!isOpen || (soundAddr && addr !== soundAddr))) stop(soundAddr);
    });
  });
  $effect(() => () => clearTimeout(stopTimer));

  let autoplayed = false;
  $effect(() => {
    if (!autoplay || autoplayed || !open || !device || !isPods(device) || !device.connected) return;
    autoplayed = true;
    side = autoplay;
    play(autoplay);
  });
</script>

<Sheet bind:open title={device?.name} subtitle={device ? `${kindLabel(device)} · ${status(device)}` : undefined} closeButton>
  {#snippet leading()}
    {#if device}
      <span class="chip" class:on={device.connected}><Icon name={iconFor(device)} size={20} stroke={1.8} /></span>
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
              <span class="sound" class:on={playing} aria-hidden="true">
                <Icon name={playing ? 'speaker-wave' : 'volume'} size={20} stroke={2} />
              </span>
              <div class="find-text">
                <strong>{playing ? 'Playing Sound…' : 'Play Sound'}</strong>
                <span aria-live="polite">{playing ? `Chiming on ${where(playing)} · stops in 2 min` : 'A chime that gets gradually louder'}</span>
              </div>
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
            {:else}
              <Button full variant="tinted" icon="play" loading={soundBusy} onclick={() => play()}>Play Sound</Button>
            {/if}
          </div>
          {#if inEar}
            <p class="caution"><Icon name="warning" size={14} /> Take your AirPods out of your ears first — the sound gets loud.</p>
          {:else}
            <p class="gf">Plays from {pcName} over Bluetooth, like Find My.</p>
          {/if}
        </section>
      {/if}

      <ListGroup>
        <ListRow title="Status" value={status(device)} />
        {#if device.battery != null && !parts.length}
          <ListRow title="Battery">
            {#snippet accessory()}
              <BatteryLevel percent={device.battery ?? 0} {threshold} />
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
  .find-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .find-text strong {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .find-text span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .caution,
  .gf {
    margin: 7px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .caution {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    color: var(--warn);
  }
  .caution :global(svg) {
    flex: none;
    margin-top: 1px;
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
