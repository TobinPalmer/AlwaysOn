<!--
  Miner: state, live hashrate (rolling digits), net $/day and a 1-hour hashrate sparkline.
  The start/stop button is optimistic-with-spinner (miner transitions take a few seconds).
-->
<script module lang="ts">
  // Survives page pushes: the sparkline keeps its history while you navigate.
  const buf: number[] = [];
  let seeded = false;
</script>

<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { money, temp } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import type { MinerHistoryPoint, MinerState, MinerStatus } from '$lib/types/miner';
  import type { WidgetProps } from './index';

  // single size (full width); accepts the registry props so Home can pass them uniformly
  let _props: WidgetProps = $props();

  const t = topic<MinerStatus>('miner');
  const m = $derived(t.value);
  const coin = $derived(m?.coins.find((c) => c.running) ?? m?.coins.find((c) => c.enabled) ?? m?.coins[0]);
  const total = $derived(m ? m.coins.reduce((s, c) => s + (c.hashrate ?? 0), 0) : 0);

  let series = $state<number[]>([...buf]);
  let busy = $state(false);

  // hashrate in the coin's display unit ("28.4 MH/s" → scale + unit)
  const unit = $derived(coin?.display_unit ?? 'MH/s');
  const scale = $derived(unit.startsWith('G') ? 1e9 : unit.startsWith('M') ? 1e6 : unit.startsWith('k') || unit.startsWith('K') ? 1e3 : 1);

  $effect(() => {
    if (seeded) return;
    seeded = true;
    api
      .get<{ points: MinerHistoryPoint[] }>('/miner/history', { query: { range: '1h' } })
      .then((r) => {
        const pts = r.points.map((p) => Object.values(p.hashrate ?? {}).reduce((s, v) => s + (v ?? 0), 0));
        if (pts.length > buf.length) {
          buf.splice(0, buf.length, ...pts.slice(-120));
          series = [...buf];
        }
      })
      .catch(() => {});
  });

  $effect(() => {
    if (!m) return;
    const v = m.state === 'mining' ? total : 0;
    buf.push(v);
    if (buf.length > 120) buf.shift();
    series = [...buf];
  });

  const LABEL: Record<MinerState, string> = {
    mining: 'Mining',
    stopped: 'Stopped',
    paused: 'Paused',
    starting: 'Starting…',
    stopping: 'Stopping…',
    retrying: 'Retrying',
    cooling: 'Cooling down',
    failed: 'Failed',
    unavailable: 'Unavailable',
    offline: 'Offline',
  };
  const tone = $derived(
    !m ? 'neutral' : m.state === 'mining' ? 'good' : m.state === 'failed' ? 'bad' : ['cooling', 'retrying', 'starting', 'stopping'].includes(m.state) ? 'warn' : 'neutral',
  );
  const running = $derived(!!m && ['mining', 'starting', 'retrying', 'cooling'].includes(m.state));
  const shares = new Intl.NumberFormat();

  async function toggle() {
    if (!m || busy) return;
    busy = true;
    const start = !running;
    t.patch((v) => ({ ...v, state: start ? 'starting' : 'stopping' }));
    try {
      const r = await api.post<MinerStatus>(start ? '/miner/start' : '/miner/stop');
      if (r?.state) t.patch(() => r);
      haptic('success');
    } catch (e) {
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Card title="Miner" icon="miner" tint="warn" to="miner" stale={t.stale} ai={m ? { topic: 'miner', title: 'Miner', data: m } : undefined}>
  {#snippet accessory()}
    {#if m}
      <Button
        size="sm"
        variant={running ? 'gray' : 'tinted'}
        icon={running ? 'stop' : 'play'}
        loading={busy}
        disabled={running ? !m.can_stop : !m.can_start}
        haptic="medium"
        onclick={toggle}>{running ? 'Stop' : 'Start'}</Button
      >
    {/if}
  {/snippet}
  {#if m}
    <div class="top">
      <div class="hash">
        <span class="metric-row">
          <NumberRoll value={m.state === 'mining' ? total / scale : null} format={(n) => n.toFixed(1)} class="metric big" label="Hashrate" />
          <span class="u">{unit}</span>
        </span>
        <span class="state"><Badge {tone} dot live={m.state === 'mining'}>{LABEL[m.state]}</Badge>{#if coin}<span class="coin">{coin.name}</span>{/if}</span>
      </div>
      <div class="earn">
        <span class="usd num">{money(m.earnings.net_daily_usd)}</span>
        <span class="cap">per day</span>
      </div>
    </div>
    <div class="spark">
      <Sparkline data={series.length > 1 ? series : [0, 0]} color="var(--warn)" height={44} min={series.length > 1 ? Math.min(...series) * 0.85 : 0} fill label="Hashrate, last hour" />
    </div>
    <div class="foot num">
      <span>GPU {temp(m.thermal_gpu?.temp_c ?? coin?.temp_c)}</span>
      <span>{m.power_w != null ? `${Math.round(m.power_w)} W` : '–'}</span>
      <span>{shares.format(coin?.accepted ?? 0)} {(coin?.accepted ?? 0) === 1 ? 'share' : 'shares'}</span>
      <span class="sp"></span>
      <span>{money(m.earnings.unpaid_usd)} unpaid</span>
    </div>
  {:else}
    <Skeleton lines={2} />
  {/if}
</Card>

<style>
  .top {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .hash {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .metric-row {
    display: flex;
    align-items: baseline;
    gap: 4px;
  }
  .metric-row :global(.big) {
    font-size: 34px;
    line-height: 1;
  }
  .u {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .state {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .coin {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .earn {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
  }
  .usd {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--good);
    letter-spacing: -0.02em;
  }
  .cap {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .spark {
    margin: var(--sp-3) calc(-1 * var(--card-pad)) 0;
  }
  .foot {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .sp {
    flex: 1;
  }
</style>
