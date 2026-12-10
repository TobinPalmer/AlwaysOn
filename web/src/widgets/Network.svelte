<!--
  Network: live download/upload throughput (topic `system` → net, bits/s) plus the connection
  (topic `network` → SSID / Ethernet, signal, latency).
  small  — top-anchored: big download number, upload underneath, connection line; a mini trend fills
           whatever room is left at the bottom (it shrinks first, so text never clips).
  medium — both rates side by side over a ~3 min trend (down filled, up as a line).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { rate } from '$lib/core/format';
  import type { NetworkStatus, SystemSample } from '$lib/types/system';
  import type { WidgetProps } from './index';
  import { trend } from './trend.svelte.js';

  let { size = 'small' }: WidgetProps = $props();
  const small = $derived(size === 'small');

  const sys = topic<SystemSample>('system');
  const net = topic<NetworkStatus>('network');
  const s = $derived(sys.value);
  const n = $derived(net.value);

  $effect(() => trend.seed());
  $effect(() => {
    if (s) trend.push(s);
  });

  /** bits/s → { v: 48.2, d: 1, u: "Mb/s" } */
  const parts = (bps: number | undefined) => {
    const t = rate((bps ?? 0) / 8);
    const i = t.lastIndexOf(' ');
    const num = t.slice(0, i);
    return { v: Number(num.replace(/,/g, '')), d: num.includes('.') ? 1 : 0, u: t.slice(i + 1) };
  };
  const down = $derived(parts(s?.net.rx_bps));
  const up = $derived(parts(s?.net.tx_bps));

  const iface = $derived(n?.interfaces.find((i) => i.name === n.default_interface) ?? n?.interfaces.find((i) => i.default));
  const wired = $derived(iface?.kind === 'ethernet');
  const offline = $derived(n?.online === false);
  const linkName = $derived(offline ? 'Offline' : wired ? 'Ethernet' : (n?.ssid ?? n?.wifi?.ssid ?? iface?.name ?? null));
  const latency = $derived(n?.latency_ms != null && !offline ? `${Math.round(n.latency_ms)} ms` : null);
  const linkIcon = $derived(offline ? 'wifi-off' : wired ? 'ethernet' : 'wifi');

  const rx = $derived(trend.series('rx_bps', 90));
  const tx = $derived(trend.series('tx_bps', 90));
  const peak = $derived(Math.max(1, ...rx, ...tx) * 1.15);

  const detail = $derived(
    [
      !wired && !offline ? n?.wifi?.band : null,
      !wired && !offline && n?.signal != null ? `${n.signal}% signal` : null,
      latency ? `${latency} ping` : null,
    ]
      .filter(Boolean)
      .join(' · '),
  );
</script>

<Card
  title="Network"
  icon="network"
  tint="cool"
  to="network"
  stale={sys.stale}
  meta={!small && linkName ? linkName : undefined}
  class={small ? 'half' : ''}
>
  {#if s}
    {#if small}
      <div class="big">
        <span class="arrow down"><Icon name="arrow-down" size={18} stroke={2.5} /></span>
        <span class="metric v"><NumberRoll value={down.v} format={(x) => x.toFixed(down.d)} /></span>
        <span class="u">{down.u}</span>
      </div>
      <span class="upl num"><span class="arrow up"><Icon name="arrow-up" size={13} stroke={2.5} /></span>{rate(s.net.tx_bps / 8)}</span>
      {#if linkName}
        <span class="sub" class:bad={offline}><Icon name={linkIcon} size={13} stroke={2} /><span class="ell">{linkName}</span></span>
      {/if}
      <div class="mini" aria-hidden="true">
        {#if rx.length > 1}
          <div class="layer"><Sparkline data={rx} color="var(--cool)" height={38} min={0} max={peak} dot={false} strokeWidth={1.75} /></div>
          <div class="layer"><Sparkline data={tx} color="var(--good)" height={38} min={0} max={peak} fill={false} strokeWidth={1.5} dot={false} /></div>
        {/if}
      </div>
    {:else}
      <div class="pair">
        <div class="m">
          <span class="lab"><span class="arrow down"><Icon name="arrow-down" size={13} stroke={2.5} /></span>Download</span>
          <span class="mv"><span class="metric"><NumberRoll value={down.v} format={(x) => x.toFixed(down.d)} /></span><span class="u">{down.u}</span></span>
        </div>
        <div class="m">
          <span class="lab"><span class="arrow up"><Icon name="arrow-up" size={13} stroke={2.5} /></span>Upload</span>
          <span class="mv"><span class="metric"><NumberRoll value={up.v} format={(x) => x.toFixed(up.d)} /></span><span class="u">{up.u}</span></span>
        </div>
      </div>
      <div class="chart" aria-hidden="true">
        {#if rx.length > 1}
          <div class="layer"><Sparkline data={rx} color="var(--cool)" height={56} min={0} max={peak} dot={false} /></div>
          <div class="layer"><Sparkline data={tx} color="var(--good)" height={56} min={0} max={peak} fill={false} strokeWidth={1.75} dot={false} /></div>
        {:else}
          <Skeleton h={56} r="10px" />
        {/if}
      </div>
      <div class="foot">
        {#if offline}
          <span class="bad"><Icon name="wifi-off" size={13} stroke={2} />No internet connection</span>
        {:else}
          <span><Icon name={linkIcon} size={13} stroke={2} />{detail || linkName || 'Connected'}</span>
          {#if n?.local_ip}<span class="ip num">{n.local_ip}</span>{/if}
        {/if}
      </div>
    {/if}
  {:else if small}
    <div class="sk"><Skeleton w="70%" h={30} /><Skeleton lines={2} /></div>
  {:else}
    <Skeleton w="60%" h={34} />
    <div class="chart"><Skeleton h={56} r="10px" /></div>
  {/if}
</Card>

<style>
  .mini {
    position: relative;
    /* the decorative trend takes the leftover room at the bottom and gives it up first */
    flex: 0 1 38px;
    min-height: 0;
    max-height: 38px;
    margin-top: auto;
    overflow: hidden;
  }
  .big {
    display: flex;
    align-items: baseline;
    gap: 4px;
    min-width: 0;
    flex-shrink: 0;
  }
  .big .arrow {
    align-self: center;
  }
  .v {
    font-size: 34px;
    line-height: 1;
    font-weight: var(--w-regular);
    letter-spacing: -0.04em;
  }
  .u {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .arrow {
    display: inline-grid;
    place-items: center;
  }
  .arrow.down {
    color: var(--cool);
  }
  .arrow.up {
    color: var(--good);
  }
  .upl {
    margin-top: 4px;
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    margin-top: 2px;
    /* room for descenders ("Lighthouse 5G") — never clipped by the card edge */
    line-height: 1.3;
    min-height: 1.3em;
    padding-bottom: 1px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ell {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub :global(svg),
  .foot :global(svg) {
    flex-shrink: 0;
  }
  .bad {
    color: var(--bad) !important;
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-4);
  }
  .m {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .lab {
    display: flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .mv {
    display: flex;
    align-items: baseline;
    gap: 4px;
  }
  .mv .metric {
    font-size: 28px;
    line-height: 1.1;
    font-weight: var(--w-semibold);
    letter-spacing: -0.03em;
    font-family: var(--font-rounded);
  }
  .chart {
    position: relative;
    height: 56px;
    margin-top: var(--sp-3);
  }
  .layer {
    position: absolute;
    inset: 0;
  }
  .foot {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .foot span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .foot .ip {
    margin-left: auto;
    color: var(--label-3);
    flex-shrink: 0;
  }
</style>
