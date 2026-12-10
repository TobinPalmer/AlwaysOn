<!--
  Wake & Startup: is this PC reachable after Shut Down (Wake-on-LAN armed, via which NIC / relay),
  the AlwaysOn wake timer (set / change / clear on a time wheel) and other apps' wake timers.
  Data is `power.wake` + POST /power/wake-timer — backend gaps, mocked.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import TimeWheel from './TimeWheel.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay } from '$lib/core/format';
  import { WAKE_LABEL, nextAt, minOfDay, hm, dayWord, type WakeInfo } from '../power';

  interface Props {
    wake: WakeInfo;
    onstate: (s: unknown) => void;
    /** open the timer sheet (deep link `?sheet=wake`) */
    timerOpen?: boolean;
  }
  let { wake, onstate, timerOpen = $bindable(false) }: Props = $props();

  let wolOpen = $state(false);
  let at = $state(7 * 60);
  let busy = $state<'set' | 'clear' | null>(null);

  const wol = $derived(wake.wol);
  const wolValue = $derived(!wol.supported ? 'Not Supported' : wol.armed ? 'Ready' : 'Off');
  const wolSub = $derived(!wol.supported ? 'This network adapter can’t wake the PC' : wol.armed ? [wol.iface, wol.relay ? `via ${wol.relay.replace(/\s*\(.*\)/, '')}` : null].filter(Boolean).join(' · ') : 'Turn on “Wake on magic packet” for the adapter');
  const timer = $derived(wake.timer);
  const next = $derived(nextAt(at));

  function openTimer() {
    at = timer ? minOfDay(timer.at_ms) : 7 * 60;
    timerOpen = true;
    haptic('light');
  }
  async function set(at_ms: number | null) {
    busy = at_ms ? 'set' : 'clear';
    try {
      onstate(await api.post('/power/wake-timer', { at_ms }));
      haptic('success');
      if (at_ms) toast.success(`Wakes ${dayWord(at_ms)} at ${timeOfDay(at_ms)}`, { icon: 'sunrise' });
      else toast.show('Wake timer off', { icon: 'sunrise' });
      timerOpen = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  async function copyMac() {
    if (!wol.mac) return;
    try {
      await navigator.clipboard.writeText(wol.mac);
      haptic('success');
      toast.success('MAC address copied', { icon: 'copy' });
    } catch (e) {
      toast.error(e);
    }
  }
</script>

<ListGroup header="Wake & Startup" footer={wake.last_wake ? `Last woke ${dayWord(wake.last_wake.ts)} at ${timeOfDay(wake.last_wake.ts)} by ${WAKE_LABEL[wake.last_wake.source]}${wake.last_wake.detail && wake.last_wake.source !== 'wake_timer' ? ` (${wake.last_wake.detail})` : ''}.` : undefined}>
  <ListRow title="Wake-on-LAN" subtitle={wolSub} icon="ethernet" iconTint={wol.armed ? 'good' : 'neutral'} value={wolValue} chevron onclick={() => ((wolOpen = true), haptic('light'))} />
  <ListRow
    title="Wake Timer"
    subtitle={!wake.timers_allowed ? 'Wake timers are off in this power plan' : timer ? `Wakes from sleep or hibernate` : 'Wake from sleep or hibernate at a set time'}
    icon="sunrise"
    iconTint="warn"
    value={timer ? `${hm(minOfDay(timer.at_ms))} ${dayWord(timer.at_ms)}` : 'Off'}
    disabled={!wake.timers_allowed}
    chevron
    onclick={openTimer}
  />
</ListGroup>

<Sheet bind:open={timerOpen} title="Wake Timer" subtitle="Wakes the PC from sleep or hibernate">
  <div class="sh">
    <div class="wheel"><TimeWheel bind:value={at} label="Wake at" /></div>
    <p class="cap">Wakes {dayWord(next)} at <b>{hm(at)}</b>. AlwaysOn reconnects in about 10 seconds.</p>
    <Button variant="filled" size="lg" full icon="sunrise" loading={busy === 'set'} onclick={() => set(next)}>{timer ? 'Change' : 'Set'} Wake Timer</Button>
    {#if timer}
      <Button variant="plain" full loading={busy === 'clear'} onclick={() => set(null)}>Turn Off Wake Timer</Button>
    {/if}
    {#if wake.others.length}
      <ListGroup header="Other Wake Timers" footer="Set by Windows or other apps. They can also wake the PC.">
        {#each wake.others as o (o.label + o.at_ms)}
          <ListRow title={o.label} icon="clock" iconTint="neutral" value="{hm(minOfDay(o.at_ms))} {dayWord(o.at_ms)}" />
        {/each}
      </ListGroup>
    {/if}
  </div>
</Sheet>

<Sheet bind:open={wolOpen} title="Wake-on-LAN">
  <div class="sh">
    <div class="hero" class:on={wol.armed}>
      <span class="h-ic"><Icon name={wol.armed ? 'ethernet' : 'network'} size={30} stroke={1.9} /></span>
      <b>{wol.armed ? 'This PC can be woken remotely' : wol.supported ? 'Wake-on-LAN is off' : 'Not supported'}</b>
      <span>
        {#if wol.armed}
          {wol.from_off ? 'Works after Shut Down, Sleep and Hibernate.' : 'Works from Sleep and Hibernate, not after Shut Down.'}
          {#if wol.relay}AlwaysOn sends the magic packet through {wol.relay}, so it works away from home too.{/if}
        {:else if wol.supported}
          Turn on “Wake on Magic Packet” in the adapter’s Power Management settings, and Wake-on-LAN in the BIOS.
        {:else}
          Use a wake timer to bring the PC back from sleep instead.
        {/if}
      </span>
    </div>
    {#if wol.supported}
      <ListGroup>
        {#if wol.iface}<ListRow title="Adapter" value={wol.iface} />{/if}
        {#if wol.mac}<ListRow title="MAC Address" value={wol.mac} mono onclick={copyMac} haptic="tick" />{/if}
        <ListRow title="Wakes After Shut Down" value={wol.from_off ? 'Yes' : 'No'} />
        {#if wol.relay}<ListRow title="Relay" value={wol.relay} />{/if}
      </ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  .sh {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-5);
  }
  .sh :global(.group) {
    margin: 0;
  }
  .wheel {
    padding: var(--sp-2) 0;
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .cap {
    margin: calc(var(--sp-2) * -1) var(--sp-2) 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .cap b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .hero {
    --c: var(--label-3);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3) 0;
  }
  .hero.on {
    --c: var(--good);
  }
  .h-ic {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 15%, transparent);
    margin-bottom: var(--sp-1);
  }
  .hero b {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .hero span {
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
</style>
