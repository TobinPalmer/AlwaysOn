<!--
  Device detail sheet: battery history, details, "Connect automatically", connect/disconnect and
  hold-to-forget. All mutations are callbacks so the page owns optimism + rollback.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import BatteryHistory from './BatteryHistory.svelte';
  import { iconFor, isPods, kindLabel } from './device';
  import type { Device } from './types';

  interface Props {
    open?: boolean;
    device: Device | null;
    busy?: 'connect' | 'disconnect' | 'forget' | null;
    canConnect: boolean;
    canManage: boolean;
    threshold?: number | null;
    pcName: string;
    onconnect: (d: Device, on: boolean) => void;
    onforget: (d: Device) => Promise<unknown> | void;
    onautoconnect: (d: Device, on: boolean) => void;
  }
  let { open = $bindable(false), device, busy = null, canConnect, canManage, threshold = null, pcName, onconnect, onforget, onautoconnect }: Props = $props();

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
</script>

<Sheet bind:open title={device?.name} subtitle={device ? `${kindLabel(device)} · ${status(device)}` : undefined} closeButton>
  {#snippet leading()}
    {#if device}
      <span class="chip" class:on={device.connected}><Icon name={iconFor(device)} size={20} stroke={1.8} /></span>
    {/if}
  {/snippet}

  {#if device}
    <div class="body">
      {#if !isPods(device) && !noHistory && (device.battery != null || device.connected === false)}
        <section class="surface hist">
          <h3>Battery · last 24 hours</h3>
          <BatteryHistory address={device.address} mode="device" name={device.name} live={{ percent: device.battery }} {threshold} height={96} onunsupported={() => (noHistory = true)} />
        </section>
      {/if}

      <ListGroup>
        <ListRow title="Status" value={status(device)} />
        {#if device.battery != null}
          <ListRow title="Battery" value="{device.battery}%" />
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
