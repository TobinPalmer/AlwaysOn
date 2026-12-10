<!--
  Wake-on-LAN sheet: is this PC reachable after Shut Down, the adapter / MAC / relay, and
  "Test Wake-on-LAN" — POST /power/wol/test (gap, mocked) checks the magic-packet setup (adapter,
  Windows arming, Fast Startup, S5 wake, relay) and sends a real packet that the agent listens for,
  then reports each check. The real POST /network/wol {mac} sends a packet to *another* machine.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import type { WakeInfo, WolTest } from '../power';

  interface Props {
    open: boolean;
    wake: WakeInfo;
  }
  let { open = $bindable(false), wake }: Props = $props();

  const wol = $derived(wake.wol);
  let test = $state<WolTest | null>(null);
  let testing = $state(false);
  let testErr = $state<string | null>(null);

  async function runTest() {
    testing = true;
    testErr = null;
    haptic('light');
    try {
      test = await api.post<WolTest>('/power/wol/test');
      haptic(test.ok ? 'success' : 'warning');
    } catch (e) {
      testErr = e instanceof Error ? e.message : String(e);
      haptic('error');
    } finally {
      testing = false;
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
  const warn = $derived(test?.checks.filter((c) => c.ok === null).length ?? 0);
  const bad = $derived(test?.checks.filter((c) => c.ok === false).length ?? 0);
</script>

<Sheet bind:open title="Wake-on-LAN">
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
      <div class="test" aria-live="polite">
        {#if test && !testing}
          <div class="res" class:ok={test.ok && !bad}>
            <Icon name={test.ok && !bad ? 'check-circle' : 'warning'} size={18} stroke={2.2} />
            <b>{test.ok && !bad ? (test.packet?.received ? `Works — packet arrived in ${test.packet.ms} ms` : 'Setup looks right') : 'Wake-on-LAN won’t work yet'}</b>
          </div>
          <ul>
            {#each test.checks as c (c.id)}
              <li class={c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'warn'}>
                <Icon name={c.ok === true ? 'check-circle' : c.ok === false ? 'error' : 'warning'} size={16} stroke={2.2} />
                <span><b>{c.label}</b><span>{c.detail}</span></span>
              </li>
            {/each}
          </ul>
          <p class="when">Tested {ago(test.ts)}{warn ? ` · ${warn} thing${warn === 1 ? '' : 's'} to check` : ''}</p>
        {:else if testing}
          <p class="run"><Spinner size={16} /> Checking the adapter and sending a test packet{wol.relay ? ' from the relay' : ''}…</p>
        {:else if testErr}
          <p class="run err"><Icon name="warning" size={16} stroke={2.2} /> {testErr}</p>
        {/if}
        <Button variant={test ? 'gray' : 'tinted'} full icon="ethernet" loading={testing} onclick={runTest}>{test ? 'Test Again' : 'Test Wake-on-LAN'}</Button>
      </div>

      <div class="wrap">
        <ListGroup>
          {#if wol.iface}<ListRow title="Adapter" subtitle={wol.iface} />{/if}
          {#if wol.mac}<ListRow title="MAC Address" value={wol.mac} mono onclick={copyMac} haptic="tick" />{/if}
          <ListRow title="Wakes After Shut Down" value={wol.from_off ? 'Yes' : 'No'} />
          {#if wol.relay}<ListRow title="Relay" subtitle={wol.relay} />{/if}
        </ListGroup>
      </div>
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
  /* long values (adapter, relay) wrap under their label instead of truncating */
  .wrap :global(.lrow .sub) {
    white-space: normal;
    overflow: visible;
    text-overflow: clip;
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
  .test {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .res {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--warn);
  }
  .res.ok {
    color: var(--good);
  }
  .res b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    animation: ao-rise-in 320ms var(--ease-out) backwards;
  }
  li:nth-child(2) { animation-delay: 60ms; }
  li:nth-child(3) { animation-delay: 120ms; }
  li:nth-child(4) { animation-delay: 180ms; }
  li:nth-child(5) { animation-delay: 240ms; }
  li:nth-child(6) { animation-delay: 300ms; }
  li > :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  li.ok > :global(svg) { color: var(--good); }
  li.warn > :global(svg) { color: var(--warn); }
  li.bad > :global(svg) { color: var(--bad); }
  li > span {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.3;
  }
  li b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    color: var(--label);
  }
  li span span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .when,
  .run {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .run {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
  }
  .run.err {
    color: var(--bad);
  }
</style>
