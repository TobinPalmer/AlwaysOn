<!-- Per-coin detail sheet: live stats, pool, earnings and per-coin start/pause/stop. -->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { duration, money, num, temp } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { MinerCoin, MinerStatus } from '$lib/types/miner';
  import { STATE_LABEL, stateTone, coinColor, coinAmt } from './shared';

  interface Props {
    open: boolean;
    coin: MinerCoin | undefined;
    onstatus?: (m: MinerStatus) => void;
  }
  let { open = $bindable(), coin, onstatus }: Props = $props();

  let busy = $state<string | null>(null);

  async function run(verb: 'start' | 'stop' | 'pause' | 'resume') {
    if (!coin || busy) return;
    busy = verb;
    try {
      const r = await api.post<MinerStatus>(`/miner/coin/${encodeURIComponent(coin.id)}/${verb}`);
      if (r?.coins) onstatus?.(r);
      haptic(verb === 'stop' || verb === 'pause' ? 'medium' : 'success');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.success(`${what} copied`);
    } catch {
      toast.error('Copy failed');
    }
  }

  const e = $derived(coin?.earnings);
  const rejPct = $derived(coin?.accepted ? ((coin.rejected ?? 0) / Math.max(1, coin.accepted + (coin.rejected ?? 0))) * 100 : null);
  const live = $derived(!!coin && (coin.state === 'mining' || coin.state === 'paused' || coin.state === 'cooling'));
</script>

<Sheet bind:open title={coin?.name ?? 'Coin'} subtitle={coin ? `${coin.symbol} · ${coin.algo} · ${coin.device.toUpperCase()}` : undefined} detents={['large']} closeButton>
  {#if coin}
    <div class="body">
      <div class="hero">
        <span class="chip" style="--c:{coinColor(coin.id)}">{coin.symbol}</span>
        <div class="hv">
          <span class="metric big">{coin.hashrate_text ?? '–'}</span>
          <Badge tone={stateTone(coin.state)} live={coin.state === 'mining'}>{STATE_LABEL[coin.state]}</Badge>
        </div>
      </div>

      {#if coin.error}
        <div class="err" role="alert"><Icon name="error" size={18} /><span>{coin.error}</span></div>
      {/if}
      {#if !coin.enabled}
        <div class="note"><Icon name="info" size={18} /><span>{coin.name} is disabled. Turn it on in Miner Settings to mine it.</span></div>
      {:else if !coin.wallet_configured}
        <div class="note"><Icon name="info" size={18} /><span>Add a {coin.symbol} wallet address in Miner Settings before mining.</span></div>
      {/if}

      {#if live}
        <div class="grid">
          <div class="stat"><span class="k">Shares</span><span class="v num">{num(coin.accepted)}<small>&nbsp;/ {coin.rejected ?? 0} rej</small></span><span class="s">{rejPct != null ? `${rejPct.toFixed(2)}% rejected` : '–'}</span></div>
          <div class="stat"><span class="k">Power</span><span class="v num">{coin.power_w != null ? `${Math.round(coin.power_w)} W` : '–'}</span><span class="s">{coin.efficiency_text ?? '–'}</span></div>
          <div class="stat"><span class="k">Temperature</span><span class="v num">{temp(coin.temp_c)}</span><span class="s">{coin.device === 'gpu' ? 'GPU core' : 'CPU package'}</span></div>
          <div class="stat"><span class="k">Uptime</span><span class="v num">{duration(coin.uptime_s)}</span><span class="s">{coin.restarts} restart{coin.restarts === 1 ? '' : 's'}</span></div>
        </div>
      {/if}

      <ListGroup header="Pool">
        <ListRow title="Server" value={coin.pool} icon="server" iconTint="cool" onlongpress={() => copy(coin!.pool_url, 'Pool URL')} />
        <ListRow title="Connection" value={coin.connected == null ? '–' : coin.connected ? (coin.latency_ms != null ? `${coin.latency_ms} ms` : 'Connected') : 'Disconnected'} icon="network" iconTint={coin.connected ? 'good' : 'neutral'} />
        <ListRow title="Worker" value={coin.worker} icon="laptop" iconTint="neutral" />
        <ListRow title="Process" value={coin.external ? 'External session' : coin.pid != null ? `pid ${coin.pid} · API :${coin.api_port}` : `API :${coin.api_port}`} icon="terminal" iconTint="neutral" mono />
      </ListGroup>

      {#if e}
        <ListGroup header="Earnings" footer={coin.price_usd != null ? `1 ${coin.symbol} = ${money(coin.price_usd)}` : undefined}>
          {#if e.session != null}<ListRow title="This session" value="{coinAmt(e.session, coin.symbol)} · {money(e.session_usd)}" />{/if}
          <ListRow title="Today" value="{coinAmt(e.today, coin.symbol)} · {money(e.today_usd)}" />
          <ListRow title="Unpaid balance" value="{coinAmt(e.unpaid, coin.symbol)} · {money(e.unpaid_usd)}" />
          {#if e.lifetime != null}<ListRow title="Lifetime" value={coinAmt(e.lifetime, coin.symbol)} />{/if}
          {#if coin.est_daily_usd != null}<ListRow title="Estimated" value="{money(coin.est_daily_usd)} / day" />{/if}
        </ListGroup>
      {/if}

      <div class="actions">
        {#if coin.state === 'mining' || coin.state === 'starting'}
          {#if coin.state === 'mining'}<Button variant="gray" size="lg" icon="pause" full loading={busy === 'pause'} onclick={() => run('pause')}>Pause</Button>{/if}
          <Button variant="destructive" size="lg" icon="power" full loading={busy === 'stop'} onclick={() => run('stop')}>{coin.state === 'starting' ? 'Cancel' : 'Stop'}</Button>
        {:else if coin.state === 'paused'}
          <HoldButton label="Hold to Resume" holdingLabel="Resuming…" icon="play" tone="accent" full busy={busy === 'resume'} onconfirm={() => run('resume')} />
          <Button variant="destructive" size="lg" icon="power" full loading={busy === 'stop'} onclick={() => run('stop')}>Stop</Button>
        {:else if coin.state === 'cooling' || coin.state === 'retrying'}
          <Button variant="destructive" size="lg" icon="power" full loading={busy === 'stop'} onclick={() => run('stop')}>Stop</Button>
        {:else if coin.enabled && coin.wallet_configured && coin.state !== 'stopping'}
          <HoldButton label="Hold to Mine {coin.name}" holdingLabel="Starting…" icon="play" tone="accent" full busy={busy === 'start'} onconfirm={() => run('start')} />
        {/if}
        <Button
          variant="plain"
          icon="settings"
          full
          onclick={() => {
            open = false;
            nav.push('miner/config', { coin: coin!.id });
          }}>{coin.name} Settings</Button
        >
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-4);
  }
  .hero {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-1) 0;
  }
  .chip {
    width: 52px;
    height: 52px;
    border-radius: 16px;
    display: grid;
    place-items: center;
    font-size: var(--fs-footnote);
    font-weight: var(--w-bold);
    letter-spacing: 0.02em;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
    flex: none;
  }
  .hv {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }
  .big {
    font-size: var(--fs-title1);
    line-height: 1;
  }
  .err,
  .note {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 12px 14px;
    border-radius: var(--r-control);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .err {
    color: var(--bad);
    background: var(--bad-bg);
  }
  .note {
    color: var(--label-2);
    background: var(--fill-3);
  }
  .err :global(svg),
  .note :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;
    border-radius: var(--r-card);
    overflow: hidden;
    background: var(--separator);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px 14px;
    background: var(--surface);
  }
  .k {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .v {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
  }
  .v small {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
</style>
