<!-- Live up/down throughput while connected: two compact readouts with sparklines. The system topic only reports
     whole-PC rates (no per-adapter split), so it's labelled as the PC's traffic, not the tunnel's. -->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import { fmtMbps } from '../vpn';

  interface Props {
    down: number[];
    up: number[];
  }
  let { down, up }: Props = $props();
  const last = (a: number[]) => a[a.length - 1] ?? 0;
</script>

<div class="tp" role="group" aria-label="This PC’s live network traffic">
  {#each [{ k: 'down', label: 'Download', icon: 'arrow-down', data: down, color: 'var(--good)' }, { k: 'up', label: 'Upload', icon: 'arrow-up', data: up, color: 'var(--accent)' }] as s (s.k)}
    <div class="col">
      <div class="lbl">
        <span class="ic {s.k}"><Icon name={s.icon === 'arrow-down' ? 'arrow-down' : 'arrow-up'} size={12} stroke={2.6} /></span>
        <span>{s.label}</span>
      </div>
      <div class="val" aria-live="off">
        <b class:dim={!s.data.length}><NumberRoll value={s.data.length ? last(s.data) : null} format={fmtMbps} label={s.label} /></b><small>Mbps</small>
      </div>
      <div class="spark">
        {#if s.data.length > 1}
          <Sparkline data={s.data} color={s.color} height={30} min={0} strokeWidth={1.75} label={`${s.label} speed`} />
        {:else}
          <span class="flat"></span>
        {/if}
      </div>
    </div>
  {/each}
  <p class="cap">All of this PC’s traffic, tunnel or not</p>
</div>

<style>
  .tp {
    align-self: stretch;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-4);
    margin-top: var(--sp-4);
    text-align: left;
  }
  .col {
    min-width: 0;
  }
  .lbl {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--good-bg);
    color: var(--good);
  }
  .ic.up {
    background: var(--accent-softer);
    color: var(--accent);
  }
  .val {
    display: flex;
    align-items: baseline;
    gap: 4px;
    margin-top: 2px;
  }
  .val b {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .val b.dim {
    color: var(--label-4);
  }
  .val small {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .spark {
    height: 30px;
    margin-top: 4px;
  }
  .cap {
    grid-column: 1 / -1;
    margin: calc(var(--sp-2) * -1) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .flat {
    display: block;
    height: 1px;
    margin-top: 22px;
    background: var(--separator);
  }
</style>
