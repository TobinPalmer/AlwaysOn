<!--
  The coin's symbol badge (PRL / ERG / XMR in its hue): the one way a coin is drawn everywhere —
  Miner coin rows, Miner Settings › Coins. `off` greys it (not ready / turned off), like iOS.
-->
<script lang="ts">
  import { coinColor } from './shared';

  interface Props {
    id: string;
    symbol: string;
    off?: boolean;
    /** px (34 in coin rows, 30 to match ListRow icon chips) */
    size?: number;
  }
  let { id, symbol, off = false, size = 34 }: Props = $props();
</script>

<span class="sym-chip" class:off style="--c:{coinColor(id)};--n:{size}" aria-hidden="true">{symbol}</span>

<style>
  .sym-chip {
    flex: none;
    width: calc(var(--n) * 1px);
    height: calc(var(--n) * 1px);
    border-radius: calc(var(--n) * 0.29px);
    display: grid;
    place-items: center;
    font-size: calc(var(--n) * 0.022rem);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
  }
  .sym-chip.off {
    color: var(--label-3);
    background: var(--fill-2);
  }
</style>
