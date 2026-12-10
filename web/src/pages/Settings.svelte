<!--
  Settings: the five knobs (appearance, accent, density, haptics, motion) + true black, links to
  this PC and paired devices, About, and Unpair (sheet + hold-to-confirm).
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
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { settings, ACCENTS, type Appearance, type Density, type MotionPref, type Accent } from '$lib/core/settings.svelte';
  import { session } from '$lib/core/session.svelte';
  import { hapticsSupported, haptic } from '$lib/core/haptics';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import type { Device } from '$lib/types/core';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const s = $derived(settings.current);
  const APPEARANCES: { id: Appearance; label: string }[] = [
    { id: 'system', label: 'Automatic' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];

  let devices = $state<Device[] | null>(null);
  $effect(() => {
    api
      .get<{ devices: Device[] }>('/devices')
      .then((r) => (devices = r.devices))
      .catch(() => {});
  });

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
  <ListGroup header="Appearance">
    <div class="looks" role="radiogroup" aria-label="Appearance">
      {#each APPEARANCES as a (a.id)}
        <Pressable class="look" role="option" selected={s.appearance === a.id} label={a.label} haptic="select" onclick={() => settings.set('appearance', a.id)}>
          <span class="mock {a.id}" aria-hidden="true">
            <span class="half l"><i></i><i></i><i></i></span>
            <span class="half d"><i></i><i></i><i></i></span>
          </span>
          <span class="lname">{a.label}</span>
          <span class="radio" class:on={s.appearance === a.id}>{#if s.appearance === a.id}<Icon name="check" size={12} stroke={3.25} />{/if}</span>
        </Pressable>
      {/each}
    </div>
    <ListRow title="True Black" subtitle="Pure black backgrounds in dark mode">
      {#snippet accessory()}<Switch checked={s.trueBlack} label="True black" onchange={(v) => settings.set('trueBlack', v)} />{/snippet}
    </ListRow>
  </ListGroup>

  <ListGroup header="Accent Color">
    <div class="swatches" role="radiogroup" aria-label="Accent color">
      {#each ACCENTS as a (a.id)}
        <Pressable
          class="sw"
          role="option"
          selected={s.accent === a.id}
          label={a.name}
          haptic="select"
          onclick={() => settings.set('accent', a.id as Accent)}
        >
          <span class="dot" data-accent={a.id} class:on={s.accent === a.id}></span>
        </Pressable>
      {/each}
    </div>
  </ListGroup>

  <ListGroup header="Layout & Feel" footer={hapticsSupported ? 'Haptics need a supported phone; iPhone gives a light tick on toggles.' : undefined}>
    <ListRow title="Density">
      {#snippet accessory()}
        <Segmented
          size="sm"
          label="Density"
          value={s.density}
          options={[
            { value: 'comfortable' as Density, label: 'Roomy' },
            { value: 'compact' as Density, label: 'Compact' },
          ]}
          onchange={(v) => settings.set('density', v)}
        />
      {/snippet}
    </ListRow>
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

  <ListGroup header="Connection">
    <ListRow title={session.info?.name ?? 'Your PC'} subtitle={session.info?.hostname} icon="laptop" iconTint="accent" to="settings/agent" chevron />
    <ListRow title="Paired Devices" icon="devices" iconTint="neutral" value={devices ? String(devices.length) : ''} to="settings/devices" chevron />
  </ListGroup>

  <ListGroup header="About" footer="AlwaysOn keeps your PC one tap away. Nothing leaves your network.">
    <ListRow title="App Version" value={version} mono />
    <ListRow title="Agent Version" value={session.info?.version ?? '–'} mono />
  </ListGroup>

  <ListGroup>
    <ListRow title="Unpair This Phone" destructive onclick={() => (unpairOpen = true)} />
  </ListGroup>
</Page>

<Sheet bind:open={unpairOpen} title="Unpair this phone?" detents={['auto']}>
  <div class="unpair">
    <span class="ug"><Icon name="unlock" size={28} stroke={1.8} /></span>
    <p>You'll need a new code from {session.info?.name ?? 'your PC'} to connect again. Settings on this phone are kept.</p>
    <HoldButton label="Hold to Unpair" holdingLabel="Keep holding…" icon="close" tone="bad" full onconfirm={unpair} />
  </div>
</Sheet>

<style>
  .looks {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
    padding: var(--sp-4) var(--sp-3) var(--sp-3);
    border-bottom: 0.5px solid var(--separator);
    margin-left: 0;
  }
  .looks :global(.look) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .mock {
    width: 72px;
    height: 112px;
    border-radius: 14px;
    overflow: hidden;
    display: flex;
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 8px oklch(0 0 0 / 0.12);
  }
  .half {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 14px 0 0 7px;
  }
  .light .half,
  .dark .half {
    flex: 1 0 100%;
  }
  .light .d,
  .dark .l {
    display: none;
  }
  .system .half {
    flex: 0 0 50%;
  }
  .system .d {
    padding-left: 0;
  }
  .system .l i:first-child {
    border-radius: 3px 0 0 3px;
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
    width: calc(100% + 0px);
    margin-right: 7px;
  }
  .system .l i {
    margin-right: 0;
    border-radius: 3px 0 0 3px;
  }
  .system .d i {
    border-radius: 0 3px 3px 0;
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
  .system .d i:first-child {
    width: 10%;
  }
  .system .l i:first-child {
    width: 100%;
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

  .swatches {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    padding: var(--sp-4) var(--sp-3);
    justify-items: center;
  }
  .swatches :global(.sw) {
    width: 36px;
    height: 36px;
    display: grid !important;
    place-items: center;
  }
  .dot {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: oklch(var(--a-l) var(--a-c) var(--a-h));
    transition: transform var(--dur-spring) var(--spring-bouncy);
  }
  .dot.on {
    box-shadow:
      0 0 0 2.5px var(--surface),
      0 0 0 4.5px oklch(var(--a-l) var(--a-c) var(--a-h));
    transform: scale(0.86);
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
</style>
