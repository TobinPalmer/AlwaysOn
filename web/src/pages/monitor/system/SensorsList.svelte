<!--
  Sensors: neutral tiles that turn amber / red with the same thresholds as the chart bands. Each row
  opens that sensor's history. The header asks the AI why the PC is hot or loud (a small text button
  on the header baseline). No permanent footer: a freshness line appears only when readings go stale.
  Fan glyphs spin at a speed proportional to rpm and pause when offscreen or the app is hidden.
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
  /** only when the feed has stopped: say how old the numbers are */
  const staleNote = $derived(snap.stale && snap.s ? `Last reading at ${new Date(snap.s.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Your PC isn't sending updates right now.` : undefined);

  /** Pause a spinning glyph while it's offscreen or the app is in the background (an infinite CSS
   *  animation otherwise keeps the compositor busy). data-paused, so Svelte's class/style updates
   *  never clobber it. */
  function spinGate(node: HTMLElement) {
    let seen = true;
    const set = () => {
      if (!seen || document.hidden) node.dataset.paused = '';
      else delete node.dataset.paused;
    };
    const io = new IntersectionObserver((es) => {
      seen = es.some((e) => e.isIntersecting);
      set();
    });
    io.observe(node);
    document.addEventListener('visibilitychange', set);
    set();
    return {
      destroy() {
        io.disconnect();
        document.removeEventListener('visibilitychange', set);
      },
    };
  }
  const why = $derived.by(() => {
    const s = snap.s;
    if (!s) return 'Why is it hot?';
    const t = Math.max(s.cpu.temp_c ?? 0, s.gpu[0]?.temp_c ?? 0);
    const rpm = Math.max(0, ...s.fans.map((f) => f.rpm));
    return t < 70 && rpm >= 2500 ? 'Why is it loud?' : 'Why is it hot?';
  });
</script>

{#if sensors.length}
  <ListGroup header="Sensors" footer={staleNote}>
    {#snippet action()}
      <Pressable class="sys-why" feedback="none" haptic="select" label="{why} Ask the assistant" onclick={() => onwhy(why)}>
        <Icon name="sparkle" size={13} stroke={2.2} />{why}
      </Pressable>
    {/snippet}
    {#each sensors as x (x.id)}
      <ListRow title={x.title} subtitle={x.sub} onclick={() => onopen(x.id)} haptic="select">
        {#snippet leading()}
          <span class="tile {x.tone}">
            <span class="ic" class:spin={!!x.spin} style={x.spin ? `--spin:${x.spin}s` : ''} use:spinGate><Icon name={x.icon} size={17} stroke={2} /></span>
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
  /* A caption-weight text button sitting on the SENSORS header baseline: 28 px tall, with an invisible
     44 px hit area. `label.pressable.sys-why` outranks Pressable's scoped `.pressable { display: block }`.
     ListGroup's action slot hangs 6 px below the header's content box; the 1 px bottom margin puts this
     13 px label's baseline on the eyebrow's. */
  :global(label.pressable.sys-why) {
    position: relative;
    display: inline-flex;
    flex-direction: row;
    align-items: center;
    gap: 4px;
    height: 28px;
    margin-bottom: 1px;
    padding: 0 8px;
    white-space: nowrap;
    font-size: var(--fs-footnote);
    font-weight: var(--w-regular);
    line-height: 1;
    color: var(--accent);
    background: none;
    text-transform: none;
    letter-spacing: 0;
    transition: opacity 120ms;
  }
  :global(label.pressable.sys-why)::after {
    content: '';
    position: absolute;
    inset: -8px 0;
  }
  :global(label.pressable.sys-why:active) {
    opacity: 0.45;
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
  .ic.spin:global([data-paused]) {
    animation-play-state: paused;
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
