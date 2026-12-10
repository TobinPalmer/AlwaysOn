<!--
  Wake on LAN: saved devices (swipe to delete with Undo, Edit mode, long-press menu, tap to edit) with a
  wake flow that confirms the device came up (pings it until it answers, with a live progress state),
  `network?wake=<mac>` deep link that wakes on open + "Copy Shortcut link", and the devices discovered
  on this network (hostname/vendor from /network/devices with a vendor glyph, "New" when first seen in the
  last 24 h) — one tap saves it as a Wake on LAN target, with Undo (edit it from the saved row).
  Saved rows ping their machine when they scroll into view (once a minute at most): an awake one
  shows "Awake" (green dot) in place of Wake, an unanswered one reads "Asleep".
  Data: GET /network/devices, POST /network/wol {mac}, POST /network/ping {host,count:1}.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { transport } from '$lib/core/transport';
  import { hrefFor } from '$lib/router/router.svelte.js';
  import type { PingResult } from '$lib/types/system';
  import { copyText, pref } from '../util';
  import WolRow from './WolRow.svelte';
  import { deviceGlyph, errText, isIp, normMac, prettyHost, shortVendor, vendorOf, type Device } from './net';

  interface Props {
    gateway: string | null;
    /** MAC from the `wake` route param: wake it as soon as the page opens */
    wake?: string | null;
  }
  let { gateway, wake: wakeParam = null }: Props = $props();

  interface Saved {
    name: string;
    mac: string;
    ip?: string | null;
    vendor?: string | null;
  }
  const DEMO: Saved[] = [
    { name: 'TOBIN-DESKTOP', mac: 'B4:2E:99:6C:3D:F1', ip: '192.168.1.50', vendor: 'Gigabyte' },
    { name: 'Synology DS920+', mac: '00:11:32:9C:4E:21', ip: '192.168.1.10', vendor: 'Synology' },
  ];
  const savedPref = pref<Saved[]>('network.wol', []);
  let saved = $state<Saved[]>(seed());
  function seed(): Saved[] {
    const s = savedPref.get();
    if (s.length || transport().kind !== 'mock') return s;
    return DEMO;
  }
  function persist(next: Saved[]) {
    saved = next;
    savedPref.set(next);
  }

  // ------------------------------------------------------------------ discovered devices
  let devices = $state<Device[]>([]);
  let devLoaded = $state(false);
  let devFailed = $state(false);
  let scanning = $state(false);

  const special = (d: Device) => {
    const m = normMac(d.mac);
    const first = parseInt(m.slice(0, 2), 16);
    return m === 'FF:FF:FF:FF:FF:FF' || m === '00:00:00:00:00:00' || (first & 1) === 1 || /\.255$/.test(d.ip) || /^2(2[4-9]|3\d)\./.test(d.ip);
  };
  // virtual adapters (Hyper-V / WSL switches): the PC's own vEthernet subnet, never a wake target
  const virt = (d: Device) => /microsoft|hyper-v|vmware/i.test(vendorOf(d) ?? '') || /vethernet|wsl|hyper-v|virtual/i.test(d.iface ?? '');
  /** Only machines with a NIC that answers magic packets: PCs, Macs, NAS boxes, or anything wired.
   *  Phones, speakers, consoles and smart plugs sleep their radios and ignore WoL. */
  function canWake(d: Device) {
    if (/ethernet|\blan\b|eth\d/i.test(d.iface ?? '') && !virt(d)) return true;
    const hint = [d.hostname, vendorOf(d)].filter(Boolean).join(' ');
    if (/raspberry|pihole|iphone|ipad|pixel|galaxy|android|watch/i.test(hint)) return false;
    const g = deviceGlyph(d.hostname, vendorOf(d), d.iface).icon;
    return g === 'laptop' || g === 'server' || g === 'desktop';
  }
  const byIp = (a: Device, b: Device) => a.ip.localeCompare(b.ip, undefined, { numeric: true });
  const discovered = $derived(
    devices.filter((d) => !special(d) && !virt(d) && d.ip !== gateway && !saved.some((s) => normMac(s.mac) === normMac(d.mac))),
  );
  const wakeable = $derived(discovered.filter(canWake).sort(byIp));
  const asleepOnly = $derived(discovered.filter((d) => !canWake(d)).sort(byIp));
  let showAll = $state(false);
  function devTitle(d: Device) {
    const h = prettyHost(d.hostname);
    if (h) return h;
    const v = vendorOf(d);
    if (virt(d)) return 'Virtual adapter';
    if (v === 'Private') return 'Private device';
    return v ? `${shortVendor(v)} device` : 'Unknown device';
  }
  const NEW_MS = 24 * 3600e3;
  const isNew = (d: Device) => d.first_seen_ms != null && Date.now() - d.first_seen_ms < NEW_MS && d.ip !== gateway;
  // one tap: save it straight away (name from hostname/vendor), Undo in the toast, edit from the saved row
  function quickAdd(d: Device) {
    const mac = normMac(d.mac);
    if (saved.some((s) => normMac(s.mac) === mac)) return;
    const entry: Saved = { name: devTitle(d), mac, ip: d.ip || null, vendor: vendorOf(d) };
    persist([...saved, entry]);
    haptic('success');
    toast.undo(`Added ${entry.name} to Wake on LAN`, () => persist(saved.filter((s) => normMac(s.mac) !== mac)));
  }
  function devSub(d: Device) {
    const v = vendorOf(d);
    const vs = v === 'Private' ? 'Private address' : shortVendor(v);
    return [vs, d.ip].filter(Boolean).join(' · ');
  }

  export async function load() {
    scanning = true;
    try {
      const r = await api.get<{ devices: Device[] } | Device[]>('/network/devices');
      devices = Array.isArray(r) ? r : (r?.devices ?? []);
      devFailed = false;
    } catch {
      devFailed = true;
    } finally {
      devLoaded = true;
      scanning = false;
    }
  }
  $effect(() => {
    load();
  });

  // ------------------------------------------------------------------ wake + confirm
  type WakePhase = 'send' | 'wait' | 'up' | 'none' | 'sent';
  let wakeSt = $state<Record<string, { phase: WakePhase; t0: number }>>({});
  let nowT = $state(Date.now());
  const ctrls = new Map<string, AbortController>();
  let ticker: ReturnType<typeof setInterval> | null = null;
  const WAIT_MS = 90_000;

  function setPhase(mac: string, phase: WakePhase, t0 = wakeSt[mac]?.t0 ?? Date.now()) {
    wakeSt = { ...wakeSt, [mac]: { phase, t0 } };
  }
  function clearLater(mac: string, ms: number) {
    setTimeout(() => {
      const s = wakeSt[mac];
      if (s && s.phase !== 'send' && s.phase !== 'wait') {
        const { [mac]: _drop, ...rest } = wakeSt;
        wakeSt = rest;
      }
    }, ms);
  }
  function ensureTicker() {
    if (ticker) return;
    ticker = setInterval(() => {
      nowT = Date.now();
      if (!Object.values(wakeSt).some((s) => s.phase === 'wait') && ticker) {
        clearInterval(ticker);
        ticker = null;
      }
    }, 1000);
  }

  async function wake(s: Saved) {
    const mac = normMac(s.mac);
    const cur = wakeSt[mac]?.phase;
    if (cur === 'send' || cur === 'wait') return;
    haptic('medium');
    setPhase(mac, 'send', Date.now());
    try {
      await api.post('/network/wol', { mac });
    } catch (e) {
      haptic('error');
      toast.error(errText(e, "Couldn't send the magic packet"));
      const { [mac]: _drop, ...rest } = wakeSt;
      wakeSt = rest;
      return;
    }
    const ip = s.ip ?? devices.find((d) => normMac(d.mac) === mac)?.ip ?? null;
    if (!ip || !isIp(ip)) {
      haptic('success');
      setPhase(mac, 'sent');
      toast.success(`Magic packet sent to ${s.name}`);
      clearLater(mac, 4000);
      return;
    }
    // ping until it answers
    haptic('light');
    setPhase(mac, 'wait');
    nowT = Date.now();
    ensureTicker();
    const ctrl = new AbortController();
    ctrls.set(mac, ctrl);
    const t0 = Date.now();
    while (!ctrl.signal.aborted && Date.now() - t0 < WAIT_MS) {
      try {
        const r = await api.post<PingResult>('/network/ping', { host: ip, count: 1 }, { timeoutMs: 5000 });
        if (ctrl.signal.aborted) return;
        if (r.received > 0) {
          haptic('success');
          setPhase(mac, 'up');
          alive = { ...alive, [mac]: true };
          toast.success(`${s.name} is awake`);
          clearLater(mac, 6000);
          ctrls.delete(mac);
          load();
          return;
        }
      } catch {
        /* keep trying */
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    ctrls.delete(mac);
    if (ctrl.signal.aborted) return;
    haptic('warning');
    setPhase(mac, 'none');
    alive = { ...alive, [mac]: false };
    toast.show(`${s.name} didn't answer — it may still be booting`, { icon: 'warning' });
    clearLater(mac, 10000);
  }
  function stopWaiting(mac: string) {
    ctrls.get(mac)?.abort();
    ctrls.delete(mac);
    const { [mac]: _drop, ...rest } = wakeSt;
    wakeSt = rest;
    haptic('light');
  }
  onDestroy(() => {
    for (const c of ctrls.values()) c.abort();
    if (ticker) clearInterval(ticker);
  });

  // ------------------------------------------------------------------ presence
  // Ping each saved machine (one echo) when its row scrolls into view, at most once a minute, so an
  // already-awake machine shows "Awake" instead of offering Wake. Unknown (no IP / no answer yet) keeps Wake.
  let alive = $state<Record<string, boolean>>({});
  let probedAt = 0;
  const ipOf = (s: Saved) => s.ip ?? devices.find((d) => normMac(d.mac) === normMac(s.mac))?.ip ?? null;
  async function probe(force = false) {
    if (!force && Date.now() - probedAt < 60_000) return;
    probedAt = Date.now();
    await Promise.all(
      saved.map(async (s) => {
        const mac = normMac(s.mac);
        const ip = ipOf(s);
        const ph = wakeSt[mac]?.phase;
        if (!ip || !isIp(ip) || ph === 'send' || ph === 'wait') return;
        try {
          const r = await api.post<PingResult>('/network/ping', { host: ip, count: 1 }, { timeoutMs: 4000 });
          alive = { ...alive, [mac]: r.received > 0 };
        } catch {
          /* unknown: leave Wake available */
        }
      }),
    );
  }
  function seen(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') {
      void probe();
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) void probe();
    });
    io.observe(node);
    return () => io.disconnect();
  }

  // `network?wake=<mac>` (Siri Shortcut / home-screen link): wake once on open
  let wokeParam = false;
  $effect(() => {
    if (wokeParam || !wakeParam) return;
    wokeParam = true;
    const mac = normMac(wakeParam);
    const s = saved.find((x) => normMac(x.mac) === mac) ?? { name: mac, mac };
    wake(s);
  });

  const shortcutLink = (mac: string) => `${location.origin}${location.pathname}${hrefFor('network', { wake: normMac(mac) })}`;
  async function copyShortcut(s: Saved) {
    if (await copyText(shortcutLink(s.mac))) {
      haptic('success');
      toast.show('Shortcut link copied', { icon: 'shortcut', duration: 2200 });
    }
  }

  // ------------------------------------------------------------------ edit / delete
  let editing = $state(false);
  let openKey = $state<string | null>(null);
  function toggleEdit() {
    editing = !editing;
    openKey = null;
    haptic('select');
  }
  function remove(s: Saved) {
    const before = saved;
    openKey = null;
    persist(saved.filter((x) => x.mac !== s.mac));
    if (!saved.length) editing = false;
    toast.undo(`Removed ${s.name}`, () => persist(before));
  }
  function menuFor(s: Saved): MenuItem[] {
    return [
      { label: 'Wake', icon: 'power', run: () => wake(s) },
      { label: 'Copy Shortcut link', icon: 'shortcut', run: () => copyShortcut(s) },
      { label: 'Edit', icon: 'edit', run: () => openEdit(s) },
      { label: 'Delete', icon: 'trash', destructive: true, run: () => remove(s) },
    ];
  }
  function wakeLabel(mac: string) {
    const s = wakeSt[normMac(mac)];
    if (!s) return null;
    if (s.phase === 'send') return 'Sending magic packet…';
    if (s.phase === 'wait') return `Waiting for it to answer · ${Math.max(0, Math.round((nowT - s.t0) / 1000))} s`;
    if (s.phase === 'up') return 'Awake and answering';
    if (s.phase === 'none') return 'No answer yet — it may still be booting';
    return 'Magic packet sent';
  }

  // ------------------------------------------------------------------ add / edit sheet
  let sheetOpen = $state(false);
  let editMac = $state<string | null>(null);
  let draftName = $state('');
  let draftMac = $state('');
  let draftIp = $state('');
  let draftVendor = $state<string | null>(null);
  const macOk = $derived(/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(draftMac.trim()));
  const ipOk = $derived(!draftIp.trim() || /^\d{1,3}(\.\d{1,3}){3}$/.test(draftIp.trim()));
  export function openAdd(d?: Device) {
    editMac = null;
    draftMac = d ? normMac(d.mac) : '';
    draftName = d ? devTitle(d) : '';
    draftIp = d?.ip ?? '';
    draftVendor = d ? vendorOf(d) : null;
    sheetOpen = true;
  }
  function openEdit(s: Saved) {
    openKey = null;
    editMac = s.mac;
    draftName = s.name;
    draftMac = s.mac;
    draftIp = s.ip ?? '';
    draftVendor = s.vendor ?? null;
    sheetOpen = true;
  }
  function saveDevice() {
    if (!macOk || !ipOk) return;
    const mac = normMac(draftMac);
    const entry: Saved = { name: draftName.trim() || mac, mac, ip: draftIp.trim() || null, vendor: draftVendor ?? vendorOf({ mac }) };
    if (editMac) persist(saved.map((s) => (s.mac === editMac ? entry : s)).filter((s, i, a) => a.findIndex((x) => x.mac === s.mac) === i));
    else persist([...saved.filter((s) => normMac(s.mac) !== mac), entry]);
    haptic('success');
    sheetOpen = false;
    toast.show(editMac ? `${entry.name} updated` : `${entry.name} saved`, { icon: 'check' });
  }
  const glyphOf = (s: Saved) => deviceGlyph(s.name, s.vendor);
</script>

<ListGroup header="Wake on LAN" footer={saved.length ? undefined : 'Sends a magic packet so a sleeping PC or NAS on this network turns on.'}>
  {#snippet action()}
    {#if saved.length}
      <Button variant="plain" size="sm" onclick={toggleEdit}>{editing ? 'Done' : 'Edit'}</Button>
    {/if}
    {#if !editing}
      <Button variant="plain" size="sm" icon="plus" onclick={() => openAdd()}>Add</Button>
    {/if}
  {/snippet}
  {#each saved as s (s.mac)}
    {@const g = glyphOf(s)}
    {@const st = wakeSt[normMac(s.mac)]}
    {@const up = alive[normMac(s.mac)]}
    <div class="wolitem" {@attach seen}>
      <WolRow
        title={s.name}
        subtitle={wakeLabel(s.mac) ?? [up === false ? 'Asleep' : null, shortVendor(s.vendor), s.ip ?? normMac(s.mac)].filter(Boolean).join(' · ')}
        icon={g.icon === 'devices' ? 'desktop' : g.icon}
        tint={st?.phase === 'up' || (!st && up) ? 'good' : st?.phase === 'none' ? 'warn' : up === false ? 'neutral' : g.tint === 'neutral' ? 'good' : g.tint}
        open={openKey === s.mac}
        {editing}
        menu={menuFor(s)}
        onopenchange={(o) => (openKey = o ? s.mac : null)}
        onselect={() => openEdit(s)}
        ondelete={() => remove(s)}
      >
        {#snippet accessory()}
          {#if st?.phase === 'wait'}
            <button class="waiting" onclick={() => stopWaiting(normMac(s.mac))} aria-label="Stop waiting for {s.name}">
              <svg viewBox="0 0 36 36" width="34" height="34" aria-hidden="true">
                <circle cx="18" cy="18" r="15" class="ring-bg" />
                <circle cx="18" cy="18" r="15" class="ring" style="stroke-dashoffset:{94.2 * (1 - Math.min(1, (nowT - st.t0) / WAIT_MS))}" />
              </svg>
              <span class="sq"></span>
            </button>
          {:else if st?.phase === 'up'}
            <span class="ok"><Icon name="check" size={16} stroke={2.6} /> Awake</span>
          {:else if !st && up}
            <Badge dot tone="good">Awake</Badge>
          {:else}
            <Button variant={st?.phase === 'sent' ? 'gray' : 'tinted'} size="sm" icon={st?.phase === 'sent' ? 'check' : undefined} loading={st?.phase === 'send'} onclick={() => wake(s)}>
              {st?.phase === 'sent' ? 'Sent' : st?.phase === 'none' ? 'Retry' : 'Wake'}
            </Button>
          {/if}
        {/snippet}
      </WolRow>
    </div>
  {:else}
    <ListRow title="No saved devices" subtitle="Add one, or pick from the devices below" icon="power" iconTint="neutral" onclick={() => openAdd()} />
  {/each}
</ListGroup>

<ListGroup header="On this network">
  {#snippet action()}
    <Button variant="plain" size="sm" icon="refresh" loading={scanning && devLoaded} onclick={() => load()}>Rescan</Button>
  {/snippet}
  {#if !devLoaded}
    {#each [0, 1, 2] as k (k)}<ListRow title=" "><Skeleton w="55%" h="14px" /></ListRow>{/each}
  {:else if devFailed}
    <ListRow title="Couldn't scan the network" subtitle="Tap to try again" icon="warning" iconTint="warn" onclick={() => load()} />
  {:else if !discovered.length}
    <ListRow title="No other devices seen yet" subtitle="Devices appear after they talk on the network" icon="devices" iconTint="neutral" />
  {:else}
    {#each wakeable as d (d.mac)}
      {@const g = deviceGlyph(d.hostname, vendorOf(d), d.iface)}
      <ListRow title={devTitle(d)} subtitle={devSub(d)} icon={g.icon} iconTint={g.tint} onclick={() => quickAdd(d)}>
        {#snippet accessory()}
          <span class="devacc">
            {#if isNew(d)}<Badge tone="accent">New</Badge>{:else}<Badge dot tone="good">Can wake</Badge>{/if}
            <span class="plus" aria-label="Add to Wake on LAN"><Icon name="plus" size={15} stroke={2.6} /></span>
          </span>
        {/snippet}
      </ListRow>
    {/each}
    {#if !wakeable.length && !showAll}
      <ListRow title="Nothing here can be woken" subtitle="Wake on LAN needs a PC, Mac or NAS" icon="power" iconTint="neutral" />
    {/if}
    {#if showAll}
      {#each asleepOnly as d (d.mac)}
        {@const g = deviceGlyph(d.hostname, vendorOf(d), d.iface)}
        <div class="nowake">
          <ListRow title={devTitle(d)} subtitle="Can't be woken · {devSub(d)}" icon={g.icon} iconTint="neutral">
            {#snippet accessory()}{#if isNew(d)}<Badge tone="accent">New</Badge>{/if}{/snippet}
          </ListRow>
        </div>
      {/each}
    {/if}
    {#if asleepOnly.length}
      <ListRow
        title={showAll ? 'Show only wakeable devices' : `Show all devices · ${asleepOnly.length} more`}
        icon={showAll ? 'chevron-up' : 'chevron-down'}
        iconTint="none"
        haptic="select"
        onclick={() => (showAll = !showAll)}
      >
        {#snippet accessory()}{#if !showAll && asleepOnly.some(isNew)}<Badge tone="accent">New</Badge>{/if}{/snippet}
      </ListRow>
    {/if}
  {/if}
</ListGroup>

<Sheet bind:open={sheetOpen} title={editMac ? 'Edit device' : 'Add device'} closeButton>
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
      <input class="field num" bind:value={draftMac} placeholder="AA:BB:CC:DD:EE:FF" autocapitalize="characters" autocomplete="off" spellcheck="false" />
      {#if draftMac && !macOk}<small class="bad">Six pairs of hex digits, e.g. 3C:22:FB:8E:19:A7</small>{/if}
    </label>
    <label class="fl">
      <span>IP address <em>optional</em></span>
      <input class="field num" bind:value={draftIp} placeholder="192.168.1.50" inputmode="decimal" autocomplete="off" spellcheck="false" />
      {#if !ipOk}<small class="bad">An IPv4 address, e.g. 192.168.1.50</small>{:else}<small>Lets AlwaysOn confirm the device actually woke up.</small>{/if}
    </label>
    <p class="hint">Wake on LAN has to be enabled in the device's BIOS or network adapter settings.</p>
    <Button variant="filled" full disabled={!macOk || !ipOk} onclick={saveDevice}>{editMac ? 'Save changes' : 'Save device'}</Button>
    {#if editMac}
      {@const cur = saved.find((x) => x.mac === editMac)}
      {#if cur}
        <Button variant="gray" full icon="shortcut" onclick={() => copyShortcut(cur)}>Copy Shortcut link</Button>
      {/if}
    {/if}
  </form>
</Sheet>

<style>
  .waiting {
    position: relative;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -5px -5px -5px 0;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
  }
  .waiting svg {
    transform: rotate(-90deg);
  }
  .ring-bg,
  .ring {
    fill: none;
    stroke-width: 3;
  }
  .ring-bg {
    stroke: var(--track);
  }
  .ring {
    stroke: var(--accent);
    stroke-linecap: round;
    stroke-dasharray: 94.2;
    transition: stroke-dashoffset 1s linear;
  }
  .sq {
    position: absolute;
    width: 10px;
    height: 10px;
    border-radius: 2px;
    background: var(--accent);
  }
  .ok {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--good);
    animation: pop 360ms var(--spring-snappy) both;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.6);
    }
  }
  .devacc {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .nowake :global(.title),
  .nowake :global(.chip) {
    opacity: 0.55;
  }
  .plus {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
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
  .fl em {
    font-style: normal;
    font-weight: var(--w-regular);
    color: var(--label-3);
  }
  .fl small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .fl small.bad {
    color: var(--bad);
  }
  .field {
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
  .field.num {
    font-variant-numeric: tabular-nums;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .hint {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
