<!--
  Paired devices: who can reach this PC.
  - "Pair New Device…" opens the invite sheet (QR + one-time code) — no trip to the PC.
  - Active (used in the last 30 days) / Inactive groups; every active device gets the same filled
    accent icon tile, inactive ones are grey (the Inactive group's footer says why).
  - Swipe a row left → Revoke → hold-to-confirm sheet → removed with a 5 s Undo window (the DELETE is
    only sent when the window closes, or immediately if you leave the page).
  - Tap a row for details (this session, network, address, place, paired date), to rename it, and an
    explicit "Revoke This Device" button (the swipe is a shortcut, never the only way).
  - "Revoke All Other Devices…" is a plain destructive row that opens the same single hold-to-confirm
    sheet (one hold, same Undo window).
  Params (design review): ?invite=1  ?swipe=<id>  ?confirm=<id>  ?detail=<id>  ?revokeall=1
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api } from '$lib/core/api';
  import { dayDate } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { session } from '$lib/core/session.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import { copyValue } from './core/settings/util';
  import SwipeRow from './core/pair/SwipeRow.svelte';
  import InviteSheet from './core/pair/InviteSheet.svelte';
  import {
    kind,
    shortKind,
    whereLine,
    network,
    isStale,
    lastActive,
    NETWORK_ICON,
    NETWORK_LABEL,
    STALE_DAYS,
    type PairedDevice,
    type DevicesResponse,
  } from './core/pair/devices';

  let { params }: PageProps = $props();

  const UNDO_MS = 5000;

  let devices = $state<PairedDevice[] | null>(null);
  let security = $state<DevicesResponse['security']>(null);
  let error = $state<string | null>(null);
  let now = $state(Date.now());

  let openRow = $state<string | null>(null);
  let inviteOpen = $state(false);

  let detail = $state<PairedDevice | null>(null);
  let detailOpen = $state(false);
  let draftName = $state('');
  let renaming = $state(false);

  /** what the hold-to-confirm sheet is about to revoke */
  let target = $state<{ kind: 'one'; d: PairedDevice } | { kind: 'all'; list: PairedDevice[] } | null>(null);
  let confirmOpen = $state(false);

  /** revocations inside their Undo window: id → timer */
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  const pcName = $derived(session.info?.name ?? 'this PC');

  const order = (list: PairedDevice[]) => [...list].sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen - a.last_seen);

  async function load() {
    try {
      const r = await api.get<DevicesResponse>('/devices');
      devices = order(r.devices.filter((d) => !pending.has(d.id)));
      security = r.security ?? null;
      now = Date.now();
      error = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  onMount(() => {
    load().then(() => {
      const find = (id: string | undefined) => (id ? devices?.find((d) => d.id === id || d.name === id) : undefined);
      if (params.invite) inviteOpen = true;
      const sw = find(params.swipe);
      if (sw) openRow = sw.id;
      const cf = find(params.confirm);
      if (cf) askRevoke(cf);
      const dt = find(params.detail);
      if (dt) show(dt);
      if (params.revokeall) askRevokeAll(false);
    });
    // keep "Last active 2m ago" honest, and pick up devices that connect while we look
    const tick = setInterval(() => (now = Date.now()), 30e3);
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible' && !confirmOpen && !inviteOpen) void load();
    }, 20e3);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  });

  // leaving the page closes every Undo window: send what's pending now
  onDestroy(() => {
    for (const [id, t] of pending) {
      clearTimeout(t);
      api.del(`/devices/${encodeURIComponent(id)}`).catch(() => {});
    }
    pending.clear();
  });

  const current = $derived(devices?.find((d) => d.current) ?? null);
  const others = $derived(devices?.filter((d) => !d.current) ?? []);
  const active = $derived(devices?.filter((d) => !isStale(d, now)) ?? []);
  const inactive = $derived(devices?.filter((d) => isStale(d, now)) ?? []);
  const staleDays = $derived(security?.stale_days ?? STALE_DAYS);

  /** one treatment for every active device; grey only in the Inactive group (explained in its footer) */
  function tint(d: PairedDevice): 'accent' | 'neutral' {
    return isStale(d, now) ? 'neutral' : 'accent';
  }
  function subtitle(d: PairedDevice) {
    return `${shortKind(d)} · ${lastActive(d, now)}`;
  }
  /** GeoIP place when the agent has one; LAN connections are by definition next to the PC */
  function place(d: PairedDevice): string | null {
    if (d.last_location) return d.last_location;
    return network(d) === 'lan' ? 'Same network as PC' : null;
  }

  function show(d: PairedDevice) {
    openRow = null;
    detail = d;
    draftName = d.name;
    detailOpen = true;
  }

  function askRevoke(d: PairedDevice) {
    target = { kind: 'one', d };
    confirmOpen = true;
  }
  function askRevokeAll(tap = true) {
    if (!others.length) return;
    if (tap) haptic('tick');
    target = { kind: 'all', list: others };
    confirmOpen = true;
  }

  async function commit(ids: string[]) {
    const failed: string[] = [];
    await Promise.all(
      ids.map(async (id) => {
        pending.delete(id);
        try {
          await api.del(`/devices/${encodeURIComponent(id)}`);
        } catch {
          failed.push(id);
        }
      }),
    );
    if (failed.length) {
      haptic('error');
      toast.error(failed.length === 1 ? 'Couldn’t revoke that device' : `Couldn’t revoke ${failed.length} devices`, { detail: 'It can still connect. Try again.' });
      void load();
    }
  }

  /** remove now, send the DELETE when the Undo window closes */
  function revokeLater(list: PairedDevice[]) {
    if (!devices || !list.length) return;
    const ids = list.map((d) => d.id);
    devices = devices.filter((d) => !ids.includes(d.id));
    haptic('success');
    const t = setTimeout(() => commit(ids), UNDO_MS + 200);
    for (const id of ids) pending.set(id, t);
    const msg = list.length === 1 ? `${list[0].name} revoked` : `${list.length} devices revoked`;
    toast.undo(
      msg,
      () => {
        clearTimeout(t);
        for (const id of ids) pending.delete(id);
        devices = order([...(devices ?? []), ...list]);
        haptic('light');
      },
      { icon: 'trash', detail: list.length === 1 ? 'It’s signed out once this closes.' : 'They’re signed out once this closes.' },
    );
  }

  async function confirmRevoke() {
    const t = target;
    if (!t) return;
    if (t.kind === 'one' && t.d.current) {
      // signing this phone out can't be undone: it would need a new code
      try {
        await api.del(`/devices/${encodeURIComponent(t.d.id)}`);
        haptic('success');
        confirmOpen = false;
        await session.logout();
      } catch (e) {
        toast.error(e);
      }
      return;
    }
    confirmOpen = false;
    detailOpen = false;
    revokeLater(t.kind === 'one' ? [t.d] : t.list);
  }

  async function rename() {
    const d = detail;
    const name = draftName.trim();
    if (!d || !name || name === d.name) {
      draftName = d?.name ?? '';
      return;
    }
    renaming = true;
    try {
      const r = await api.patch<PairedDevice>(`/devices/${encodeURIComponent(d.id)}`, { name });
      devices = devices?.map((x) => (x.id === d.id ? { ...x, name: r.name ?? name } : x)) ?? null;
      detail = { ...d, name: r.name ?? name };
      haptic('success');
      toast.success('Renamed', { detail: name });
    } catch (e) {
      draftName = d.name;
      toast.error(e);
    } finally {
      renaming = false;
    }
  }

  function joined(d: PairedDevice) {
    devices = order([...(devices ?? []).filter((x) => x.id !== d.id), d]);
  }

  const confirmTitle = $derived(
    !target ? '' : target.kind === 'all' ? `Revoke ${target.list.length} Devices?` : target.d.current ? 'Unpair This Phone?' : `Revoke ${target.d.name}?`,
  );
</script>

{#snippet copyGlyph()}<span class="cp" aria-hidden="true"><Icon name="copy" size={16} stroke={2} /></span>{/snippet}

{#snippet row(d: PairedDevice)}
  {@const n = network(d)}
  <SwipeRow
    title={d.name}
    subtitle={subtitle(d)}
    detail={whereLine(d) ?? undefined}
    subIcon={n ? NETWORK_ICON[n] : null}
    icon={kind(d).icon}
    tint={tint(d)}
    open={openRow === d.id}
    actionLabel={d.current ? 'Unpair' : 'Revoke'}
    badge={d.current ? 'This Phone' : undefined}
    onopenchange={(o) => (openRow = o ? d.id : openRow === d.id ? null : openRow)}
    onselect={() => show(d)}
    onaction={() => askRevoke(d)}
  />
{/snippet}

<Page title="Devices" large={false} onrefresh={load}>
  <p class="intro">Phones, tablets and browsers that can control {pcName}.</p>

  <ListGroup footer="Shows a QR code and a one-time code for the new device. No need to go to the PC.">
    <div class="pairrow">
      <ListRow title="Pair New Device…" icon="plus" iconTint="accent" haptic="tick" onclick={() => (inviteOpen = true)} />
    </div>
  </ListGroup>

  {#if devices}
    {#if devices.length}
      {#if active.length}
        <ListGroup header="Active" footer="Tap a device to see where it connected from or to revoke it.">
          {#each active as d (d.id)}{@render row(d)}{/each}
        </ListGroup>
      {/if}
      {#if inactive.length}
        <ListGroup header="Inactive" footer="Greyed out because they haven’t connected in {staleDays} days. Revoke any you don’t recognise.">
          {#each inactive as d (d.id)}{@render row(d)}{/each}
        </ListGroup>
      {/if}

      {#if others.length}
        <ListGroup footer={`${current ? 'Keeps this phone signed in. ' : ''}${others.length === 1 ? 'The other device needs' : `The other ${others.length} devices need`} a new code to pair again.`}>
          <ListRow title="Revoke All Other Devices…" icon="sign-out" iconTint="bad" destructive haptic={false} onclick={() => askRevokeAll()} />
        </ListGroup>
      {/if}
    {:else}
      <EmptyState icon="devices" title="No devices" body="Pair a phone or tablet to control {pcName} from it." action={{ label: 'Pair New Device…', icon: 'plus', onclick: () => (inviteOpen = true) }} />
    {/if}

    <section class="sec" aria-label="How devices are protected">
      <span class="shield"><Icon name="shield" size={18} stroke={2} /></span>
      <div class="sectext">
        <strong>Each device has its own key</strong>
        <ul>
          <li>{pcName} stores only a fingerprint (SHA‑256) of it, never the key itself.</li>
          {#if security?.rotation_days}<li>Keys are rotated every {security.rotation_days} days, automatically.</li>{/if}
          <li>Revoking a device signs it out the moment it next talks to the PC.</li>
        </ul>
      </div>
    </section>
  {:else if error}
    <EmptyState icon="warning" tone="bad" title="Couldn’t load devices" body={error} action={{ label: 'Try Again', icon: 'refresh', onclick: load }} />
  {:else}
    <div class="sk surface" aria-busy="true" aria-label="Loading devices">
      {#each [0, 1, 2, 3] as i (i)}
        <div class="skrow"><Skeleton w="30px" h="30px" r="8px" /><div class="sklines"><Skeleton w="42%" h="14px" /><Skeleton w="70%" h="11px" /></div></div>
      {/each}
    </div>
  {/if}
</Page>

<InviteSheet bind:open={inviteOpen} pc={pcName} known={devices?.map((d) => d.id) ?? []} onjoined={joined} />

<Sheet bind:open={detailOpen} title={detail?.name ?? ''} subtitle={detail ? (detail.current ? 'This session · Active now' : lastActive(detail, now)) : undefined} detents={['auto']}>
  {#if detail}
    {@const k = kind(detail)}
    {@const n = network(detail)}
    {@const where = place(detail)}
    <div class="det">
      <span class="glyph" class:stale={isStale(detail, now)}><Icon name={k.icon} size={30} stroke={1.75} /></span>
      {#if detail.current}
        <p class="session"><span class="dot" aria-hidden="true"></span>This Session · You’re using it now</p>
      {/if}
      <ListGroup header="Name">
        <label class="name">
          <input
            type="text"
            bind:value={draftName}
            maxlength={40}
            autocomplete="off"
            autocapitalize="words"
            enterkeyhint="done"
            aria-label="Device name"
            disabled={renaming}
            onblur={rename}
            onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          />
          <Icon name="pencil" size={15} />
        </label>
      </ListGroup>
      <ListGroup header="Last Connection">
        <ListRow title="Network" value={n ? NETWORK_LABEL[n] : 'Unknown'} icon={n ? NETWORK_ICON[n] : 'network'} iconTint="neutral" />
        {#if detail.last_ip}
          {@const ip = detail.last_ip}
          <ListRow title="IP Address" value={ip} haptic={false} onclick={() => copyValue('IP Address', ip)} accessory={copyGlyph} />
        {/if}
        <ListRow title="Location" value={where ?? 'Unknown'} />
        <ListRow title="When" value={detail.current ? 'Now' : lastActive(detail, now).replace(/^Last active /, '')} />
      </ListGroup>
      <ListGroup>
        <ListRow title="Device" value={k.label} />
        <ListRow title="Paired" value={dayDate(detail.created)} />
      </ListGroup>
      <Button variant="destructive" size="lg" full icon={detail.current ? 'sign-out' : 'trash'} onclick={() => detail && askRevoke(detail)}>
        {detail.current ? 'Unpair This Phone' : 'Revoke This Device'}
      </Button>
      <p class="revnote">
        {detail.current ? `You’ll need a new code from ${pcName} to pair again.` : `${detail.name} is signed out and needs a new code to pair again.`}
      </p>
    </div>
  {/if}
</Sheet>

<Sheet bind:open={confirmOpen} title={confirmTitle} detents={['auto']}>
  {#if target}
    <div class="conf">
      <span class="cglyph"><Icon name={target.kind === 'all' ? 'devices' : kind(target.d).icon} size={28} stroke={1.8} /></span>
      <p>
        {#if target.kind === 'all'}
          {target.list.map((d) => d.name).join(', ')} will be signed out and need a new code to pair again.
        {:else if target.d.current}
          This phone will be signed out right away. You’ll need a new code from {pcName} to pair again.
        {:else}
          {target.d.name} will be signed out and need a new code to pair again.
        {/if}
      </p>
      {#if !(target.kind === 'one' && target.d.current)}<p class="hint">You’ll have {UNDO_MS / 1000} seconds to undo.</p>{/if}
      <HoldButton
        label={target.kind === 'all' ? `Hold to Revoke ${target.list.length}` : target.d.current ? 'Hold to Unpair' : 'Hold to Revoke'}
        holdingLabel="Keep holding…"
        icon="trash"
        tone="bad"
        full
        onconfirm={confirmRevoke}
      />
      <Button variant="plain" full onclick={() => (confirmOpen = false)}>Cancel</Button>
    </div>
  {/if}
</Sheet>

<style>
  .intro {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    padding: var(--sp-2) var(--sp-4) var(--sp-5);
    line-height: 1.4;
    margin: 0;
  }
  .pairrow :global(.title) {
    color: var(--accent);
    font-weight: var(--w-medium);
  }
  .cp {
    display: inline-grid;
    place-items: center;
    width: 24px;
    margin-left: 2px;
    color: var(--accent);
  }
  .session {
    align-self: center;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: calc(-1 * var(--sp-3)) 0 var(--sp-5);
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--good-bg);
    color: var(--good);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .session .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }
  .revnote {
    margin: var(--sp-2) var(--sp-4) 0;
    text-align: center;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-3);
  }
  .sec {
    display: flex;
    gap: var(--sp-3);
    margin: 0 var(--sp-4) var(--sp-7);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--fill-3);
  }
  .shield {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    background: var(--good-bg);
    color: var(--good);
  }
  .sectext {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .sectext strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .sectext ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sectext li {
    position: relative;
    padding-left: 12px;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .sectext li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.62em;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .sk {
    margin: 0 var(--sp-4) var(--sp-6);
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .skrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 14px var(--sp-4);
  }
  .sklines {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .det {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding-bottom: var(--sp-4);
  }
  .glyph {
    align-self: center;
    width: 64px;
    height: 64px;
    border-radius: 18px;
    display: grid;
    place-items: center;
    color: var(--on-accent);
    background: var(--accent);
    margin: var(--sp-2) 0 var(--sp-5);
  }
  .glyph.stale {
    color: #fff;
    background: oklch(0.56 0.012 var(--hue));
  }
  .name {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 48px;
    padding: 0 var(--sp-4);
    color: var(--label-3);
    cursor: text;
  }
  .name input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    padding: 0;
    background: transparent;
    font: inherit;
    font-size: 17px;
    color: var(--label);
  }
  .conf {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) 0 var(--sp-4);
    text-align: center;
  }
  .conf p {
    margin: 0;
    max-width: 34ch;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
    text-wrap: balance;
  }
  .conf p.hint {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    margin-bottom: var(--sp-2);
  }
  .cglyph {
    width: 56px;
    height: 56px;
    border-radius: 16px;
    display: grid;
    place-items: center;
    background: var(--bad-bg);
    color: var(--bad);
  }
</style>
