<!--
  Paired devices: who can reach this PC. Tap a device for details; revoke with hold-to-confirm.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api } from '$lib/core/api';
  import { ago, dayDate } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { session } from '$lib/core/session.svelte';
  import type { Device } from '$lib/types/core';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  let devices = $state<Device[] | null>(null);
  let error = $state<string | null>(null);
  let selected = $state<Device | null>(null);
  let open = $state(false);

  async function load() {
    try {
      const r = await api.get<{ devices: Device[] }>('/devices');
      devices = [...r.devices].sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen - a.last_seen);
      error = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  $effect(() => {
    load();
  });

  function kind(d: Device): { icon: IconName; label: string } {
    const ua = d.user_agent ?? '';
    if (/iPhone|Android.*Mobile|Pixel/i.test(ua) || /iphone|pixel|phone/i.test(d.name)) return { icon: 'phone', label: /iPhone/.test(ua) ? 'iPhone · Safari' : 'Phone' };
    if (/iPad|Tablet/i.test(ua) || /ipad/i.test(d.name)) return { icon: 'phone', label: 'iPad · Safari' };
    if (/Macintosh|Windows|Linux|CrOS/i.test(ua)) return { icon: 'laptop', label: /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Computer' };
    return { icon: 'devices', label: 'Browser' };
  }

  function show(d: Device) {
    selected = d;
    open = true;
  }

  async function revoke() {
    const d = selected;
    if (!d) return;
    try {
      await api.del(`/devices/${encodeURIComponent(d.id)}`);
      haptic('success');
      open = false;
      if (d.current) {
        await session.logout();
        return;
      }
      devices = devices?.filter((x) => x.id !== d.id) ?? null;
      toast.success(`${d.name} can no longer connect`);
    } catch (e) {
      toast.error(e);
    }
  }
</script>

<Page title="Devices" large={false} onrefresh={load}>
  <p class="intro">Phones and browsers that can control {session.info?.name ?? 'this PC'}. Pair new ones from the PC.</p>
  {#if devices}
    {#if devices.length}
      <ListGroup footer="Revoking a device signs it out immediately.">
        {#each devices as d (d.id)}
          {@const k = kind(d)}
          <ListRow title={d.name} subtitle={d.current ? k.label : `${k.label} · ${ago(d.last_seen)}`} icon={k.icon} iconTint={d.current ? 'accent' : 'neutral'} onclick={() => show(d)} chevron>
            {#snippet accessory()}{#if d.current}<Badge tone="accent">This Phone</Badge>{/if}{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {:else}
      <EmptyState icon="devices" title="No devices" body="Pair a phone from the AlwaysOn tray icon on your PC." />
    {/if}
  {:else if error}
    <EmptyState icon="warning" tone="bad" title="Couldn't load devices" body={error} />
  {:else}
    <div class="sk surface"><Skeleton lines={3} /></div>
  {/if}
</Page>

<Sheet bind:open title={selected?.name ?? ''} detents={['auto']}>
  {#if selected}
    {@const k = kind(selected)}
    <div class="det">
      <span class="glyph"><Icon name={k.icon} size={30} stroke={1.75} /></span>
      <ListGroup>
        <ListRow title="Type" value={k.label} />
        <ListRow title="Paired" value={dayDate(selected.created)} />
        <ListRow title="Last Seen" value={selected.current ? 'Now' : ago(selected.last_seen)} />
      </ListGroup>
      <HoldButton
        label={selected.current ? 'Hold to Unpair This Phone' : 'Hold to Revoke'}
        holdingLabel="Keep holding…"
        icon="trash"
        tone="bad"
        full
        onconfirm={revoke}
      />
    </div>
  {/if}
</Sheet>

<style>
  .intro {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    padding: var(--sp-2) var(--sp-4) var(--sp-5);
    line-height: 1.4;
  }
  .sk {
    padding: var(--sp-4);
    border-radius: var(--r-card);
  }
  .det {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--sp-2);
    padding-bottom: var(--sp-4);
  }
  .glyph {
    align-self: center;
    width: 64px;
    height: 64px;
    border-radius: 18px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-softer, var(--fill));
    margin-bottom: var(--sp-3);
  }
</style>
