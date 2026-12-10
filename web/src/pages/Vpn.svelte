<script lang="ts" module>
  import type { TailscaleStatus } from './everyday/vpn';
  let tsCache: TailscaleStatus | null | undefined;
</script>

<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { VpnActionResponse, VpnProfile, VpnTopic } from '$lib/types/extras';
  import { onMount } from 'svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago, bytes } from '$lib/core/format';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import { PROTOCOL, flagSrc, osIcon, osLabel, since, type TsPeer } from './everyday/vpn';

  let { params: _params }: PageProps = $props();

  type Vpn = VpnTopic & { since_ms?: number | null };
  const live = topic<Vpn>('vpn');
  let fetched = $state<Vpn | null>(null);
  let err = $state<ApiError | null>(null);
  const v = $derived(live.value ?? fetched);
  const enabled = $derived(!caps.known || caps.has('vpn'));

  async function load() {
    try {
      fetched = await api.get<Vpn>('/vpn', { timeoutMs: 15000 });
      err = null;
    } catch (e) {
      if (!v) err = e instanceof ApiError ? e : new ApiError(0, 'internal', 'Couldn’t load VPN status');
    }
  }

  // ---------------------------------------------------------------- tailscale (optional endpoint)
  let ts = $state<TailscaleStatus | null | undefined>(tsCache);
  async function loadTs() {
    try {
      ts = tsCache = await api.get<TailscaleStatus>('/vpn/tailscale', { timeoutMs: 10000 });
    } catch {
      ts = tsCache = null;
    }
  }
  const tsOn = $derived(ts?.backend_state === 'Running');
  const exitPeer = $derived(ts?.peers.find((p) => p.id === ts?.exit_node_id) ?? null);
  const peers = $derived(
    ts ? [...ts.peers].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)) : [],
  );
  const onlineCount = $derived(peers.filter((p) => p.online).length);

  onMount(() => {
    if (!live.value) load();
    if (ts === undefined) loadTs();
  });

  async function refresh() {
    await Promise.all([api.post('/vpn/refresh').catch((e) => toast.error(e)), loadTs()]);
    if (!live.value) await load();
  }

  // ---------------------------------------------------------------- state
  const ip = $derived(v?.ipvanish);
  const viaIpv = $derived(!!ip?.connected);
  const activeProfile = $derived(v?.profiles.find((p) => p.status === 'Connected' && p.name !== 'IPVanish') ?? null);
  const connected = $derived(!!v?.connected);

  let pending = $state<{ name: string; to: 'on' | 'off' } | null>(null);
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  const isOn = (name: string) => (name === 'IPVanish' ? viaIpv : v?.profiles.some((p) => p.name === name && p.status === 'Connected')) ?? false;

  // settle the optimistic state once the live topic agrees
  $effect(() => {
    if (pending && isOn(pending.name) === (pending.to === 'on')) {
      clearTimeout(pendingTimer);
      haptic(pending.to === 'on' ? 'success' : 'light');
      pending = null;
    }
  });

  async function setConn(name: string, on: boolean) {
    if (pending) return;
    if (!on && name === 'IPVanish' && ip?.can_disconnect === false) return openApp('Disconnect from the IPVanish app on your PC.');
    pending = { name, to: on ? 'on' : 'off' };
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      if (pending?.name === name) {
        pending = null;
        load();
      }
    }, 30000);
    try {
      const r = await api.post<VpnActionResponse>(on ? '/vpn/connect' : '/vpn/disconnect', { name }, { timeoutMs: 95000 });
      if (!r.ok) {
        pending = null;
        haptic('warning');
        toast.warning(r.message || `Couldn’t ${on ? 'connect' : 'disconnect'} ${name}`);
      } else if (r.message && /dialog|opened/i.test(r.message)) {
        pending = null;
        toast.show(r.message, { icon: 'info' });
      }
    } catch (e) {
      pending = null;
      haptic('error');
      toast.error(e);
    }
  }

  async function openApp(msg?: string) {
    try {
      const r = await api.post<VpnActionResponse>('/vpn/open');
      if (r.ok === false) return void toast.warning(r.message || 'IPVanish isn’t installed');
      haptic('light');
      toast.show(msg ?? 'Opened IPVanish on your PC', { icon: 'external' });
    } catch (e) {
      toast.error(e);
    }
  }

  async function openVpnSettings() {
    try {
      await api.post('/open-url', { url: 'ms-settings:network-vpn' });
      toast.show('Opened VPN settings on your PC', { icon: 'settings' });
    } catch (e) {
      toast.error(e);
    }
  }

  // hero target: what the big button acts on
  const heroName = $derived(viaIpv ? 'IPVanish' : (activeProfile?.name ?? (ip?.installed ? 'IPVanish' : (v?.profiles[0]?.name ?? null))));
  const heroBusy = $derived(!!pending && pending.name === heroName);
  const phase = $derived<'on' | 'off' | 'connecting' | 'disconnecting'>(
    pending ? (pending.to === 'on' ? 'connecting' : 'disconnecting') : connected ? 'on' : 'off',
  );

  // live connected-for counter
  let now = $state(Date.now());
  $effect(() => {
    if (!v?.since_ms || !viaIpv) return;
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });

  // ---------------------------------------------------------------- tailscale actions
  let tsBusy = $state(false);
  async function setTs(on: boolean) {
    tsBusy = true;
    try {
      ts = tsCache = await api.post<TailscaleStatus>(`/vpn/tailscale/${on ? 'up' : 'down'}`, undefined, { timeoutMs: 30000 });
      haptic(on ? 'success' : 'light');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      tsBusy = false;
    }
  }

  let exitOpen = $state(false);
  let exitBusy = $state<string | null>(null);
  async function setExit(id: string | null) {
    if ((ts?.exit_node_id ?? null) === id) return void (exitOpen = false);
    exitBusy = id ?? 'none';
    try {
      ts = tsCache = await api.post<TailscaleStatus>('/vpn/tailscale/exit-node', { id }, { timeoutMs: 30000 });
      haptic('success');
      exitOpen = false;
      const p = ts.peers.find((x) => x.id === id);
      toast.success(p ? `Internet traffic now goes through ${p.name}` : 'Exit node turned off');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      exitBusy = null;
    }
  }

  async function copyIp(p: { name: string; ip: string }) {
    try {
      await navigator.clipboard.writeText(p.ip);
      haptic('light');
      toast.success(`Copied ${p.name}’s address`);
    } catch {
      toast.show(p.ip);
    }
  }

  const peerLine = (p: TsPeer) =>
    p.online ? `${p.ip} · ${p.relay ? `Relayed via ${p.relay.toUpperCase()}` : 'Direct'}` : `Last seen ${ago(p.last_seen_ms, now)}`;

  // ---------------------------------------------------------------- AI
  const PROMPTS = $derived([
    { label: 'Am I Protected?', question: 'Is my internet traffic protected right now? Explain simply.' },
    { label: 'Explain My Connection', question: 'Explain my current VPN connection: where my traffic exits, the protocol, and anything I should change.' },
    ...(ts?.installed ? [{ label: 'What’s Tailscale Doing?', question: 'Explain what Tailscale is doing on this PC, which devices I can reach, and whether an exit node is in use.' }] : []),
  ]);
  let aiQ = $state<{ label: string; question: string } | null>(null);
  let aiNonce = $state(0);
  const aiContext = $derived({
    topic: 'vpn',
    title: 'VPN',
    data: {
      connected,
      name: v?.name ?? null,
      ipvanish: ip ? { connected: ip.connected, country: ip.country, server: ip.server, protocol: ip.protocol } : null,
      profiles: v?.profiles.map((p) => ({ name: p.name, status: p.status, tunnel: p.tunnel })) ?? [],
      tailscale: ts ? { running: tsOn, exit_node: exitPeer?.name ?? null, online_peers: onlineCount, peers: ts.peers.length } : null,
    },
  });
  function pick(p: { label: string; question: string }) {
    aiQ = p;
    aiNonce = Date.now();
  }

  // the IPVanish app's own protocol is the truth; the Windows profile's tunnel type can differ
  const profSub = (p: VpnProfile) =>
    [p.server, p.name === 'IPVanish' && ip?.protocol ? PROTOCOL[ip.protocol] : p.tunnel].filter(Boolean).join(' · ');
</script>

<Page title="VPN" onrefresh={enabled ? refresh : undefined}>
  {#if !enabled}
    <div class="empty">
      <EmptyState icon="shield" title="No VPN on This PC" body="Install IPVanish or add a VPN connection in Windows Settings, and it’ll show up here.">
        {#snippet action()}<Button variant="tinted" icon="settings" onclick={openVpnSettings}>Open VPN Settings</Button>{/snippet}
      </EmptyState>
    </div>
  {:else if !v}
    {#if err}
      <div class="empty">
        <EmptyState icon="warning" tone="warn" title="Couldn’t Reach the VPN" body={err.message}>
          {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try Again</Button>{/snippet}
        </EmptyState>
      </div>
    {:else}
      <div class="hero surface" aria-busy="true">
        <Skeleton w={104} h={104} r="50%" />
        <Skeleton w={160} h={26} r="8px" />
        <Skeleton w={200} h={16} r="6px" />
        <div class="sk-btn"><Skeleton h={50} r="var(--r-pill)" /></div>
      </div>
    {/if}
  {:else}
    <!-- ============================================================ hero -->
    <section class="hero surface" data-phase={phase} class:stale={live.stale}>
      <div class="emb" aria-hidden="true">
        <span class="halo"></span>
        <span class="spin"></span>
        <span class="disc">
          <Icon name="shield" size={46} stroke={1.6} />
          {#if phase === 'on'}<span class="tick"><Icon name="check" size={18} stroke={3} /></span>{/if}
        </span>
      </div>

      <h2 class="st" aria-live="polite">
        {phase === 'on' ? 'Connected' : phase === 'connecting' ? 'Connecting…' : phase === 'disconnecting' ? 'Disconnecting…' : 'Not Connected'}
      </h2>
      <p class="where">
        {#if phase === 'on' && viaIpv}
          {#if flagSrc(ip?.flag_png_base64)}<img class="flag" src={flagSrc(ip?.flag_png_base64)} alt="" />{:else if ip?.country_code}<span class="cc">{ip.country_code}</span>{/if}
          <span>IPVanish{ip?.country ? ` · ${ip.country}` : ''}</span>
        {:else if phase === 'on' && activeProfile}
          <span>{activeProfile.name}{activeProfile.server ? ` · ${activeProfile.server}` : ''}</span>
        {:else if phase === 'off'}
          <span>Sites can see this PC’s real IP address</span>
        {:else}
          <span>{pending?.name}</span>
        {/if}
      </p>

      {#if phase === 'on' && (viaIpv || activeProfile)}
        <dl class="stats">
          {#if viaIpv}
            <div><dt>Time</dt><dd class="dd-time">{v.since_ms ? since(v.since_ms, now) : '—'}</dd></div>
            <div><dt>Server</dt><dd>{ip?.server?.split('.')[0] ?? '—'}</dd></div>
            <div><dt>Protocol</dt><dd>{ip?.protocol ? PROTOCOL[ip.protocol] : '—'}</dd></div>
          {:else if activeProfile}
            <div><dt>Tunnel</dt><dd>{activeProfile.tunnel || '—'}</dd></div>
            <div><dt>Server</dt><dd>{activeProfile.server?.split('.')[0] ?? '—'}</dd></div>
          {/if}
        </dl>
      {/if}

      {#if heroName}
        <div class="act">
          {#if connected && !pending}
            {#if viaIpv && ip?.can_disconnect === false}
              <Button full size="lg" variant="gray" icon="external" onclick={() => openApp('Disconnect from the IPVanish app on your PC.')}>Disconnect in IPVanish</Button>
            {:else}
              <Button full size="lg" variant="gray" onclick={() => setConn(heroName!, false)}>Disconnect</Button>
            {/if}
          {:else}
            <Button full size="lg" icon={pending ? undefined : 'shield'} loading={heroBusy} disabled={!!pending} onclick={() => setConn(heroName!, true)}>
              {pending ? (pending.to === 'on' ? 'Connecting…' : 'Disconnecting…') : `Connect ${heroName}`}
            </Button>
          {/if}
        </div>
        {#if viaIpv && ip?.can_disconnect === false && phase === 'on'}
          <p class="note t-footnote">{ip.protocol ? PROTOCOL[ip.protocol] : 'This'} connections are managed by the IPVanish app.</p>
        {:else if phase === 'off' && heroName === 'IPVanish' && ip?.requires_windows_dialog}
          <p class="note t-footnote">Windows will ask for your IPVanish password on the PC.</p>
        {/if}
      {/if}
    </section>

    <AiChips prompts={PROMPTS} active={aiQ?.label} onpick={pick} />
    {#if aiQ}
      <div class="ai"><AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)} /></div>
    {/if}

    <!-- ============================================================ connections -->
    {#if v.profiles.length || ip?.installed}
      <ListGroup header="Connections" footer={live.stale ? 'Offline — showing the last known status.' : `Updated ${ago(v.updated_ms, now)}`}>
        {#each v.profiles as p (p.name)}
          {@const on = p.status === 'Connected'}
          {@const busy = pending?.name === p.name}
          <ListRow title={p.name} subtitle={profSub(p)} icon={p.name === 'IPVanish' ? 'shield' : 'vpn'} iconTint={on ? 'good' : 'neutral'}>
            {#snippet accessory()}
              {#if busy}
                <span class="rbusy"><Spinner size={18} /></span>
              {:else if on && p.name === 'IPVanish' && ip?.can_disconnect === false}
                <Button size="sm" variant="tinted" onclick={() => openApp('Disconnect from the IPVanish app on your PC.')}>Open App</Button>
              {:else}
                <Switch checked={on} disabled={!!pending} label={`${p.name} VPN`} onchange={(c) => setConn(p.name, c)} />
              {/if}
            {/snippet}
          </ListRow>
        {/each}
        {#if ip?.installed}
          <ListRow title="Open IPVanish" subtitle="Change server or protocol on the PC" icon="external" iconTint="accent" chevron={false} onclick={() => openApp()} />
        {/if}
      </ListGroup>
    {/if}

    <!-- ============================================================ tailscale -->
    {#if ts?.installed}
      <ListGroup header="Tailscale" footer={tsOn ? `${ts.tailnet}${ts.magic_dns ? ' · MagicDNS on' : ''}` : 'Your devices can’t reach this PC while Tailscale is off.'}>
        <ListRow title="Tailscale" subtitle={tsOn ? `${ts.self.name} · ${ts.self.ip}` : ts.backend_state === 'NeedsLogin' ? 'Signed out — log in on the PC' : 'Off'}>
          {#snippet leading()}
            <span class="tsi" class:on={tsOn} aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18"><g fill="currentColor">{#each [[6, 6], [12, 6], [18, 6], [6, 12], [12, 12], [18, 12], [6, 18], [12, 18], [18, 18]] as [cx, cy], i (i)}<circle {cx} {cy} r="2.3" opacity={[1, 3, 4, 5, 7].includes(i) ? 1 : 0.35} />{/each}</g></svg>
            </span>
          {/snippet}
          {#snippet accessory()}
            {#if tsBusy}<span class="rbusy"><Spinner size={18} /></span>{:else}<Switch checked={tsOn} label="Tailscale" disabled={ts?.backend_state === 'NeedsLogin'} onchange={setTs} />{/if}
          {/snippet}
        </ListRow>
        <ListRow
          title="Exit Node"
          value={exitPeer?.name ?? 'None'}
          icon="arrow-up-circle"
          iconTint={exitPeer ? 'accent' : 'neutral'}
          disabled={!tsOn}
          chevron
          onclick={() => (exitOpen = true)}
        />
        {#if tsOn}
          <ListRow title="This PC’s Address" subtitle={ts.self.dns} value={ts.self.ip} icon="copy" iconTint="neutral" chevron={false} onclick={() => copyIp({ name: 'This PC', ip: ts!.self.ip })} />
        {/if}
      </ListGroup>

      {#if tsOn && peers.length}
        <ListGroup header={`Devices · ${onlineCount} online`} footer="Tap a device to copy its Tailscale address.">
          {#each peers as p (p.id)}
            <div class="peer">
              <Pressable class="pmain" feedback="highlight" haptic="tick" onclick={() => copyIp(p)} label={`${p.name}, ${p.online ? 'online' : 'offline'}. Copy address ${p.ip}`}>
                <span class="pic" class:on={p.online} aria-hidden="true">
                  <Icon name={osIcon(p.os)} size={18} stroke={1.8} />
                  <span class="dot"></span>
                </span>
                <span class="ptx">
                  <span class="pt">{p.name}</span>
                  <span class="ps">{peerLine(p)}</span>
                </span>
                {#if p.is_exit_node}
                  <span class="badge">Exit Node</span>
                {:else}
                  <span class="pos t-footnote">{osLabel(p.os)}</span>
                {/if}
              </Pressable>
            </div>
          {/each}
        </ListGroup>
      {/if}
    {/if}
  {/if}
</Page>

<!-- ============================================================ exit node picker -->
<Sheet bind:open={exitOpen} title="Exit Node" subtitle="Send all of this PC’s internet traffic through another device">
  {#if ts}
    {@const opts = ts.peers.filter((p) => p.exit_node_option)}
    <ListGroup footer={viaIpv ? 'IPVanish is on — using an exit node at the same time usually breaks one of them.' : undefined}>
      <ListRow title="None" subtitle="Use this PC’s own connection" checked={!ts.exit_node_id} onclick={() => setExit(null)}>
        {#snippet accessory()}{#if exitBusy === 'none'}<Spinner size={18} />{/if}{/snippet}
      </ListRow>
      {#each opts as p (p.id)}
        <ListRow
          title={p.name}
          subtitle={p.online ? `${osLabel(p.os)} · ${p.relay ? `relayed via ${p.relay.toUpperCase()}` : 'direct'} · ${bytes(p.rx_bytes + p.tx_bytes)} this session` : `Offline · last seen ${ago(p.last_seen_ms, now)}`}
          checked={ts.exit_node_id === p.id}
          disabled={!p.online || !!exitBusy}
          onclick={() => setExit(p.id)}
        >
          {#snippet accessory()}{#if exitBusy === p.id}<Spinner size={18} />{/if}{/snippet}
        </ListRow>
      {/each}
    </ListGroup>
    {#if !opts.length}
      <p class="note t-footnote">None of your devices offer an exit node. Run “tailscale up --advertise-exit-node” on one to add it.</p>
    {/if}
  {/if}
</Sheet>

<style>
  .empty {
    padding-top: var(--sp-8);
  }

  /* ---------------------------------------------------------------- hero */
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-7) var(--card-pad) var(--card-pad);
    border-radius: var(--r-card);
    text-align: center;
    margin-bottom: var(--sp-5);
    --tone: var(--label-3);
  }
  .hero[data-phase='on'] {
    --tone: var(--good);
  }
  .hero[data-phase='connecting'],
  .hero[data-phase='disconnecting'] {
    --tone: var(--accent);
  }
  .sk-btn {
    align-self: stretch;
    margin-top: var(--sp-4);
  }
  .emb {
    position: relative;
    width: 116px;
    height: 116px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-3);
  }
  .halo {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: radial-gradient(closest-side, color-mix(in oklch, var(--tone) 34%, transparent), transparent);
    opacity: 0;
    transform: scale(0.8);
    transition:
      opacity var(--dur-move) var(--ease-out),
      transform var(--dur-move) var(--ease-out);
  }
  .hero[data-phase='on'] .halo {
    opacity: 1;
    transform: scale(1.12);
    animation: breathe 4s var(--ease-in-out) infinite alternate;
  }
  @keyframes breathe {
    to {
      transform: scale(1.22);
      opacity: 0.6;
    }
  }
  .spin {
    position: absolute;
    inset: 4px;
    border-radius: 50%;
    border: 3px solid transparent;
    border-top-color: var(--accent);
    border-right-color: color-mix(in oklch, var(--accent) 40%, transparent);
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .hero[data-phase='connecting'] .spin,
  .hero[data-phase='disconnecting'] .spin {
    opacity: 1;
    animation: rot 0.9s linear infinite;
  }
  @keyframes rot {
    to {
      transform: rotate(360deg);
    }
  }
  .disc {
    position: relative;
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-3);
    transition:
      background-color var(--dur-move) var(--ease-out),
      color var(--dur-move) var(--ease-out),
      transform var(--dur-move) var(--ease-out);
  }
  .hero[data-phase='on'] .disc {
    background: var(--good);
    color: var(--tile-on-bg);
    box-shadow: 0 10px 28px color-mix(in oklch, var(--good) 38%, transparent);
  }
  .hero[data-phase='connecting'] .disc,
  .hero[data-phase='disconnecting'] .disc {
    transform: scale(0.9);
    color: var(--accent);
  }
  .tick {
    position: absolute;
    display: grid;
    place-items: center;
    inset: 0;
    padding-top: 2px;
    color: inherit;
    pointer-events: none;
  }
  .st {
    margin: 0;
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    letter-spacing: -0.025em;
    color: var(--label);
  }
  .where {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    color: var(--label-2);
    font-size: var(--fs-callout);
    min-height: 22px;
  }
  .flag {
    width: 22px;
    height: 16px;
    border-radius: 3px;
    object-fit: cover;
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .cc {
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--fill);
    color: var(--label-2);
  }
  .stats {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    align-self: stretch;
    margin: var(--sp-4) 0 0;
    padding: var(--sp-3) 0;
    border-top: 0.5px solid var(--separator);
    border-bottom: 0.5px solid var(--separator);
  }
  .stats div + div {
    border-left: 0.5px solid var(--separator);
  }
  .stats dt {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    font-weight: var(--w-semibold);
  }
  .stats dd {
    margin: 2px 0 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0 6px;
  }
  .stats .dd-time {
    font-variant-numeric: tabular-nums;
  }
  .act {
    align-self: stretch;
    margin-top: var(--sp-5);
  }
  .note {
    color: var(--label-3);
    margin: var(--sp-3) var(--sp-3) 0;
    text-align: center;
  }
  .hero.stale .disc {
    opacity: 0.6;
  }
  .ai {
    margin-bottom: var(--sp-5);
  }

  .rbusy {
    display: grid;
    place-items: center;
    width: 51px;
    height: 31px;
  }

  /* ---------------------------------------------------------------- tailscale */
  .tsi {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill);
    color: var(--label-2);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .tsi.on {
    background: var(--label);
    color: var(--surface);
  }
  .peer {
    position: relative;
  }
  .peer + .peer::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--card-pad) + 32px + 12px);
    border-top: 0.5px solid var(--separator);
  }
  .peer :global(.pmain) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 58px;
    padding: 8px var(--card-pad);
  }
  .pic {
    position: relative;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: var(--fill-2);
    color: var(--label-3);
  }
  .pic.on {
    background: color-mix(in oklch, var(--accent) 15%, transparent);
    color: var(--accent);
  }
  .dot {
    position: absolute;
    right: -3px;
    bottom: -3px;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--label-4);
    box-shadow: 0 0 0 2.5px var(--surface);
  }
  .pic.on .dot {
    background: var(--good);
  }
  .ptx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .pt {
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ps {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pos {
    color: var(--label-3);
    flex-shrink: 0;
  }
  .badge {
    flex-shrink: 0;
    padding: 3px 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }

  :global([data-motion='reduce']) .halo,
  :global([data-motion='reduce']) .spin {
    animation: none !important;
  }
</style>
