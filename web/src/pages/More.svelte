<!--
  More: every destination, iOS-Settings style.
  • PC profile card on top (name, OS, connection, uptime → Your PC) with Settings right beneath.
  • Pinned (long-press any row → Pin) and Recent (visits tracked by the router) up top.
  • Each page gets its own coloured tile and a live trailing value (Updates badge, Battery %,
    Miner earnings, Camera state…) streamed from topics while this page is on screen.
  • Search covers pages, deep links and quick actions (the command bar's index, lib/core/search.ts)
    with an "Ask Gemini “…”" row that hands the query to the command bar.
  • The sparkle in the nav bar opens the command bar.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { GROUPS, ROUTES, findRoute, type RouteDef, type PageProps } from '$lib/router/routes';
  import { getLayer } from '$lib/router/layer';
  import { nav } from '$lib/router/router.svelte';
  import { caps, session } from '$lib/core/session.svelte';
  import { hub, topic } from '$lib/core/live.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { runAction } from '$lib/core/actions';
  import { search, loadActions, cachedActions, routeColor, allowed, type Hit } from '$lib/core/search';
  import { inbox } from './core/settings/inbox.svelte.js';
  import type { ActionSpec } from '$lib/types/core';
  import type { SystemSample, PerfState, NetworkStatus } from '$lib/types/system';
  import type { MediaState, ViewerState } from '$lib/types/desktop';
  import type { MinerStatus } from '$lib/types/miner';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { WeatherTopic, CalendarTopic, VpnTopic, AirPodsTopic, AutomationsTopic, ShortcutsTopic } from '$lib/types/extras';

  let { params: _params }: PageProps = $props();

  let query = $state('');
  const q = $derived(query.trim());
  let specs = $state<ActionSpec[]>(cachedActions());
  loadActions()
    .then((a) => (specs = a))
    .catch(() => {});

  // ------------------------------------------------------------------ destinations
  const minerRoute = findRoute('miner')!;
  const visible = $derived(ROUTES.filter((r) => r.group && r.path !== 'settings' && allowed(r.cap)));
  const sections = $derived(
    GROUPS.map((g) => ({
      ...g,
      routes: [...(g.id === 'monitor' && allowed(minerRoute.cap) ? [minerRoute] : []), ...visible.filter((r) => r.group === g.id)],
    })).filter((g) => g.routes.length > 0),
  );
  const routable = (p: string) => {
    const r = findRoute(p);
    return r && !r.public && allowed(r.cap) ? r : undefined;
  };
  const pinned = $derived((settings.current.pinned ?? []).map(routable).filter((r): r is RouteDef => !!r));
  const recent = $derived(
    (settings.current.recents ?? [])
      .filter((p) => !(settings.current.pinned ?? []).includes(p))
      .map(routable)
      .filter((r): r is RouteDef => !!r)
      .slice(0, 4),
  );

  function togglePin(r: RouteDef) {
    const cur = settings.current.pinned ?? [];
    const on = cur.includes(r.path);
    settings.set('pinned', on ? cur.filter((p) => p !== r.path) : [...cur, r.path]);
    haptic(on ? 'tick' : 'success');
    toast.show(on ? `Unpinned ${r.title}` : `Pinned ${r.title}`, { kind: on ? 'info' : 'success' });
  }
  function forget(r: RouteDef) {
    settings.set(
      'recents',
      (settings.current.recents ?? []).filter((p) => p !== r.path),
    );
    haptic('tick');
  }
  function clearRecents() {
    settings.set('recents', []);
    haptic('tick');
  }

  // ------------------------------------------------------------------ live values
  // Topics are only read while this page is the visible layer, so More never keeps streams open
  // in the background.
  const layer = getLayer();
  const live = $derived(layer ? layer.active : true);
  const sysT = topic<SystemSample>('system');
  const perfT = topic<PerfState>('perf');
  const netT = topic<NetworkStatus>('network');
  const mediaT = topic<MediaState>('media');
  const camT = topic<ViewerState>('camera');
  const screenT = topic<ViewerState>('screen');
  const micT = topic<ViewerState>('mic');
  const minerT = topic<MinerStatus>('miner');
  const pkgT = topic<PackagesTopic>('packages');
  const wxT = topic<WeatherTopic>('weather');
  const calT = topic<CalendarTopic>('calendar');
  const vpnT = topic<VpnTopic>('vpn');
  const podsT = topic<AirPodsTopic>('airpods');
  const autoT = topic<AutomationsTopic>('automations');
  const shortT = topic<ShortcutsTopic>('shortcuts');

  type Live = { text?: string; badge?: number; tone?: 'good' | 'warn' | 'bad' | 'accent' };
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const read = <T,>(t: { value: T | undefined }, c?: string): T | undefined => (live && allowed(c) ? t.value : undefined);

  function when(ev: { start: string; all_day: boolean }): string {
    if (ev.all_day) return 'All day';
    const d = new Date(ev.start);
    if (Number.isNaN(d.getTime())) return '';
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { weekday: 'short' })} ${t}`;
  }

  const values = $derived.by((): Record<string, Live> => {
    const v: Record<string, Live> = {};
    const sys = read(sysT, 'system');
    if (sys) {
      v.system = { text: `CPU ${Math.round(sys.cpu.usage)}%` };
      v.processes = { text: `${sys.process_count}` };
      if (sys.battery) v.battery = { text: `${sys.battery.plugged ? 'Charging · ' : ''}${Math.round(sys.battery.percent)}%`, tone: sys.battery.percent <= 20 && !sys.battery.plugged ? 'bad' : undefined };
    }
    const perf = read(perfT, 'perf');
    if (perf?.mode) v.performance = { text: cap(perf.mode) };
    const net = read(netT, 'network');
    if (net) v.network = { text: net.ssid ?? (net.online ? 'Online' : 'Offline'), tone: net.online ? undefined : 'bad' };
    const m = read(mediaT, 'media');
    if (m) v.media = { text: m.active && m.title ? (m.playing ? m.title : 'Paused') : 'Not Playing' };
    const cam = read(camT, 'camera');
    if (cam) v.camera = cam.active ? { text: cam.viewers.length > 1 ? `Live · ${cam.viewers.length}` : 'Live', tone: 'bad' } : { text: 'Off' };
    const scr = read(screenT, 'screen');
    if (scr?.active) v.screen = { text: 'Viewing', tone: 'accent' };
    const mic = read(micT, 'mic');
    if (mic?.active) v.talkback = { text: 'Listening', tone: 'bad' };
    const miner = read(minerT, 'miner');
    if (miner) {
      const net$ = miner.earnings?.net_daily_usd;
      v.miner =
        miner.state === 'mining'
          ? { text: net$ != null ? `Mining · $${net$.toFixed(2)}/d` : 'Mining', tone: 'good' }
          : { text: cap(miner.state), tone: miner.state === 'failed' || miner.state === 'cooling' ? 'bad' : miner.state === 'stopped' || miner.state === 'paused' ? 'warn' : undefined };
    }
    const pkg = read(pkgT, 'packages');
    if (pkg) v.packages = pkg.total_updates ? { badge: pkg.total_updates } : { text: pkg.checking ? 'Checking…' : 'Up to Date' };
    const wx = read(wxT, 'weather');
    if (wx?.current) v.weather = { text: `${Math.round(wx.current.temp)}°` };
    const cal = read(calT, 'calendar');
    if (cal) v.calendar = { text: cal.next ? when(cal.next) : 'Free' };
    const vpn = read(vpnT, 'vpn');
    if (vpn) v.vpn = { text: vpn.connected ? (vpn.name ?? 'Connected') : 'Off', tone: vpn.connected ? 'good' : undefined };
    const pods = read(podsT, 'airpods');
    if (pods) v.airpods = { text: pods.connected ? (pods.min_percent != null ? `${pods.min_percent}%` : 'Connected') : 'Not Connected' };
    const au = read(autoT, 'automations');
    if (au) v.automations = { text: `${au.automations.filter((a) => a.enabled).length} On` };
    const sc = read(shortT, 'shortcuts');
    if (sc) v.shortcuts = { text: `${sc.shortcuts.length}` };
    return v;
  });

  // ------------------------------------------------------------------ PC header card
  // Alerts inbox: unread warning/error count (refresh on open, live bumps while here)
  $effect(() => {
    void inbox.refresh(true);
    return inbox.watch();
  });
  const info = $derived(session.info);
  const uptime = $derived.by(() => {
    const s = read(sysT, 'system')?.uptime_s;
    if (!s) return '';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const mi = Math.floor((s % 3600) / 60);
    return `up ${d ? `${d}d ${h}h` : h ? `${h}h ${mi}m` : `${mi}m`}`;
  });
  const conn = $derived(
    hub.status === 'live'
      ? { label: 'Online', tone: 'good' }
      : hub.status === 'connecting' || hub.status === 'reconnecting'
        ? { label: 'Connecting…', tone: 'warn' }
        : { label: 'Offline', tone: 'bad' },
  );

  // ------------------------------------------------------------------ search
  const results = $derived(q ? search(q, specs, { pages: 8, jumps: 3, actions: 5 }) : null);
  const nothing = $derived(!!results && !results.nav.length && !results.actions.length);
  let actState = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let confirm = $state<ActionSpec | null>(null);
  let confirmOpen = $state(false);

  async function run(a: ActionSpec, confirmed = false) {
    if (a.dangerous && !confirmed) {
      confirm = a;
      confirmOpen = true;
      haptic('warning');
      return;
    }
    actState[a.id] = 'run';
    try {
      await runAction(a.id, {}, { silent: true });
      actState[a.id] = 'ok';
      confirmOpen = false;
      haptic('success');
      toast.success(`${a.title} — done`);
    } catch (e) {
      actState[a.id] = 'err';
      haptic('error');
      toast.error(e);
    }
  }
  function askGemini() {
    haptic('tick');
    overlays.openCommand(q, { submit: true });
  }
  function hitIcon(h: Hit): IconName {
    return h.kind === 'page' ? h.r.icon : h.kind === 'jump' ? h.j.icon : h.a.dangerous ? 'warning' : 'bolt';
  }
</script>

{#snippet value(path: string)}
  {@const v = values[path]}
  {#if v?.badge}
    <Badge tone="bad" count={v.badge} />
  {:else if v?.text}
    <span class="val {v.tone ?? ''}">{v.text}</span>
  {/if}
{/snippet}

{#snippet row(r: RouteDef, where: 'pinned' | 'recent' | 'list')}
  {@const isPinned = (settings.current.pinned ?? []).includes(r.path)}
  <ContextMenu
    title={r.title}
    items={[
      { label: 'Open', icon: 'chevron-right', run: () => nav.push(r.path) },
      { label: isPinned ? 'Unpin' : 'Pin to Top', icon: isPinned ? 'pin-off' : 'pin', run: () => togglePin(r) },
      ...(where === 'recent' ? [{ label: 'Remove from Recent', icon: 'close' as IconName, run: () => forget(r) }] : []),
    ]}
  >
    <ListRow icon={r.icon} iconColor={routeColor(r.path)} iconTint={r.tint ?? 'accent'} title={r.title} subtitle={where === 'list' ? r.summary : undefined} to={r.path}>
      {#snippet accessory()}{@render value(r.path)}{/snippet}
    </ListRow>
  </ContextMenu>
{/snippet}

<Page title="More" subtitle={info?.name ? `Everything on ${info.name}` : undefined}>
  {#snippet actions()}
    <Button round variant="plain" icon="sparkle" label="Ask or search anywhere" onclick={() => overlays.openCommand('')} />
  {/snippet}
  {#snippet header()}
    <SearchField bind:value={query} placeholder="Search pages and actions" />
  {/snippet}

  {#if results}
    {#if results.nav.length}
      <ListGroup header="Pages">
        {#each results.nav as h (h.kind === 'page' ? 'p:' + h.r.path : h.kind === 'jump' ? 'j:' + h.j.title : '')}
          {#if h.kind === 'page'}
            <ListRow icon={h.r.icon} iconColor={routeColor(h.r.path)} iconTint={h.r.tint ?? 'accent'} title={h.r.title} subtitle={h.r.summary} to={h.r.path}>
              {#snippet accessory()}{@render value(h.r.path)}{/snippet}
            </ListRow>
          {:else if h.kind === 'jump'}
            <ListRow icon={h.j.icon} iconColor={routeColor(h.j.path)} title={h.j.title} subtitle="Go to" to={h.j.path} params={h.j.params} />
          {/if}
        {/each}
      </ListGroup>
    {/if}
    {#if results.actions.length}
      <ListGroup header="Actions" footer="Runs on your PC right away. Risky ones ask you to hold to confirm.">
        {#each results.actions as h (h.kind === 'action' ? h.a.id : '')}
          {#if h.kind === 'action'}
            {@const st = actState[h.a.id]}
            <ListRow icon={hitIcon(h)} iconTint={h.a.dangerous ? 'bad' : 'warn'} title={h.a.title} onclick={() => run(h.a)} chevron={false}>
              {#snippet accessory()}
                {#if st === 'run'}<Spinner size={16} />{:else if st === 'ok'}<span class="val good"><Icon name="check" size={16} stroke={2.4} /></span>{:else}<span class="val">Run</span>{/if}
              {/snippet}
            </ListRow>
          {/if}
        {/each}
      </ListGroup>
    {/if}
    <ListGroup footer={nothing ? `No pages or actions match “${q}”. Gemini can still answer it or do it for you.` : undefined}>
      <ListRow icon="sparkle" iconTint="accent" title={`Ask Gemini “${q}”`} subtitle={nothing ? 'Ask a question or tell your PC what to do' : undefined} onclick={askGemini} chevron={false}>
        {#snippet accessory()}<span class="val accent"><Icon name="arrow-up-circle" size={20} stroke={1.8} /></span>{/snippet}
      </ListRow>
    </ListGroup>
  {:else}
    <ListGroup>
      <Pressable class="pc" to="settings/agent" feedback="highlight" label={`${info?.name ?? 'Your PC'}, ${conn.label}`}>
        <span class="pc-tile" aria-hidden="true"><Icon name="laptop" size={30} stroke={1.9} /></span>
        <span class="pc-text">
          <span class="pc-name">{info?.name ?? 'Your PC'}</span>
          <span class="pc-sub">
            <span class="pc-dot {conn.tone}" aria-hidden="true"></span>
            {[conn.label, info?.os === 'windows' ? 'Windows' : info?.os === 'macos' ? 'macOS' : info?.os === 'linux' ? 'Linux' : info?.os, uptime].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span class="pc-chev" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
      </Pressable>
    </ListGroup>
    <ListGroup>
      <ListRow icon="bell" iconTint="bad" title="Alerts" subtitle={inbox.unread ? undefined : 'Nothing new from your PC'} to="inbox">
        {#snippet accessory()}
          {#if inbox.unread}<Badge tone={inbox.urgent ? 'bad' : 'warn'} count={inbox.unread} />{/if}
        {/snippet}
      </ListRow>
      <ListRow icon="settings" iconColor={routeColor('settings')} title="Settings" to="settings" />
    </ListGroup>

    {#if pinned.length}
      <ListGroup header="Pinned">
        {#each pinned as r (r.path)}{@render row(r, 'pinned')}{/each}
      </ListGroup>
    {/if}
    {#if recent.length}
      <ListGroup header="Recent">
        {#snippet action()}<button class="clear" onclick={clearRecents}>Clear</button>{/snippet}
        {#each recent as r (r.path)}{@render row(r, 'recent')}{/each}
      </ListGroup>
    {/if}

    {#each sections as s (s.id)}
      <ListGroup header={s.title}>
        {#each s.routes as r (r.path)}{@render row(r, 'list')}{/each}
      </ListGroup>
    {/each}
    <p class="tip"><Icon name="pin" size={13} stroke={2} /> Touch and hold a page to pin it to the top.</p>
  {/if}

  <p class="foot">AlwaysOn · {info?.version ? `agent ${info.version}` : 'not connected'}</p>
</Page>

<Sheet bind:open={confirmOpen} title={confirm?.title ?? 'Confirm'} onclose={() => (confirm = null)}>
  {#if confirm}
    {@const c = confirm}
    <p class="confirm-body">This runs <strong>{c.title}</strong> on {info?.name ?? 'your PC'} immediately.</p>
    <HoldButton label="Hold to {c.title}" icon="warning" busy={actState[c.id] === 'run'} onconfirm={() => run(c, true)} />
  {/if}
</Sheet>

<style>
  .val {
    display: inline-flex;
    align-items: center;
    max-width: 46vw;
    font-size: var(--fs-body);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .val.good {
    color: var(--good);
  }
  .val.warn {
    color: var(--warn);
  }
  .val.bad {
    color: var(--bad);
  }
  .val.accent {
    color: var(--accent);
  }
  :global(.pc) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 76px;
    padding: var(--sp-3) var(--sp-4);
  }
  .pc-tile {
    flex-shrink: 0;
    width: 56px;
    height: 56px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    background: oklch(0.6 0.17 255);
    color: #fff;
  }
  .pc-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pc-name {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pc-sub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pc-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .pc-dot.good {
    background: var(--good);
  }
  .pc-dot.warn {
    background: var(--warn);
  }
  .pc-dot.bad {
    background: var(--bad);
  }
  .pc-chev {
    color: var(--label-4);
  }
  .clear {
    min-height: 44px;
    margin: -12px 0;
    padding: 0 var(--sp-1);
    color: var(--accent);
    font-size: var(--fs-footnote);
    text-transform: none;
    letter-spacing: 0;
  }
  .tip {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin-top: var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .foot {
    margin: var(--sp-2) 0 var(--sp-2);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .confirm-body {
    margin: 0 var(--sp-1) var(--sp-4);
    font-size: var(--fs-body);
    color: var(--label-2);
  }
</style>
