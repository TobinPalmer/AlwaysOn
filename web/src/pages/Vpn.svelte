<script lang="ts" module>
  import type { PublicIpInfo, TailscaleStatus, TsPing } from './everyday/vpn';
  // survive tab switches so the page paints instantly on return
  let tsCache: TailscaleStatus | null | undefined;
  let ipCache: PublicIpInfo | null = null;
  const pingCache: Record<string, TsPing> = {};
</script>

<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { VpnActionResponse, VpnProfile, VpnSettings } from '$lib/types/extras';
  import type { NetworkStatus, SystemSample } from '$lib/types/system';
  import { onMount, tick, untrack } from 'svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api, ApiError } from '$lib/core/api';
  import { caps, session as sess } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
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
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import Emblem from './everyday/vpn/Emblem.svelte';
  import Flag from './everyday/vpn/Flag.svelte';
  import Throughput from './everyday/vpn/Throughput.svelte';
  import LocationSheet from './everyday/vpn/LocationSheet.svelte';
  import ProtectCheck from './everyday/vpn/ProtectCheck.svelte';
  import Rules from './everyday/vpn/Rules.svelte';
  import Guard from './everyday/vpn/Guard.svelte';
  import SplitTunnelSheet from './everyday/vpn/SplitTunnel.svelte';
  import CyberGhostSheet from './everyday/vpn/CyberGhostSheet.svelte';
  import { PROTOCOL, PROTOCOLS, lanAddr, mbps, osIcon, osLabel, placeLine, since, currentHost, routeOf, riskOf, type FixOption, type GuardAsk, type GuardKind, type LeakTest, type Revertable, type RevertTicket, type Risk, type SplitTunnel, type TsPeer, type Vpn } from './everyday/vpn';

  let { params }: PageProps = $props();

  const live = topic<Vpn>('vpn');
  let fetched = $state<Vpn | null>(null);
  let err = $state<ApiError | null>(null);
  /** a fresher REST reply (location/protocol/kill switch) wins until the next topic frame */
  let fetchedAt = 0;
  const v = $derived(live.value && (!fetched || live.ts >= fetchedAt) ? live.value : (fetched ?? live.value ?? null));
  const enabled = $derived(!caps.known || caps.has('vpn'));

  async function load() {
    try {
      fetched = await api.get<Vpn>('/vpn', { timeoutMs: 15000 });
      fetchedAt = Date.now();
      err = null;
    } catch (e) {
      if (!v) err = e instanceof ApiError ? e : new ApiError(0, 'internal', 'Couldn’t load VPN status');
    }
  }
  function accept(r: Vpn) {
    fetched = r;
    fetchedAt = Date.now();
  }

  // ---------------------------------------------------------------- tailscale
  let ts = $state<TailscaleStatus | null | undefined>(tsCache);
  async function loadTs() {
    try {
      ts = tsCache = await api.get<TailscaleStatus>('/vpn/tailscale', { timeoutMs: 10000 });
    } catch {
      if (ts === undefined) ts = tsCache = null;
    }
  }
  const tsOn = $derived(ts?.backend_state === 'Running');
  const exitPeer = $derived(ts?.peers.find((p) => p.id === ts?.exit_node_id) ?? null);
  const peers = $derived<TsPeer[]>(ts ? [...ts.peers].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)) : []);
  const onlineCount = $derived(peers.filter((p) => p.online).length);

  // ---------------------------------------------------------------- public IP (refreshed after every change)
  const net = topic<NetworkStatus>('network');
  let pub = $state<PublicIpInfo | null>(ipCache);
  let pubBusy = $state(false);
  let pubFailed = $state(false);
  let pubSeq = 0;
  let pubTimer: ReturnType<typeof setTimeout> | undefined;
  /** the network topic's cached `public` when the geo lookup isn't available (read only then, so it isn't subscribed otherwise) */
  const pubShown = $derived<PublicIpInfo | null>(
    pub ??
      (pubFailed && net.value?.public
        ? { ip: net.value.public.ip, city: null, region: null, country: net.value.public.country, country_code: net.value.public.country, isp: null, vpn: !!v?.connected, fetched_ms: net.value.public.fetched_ms }
        : null),
  );
  function refreshIp(delay = 0) {
    clearTimeout(pubTimer);
    pubBusy = true;
    pubTimer = setTimeout(async () => {
      const seq = ++pubSeq;
      try {
        const r = await api.get<PublicIpInfo>('/vpn/public-ip?refresh=1', { timeoutMs: 15000 });
        if (seq !== pubSeq) return;
        pub = ipCache = r;
        pubFailed = false;
      } catch {
        if (seq === pubSeq) pubFailed = true;
      } finally {
        if (seq === pubSeq) pubBusy = false;
      }
    }, delay);
  }
  async function copyText(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('light');
      toast.success(`Copied ${what}`);
    } catch {
      toast.show(text);
    }
  }

  // ---------------------------------------------------------------- state & settings
  const ip = $derived(v?.ipvanish);
  const viaIpv = $derived(!!ip?.connected);
  const connected = $derived(!!v?.connected);
  const cg = $derived(v?.cyberghost ?? null);
  const cgReady = $derived(!!cg?.ready);
  const isOn = (name: string) => (name === 'IPVanish' ? viaIpv : v?.profiles.some((p) => p.name === name && p.status === 'Connected')) ?? false;
  const cgOn = $derived(isOn('CyberGhost'));

  let vpnSettings = $state<VpnSettings | null>(null);
  let cgOpen = $state(false);
  let prefOpen = $state(false);
  let settingsBusy = $state(false);

  async function loadVpnSettings() {
    try {
      vpnSettings = await api.get<VpnSettings>('/vpn/settings', { timeoutMs: 10000 });
    } catch {
      /* optional on older agents */
    }
  }
  async function saveVpnSettings(patch: { preferred_vpn?: string | null; clear_preferred?: boolean; auto_connect_on_boot?: boolean }) {
    if (settingsBusy) return;
    settingsBusy = true;
    try {
      vpnSettings = await api.put<VpnSettings>('/vpn/settings', patch, { timeoutMs: 12000 });
      haptic('success');
      await load();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      settingsBusy = false;
    }
  }

  let pending = $state<{ name: string; to: 'on' | 'off' } | null>(null);
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;

  const vpnChoices = $derived.by(() => {
    const out: string[] = [];
    if (cg) out.push('CyberGhost');
    if (ip?.installed) out.push('IPVanish');
    for (const p of v?.profiles ?? []) {
      if (!out.includes(p.name)) out.push(p.name);
    }
    return out;
  });
  const preferredVpn = $derived.by(() => {
    const p = vpnSettings?.preferred_vpn ?? v?.preferred ?? null;
    if (p && vpnChoices.includes(p)) return p;
    if (cgReady && !ip?.installed) return 'CyberGhost';
    if (ip?.installed) return 'IPVanish';
    return vpnChoices[0] ?? 'IPVanish';
  });

  // Hero: show whichever VPN is currently connected first; otherwise show the preferred VPN.
  const heroName = $derived.by(() => {
    if (viaIpv) return 'IPVanish';
    const liveProfile = v?.profiles.find((p) => p.status === 'Connected')?.name;
    if (liveProfile) return liveProfile;
    if (vpnChoices.includes(preferredVpn)) return preferredVpn;
    return ip?.installed ? 'IPVanish' : (v?.profiles[0]?.name ?? (cg ? 'CyberGhost' : null));
  });
  const heroOn = $derived(heroName ? isOn(heroName) : false);
  const heroProfile = $derived(heroName && heroName !== 'IPVanish' ? (v?.profiles.find((p) => p.name === heroName) ?? null) : null);
  const others = $derived(v?.profiles.filter((p) => p.name !== heroName && p.name !== 'CyberGhost') ?? []);
  const otherOn = $derived(others.find((p) => p.status === 'Connected') ?? null);
  const heroBusy = $derived(!!pending && pending.name === heroName);
  const phase = $derived<'on' | 'off' | 'connecting' | 'disconnecting'>(heroBusy ? (pending!.to === 'on' ? 'connecting' : 'disconnecting') : heroOn ? 'on' : 'off');

  // settle the optimistic state once the live topic agrees
  $effect(() => {
    if (pending && isOn(pending.name) === (pending.to === 'on')) {
      clearTimeout(pendingTimer);
      haptic(pending.to === 'on' ? 'success' : 'light');
      pending = null;
    }
  });

  // re-check the public address whenever the tunnel comes up or goes down — from here, a rule, or the PC
  let lastConnected: boolean | undefined;
  $effect(() => {
    const c = v ? connected : undefined;
    untrack(() => {
      if (c !== undefined && lastConnected !== undefined && c !== lastConnected) refreshIp(500);
      if (c !== undefined) lastConnected = c;
    });
  });

  let rules = $state<ReturnType<typeof Rules>>();

  // ---------------------------------------------------------------- lockout protection
  // Changes that can cut this phone off from the PC are confirmed with a hold and sent with `revert_after_s`, so the
  // PC undoes them by itself unless the phone comes back and keeps them (vpn/Guard.svelte).
  let guard = $state<ReturnType<typeof Guard>>();
  const host = currentHost();
  const route = $derived(ts?.via_tailscale ? 'tailscale' : routeOf(host, ts?.self));
  const pc = $derived(sess.info?.name || sess.info?.hostname || 'this PC');
  /** bumped to put guarded switches back when a change is cancelled */
  let swKey = $state(0);
  type Run = (revertS: number | null) => Promise<Partial<RevertTicket>[] | false>;
  type Copy = Omit<GuardAsk, 'kind' | 'risk' | 'run'>;
  const cutLead = (risk: Risk) => (risk === 'cut' ? `You’ll lose this connection to ${pc}.` : `This could end this connection to ${pc}.`);

  /** make a change, through the hold-to-confirm + auto-undo guard when it could end this session */
  async function guarded(kind: GuardKind, copy: (risk: Exclude<Risk, null>) => Copy, run: Run): Promise<boolean> {
    const risk = riskOf(kind, route);
    if (!risk || !guard) return (await run(null)) !== false;
    const ok = await guard.confirm({ kind, risk, ...copy(risk), run });
    if (!ok) swKey++;
    return ok;
  }
  const tsCopy = (): Copy => ({
    icon: 'tailscale',
    title: 'Turn Off Tailscale?',
    lead: `You’ll lose this connection to ${pc}.`,
    body: 'Turn it back on from the PC.',
    hold: 'Hold to Turn Off',
    done: 'Tailscale is off',
    undo: 'turn Tailscale back on',
    undone: 'Tailscale is back on',
  });
  const killCopy = (risk: Exclude<Risk, null>): Copy => ({
    icon: 'lock',
    title: 'Turn On Kill Switch?',
    lead: cutLead(risk),
    body: `If IPVanish drops or reconnects, the kill switch blocks all of ${pc}’s internet — including the link to this phone. Turn it off from the PC.`,
    hold: 'Hold to Turn On',
    done: 'Kill switch is on',
    undo: 'turn the kill switch off',
    undone: 'Kill switch is off',
  });
  const connCopy = (name: string, risk: Exclude<Risk, null>, alsoKill = false): Copy => ({
    icon: 'shield',
    title: alsoKill ? `Kill Switch + ${name}?` : `Connect ${name}?`,
    lead: cutLead(risk),
    body:
      risk === 'cut'
        ? `${pc} gets a new public address, so this phone can’t find it until you disconnect from the PC.`
        : `Some VPNs block Tailscale while they’re connected${alsoKill ? ', and the kill switch blocks everything if the tunnel drops' : ''}. If ${pc} stops answering, disconnect from the PC.`,
    hold: alsoKill ? 'Hold to Protect' : 'Hold to Connect',
    done: alsoKill ? `Kill switch on, ${name} connected` : `${name} is connected`,
    undo: alsoKill ? `disconnect ${name} and turn the kill switch off` : `disconnect ${name}`,
    undone: alsoKill ? `${name} is disconnected and the kill switch is off` : `${name} is disconnected`,
  });
  function settled() {
    swKey++;
    loadTs();
    load();
    refreshIp(400);
  }

  /** connect/disconnect a VPN; connecting from outside the LAN goes through the guard */
  function conn(name: string, on: boolean) {
    if (!on || isOn(name)) return doConn(name, on).then((r) => r !== false);
    return guarded('connect', (risk) => connCopy(name, risk), (s) => doConn(name, true, s));
  }

  async function doConn(name: string, on: boolean, revertS: number | null = null): Promise<Partial<RevertTicket>[] | false> {
    if (pending) return false;
    if (!on && name === 'IPVanish' && ip?.can_disconnect === false) {
      openApp('Disconnect from the IPVanish app on your PC.');
      return false;
    }
    pending = { name, to: on ? 'on' : 'off' };
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      if (pending?.name === name) {
        pending = null;
        load();
      }
    }, 30000);
    try {
      const r = await api.post<Revertable<VpnActionResponse>>(on ? '/vpn/connect' : '/vpn/disconnect', { name, ...(revertS ? { revert_after_s: revertS } : {}) }, { timeoutMs: 95000 });
      if (!r.ok) {
        pending = null;
        haptic('warning');
        toast.warning(r.message || `Couldn’t ${on ? 'connect' : 'disconnect'} ${name}`);
        return false;
      }
      if (r.message && /dialog|opened/i.test(r.message)) {
        pending = null;
        toast.show(r.message, { icon: 'info' });
      }
      if (name === 'IPVanish') {
        if (on) rules?.connected();
        else rules?.manualDisconnect();
      }
      if (!live.value) load();
      return [r];
    } catch (e) {
      pending = null;
      haptic('error');
      toast.error(e);
      return false;
    }
  }

  async function checkMacVpn() {
    try {
      await api.post('/vpn/cyberghost/test', {}, { timeoutMs: 30000 });
      await load();
    } catch (e) { toast.error(e); }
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
      if (caps.isMac) return openApp('Opened CyberGhost on your Mac');
      await api.post('/open-url', { url: 'ms-settings:network-vpn' });
      toast.show('Opened VPN settings on your PC', { icon: 'settings' });
    } catch (e) {
      toast.error(e);
    }
  }

  async function refresh() {
    await Promise.all([api.post('/vpn/refresh').catch((e) => toast.error(e)), loadTs()]);
    if (!live.value) await load();
    refreshIp();
  }

  // ---------------------------------------------------------------- location / protocol / kill switch
  const locLabel = $derived(ip?.city ? `${ip.city}, ${ip.country ?? ip.country_code ?? ''}`.replace(/, $/, '') : (ip?.country ?? 'Fastest'));
  const locShort = $derived(ip?.city ?? ip?.country ?? 'Fastest');
  let locOpen = $state(false);
  let protoOpen = $state(false);
  let protoBusy = $state<string | null>(null);
  let killBusy = $state(false);

  async function setLocation(cc: string | null, city: string | null) {
    try {
      const r = await api.post<Vpn>('/vpn/location', { country_code: cc, city }, { timeoutMs: 60000 });
      accept(r);
      haptic('success');
      const where = r.ipvanish.city ?? r.ipvanish.country ?? 'the fastest server';
      toast.success(r.connected ? `Now connected via ${where}` : `IPVanish will connect to ${where}`);
      refreshIp(r.connected ? 300 : 0);
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    }
  }

  async function setProto(id: string) {
    if (ip?.protocol === id) return void (protoOpen = false);
    protoBusy = id;
    try {
      const r = await api.post<Vpn>('/vpn/protocol', { protocol: id }, { timeoutMs: 60000 });
      accept(r);
      haptic('success');
      protoOpen = false;
      toast.success(r.connected ? `Reconnected with ${PROTOCOL[id]}` : `IPVanish will use ${PROTOCOL[id]}`);
      if (r.connected) refreshIp(300);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      protoBusy = null;
    }
  }

  /** the kill switch can strand a remote phone when the tunnel blips, so turning it on is guarded */
  function setKill(on: boolean) {
    if (!on) return doKill(false).then((r) => r !== false);
    return guarded('kill', killCopy, (s) => doKill(true, s));
  }
  async function doKill(on: boolean, revertS: number | null = null): Promise<Partial<RevertTicket>[] | false> {
    killBusy = true;
    try {
      const r = await api.post<Revertable<Vpn>>('/vpn/kill-switch', { enabled: on, ...(revertS ? { revert_after_s: revertS } : {}) });
      accept(r);
      haptic(on ? 'success' : 'light');
      return [r];
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      killBusy = false;
    }
  }

  // gap: POST /vpn/dns-protection {enabled} → Vpn
  let dnsBusy = $state(false);
  async function setDns(on: boolean) {
    dnsBusy = true;
    try {
      accept(await api.post<Vpn>('/vpn/dns-protection', { enabled: on }));
      haptic(on ? 'success' : 'light');
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      dnsBusy = false;
    }
  }

  // ---------------------------------------------------------------- split tunnelling
  // gap: GET/PUT /vpn/split-tunnel — the row stays hidden until the agent answers
  let split = $state<SplitTunnel | null>(null);
  let splitOpen = $state(false);
  async function loadSplit() {
    try {
      split = await api.get<SplitTunnel>('/vpn/split-tunnel', { timeoutMs: 10000 });
    } catch {
      split = null;
    }
  }
  const splitValue = $derived.by(() => {
    if (!split) return '';
    const n = split.apps.filter((a) => a.enabled).length;
    const apps = `${n} app${n === 1 ? '' : 's'}`;
    if (split.mode === 'include') return n ? `Only ${apps}` : 'No apps';
    return n ? `${apps} bypass` : 'Off';
  });

  // ---------------------------------------------------------------- live counter + throughput
  let now = $state(Date.now());
  $effect(() => {
    // a 1 s tick for the connection timer, otherwise just enough to keep “Updated …” honest
    const fast = !!v?.since_ms && heroOn;
    const t = setInterval(() => (now = Date.now()), fast ? 1000 : 30000);
    return () => clearInterval(t);
  });

  const sys = topic<SystemSample>('system');
  let down = $state<number[]>([]);
  let up = $state<number[]>([]);
  $effect(() => {
    if (!heroOn) {
      untrack(() => {
        down = [];
        up = [];
      });
      return;
    }
    const s = sys.value;
    if (!s) return;
    untrack(() => {
      down = [...down.slice(-29), mbps(s.net.rx_bps)];
      up = [...up.slice(-29), mbps(s.net.tx_bps)];
    });
  });
  const session = $derived(v?.traffic ? v.traffic.rx_bytes + v.traffic.tx_bytes : null);

  // ---------------------------------------------------------------- tailscale actions
  let tsBusy = $state(false);
  /** turning Tailscale off while this phone talks to the PC through it ends the session: guarded */
  function setTs(on: boolean) {
    if (on) return doTs(true);
    return guarded('ts-off', tsCopy, (s) => doTs(false, s));
  }
  async function doTs(on: boolean, revertS: number | null = null): Promise<Partial<RevertTicket>[] | false> {
    tsBusy = true;
    try {
      const r = await api.post<Revertable<TailscaleStatus>>(`/vpn/tailscale/${on ? 'up' : 'down'}`, revertS ? { revert_after_s: revertS } : undefined, { timeoutMs: 30000 });
      ts = tsCache = r;
      haptic(on ? 'success' : 'light');
      if (on) pingAll();
      return [r];
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      tsBusy = false;
    }
  }

  let exitOpen = $state(false);
  let exitBusy = $state<string | null>(null);
  /** a new exit node reroutes all of the PC's traffic — from outside the LAN that can strand the phone: guarded */
  async function setExit(id: string | null) {
    if ((ts?.exit_node_id ?? null) === id) return void (exitOpen = false);
    if (!id || !riskOf('exit', route)) return void (await doExit(id));
    const peer = ts?.peers.find((x) => x.id === id)?.name ?? 'that device';
    const prev = exitPeer?.name ?? null;
    exitOpen = false;
    await tick();
    await guarded(
      'exit',
      (risk) => ({
        icon: 'arrow-up-circle',
        title: `Use ${peer} as Exit Node?`,
        lead: cutLead(risk),
        body: `All of ${pc}’s internet traffic will leave through ${peer}. If it can’t route back to this phone, change it from the PC.`,
        hold: 'Hold to Switch',
        done: `Traffic goes through ${peer}`,
        undo: prev ? `switch back to ${prev}` : 'go back to its own connection',
        undone: prev ? `Back on ${prev}` : 'Exit node is off again',
      }),
      (s) => doExit(id, s),
    );
  }
  async function doExit(id: string | null, revertS: number | null = null): Promise<Partial<RevertTicket>[] | false> {
    exitBusy = id ?? 'none';
    try {
      const r = await api.post<Revertable<TailscaleStatus>>('/vpn/tailscale/exit-node', { id, ...(revertS ? { revert_after_s: revertS } : {}) }, { timeoutMs: 30000 });
      ts = tsCache = r;
      haptic('success');
      exitOpen = false;
      const p = r.peers.find((x) => x.id === id);
      if (!r.revert_token) toast.success(p ? `Internet traffic now goes through ${p.name}` : 'Exit node turned off');
      refreshIp(300);
      return [r];
    } catch (e) {
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      exitBusy = null;
    }
  }

  // latency: `tailscale ping` reports the path too, so direct vs relayed is measured, not guessed
  let pings = $state<Record<string, TsPing>>({ ...pingCache });
  let pinging = $state<Record<string, boolean>>({});
  async function ping(p: TsPeer, loud = false) {
    pinging[p.id] = true;
    try {
      const r = await api.post<TsPing>('/vpn/tailscale/ping', { id: p.id }, { timeoutMs: 15000 });
      pings[p.id] = pingCache[p.id] = r;
      if (loud) {
        if (r.path === 'timeout' || r.latency_ms == null) {
          haptic('warning');
          toast.warning(`${p.name} didn’t reply`);
        } else {
          haptic('success');
          toast.success(`${p.name} replied in ${r.latency_ms} ms · ${r.path === 'direct' ? 'direct' : `relayed via ${(r.relay ?? 'DERP').toUpperCase()}`}`);
        }
      }
      delete pingErr[p.id];
    } catch (e) {
      pingErr[p.id] = true;
      if (loud) toast.error(e);
    } finally {
      delete pinging[p.id];
    }
  }
  let pingErr = $state<Record<string, boolean>>({});
  let pingedAll = false;
  /** ping every online device once on open (cached ones are skipped), then refresh them all every 30 s */
  function pingAll(again = false) {
    if (!ts || !tsOn || (pingedAll && !again)) return;
    pingedAll = true;
    for (const p of ts.peers) if (p.online && !pinging[p.id] && (again || !pingCache[p.id])) ping(p);
  }
  $effect(() => {
    if (!tsOn) return;
    const t = setInterval(() => document.visibilityState === 'visible' && untrack(() => pingAll(true)), 30000);
    return () => clearInterval(t);
  });

  async function wake(p: TsPeer) {
    const lan = lanAddr(p.addrs);
    if (!lan) return;
    try {
      const { devices } = await api.get<{ devices: { ip: string; mac: string }[] }>('/network/devices', { timeoutMs: 10000 });
      const d = devices.find((x) => x.ip === lan);
      if (!d?.mac) {
        haptic('warning');
        return void toast.warning(`${p.name} isn’t on this PC’s network right now`);
      }
      await api.post('/network/wol', { mac: d.mac });
      haptic('success');
      toast.success(`Sent a wake-up signal to ${p.name}`);
      setTimeout(loadTs, 20000);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  function go(url: string, what: string) {
    haptic('light');
    location.href = url;
    toast.show(`Opening ${what}…`, { icon: 'external' });
  }

  function peerMenu(p: TsPeer): MenuItem[] {
    const os = p.os.toLowerCase();
    const items: MenuItem[] = [];
    // devices that advertise an exit node lead with it — it's the one thing you'd long-press them for
    if (p.exit_node_option)
      items.push(
        p.is_exit_node || ts?.exit_node_id === p.id
          ? { label: 'Stop Using as Exit Node', icon: 'arrow-up-circle', run: () => setExit(null) }
          : { label: 'Use as Exit Node', icon: 'arrow-up-circle', disabled: !p.online, run: () => setExit(p.id) },
      );
    items.push(
      { label: 'Copy IP Address', icon: 'copy', run: () => copyText(p.ip, `${p.name}’s address`) },
      { label: 'Copy MagicDNS Name', icon: 'link', run: () => copyText(p.dns, p.dns) },
      { label: 'Ping', icon: 'activity', disabled: !p.online, run: () => ping(p, true) },
    );
    if (os === 'linux' || os === 'macos') items.push({ label: 'SSH', icon: 'terminal', disabled: !p.online, run: () => go(`ssh://${p.dns}`, `SSH to ${p.name}`) });
    if (os === 'windows') items.push({ label: 'Remote Desktop', icon: 'screen', disabled: !p.online, run: () => go(`rdp://full%20address=s:${p.dns}:3389`, `Remote Desktop to ${p.name}`) });
    if (os === 'macos') items.push({ label: 'Screen Sharing', icon: 'screen', disabled: !p.online, run: () => go(`vnc://${p.dns}`, `Screen Sharing to ${p.name}`) });
    if (!p.online && lanAddr(p.addrs) && (!caps.known || caps.has('network'))) items.push({ label: `Wake ${p.name}`, icon: 'power', run: () => wake(p) });
    return items;
  }

  const relayed = (p: TsPeer) => {
    const pg = pings[p.id];
    return pg && pg.path !== 'timeout' ? pg.path === 'derp' : !!p.relay;
  };
  const relayName = (p: TsPeer) => (pings[p.id]?.relay ?? p.relay ?? 'DERP').toUpperCase();
  const latency = (p: TsPeer) => {
    const pg = pings[p.id];
    return p.online && pg && pg.latency_ms != null ? pg.latency_ms : null;
  };
  const latTone = (p: TsPeer, ms: number) => (relayed(p) || ms > 80 ? 'warn' : 'good');
  const peerLine = (p: TsPeer) =>
    p.online ? `${p.ip} · ${relayed(p) ? `Relayed via ${relayName(p)}` : 'Direct'}` : `Last seen ${ago(p.last_seen_ms, now)}`;
  const isExit = (p: TsPeer) => p.is_exit_node || ts?.exit_node_id === p.id;

  let menus = $state<Record<string, ReturnType<typeof ContextMenu> | undefined>>({});

  // ---------------------------------------------------------------- AI
  type Prompt = { id: 'protect' | 'explain' | 'fastest' | 'tailscale'; label: string; question: string };
  /** not connected: the check chip connects first (through the guard), then runs the checks */
  const connectFirst = $derived(!!heroName && !connected);
  const PROMPTS = $derived<Prompt[]>([
    { id: 'protect', label: connectFirst ? 'Connect & check' : 'Am I safe?', question: 'Run a leak test.' },
    { id: 'explain', label: 'Explain connection', question: 'Explain my current VPN connection: where my traffic exits, the protocol, and anything I should change.' },
    ...(ip?.installed ? [{ id: 'fastest' as const, label: 'Fastest server', question: 'Which IPVanish server location is fastest for me, and when should I pick a far-away one?' }] : []),
    ...(ts?.installed ? [{ id: 'tailscale' as const, label: 'Tailscale status', question: 'Explain what Tailscale is doing on this PC, which devices I can reach, and whether an exit node is in use.' }] : []),
  ]);
  let aiQ = $state<Prompt | null>(null);
  /** Connect & check: 'connecting' while the hold/connect call runs, 'wait' until the live topic shows the tunnel up */
  let checkAfter = $state<'connecting' | 'wait' | null>(null);
  const aiActive = $derived(checkAfter ? (PROMPTS[0]?.label ?? null) : aiQ ? (PROMPTS.find((p) => p.id === aiQ!.id)?.label ?? aiQ.label) : null);
  let aiNonce = $state(0);
  const aiContext = $derived({
    topic: 'vpn',
    title: 'VPN',
    data: {
      connected,
      name: v?.name ?? null,
      location: viaIpv ? locLabel : null,
      protocol: ip?.protocol ? PROTOCOL[ip.protocol] : null,
      kill_switch: ip?.kill_switch ?? null,
      public_ip: pubShown ? { ip: pubShown.ip, place: placeLine(pubShown), vpn: pubShown.vpn } : null,
      ipvanish: ip ? { connected: ip.connected, country: ip.country, city: ip.city ?? null, server: ip.server, protocol: ip.protocol } : null,
      profiles: v?.profiles.map((p) => ({ name: p.name, status: p.status, tunnel: p.tunnel })) ?? [],
      tailscale: ts
        ? {
            running: tsOn,
            exit_node: exitPeer?.name ?? null,
            online_peers: onlineCount,
            peers: ts.peers.map((p) => ({ name: p.name, online: p.online, path: p.online ? (relayed(p) ? 'relayed' : 'direct') : null, latency_ms: latency(p) })),
          }
        : null,
    },
  });
  function runCheck() {
    aiQ = PROMPTS[0];
    aiNonce = Date.now();
  }
  async function pick(p: Prompt) {
    if (p.id === 'protect' && connectFirst && heroName) {
      if (pending || checkAfter) return;
      aiQ = null;
      checkAfter = 'connecting';
      const ok = await conn(heroName, true);
      checkAfter = ok ? 'wait' : null;
      return;
    }
    checkAfter = null;
    aiQ = p;
    aiNonce = Date.now();
  }
  // once the tunnel is really up, check IP / DNS / WebRTC / IPv6 / kill switch; give up if it never came up
  $effect(() => {
    if (checkAfter !== 'wait' || pending) return;
    const up = heroOn;
    untrack(() => {
      checkAfter = null;
      if (up) runCheck();
    });
  });

  // Am I Protected? — fixes offered for what actually failed, applied in a safe order (protect first, then connect)
  function fixPlan(r: LeakTest): FixOption[] {
    const bad = (id: string) => r.checks.some((c) => c.id === id && c.level !== 'pass');
    const out: FixOption[] = [];
    if (ip?.installed && ip.kill_switch === false && bad('killswitch')) out.push({ id: 'kill', label: 'Turn On Kill Switch', sub: 'Blocks the internet if the tunnel drops, so nothing leaks' });
    if (ip?.installed && ip.dns_protection === false && bad('dns')) out.push({ id: 'dns', label: 'Turn On DNS Protection', sub: 'Site lookups go through the tunnel, not your ISP' });
    if (heroName && !heroOn && (bad('ip') || bad('webrtc') || bad('ipv6'))) out.push({ id: 'connect', label: `Connect ${heroName}`, sub: ip?.installed ? `${locShort}${ip.protocol ? ` · ${PROTOCOL[ip.protocol]}` : ''} · hides your home IP` : 'Hides your home IP' });
    return out;
  }
  const fixFacts = () => ({
    target: ip?.installed ? `IPVanish · ${locShort}${ip?.protocol ? ` · ${PROTOCOL[ip.protocol]}` : ''}` : (heroName ?? 'VPN'),
    connected,
    kill_switch: ip?.kill_switch ?? null,
    dns_protection: ip?.dns_protection ?? null,
  });
  async function fix(ids: string[]) {
    const kill = ids.includes('kill') && !ip?.kill_switch;
    const dns = ids.includes('dns') && !ip?.dns_protection;
    const connect = ids.includes('connect') && !!heroName && !heroOn;
    const run: Run = async (s) => {
      const out: Partial<RevertTicket>[] = [];
      let ok = true;
      for (const [want, step] of [
        [kill, () => doKill(true, s)],
        [dns, () => setDns(true).then((x) => (x ? [] : false))],
        [connect, () => doConn(heroName!, true, s)],
      ] as const) {
        if (!want) continue;
        const r = await step();
        if (r === false) ok = false;
        else out.push(...r);
      }
      return ok || out.length ? out : false;
    };
    // one hold covers everything that could cut this session, so the fixes still apply in order
    if (connect) return guarded('connect', (risk) => connCopy(heroName!, risk, kill), run);
    if (kill) return guarded('kill', killCopy, run);
    return (await run(null)) !== false;
  }

  const profSub = (p: VpnProfile) => [p.server, p.tunnel].filter(Boolean).join(' · ');

  // ---------------------------------------------------------------- deep links (Shortcuts, notifications, other pages)
  // ?action=connect|disconnect  ?sheet=location|protocol|exit  ?check=1  ?peer=<device>
  let didAction = false;
  let didPeer = false;
  $effect(() => {
    if (!v || didAction) return;
    didAction = true;
    untrack(() => {
      const a = params.action;
      if (a === 'connect' && heroName && !heroOn) conn(heroName, true);
      else if (a === 'disconnect' && heroName && heroOn) conn(heroName, false);
      if (params.sheet === 'location' && ip?.installed) locOpen = true;
      else if (params.sheet === 'protocol' && ip?.installed) protoOpen = true;
      else if (params.sheet === 'exit') exitOpen = true;
      else if (params.sheet === 'cyberghost' && cg) cgOpen = true;
      if (params.check) runCheck();
      if (params.sheet === 'split') splitOpen = true;
    });
  });
  $effect(() => {
    const name = params.peer;
    if (!name || didPeer || !tsOn) return;
    const p = peers.find((x) => x.name === name || x.id === name);
    const m = p ? menus[p.id] : undefined;
    if (!m) return;
    didPeer = true;
    untrack(async () => {
      await tick();
      document.querySelector(`[data-peer="${p!.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'instant' });
      setTimeout(() => m.show(), 350);
    });
  });

  onMount(() => {
    if (!live.value) load();
    if (ts === undefined) loadTs().then(() => pingAll());
    else {
      loadTs();
      pingAll();
    }
    if (!ipCache || Date.now() - ipCache.fetched_ms > 60000) refreshIp();
    loadSplit();
    loadVpnSettings();
    return () => {
      clearTimeout(pubTimer);
      clearTimeout(pendingTimer);
    };
  });
</script>

<Page title="VPN" subtitle={enabled && v ? (live.stale ? 'Offline · showing the last known status' : `Updated ${ago(v.updated_ms, now)}`) : undefined} onrefresh={enabled ? refresh : undefined}>
  {#if !enabled}
    <div class="empty">
      <EmptyState icon="shield" title="No VPN on This PC" body="Add a VPN connection on this computer to control it here.">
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
      <div class="hero surface compact" aria-busy="true">
        <Skeleton w={72} h={72} r="50%" />
        <Skeleton w={160} h={26} r="8px" />
        <Skeleton w={200} h={16} r="6px" />
        <Skeleton w={230} h={30} r="var(--r-pill)" />
        <div class="sk-btn"><Skeleton h={50} r="var(--r-pill)" /></div>
      </div>
    {/if}
  {:else}
    <!-- ============================================================ hero -->
    {@const idle = phase === 'off' || phase === 'connecting'}
    <!-- nothing hides this PC: say so in words and a glyph, not just amber -->
    {@const exposed = phase === 'off' && !connected && !pubShown?.vpn}
    <section class="hero surface" class:compact={idle} data-phase={phase} class:stale={live.stale}>
      <Emblem {phase} stale={live.stale} {exposed} compact={idle} />

      <h2 class="st" aria-live="polite">
        {#if exposed}<span class="st-warn" aria-hidden="true"><Icon name="warning" size={20} stroke={2.3} /></span>{/if}
        <span>{phase === 'on' ? 'Connected' : phase === 'connecting' ? 'Connecting…' : phase === 'disconnecting' ? 'Disconnecting…' : 'Not Connected'}</span>
      </h2>
      <p class="where">
        {#if phase === 'on' && heroName === 'IPVanish'}
          <Flag code={ip?.country_code} png={ip?.flag_png_base64} size={20} />
          <span>IPVanish · {locLabel}</span>
        {:else if phase === 'on' && heroProfile}
          <span>{heroProfile.name}{heroProfile.server ? ` · ${heroProfile.server}` : ''}</span>
        {:else if phase === 'connecting'}
          <span>{heroName === 'IPVanish' ? `IPVanish · ${locLabel}` : heroName}</span>
        {:else if phase === 'off' && otherOn}
          <span>{otherOn.name} is connected · {heroName} is off</span>
        {:else if exposed}
          <span><span class="exp">Exposed</span> — sites see this PC’s real IP</span>
        {:else if phase === 'off'}
          <span>Sites can see this PC’s real IP address</span>
        {:else}
          <span>{heroName}</span>
        {/if}
      </p>

      <!-- what websites actually see -->
      {#if pubShown || pubBusy}
        {@const pipExposed = !!pubShown && !pubShown.vpn && !connected}
        <Pressable
          class="pip {pipExposed ? 'exposed' : pubShown?.vpn ? 'hidden' : ''} {pubBusy ? 'busy' : ''}"
          feedback="scale"
          haptic="tick"
          disabled={!pubShown}
          label={pubShown ? `Public IP ${pubShown.ip}, ${placeLine(pubShown)}${pipExposed ? ', visible to every site' : ''}. Copy` : 'Checking public IP'}
          onclick={() => pubShown && copyText(pubShown.ip, 'public IP address')}
        >
          <span class="pip-ic" aria-hidden="true">
            {#if pubBusy}<Spinner size={13} />{:else}<Icon name={pubShown?.vpn ? 'lock' : pipExposed ? 'eye' : 'globe'} size={14} stroke={2.2} />{/if}
          </span>
          {#if pubShown}
            <span class="pip-ip">{pubShown.ip}</span>
            {#if placeLine(pubShown)}<span class="pip-dot" aria-hidden="true">·</span><span class="pip-pl">{placeLine(pubShown)}</span>{/if}
          {:else}
            <span class="pip-pl">Checking public IP…</span>
          {/if}
        </Pressable>
      {/if}

      {#if phase === 'on'}
        {#if down.length}
          <div class="tpw"><Throughput {down} {up} /></div>
        {/if}
        <dl class="stats">
          {#if heroName === 'IPVanish'}
            <div><dt>Time</dt><dd class="num">{v.since_ms ? since(v.since_ms, now) : '—'}</dd></div>
            {#if session != null}
              <div><dt>Data</dt><dd class="num">{bytes(session)}</dd></div>
            {:else}
              <div><dt>Server</dt><dd>{ip?.server?.split('.')[0] ?? '—'}</dd></div>
            {/if}
            <div><dt>Protocol</dt><dd>{ip?.protocol ? PROTOCOL[ip.protocol] : '—'}</dd></div>
          {:else if heroProfile}
            <div><dt>Tunnel</dt><dd>{heroProfile.tunnel || '—'}</dd></div>
            <div><dt>Server</dt><dd>{heroProfile.server?.split('.')[0] ?? '—'}</dd></div>
          {/if}
        </dl>
      {/if}

      {#if heroName}
        <div class="act">
          {#if heroOn && !pending}
            {#if heroName === 'IPVanish' && ip?.can_disconnect === false}
              <Button full size="lg" variant="gray" icon="external" onclick={() => openApp('Disconnect from the IPVanish app on your PC.')}>Disconnect in IPVanish</Button>
            {:else}
              <Button full size="lg" variant="gray" onclick={() => conn(heroName!, false)}>Disconnect</Button>
            {/if}
          {:else if heroName === 'CyberGhost' && !cgReady}
            <Button full size="lg" icon="settings" onclick={() => (cgOpen = true)}>Set Up CyberGhost</Button>
          {:else}
            <Button full size="lg" icon={pending ? undefined : 'shield'} loading={heroBusy} disabled={!!pending} onclick={() => conn(heroName!, true)}>
              {heroBusy ? (pending!.to === 'on' ? 'Connecting…' : 'Disconnecting…') : heroName === 'IPVanish' ? (ip?.city || ip?.country ? `Connect to ${locShort}` : 'Connect IPVanish') : `Connect ${heroName}`}
            </Button>
          {/if}
        </div>
        {#if heroName === 'IPVanish' && ip?.can_disconnect === false && phase === 'on'}
          <p class="note t-footnote">{ip.protocol ? PROTOCOL[ip.protocol] : 'This'} connections are managed by the IPVanish app.</p>
        {:else if phase === 'off' && heroName === 'IPVanish' && ip?.requires_windows_dialog}
          <p class="note t-footnote">Windows will ask for your IPVanish password on the PC.</p>
        {/if}
      {/if}
    </section>

    <AiChips wrap prompts={PROMPTS} active={aiActive} onpick={(p) => pick(p as Prompt)} />
    {#if aiQ?.id === 'protect'}
      <div class="ai">
        <ProtectCheck nonce={aiNonce} plan={fixPlan} facts={fixFacts} onfix={fix} onclose={() => (aiQ = null)} />
      </div>
    {:else if aiQ}
      <div class="ai">
        <AiAnswer context={aiContext} question={aiQ.question} title={aiQ.label} nonce={aiNonce} onclose={() => (aiQ = null)}>
          {#snippet footer()}
            {#if aiQ?.id === 'fastest'}
              <div class="aif"><Button size="sm" variant="tinted" icon="location" onclick={() => (locOpen = true)}>Choose Location</Button></div>
            {/if}
          {/snippet}
        </AiAnswer>
      </div>
    {/if}

    <!-- ============================================================ CyberGhost -->
    {#if cg}
      <ListGroup
        header="CyberGhost"
        footer={cg.native ? "Uses CyberGhost on this Mac. Sign in and approve its VPN configuration there. App control needs Accessibility and System Events." : cgReady
          ? 'OpenVPN profile and credentials are configured on this PC.'
          : (cg.setup ?? 'Configure your CyberGhost OpenVPN profile and credentials right here.')}
      >
        {#if cgReady}
          {@const cgBusy = pending?.name === 'CyberGhost'}
          <ListRow
            title="CyberGhost"
            subtitle={cg.native ? 'macOS · ' + (cg.state === 'Unknown' ? 'Check status on Mac' : cg.state) : cgOn ? [cg.remote, cg.proto?.toUpperCase(), 'Connected'].filter(Boolean).join(' · ') : [cg.remote, cg.proto?.toUpperCase()].filter(Boolean).join(' · ') || 'OpenVPN · Ready'}
            icon="vpn"
            iconTint={cgOn ? 'good' : 'accent'}
          >
            {#snippet accessory()}
              {#if cgBusy}
                <span class="rbusy"><Spinner size={18} /></span>
              {:else}
                {#key swKey}<Switch checked={cgOn} disabled={!!pending} label="CyberGhost VPN" onchange={(c) => conn('CyberGhost', c)} />{/key}
              {/if}
            {/snippet}
          </ListRow>
        {:else}
          <ListRow title="Set Up CyberGhost" subtitle={cg.setup ?? 'Add .ovpn profile & credentials'} icon="warning" iconTint="warn" chevron onclick={() => (cgOpen = true)} />
        {/if}
        {#if cg.native}
          <ListRow title="Check CyberGhost Status" subtitle="Read the Mac connection without changing it" icon="refresh" iconTint="accent" onclick={checkMacVpn} />
          <ListRow title="Open CyberGhost on Mac" icon="external" iconTint="accent" onclick={() => openApp('Opened CyberGhost on your Mac')} />
        {:else}
        <ListRow title="CyberGhost Settings" subtitle="Profile, credentials, IPv6 block & OpenVPN path" icon="sliders" iconTint="accent" chevron onclick={() => (cgOpen = true)} />
        {/if}
      </ListGroup>
    {/if}

    <!-- ============================================================ VPN settings -->
    {#if vpnSettings || vpnChoices.length > 0}
      <ListGroup header="VPN Settings" footer="Default VPN is used by Quick Controls and auto-connect rules.">
        {#if vpnChoices.length > 1}
          <ListRow title="Default VPN" value={preferredVpn} icon="shield" iconTint="accent" chevron onclick={() => (prefOpen = true)} />
        {/if}
        {#if vpnSettings}
          <ListRow title="Connect VPN on PC Startup" subtitle={`Automatically connect ${preferredVpn} when AlwaysOn starts`} icon="power" iconTint={vpnSettings.auto_connect_on_boot ? 'good' : 'neutral'}>
            {#snippet accessory()}
              <Switch checked={vpnSettings!.auto_connect_on_boot} disabled={settingsBusy} label="Connect VPN on PC startup" onchange={(on) => saveVpnSettings({ auto_connect_on_boot: on })} />
            {/snippet}
          </ListRow>
        {/if}
        {#if !caps.isMac}<ListRow title="Windows VPN Settings" subtitle="Open system VPN settings on this PC" icon="external" iconTint="neutral" chevron={false} onclick={openVpnSettings} />{/if}
      </ListGroup>
    {/if}

    <!-- ============================================================ IPVanish controls -->
    {#if ip?.installed}
      <ListGroup header="IPVanish" footer="The kill switch blocks the internet if the VPN drops, so your real address never leaks.">
        <ListRow title="Location" value={locLabel} chevron onclick={() => (locOpen = true)}>
          {#snippet leading()}
            <span class="lic" aria-hidden="true">
              {#if ip?.country_code}<Flag code={ip.country_code} png={ip.flag_png_base64} size={22} />{:else}<Icon name="bolt" size={16} stroke={2} />{/if}
            </span>
          {/snippet}
        </ListRow>
        <ListRow title="Protocol" value={ip.protocol ? PROTOCOL[ip.protocol] : 'Automatic'} icon="key" iconTint="neutral" chevron onclick={() => (protoOpen = true)} />
        <ListRow title="Kill Switch" icon="lock" iconTint={ip.kill_switch ? 'good' : 'neutral'}>
          {#snippet accessory()}
            {#if killBusy}<span class="rbusy"><Spinner size={18} /></span>{:else}{#key swKey}<Switch checked={!!ip?.kill_switch} label="Kill switch" onchange={setKill} />{/key}{/if}
          {/snippet}
        </ListRow>
        {#if ip.dns_protection != null}
          <ListRow title="DNS Protection" subtitle={ip.dns_protection ? undefined : 'Your ISP can see the sites you look up'} icon="globe" iconTint={ip.dns_protection ? 'good' : 'neutral'}>
            {#snippet accessory()}
              {#if dnsBusy}<span class="rbusy"><Spinner size={18} /></span>{:else}<Switch checked={!!ip?.dns_protection} label="DNS protection" onchange={setDns} />{/if}
            {/snippet}
          </ListRow>
        {/if}
        {#if split}
          <ListRow title="Split Tunnelling" value={splitValue} icon="apps" iconTint={split.apps.some((a) => a.enabled) ? 'accent' : 'neutral'} chevron onclick={() => (splitOpen = true)} />
        {/if}
        <ListRow title="Open IPVanish on PC" icon="external" iconTint="neutral" chevron={false} onclick={() => openApp()} />
      </ListGroup>
    {/if}

    <Rules bind:this={rules} {preferredVpn} {vpnChoices} cyberghostReady={cgReady} onOpenCyberGhost={() => cg?.native ? void openApp('Opened CyberGhost on your Mac') : (cgOpen = true)} />

    <!-- ============================================================ other connections -->
    {#if others.length}
      <ListGroup header="Other Connections">
        {#each others as p (p.name)}
          {@const on = p.status === 'Connected'}
          {@const busy = pending?.name === p.name}
          <ListRow title={p.name} subtitle={profSub(p)} icon="vpn" iconTint={on ? 'good' : 'neutral'}>
            {#snippet accessory()}
              {#if busy}
                <span class="rbusy"><Spinner size={18} /></span>
              {:else}
                {#key swKey}<Switch checked={on} disabled={!!pending} label={`${p.name} VPN`} onchange={(c) => conn(p.name, c)} />{/key}
              {/if}
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}

    <!-- ============================================================ tailscale -->
    {#if ts?.installed}
      <ListGroup
        header="Tailscale"
        footer={tsOn
          ? `${ts.tailnet}${ts.magic_dns ? ' · MagicDNS on' : ''}${route === 'tailscale' ? ` · This phone reaches ${pc} through Tailscale, so turning it off asks first.` : ''}`
          : 'Your devices can’t reach this PC while Tailscale is off.'}
      >
        <ListRow title="Tailscale" subtitle={tsOn ? `${ts.self.name} · ${ts.self.ip}` : ts.backend_state === 'NeedsLogin' ? 'Signed out — log in on the PC' : 'Off'}>
          {#snippet leading()}
            <span class="tsi" class:on={tsOn} aria-hidden="true"><Icon name="tailscale" size={18} /></span>
          {/snippet}
          {#snippet accessory()}
            {#if tsBusy}<span class="rbusy"><Spinner size={18} /></span>{:else}{#key swKey}<Switch checked={tsOn} label="Tailscale" disabled={ts?.backend_state === 'NeedsLogin'} onchange={setTs} />{/key}{/if}
          {/snippet}
        </ListRow>
        <ListRow
          title="Exit Node"
          value={exitPeer ? `${exitPeer.name}${latency(exitPeer) != null ? ` · ${latency(exitPeer)} ms` : ''}` : 'None'}
          icon="arrow-up-circle"
          iconTint={exitPeer ? 'accent' : 'neutral'}
          disabled={!tsOn}
          chevron
          onclick={() => (exitOpen = true)}
        />
        {#if tsOn}
          <ListRow title="This PC’s Address" subtitle={ts.self.dns} value={ts.self.ip} icon="copy" iconTint="neutral" chevron={false} onclick={() => copyText(ts!.self.ip, 'this PC’s Tailscale address')} />
        {/if}
      </ListGroup>

      {#if tsOn && peers.length}
        <ListGroup header={`Devices · ${onlineCount} online`} footer={`Tap a device to use it as an exit node, copy its address, ping, connect or wake it.`}>
          {#each peers as p (p.id)}
            {@const ms = latency(p)}
            {@const pg = pings[p.id]}
            <div class="peer" data-peer={p.id}>
              <ContextMenu bind:this={menus[p.id]} title={`${p.name} · ${p.dns}`} items={peerMenu(p)}>
                <Pressable
                  class="pmain"
                  feedback="highlight"
                  haptic="tick"
                  onclick={() => menus[p.id]?.show()}
                  label={`${p.name}, ${osLabel(p.os)}, ${p.online ? (ms != null ? `online, ${ms} milliseconds` : 'online') : `offline, last seen ${ago(p.last_seen_ms, now)}`}. Actions`}
                >
                  <span class="pic" class:on={p.online} aria-hidden="true" title={osLabel(p.os)}>
                    <Icon name={osIcon(p.os, p.name)} size={18} stroke={1.8} />
                    <span class="dot"></span>
                  </span>
                  <span class="ptx">
                    <span class="pt">
                      {p.name}
                      {#if isExit(p)}<span class="badge">Exit Node</span>{/if}
                    </span>
                    <span class="ps">{peerLine(p)}</span>
                  </span>
                  {#if p.online}
                    {#if ms != null}
                      <span class="lat {latTone(p, ms)}"><span class="ldot" aria-hidden="true"></span>{ms} ms</span>
                    {:else if pg?.path === 'timeout'}
                      <span class="lat warn">No reply</span>
                    {:else if pinging[p.id] || (!pg && !pingErr[p.id])}
                      <span class="lat"><Spinner size={14} /></span>
                    {:else}
                      <span class="lat">— ms</span>
                    {/if}
                  {/if}
                </Pressable>
              </ContextMenu>
            </div>
          {/each}
        </ListGroup>
      {/if}
    {/if}
  {/if}
</Page>

<!-- ============================================================ sheets -->
<Guard bind:this={guard} {pc} {route} {host} onsettled={settled} />
{#if cg}
  {#if !caps.isMac}<CyberGhostSheet bind:open={cgOpen} onupdated={() => load()} />{/if}
{/if}
{#if vpnChoices.length > 1}
  <Sheet bind:open={prefOpen} title="Default VPN" subtitle="Used as your main VPN in Control and auto-connect rules">
    <ListGroup>
      {#each vpnChoices as name (name)}
        <ListRow title={name} subtitle={caps.isMac ? 'macOS VPN' : name === 'CyberGhost' ? 'OpenVPN supervised by AlwaysOn' : name === 'IPVanish' ? 'IPVanish Windows app / IKEv2' : 'Windows VPN profile'} icon="vpn" iconTint={name === 'CyberGhost' ? 'accent' : 'neutral'} checked={preferredVpn === name} onclick={() => { prefOpen = false; void saveVpnSettings({ preferred_vpn: name }); }} />
      {/each}
    </ListGroup>
  </Sheet>
{/if}
{#if ip?.installed}
  <LocationSheet bind:open={locOpen} current={{ cc: ip.country_code ?? null, city: ip.city ?? null }} connected={viaIpv} onpick={setLocation} />

  <Sheet bind:open={protoOpen} title="Protocol" subtitle={viaIpv ? 'Changing it reconnects IPVanish for a moment' : 'Used the next time IPVanish connects'}>
    <ListGroup>
      {#each PROTOCOLS as pr (pr.id)}
        <ListRow title={pr.label} subtitle={pr.sub} checked={ip.protocol === pr.id || (pr.id === 'openvpn_udp' && ip.protocol === 'openvpn')} disabled={!!protoBusy} onclick={() => setProto(pr.id)}>
          {#snippet accessory()}
            {#if protoBusy === pr.id}<Spinner size={18} />{:else if pr.badge}<span class="rec">{pr.badge}</span>{/if}
          {/snippet}
        </ListRow>
      {/each}
    </ListGroup>
  </Sheet>
{/if}
{#if split}
  <SplitTunnelSheet bind:open={splitOpen} {split} connected={viaIpv} onsaved={(s) => (split = s)} />
{/if}

<Sheet bind:open={exitOpen} title="Exit Node" subtitle="Send all of this PC’s internet traffic through another device">
  {#if ts}
    {@const opts = ts.peers.filter((p) => p.exit_node_option)}
    <ListGroup footer={viaIpv ? 'IPVanish is on — using an exit node at the same time usually breaks one of them.' : undefined}>
      <ListRow title="None" subtitle="Use this PC’s own connection" checked={!ts.exit_node_id} onclick={() => setExit(null)}>
        {#snippet accessory()}{#if exitBusy === 'none'}<Spinner size={18} />{/if}{/snippet}
      </ListRow>
      {#each opts as p (p.id)}
        {@const ms = latency(p)}
          <ListRow
            title={p.name}
            subtitle={p.online
              ? `${osLabel(p.os)} · ${relayed(p) ? `relayed via ${relayName(p)}` : 'direct'}${ms != null ? ` · ${ms} ms` : ''}`
              : `${osLabel(p.os)} · last seen ${ago(p.last_seen_ms, now)}`}
            value={p.online ? undefined : 'Offline'}
            checked={ts.exit_node_id === p.id}
            disabled={!p.online || !!exitBusy}
            onclick={() => setExit(p.id)}
          >
            {#snippet leading()}
              <span class="pic" class:on={p.online} aria-hidden="true">
                <Icon name={osIcon(p.os, p.name)} size={18} stroke={1.8} />
                <span class="dot"></span>
              </span>
            {/snippet}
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
  }
  /* idle: small emblem, tight rhythm — the checks and the first settings group stay above the fold */
  .hero.compact {
    gap: 6px;
    padding-top: var(--sp-5);
    padding-bottom: var(--sp-4);
    margin-bottom: var(--sp-4);
  }
  .hero.compact .st {
    font-size: var(--fs-title2);
  }
  .hero.compact .act {
    margin-top: var(--sp-3);
  }
  .hero.compact .sk-btn {
    margin-top: var(--sp-3);
  }
  .sk-btn {
    align-self: stretch;
    margin-top: var(--sp-4);
  }
  .st {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin: 0;
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    letter-spacing: -0.025em;
    color: var(--label);
  }
  .st-warn {
    display: grid;
    place-items: center;
    color: var(--warn);
  }
  .exp {
    font-weight: var(--w-semibold);
    color: var(--warn);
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

  /* public IP pill */
  .hero :global(.pip) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-height: 32px;
    margin-top: var(--sp-1);
    padding: 5px 12px 5px 8px;
    border-radius: var(--r-pill);
    background: var(--fill-3, var(--fill));
    color: var(--label-2);
    font-size: var(--fs-footnote);
  }
  .hero :global(.pip.exposed) {
    background: var(--warn-bg);
    color: var(--label);
  }
  .hero :global(.pip.hidden) {
    background: var(--good-bg);
    color: var(--label);
  }
  .pip-ic {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    color: var(--label-3);
  }
  .hero :global(.pip.exposed .pip-ic) {
    color: var(--warn);
  }
  .hero :global(.pip.hidden .pip-ic) {
    color: var(--good);
  }
  .pip-ip {
    font-family: var(--font-mono);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pip-dot {
    color: var(--label-3);
  }
  .pip-pl {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hero :global(.pip.busy .pip-ip),
  .hero :global(.pip.busy .pip-pl) {
    opacity: 0.5;
    transition: opacity var(--dur-ui) var(--ease-out);
  }

  .tpw {
    align-self: stretch;
    margin-top: var(--sp-4);
  }
  .stats {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    align-self: stretch;
    margin: var(--sp-3) 0 0;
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
  .stats .num {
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
  .ai {
    margin-bottom: var(--sp-5);
  }
  .aif {
    margin-top: var(--sp-3);
  }

  .rbusy {
    display: grid;
    place-items: center;
    width: 51px;
    height: 31px;
  }
  .lic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill);
    color: var(--accent);
  }
  .rec {
    padding: 3px 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }

  /* ---------------------------------------------------------------- tailscale */
  .tsi {
    position: relative;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill);
    color: var(--label-2);
    overflow: hidden;
  }
  /* crossfade a solid layer instead of animating background-color */
  .tsi::before {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--label);
    opacity: 0;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .tsi :global(svg) {
    position: relative;
  }
  .tsi.on {
    color: var(--surface);
  }
  .tsi.on::before {
    opacity: 1;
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
    z-index: 1;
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
    background: var(--accent-soft);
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
    text-align: left;
  }
  .pt {
    display: flex;
    align-items: center;
    gap: 6px;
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
  .lat {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .ldot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }
  .lat.good {
    color: var(--good);
  }
  .lat.warn {
    color: var(--warn);
  }
  .badge {
    flex-shrink: 0;
    padding: 2px 7px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }
</style>
