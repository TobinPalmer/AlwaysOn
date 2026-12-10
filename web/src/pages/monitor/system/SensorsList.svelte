<!--
  Sensors: neutral tiles that turn amber / red with the same thresholds as the chart bands. Each row
  opens that sensor's history. The header asks the AI why the PC is hot or loud.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { snap } from './snapshot.svelte.js';
  import { sensorsOf } from './sensors';
  import { toneColor } from './metrics';

  interface Props {
    onopen: (id: string) => void;
    onwhy: (q: string) => void;
  }
  let { onopen, onwhy }: Props = $props();

  const sensors = $derived(sensorsOf(snap.s));
  const why = $derived.by(() => {
    const s = snap.s;
    if (!s) return 'Why is it hot?';
    const t = Math.max(s.cpu.temp_c ?? 0, s.gpu[0]?.temp_c ?? 0);
    const rpm = Math.max(0, ...s.fans.map((f) => f.rpm));
    return t < 70 && rpm >= 2500 ? 'Why is it loud?' : 'Why is it hot?';
  });
</script>

{#if sensors.length}
  <ListGroup header="Sensors" footer="Updated every 2 seconds. Tap a sensor for its history.">
    {#snippet action()}
      <Pressable class="sys-why" haptic="select" label="{why} Ask the assistant" onclick={() => onwhy(why)}>
        <Icon name="sparkle" size={14} stroke={2.2} />{why}
      </Pressable>
    {/snippet}
    {#each sensors as x (x.id)}
      <ListRow title={x.title} subtitle={x.sub} onclick={() => onopen(x.id)} haptic="select">
        {#snippet leading()}
          <span class="tile {x.tone}">
            <span class="ic" class:spin={!!x.spin} style={x.spin ? `--spin:${x.spin}s` : ''}><Icon name={x.icon} size={17} stroke={2} /></span>
          </span>
        {/snippet}
        {#snippet accessory()}
          <span class="val num" style="color:{toneColor(x.tone, 'var(--label-2)')}">{x.text}</span>
        {/snippet}
      </ListRow>
    {/each}
  </ListGroup>
{/if}

<style>
  /* `label.pressable.sys-why` outranks Pressable's own scoped `.pressable { display: block }` (which
     otherwise wins and stacks the sparkle above the text) */
  :global(label.pressable.sys-why) {
    display: inline-flex;
    flex-direction: row;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 12px;
    white-space: nowrap;
    border-radius: 999px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 14%, transparent);
    text-transform: none;
    letter-spacing: 0;
  }
  .tile {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--label-2);
    background: var(--fill);
    transition:
      background-color 300ms,
      color 300ms;
  }
  .tile.warm {
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 20%, transparent);
  }
  .tile.hot {
    color: var(--bad);
    background: color-mix(in oklch, var(--bad) 20%, transparent);
  }
  .ic {
    display: grid;
    place-items: center;
  }
  .ic.spin {
    animation: spin var(--spin, 1s) linear infinite;
  }
  .val {
    font-size: var(--fs-body);
    font-weight: 500;
    transition: color 300ms;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .ic.spin {
      animation: none;
    }
  }
</style>
