<!--
  Settings (iOS style). Root: Your PC banner, the look-and-feel knobs (appearance, accent, density
  with a live preview, motion, haptics, true black), General links to the sub-pages
  (Notifications, Assistant & Privacy, Face ID & Security, Connection) + Default Tab, paired
  devices, Reset Home / Control Layout (sheet + hold-to-confirm), About and Unpair (sheet + hold-to-confirm).
  The banner shows a skeleton for name + host until the PC's info has loaded (no placeholder flash).
  Pickers are real radio groups (role=radio + aria-checked, roving focus, arrow keys).
  Deep links: #/settings?sheet=tab (Default Tab sheet) · ?fail=devices (demo: device count fails).
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import MailProvider from './core/settings/MailProvider.svelte';
  import { computers } from '$lib/core/computers.svelte.js';
  import MacPermissions from "./core/settings/MacPermissions.svelte";
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { DEFAULT_ORDER as CONTROL_ORDER, resetControlLayout } from './core/control/tiles';
  import RadioGroup from './core/settings/RadioGroup.svelte';
  import { settings, ACCENTS, type Appearance, type Density, type MotionPref, type Accent, type Settings } from '$lib/core/settings.svelte.js';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { hub } from '$lib/core/live.svelte.js';
  import { hapticsSupported, haptic, isIOS } from '$lib/core/haptics';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { TABS } from '$lib/router/routes';
  import { biometricName } from './core/settings/lock.svelte.js';
  import { connectionKind, timedHealth } from './core/settings/util';
  import type { Device } from '$lib/types/core';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const s = $derived(settings.current);

  const APPEARANCES: { value: Appearance; label: string }[] = [
    { value: 'system', label: 'Automatic' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];
  const SWATCHES = ACCENTS.map((a) => ({ value: a.id as Accent, label: a.name }));

  // ── paired devices: count, or "—" + retry when it can't load ──
  let devices = $state<Device[] | null>(null);
  let devErr = $state<string | null>(null);
  let devBusy = $state(false);
  async function loadDevices() {
    devBusy = true;
    devErr = null;
    try {
      const r = await api.get<{ devices: Device[] }>('/devices', { retries: 0, timeoutMs: 6000 });
      devices = r.devices;
    } catch (e) {
      devErr = (e as Error)?.message || 'Couldn’t load';
    } finally {
      devBusy = false;
    }
  }
  $effect(() => {
    void loadDevices();
  });

  // ── connection latency for the Connection row ──
  let latency = $state<number | null | undefined>(undefined);
  $effect(() => {
    let alive = true;
    void timedHealth('', 4000).then((r) => alive && (latency = r.ok ? r.ms : null));
    return () => (alive = false);
  });
  const kind = connectionKind();
  const connValue = $derived(latency === undefined ? kind.label : latency === null ? 'Unreachable' : `${kind.label} · ${latency} ms`);

  // ── default tab ──
  type TabId = NonNullable<Settings['defaultTab']>;
  const tabChoices = $derived(TABS.filter((t) => (t.id === 'miner' ? caps.has('miner') : t.id === 'assistant' ? caps.has('ai') || !caps.known : true)));
  const defaultTab = $derived<TabId>(tabChoices.find((t) => t.id === s.defaultTab)?.id ?? 'home');
  let tabOpen = $state(false);
  $effect(() => {
    if (params?.sheet === 'tab') tabOpen = true;
  });
  function chooseTab(id: TabId) {
    if (id !== defaultTab) haptic('select');
    settings.set('defaultTab', id);
    setTimeout(() => (tabOpen = false), 180);
  }

  const status = $derived(
    hub.status === 'live'
      ? { tone: 'good', label: 'Connected' }
      : hub.status === 'offline'
        ? { tone: 'bad', label: 'Offline' }
        : { tone: 'warn', label: 'Connecting' },
  );

  // ── banner: skeleton until the PC's info resolves (unless we know we're offline) ──
  const info = $derived(session.info);
  const infoLoading = $derived(!info && hub.status !== 'offline');

  // ── reset layouts (Home widgets + Quick Controls; Control tiles) ──
  type ResetWhat = 'home' | 'control';
  const homeCustom = $derived(s.widgets !== undefined || s.toggles !== undefined);
  const controlCustom = $derived.by(() => {
    const c = s.controls;
    if (!c) return false;
    return c.hidden.length > 0 || c.order.length !== CONTROL_ORDER.length || c.order.some((id, i) => id !== CONTROL_ORDER[i]);
  });
  let resetWhat = $state<ResetWhat>('home');
  let resetOpen = $state(false);
  function askReset(what: ResetWhat) {
    resetWhat = what;
    resetOpen = true;
  }
  function doReset() {
    if (resetWhat === 'home') {
      settings.set('widgets', undefined);
      settings.set('toggles', undefined);
    } else {
      resetControlLayout();
    }
    haptic('success');
    toast.success(resetWhat === 'home' ? 'Home layout reset' : 'Control layout reset');
    resetOpen = false;
  }

  let unpairOpen = $state(false);
  async function unpair() {
    try {
      await session.logout();
      haptic('success');
    } catch (e) {
      toast.error(e);
    }
  }

  const version = __APP_VERSION__;
</script>

<Page title="Settings">
  <ListGroup>
    <div class="banner" aria-busy={infoLoading || undefined}>
    <Pressable class="set-pc" to="settings/agent" feedback="highlight" label={infoLoading ? 'Your PC, loading' : `${info?.name ?? 'Your PC'}, ${status.label}`}>
      <span class="pcicon" aria-hidden="true"><Icon name="laptop" size={30} stroke={1.6} /></span>
      <span class="pctext">
        {#if infoLoading}
          <Skeleton w={156} h={20} delay={0} />
          <Skeleton w={204} h={14} delay={0} />
        {:else}
          <span class="pcname">{info?.name ?? 'Your PC'}</span>
          <span class="pcsub"><i class="dot tone-{status.tone}"></i>{status.label}{info?.hostname ? ` · ${info.hostname}` : ''}</span>
        {/if}
      </span>
      <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={16} stroke={2.5} /></span>
    </Pressable>
    </div>
  </ListGroup>

  {#if caps.isMac}<MacPermissions />{/if}
  {#key computers.activeId}<MailProvider />{/key}
  <ListGroup header="Appearance">
    <div class="looks">
    <RadioGroup label="Appearance" options={APPEARANCES} value={s.appearance} onchange={(v) => settings.set('appearance', v)} class="set-looks" itemClass="set-look">
      {#snippet item(o, checked)}
        <span class="mock {o.value}" aria-hidden="true">
          <span class="half l"><i></i><i></i><i></i></span>
          <span class="half d"><i></i><i></i><i></i></span>
        </span>
        <span class="lname">{o.label}</span>
        <span class="radio" class:on={checked} aria-hidden="true">{#if checked}<Icon name="check" size={12} stroke={3.25} />{/if}</span>
      {/snippet}
    </RadioGroup>
    </div>
    <ListRow title="True Black" subtitle="Pure black backgrounds in dark mode">
      {#snippet accessory()}<Switch checked={s.trueBlack} label="True black" onchange={(v) => settings.set('trueBlack', v)} />{/snippet}
    </ListRow>
  </ListGroup>

  <ListGroup header="Accent Color" footer={`${ACCENTS.find((a) => a.id === s.accent)?.name ?? ''} · used for buttons, toggles and highlights.`}>
    <div class="swatches">
    <RadioGroup label="Accent color" options={SWATCHES} value={s.accent} onchange={(v) => settings.set('accent', v)} class="set-swatches" itemClass="set-sw">
      {#snippet item(o, checked)}
        <span class="swdot" data-accent={o.value} class:on={checked} aria-hidden="true">
          {#if checked}<Icon name="check" size={15} stroke={3.25} />{/if}
        </span>
      {/snippet}
    </RadioGroup>
    </div>
  </ListGroup>

  <ListGroup header="Layout & Feel" footer={hapticsSupported ? (isIOS ? 'Haptics use iPhone’s system switch feedback.' : 'Vibration feedback on supported devices.') : undefined}>
    <ListRow title="Density">
      {#snippet accessory()}
        <Segmented
          size="sm"
          label="Density"
          value={s.density}
          options={[
            { value: 'comfortable' as Density, label: 'Comfortable' },
            { value: 'compact' as Density, label: 'Compact' },
          ]}
          onchange={(v) => settings.set('density', v)}
        />
      {/snippet}
    </ListRow>
    <div class="preview" data-d={s.density} aria-label={`Preview of the ${s.density} layout`} role="img">
      {#each ['comfortable', 'compact'] as d (d)}
        <div class="pv {d}" class:on={s.density === d} aria-hidden="true">
          <span class="prow">
            <span class="pchip" style="--c:var(--accent)"><Icon name="cpu" size={14} stroke={2.2} /></span>
            <span class="pmain"><span class="ptitle">Processor</span><span class="pval">34%</span></span>
          </span>
          <span class="prow">
            <span class="pchip" style="--c:var(--good)"><Icon name="gpu" size={14} stroke={2.2} /></span>
            <span class="pmain"><span class="ptitle">Graphics</span><span class="pval">61°</span></span>
          </span>
          <span class="prow">
            <span class="pchip" style="--c:var(--cool)"><Icon name="wifi" size={14} stroke={2.2} /></span>
            <span class="pmain"><span class="ptitle">Wi‑Fi</span><span class="pval">Home</span></span>
          </span>
        </div>
      {/each}
    </div>
    <ListRow title="Reduce Motion">
      {#snippet accessory()}
        <Segmented
          size="sm"
          label="Reduce motion"
          value={s.reduceMotion}
          options={[
            { value: 'system' as MotionPref, label: 'Auto' },
            { value: 'off' as MotionPref, label: 'Off' },
            { value: 'on' as MotionPref, label: 'On' },
          ]}
          onchange={(v) => settings.set('reduceMotion', v)}
        />
      {/snippet}
    </ListRow>
    {#if hapticsSupported}
      <ListRow title="Haptics">
        {#snippet accessory()}<Switch checked={s.haptics} label="Haptics" onchange={(v) => settings.set('haptics', v)} />{/snippet}
      </ListRow>
    {/if}
  </ListGroup>

  <ListGroup header="General">
    <ListRow title="Default Tab" icon="home" iconTint="neutral" value={TABS.find((t) => t.id === defaultTab)?.title} onclick={() => (tabOpen = true)} chevron />
    <ListRow title="Notifications" icon="bell" iconTint="bad" value={settings.notifications.enabled ? 'On' : 'Off'} to="settings/notifications" chevron />
    <ListRow title="BoilerTracker Reminders" icon="bell" iconTint="accent" to="settings/tracker" chevron />
    <ListRow title="Assistant & Privacy" icon="sparkle" iconTint="accent" to="settings/ai" chevron />
    <ListRow title="Face ID & Security" icon="face-id" iconTint="good" value={settings.security.lock ? biometricName : 'Off'} to="settings/security" chevron />
    <ListRow title="Connection" icon="network" iconTint="cool" value={connValue} to="settings/connection" chevron />
  </ListGroup>

  <ListGroup header="Home & Control" footer="Puts widgets, Quick Controls and tiles back in their original order and sizes. Your other settings stay.">
    <ListRow title="Reset Home Layout" icon="home" iconTint="neutral" value={homeCustom ? undefined : 'Default'} disabled={!homeCustom} onclick={() => askReset('home')} />
    <ListRow title="Reset Control Layout" icon="control" iconTint="neutral" value={controlCustom ? undefined : 'Default'} disabled={!controlCustom} onclick={() => askReset('control')} />
  </ListGroup>

  <ListGroup header="Devices">
    <ListRow title="Paired Devices" icon="devices" iconTint="neutral" value={devices ? String(devices.length) : devErr ? '—' : ''} to="settings/devices" chevron />
    <ListRow title="API Tokens" icon="key" iconTint="neutral" to="settings/tokens" chevron />
    {#if devErr}
      <div class="inlineerr" role="status">
        <Icon name="warning" size={15} />
        <span>Couldn’t load paired devices.</span>
        <Button variant="plain" size="sm" icon="refresh" loading={devBusy} onclick={loadDevices}>Retry</Button>
      </div>
    {/if}
  </ListGroup>

  <ListGroup header="About" footer="AlwaysOn keeps your PC one tap away. Nothing leaves your network unless you use the Assistant.">
    <ListRow title="App Version" value={version} />
    <ListRow title="Agent Version" value={session.info?.version ?? '–'} to="settings/agent" chevron />
  </ListGroup>

  <ListGroup>
    <ListRow title="Unpair This Phone" destructive onclick={() => (unpairOpen = true)} />
  </ListGroup>
</Page>

<Sheet bind:open={tabOpen} title="Default Tab" subtitle="Opens when you launch AlwaysOn" detents={['auto']}>
  <ListGroup footer="Links and reloads still open where they point.">
    {#each tabChoices as t (t.id)}
      <ListRow title={t.title} icon={t.icon} iconTint={t.id === defaultTab ? 'accent' : 'neutral'} checked={t.id === defaultTab} haptic={false} onclick={() => chooseTab(t.id)} />
    {/each}
  </ListGroup>
</Sheet>

<Sheet bind:open={resetOpen} title={resetWhat === 'home' ? 'Reset Home layout?' : 'Reset Control layout?'} detents={['auto']}>
  <div class="unpair">
    <span class="ug reset"><Icon name={resetWhat === 'home' ? 'home' : 'control'} size={28} stroke={1.8} /></span>
    <p>
      {resetWhat === 'home'
        ? 'Widgets, their sizes, stacks and the Quick Controls go back to how they were when you first paired. Hidden widgets come back.'
        : 'Control tiles go back to their original order and every hidden tile comes back.'}
    </p>
    <HoldButton label="Hold to Reset" holdingLabel="Keep holding…" icon="refresh" tone="bad" full onconfirm={doReset} />
  </div>
</Sheet>

<Sheet bind:open={unpairOpen} title="Unpair this phone?" detents={['auto']}>
  <div class="unpair">
    <span class="ug"><Icon name="unlock" size={28} stroke={1.8} /></span>
    <p>You'll need a new code from {session.info?.name ?? 'your PC'} to connect again. Settings on this phone are kept.</p>
    <HoldButton label="Hold to Unpair" holdingLabel="Keep holding…" icon="close" tone="bad" full onconfirm={unpair} />
  </div>
</Sheet>

<style>
  /* ── PC banner ── */
  .banner :global(.set-pc) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 76px;
    padding: var(--sp-3) var(--sp-4);
    text-align: left;
  }
  .pcicon {
    width: 52px;
    height: 52px;
    flex: none;
    border-radius: 14px;
    display: grid;
    place-items: center;
    color: var(--on-accent);
    background: var(--accent);
  }
  .pctext {
    flex: 1;
    min-width: 0;
    min-height: 46px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
  }
  .pctext :global(.sk-wrap + .sk-wrap) {
    margin-top: 6px;
  }
  .pcname {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pcsub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
  }
  .tone-good {
    background: var(--good);
  }
  .tone-warn {
    background: var(--warn);
  }
  .tone-bad {
    background: var(--bad);
  }
  .chev {
    color: var(--label-3);
    display: grid;
  }

  /* ── appearance cards ── */
  .looks :global(.set-looks) {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    padding: var(--sp-4) var(--sp-3) var(--sp-3);
    border-bottom: 0.5px solid var(--separator);
  }
  .looks :global(.set-look) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 4px 0;
  }
  .mock {
    position: relative;
    width: 72px;
    height: 112px;
    border-radius: 14px;
    overflow: hidden;
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 8px oklch(0 0 0 / 0.12);
  }
  .half {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 14px 8px 0;
  }
  .light .d,
  .dark .l {
    display: none;
  }
  .system .d {
    clip-path: inset(0 0 0 50%);
  }
  .l {
    background: #f2f2f7;
  }
  .d {
    background: #121316;
  }
  .half i {
    display: block;
    height: 12px;
    border-radius: 3px;
  }
  .l i {
    background: #ffffff;
  }
  .d i {
    background: #26282d;
  }
  .half i:first-child {
    height: 8px;
    width: 55%;
    background: var(--accent);
  }
  .half i:nth-child(3) {
    height: 30px;
  }
  .lname {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .radio {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    box-shadow: inset 0 0 0 1.5px var(--label-4);
    color: var(--on-accent);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .radio.on {
    background: var(--accent);
    box-shadow: none;
  }

  /* ── accent swatches: 44×44 hit area, 30px dot, check on the selected one ── */
  /* one even row of 8 (each column is the hit area); 4 × 2 when the group is too narrow for 40px columns */
  .swatches {
    container-type: inline-size;
  }
  .swatches :global(.set-swatches) {
    display: grid;
    grid-template-columns: repeat(8, minmax(0, 1fr));
    row-gap: 4px;
    padding: var(--sp-2);
  }
  @container (max-width: 340px) {
    .swatches :global(.set-swatches) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  .swatches :global(.set-sw) {
    width: 100%;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 12px !important;
  }
  .swdot {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: #fff;
    background: oklch(var(--a-l) var(--a-c) var(--a-h));
    transition:
      transform var(--dur-spring) var(--spring-bouncy),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .swdot.on {
    box-shadow:
      0 0 0 2.5px var(--surface),
      0 0 0 4.5px oklch(var(--a-l) var(--a-c) var(--a-h));
  }
  .swdot[data-accent='amber'] {
    color: oklch(0.25 0.04 70);
  }

  /* ── density preview: a borderless mini row list drawn at the real comfortable / compact row
     heights (no card-in-card). The two versions crossfade with a slight scale — opacity + transform
     only, nothing re-lays out ── */
  .preview {
    display: grid;
    padding: 2px var(--sp-4) var(--sp-2) 0;
    margin-left: var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
  }
  .pv {
    grid-area: 1 / 1;
    align-self: start;
    display: flex;
    flex-direction: column;
    opacity: 0;
    transform: scale(0.97);
    transform-origin: 0 0;
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-spring) var(--spring-snappy);
  }
  .pv.on {
    opacity: 1;
    transform: none;
  }
  .pv.comfortable {
    --pv-row: 48px;
    --pv-chip: 28px;
    --pv-gap: 12px;
  }
  .pv.compact {
    --pv-row: 38px;
    --pv-chip: 24px;
    --pv-gap: 10px;
  }
  .prow {
    height: var(--pv-row);
    display: flex;
    align-items: center;
    gap: var(--pv-gap);
  }
  .pmain {
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .prow + .prow .pmain {
    border-top: 0.5px solid var(--separator);
  }
  .pchip {
    width: var(--pv-chip);
    height: var(--pv-chip);
    flex: none;
    border-radius: 7px;
    display: grid;
    place-items: center;
    background: var(--c);
    color: #fff;
  }
  .ptitle {
    flex: 1;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .pval {
    font-size: var(--fs-subhead);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }

  .inlineerr {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: 0 var(--sp-2) 0 var(--sp-4);
    color: var(--warn);
    font-size: var(--fs-footnote);
  }
  .inlineerr span {
    flex: 1;
    color: var(--label-2);
  }

  .unpair {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-4);
    padding: var(--sp-2) var(--sp-2) var(--sp-4);
  }
  .ug.reset {
    color: var(--accent);
    background: var(--accent-softer, var(--fill));
  }
  .ug {
    width: 60px;
    height: 60px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--bad);
    background: var(--bad-bg, var(--fill));
  }
  .unpair p {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    line-height: 1.4;
    max-width: 32ch;
  }

  @media (prefers-reduced-motion: reduce) {
    .pv,
    .swdot {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .pv,
  :global([data-motion='reduce']) .swdot {
    transition: none;
  }
</style>
