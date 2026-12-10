<!--
  Settings (iOS style). Root: Your PC banner, the look-and-feel knobs (appearance, accent, density
  with a live preview, motion, haptics, true black), General links to the sub-pages
  (Notifications, Assistant & Privacy, Face ID & Security, Connection) + Default Tab, paired
  devices, About and Unpair (sheet + hold-to-confirm).
  Pickers are real radio groups (role=radio + aria-checked, roving focus, arrow keys).
  Deep links: #/settings?sheet=tab (Default Tab sheet) · ?fail=devices (demo: device count fails).
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import RadioGroup from './core/settings/RadioGroup.svelte';
  import { settings, ACCENTS, type Appearance, type Density, type MotionPref, type Accent, type Settings } from '$lib/core/settings.svelte';
  import { caps, session } from '$lib/core/session.svelte';
  import { hub } from '$lib/core/live.svelte';
  import { hapticsSupported, haptic } from '$lib/core/haptics';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { TABS } from '$lib/router/routes';
  import { biometricName } from './core/settings/lock.svelte';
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
  const tabChoices = $derived(TABS.filter((t) => (t.id === 'miner' ? caps.has('miner') || !caps.known : t.id === 'assistant' ? caps.has('ai') || !caps.known : true)));
  const defaultTab = $derived<TabId>(s.defaultTab ?? 'home');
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
    <Pressable class="set-pc" to="settings/agent" feedback="highlight" label={`${session.info?.name ?? 'Your PC'}, ${status.label}`}>
      <span class="pcicon" aria-hidden="true"><Icon name="laptop" size={30} stroke={1.6} /></span>
      <span class="pctext">
        <span class="pcname">{session.info?.name ?? 'Your PC'}</span>
        <span class="pcsub"><i class="dot tone-{status.tone}"></i>{status.label}{session.info?.hostname ? ` · ${session.info.hostname}` : ''}</span>
      </span>
      <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={16} stroke={2.5} /></span>
    </Pressable>
  </ListGroup>

  <ListGroup header="Appearance">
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
    <ListRow title="True Black" subtitle="Pure black backgrounds in dark mode">
      {#snippet accessory()}<Switch checked={s.trueBlack} label="True black" onchange={(v) => settings.set('trueBlack', v)} />{/snippet}
    </ListRow>
  </ListGroup>

  <ListGroup header="Accent Color" footer={`${ACCENTS.find((a) => a.id === s.accent)?.name ?? ''} · used for buttons, toggles and highlights.`}>
    <RadioGroup label="Accent color" options={SWATCHES} value={s.accent} onchange={(v) => settings.set('accent', v)} class="set-swatches" itemClass="set-sw">
      {#snippet item(o, checked)}
        <span class="swdot" data-accent={o.value} class:on={checked} aria-hidden="true">
          {#if checked}<Icon name="check" size={15} stroke={3.25} />{/if}
        </span>
      {/snippet}
    </RadioGroup>
  </ListGroup>

  <ListGroup header="Layout & Feel" footer={hapticsSupported ? 'Haptics need a supported phone; iPhone gives a light tick on toggles.' : undefined}>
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
    <div class="preview" aria-label={`Preview of the ${s.density} layout`} role="img">
      <div class="ptiles">
        <span class="ptile"><Icon name="cpu" size={16} /><b>34%</b><small>CPU</small></span>
        <span class="ptile"><Icon name="gpu" size={16} /><b>61°</b><small>GPU</small></span>
        <span class="ptile"><Icon name="memory" size={16} /><b>48%</b><small>Memory</small></span>
      </div>
      <span class="prow"><span class="pchip"></span><span class="pline"></span><span class="pval">On</span></span>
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
    <ListRow title="Assistant & Privacy" icon="sparkle" iconTint="accent" to="settings/ai" chevron />
    <ListRow title="Face ID & Security" icon="face-id" iconTint="good" value={settings.security.lock ? biometricName : 'Off'} to="settings/security" chevron />
    <ListRow title="Connection" icon="network" iconTint="cool" value={connValue} to="settings/connection" chevron />
  </ListGroup>

  <ListGroup header="Devices">
    <ListRow title="Paired Devices" icon="devices" iconTint="neutral" value={devices ? String(devices.length) : devErr ? '—' : ''} to="settings/devices" chevron />
    {#if devErr}
      <div class="inlineerr" role="status">
        <Icon name="warning" size={15} />
        <span>Couldn’t load paired devices.</span>
        <Button variant="plain" size="sm" icon="refresh" loading={devBusy} onclick={loadDevices}>Retry</Button>
      </div>
    {/if}
  </ListGroup>

  <ListGroup header="About" footer="AlwaysOn keeps your PC one tap away. Nothing leaves your network unless you use the Assistant.">
    <ListRow title="App Version" value={version} mono />
    <ListRow title="Agent Version" value={session.info?.version ?? '–'} mono to="settings/agent" chevron />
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

<Sheet bind:open={unpairOpen} title="Unpair this phone?" detents={['auto']}>
  <div class="unpair">
    <span class="ug"><Icon name="unlock" size={28} stroke={1.8} /></span>
    <p>You'll need a new code from {session.info?.name ?? 'your PC'} to connect again. Settings on this phone are kept.</p>
    <HoldButton label="Hold to Unpair" holdingLabel="Keep holding…" icon="close" tone="bad" full onconfirm={unpair} />
  </div>
</Sheet>

<style>
  /* ── PC banner ── */
  :global(.set-pc) {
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
    display: flex;
    flex-direction: column;
    gap: 2px;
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
  :global(.set-looks) {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    padding: var(--sp-4) var(--sp-3) var(--sp-3);
    border-bottom: 0.5px solid var(--separator);
  }
  :global(.set-look) {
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
  :global(.set-swatches) {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    row-gap: 4px;
    padding: var(--sp-2);
  }
  :global(.set-sw) {
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50% !important;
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

  /* ── density live preview (uses the same tokens the app does) ── */
  .preview {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding: var(--sp-1) var(--sp-4) var(--sp-4) 0;
    margin-left: var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
  }
  .ptiles {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--gap);
  }
  .ptile {
    height: var(--tile-h);
    border-radius: calc(var(--r-card) - 4px);
    background: var(--fill);
    padding: 0 var(--card-pad);
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-rows: 1fr 1fr;
    column-gap: 6px;
    align-items: center;
    color: var(--accent);
    transition:
      height var(--dur-ui) var(--ease-out),
      padding var(--dur-ui) var(--ease-out);
  }
  .ptile :global(svg) {
    grid-row: 1 / 3;
  }
  .ptile b {
    align-self: end;
    font-size: var(--fs-subhead);
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .ptile small {
    align-self: start;
    font-size: var(--fs-caption2, 11px);
    color: var(--label-3);
  }
  .prow {
    height: calc(var(--row-h) - 4px);
    border-radius: 10px;
    background: var(--fill);
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 0 var(--card-pad);
    transition: height var(--dur-ui) var(--ease-out);
  }
  .pchip {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    background: var(--accent);
  }
  .pline {
    flex: 1;
    max-width: 40%;
    height: 8px;
    border-radius: 4px;
    background: var(--label-4);
  }
  .pval {
    margin-left: auto;
    font-size: var(--fs-footnote);
    color: var(--label-3);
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
    .ptile,
    .prow,
    .swdot {
      transition: none;
    }
  }
  :global([data-motion='reduce']) .ptile,
  :global([data-motion='reduce']) .prow,
  :global([data-motion='reduce']) .swdot {
    transition: none;
  }
</style>
