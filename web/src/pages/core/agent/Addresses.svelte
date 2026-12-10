<!--
  Where other devices can reach this PC: the LAN address (network topic → local_ip / default
  interface) and the Tailscale address + MagicDNS name (GET /vpn/tailscale). Tap a row to copy
  "address:port". Never shows the address this page happens to be loaded from (localhost in dev).
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import type { NetworkStatus } from '$lib/types/system';
  import type { TailscaleStatus } from '$lib/types/extras';
  import type { Health } from '../pair/devices';
  import { copyValue } from '../settings/util';

  interface Props {
    pcName: string;
    port: number;
    caps: Record<string, boolean>;
  }
  let { pcName, port, caps }: Props = $props();

  const net = topic<NetworkStatus>('network');
  let ts = $state<TailscaleStatus | null>(null);
  let tsDone = $state(false);
  let healthAddr = $state<string | null>(null);

  let tsStarted = false;
  $effect(() => {
    // caps arrive with /info, possibly after mount
    if (tsStarted || !(caps.tailscale || caps.vpn)) return;
    tsStarted = true;
    tsDone = false;
    api
      .get<TailscaleStatus>('/vpn/tailscale', { timeoutMs: 8000, retries: 0 })
      .then((r) => (ts = r))
      .catch(() => {})
      .finally(() => (tsDone = true));
  });
  $effect(() => {
    // no Tailscale capability reported (yet): don't hold the skeleton for it
    if (!tsStarted && Object.keys(caps).length) tsDone = true;
  });
  // older agents without the network module still report their LAN address on /health
  api
    .get<Health>('/health', { retries: 0 })
    .then((h) => (healthAddr = h.addr ?? null))
    .catch(() => {});

  const strip = (cidr: string) => cidr.split('/')[0];
  const lan = $derived.by(() => {
    const n = net.value;
    const iface = n?.interfaces?.find((i) => i.default) ?? n?.interfaces?.find((i) => i.name === n?.default_interface);
    const ip = n?.local_ip ?? (iface?.ipv4[0] ? strip(iface.ipv4[0]) : null) ?? healthAddr;
    if (!ip) return null;
    const how = iface?.kind === 'wifi' || n?.wifi ? 'Wi‑Fi' : iface?.kind === 'ethernet' ? 'Ethernet' : 'Local network';
    const ssid = n?.wifi?.ssid ?? n?.ssid;
    return { ip, icon: (how === 'Ethernet' ? 'ethernet' : 'wifi') as 'ethernet' | 'wifi', sub: ssid && how === 'Wi‑Fi' ? `Wi‑Fi · ${ssid}` : how };
  });
  const tail = $derived.by(() => {
    if (!ts?.installed) return null;
    const dns = ts.self?.dns?.replace(/\.$/, '') || null;
    if (ts.backend_state !== 'Running' || !ts.self?.ip) return { ip: null, dns, state: ts.backend_state === 'NeedsLogin' ? 'Signed out' : 'Off' };
    return { ip: ts.self.ip, dns, state: 'On' };
  });
  const loading = $derived(!lan && (!net.value || !tsDone));
</script>

{#snippet copyGlyph()}<span class="cp" aria-hidden="true"><Icon name="copy" size={16} stroke={2} /></span>{/snippet}

<ListGroup header="Addresses" footer={`Port ${port}. Tap an address to copy it, for example to connect from another device.`}>
  {#if lan}
    <ListRow
      icon={lan.icon}
      iconTint="cool"
      title="Local Network"
      subtitle={lan.sub}
      value={lan.ip}
      haptic={false}
      onclick={() => copyValue('Local Address', `${lan.ip}:${port}`)}
      accessory={copyGlyph}
    />
  {:else if loading}
    <div class="sk" aria-busy="true" aria-label="Loading addresses"><Skeleton w="30px" h="30px" r="8px" /><Skeleton w="38%" h="14px" /><span class="grow"></span><Skeleton w="30%" h="14px" /></div>
  {/if}
  {#if tail?.ip}
    <ListRow
      icon="tailscale"
      iconTint="neutral"
      title="Tailscale"
      subtitle="From anywhere"
      value={tail.ip}
      haptic={false}
      onclick={() => copyValue('Tailscale Address', `${tail.ip}:${port}`)}
      accessory={copyGlyph}
    />
    {#if tail.dns}
      <ListRow icon="globe" iconTint="neutral" title="MagicDNS" subtitle={tail.dns} haptic={false} onclick={() => copyValue('MagicDNS Name', tail.dns)} accessory={copyGlyph} />
    {/if}
  {:else if tail}
    <ListRow icon="tailscale" iconTint="neutral" title="Tailscale" value={tail.state} to="vpn" />
  {/if}
  {#if !lan && !loading && !tail}
    <ListRow icon="network" iconTint="neutral" title="No Address Reported" subtitle={`${pcName} didn’t report a network address.`} />
  {/if}
</ListGroup>

<style>
  .cp {
    display: inline-grid;
    place-items: center;
    width: 24px;
    margin-left: 2px;
    color: var(--accent);
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
  }
  .grow {
    flex: 1;
  }
</style>
