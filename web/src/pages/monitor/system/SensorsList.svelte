<!--
  Sensors: neutral tiles that turn amber / red with the same thresholds as the chart bands. Each row
  opens that sensor's history (chevron). Fans are always shown; the temperatures and power readings
  the hero and cards already show sit under a collapsed "All sensors" disclosure (remembered).
  The header asks the AI why the PC is loud or hot, named after the actual symptom (sensors.ts
  symptomOf). No permanent footer: a freshness line appears only when readings go stale.
  Fan glyphs spin at a speed proportional to rpm and pause when offscreen or the app is hidden.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { slide } from 'svelte/transition';
  import { settings } from '$lib/core/settings.svelte.js';
  import { pref } from '../util';
  import { snap } from './snapshot.svelte.js';
  import { sensorsOf, symptomOf, type Sensor } from './sensors';
  import { toneColor } from './metrics';

  interface Props {
    onopen: (id: string) => void;
    onwhy: (q: string) => void;
  }
  let { onopen, onwhy }: Props = $props();

  const sensors = $derived(sensorsOf(snap.s));
  const primary = $derived(sensors.filter((x) => x.primary));
  const rest = $derived(sensors.filter((x) => !x.primary));
  /** a reading in the folded group that runs warm or hot is surfaced on the disclosure row */
  const restAlert = $derived(rest.find((x) => x.tone === 'hot') ?? rest.find((x) => x.tone === 'warm') ?? null);
  const allPref = pref<boolean>('system.sensors.all', false);
  let showAll = $state(allPref.get());
  function toggleAll() {
    showAll = !showAll;
    allPref.set(showAll);
  }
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
  const why = $derived(symptomOf(snap.s).question);
</script>

{#snippet row(x: Sensor)}
  <ListRow title={x.title} subtitle={x.sub} onclick={() => onopen(x.id)} haptic="select" chevron>
    {#snippet leading()}
      <span class="tile {x.tone}">
        <span class="ic" class:spin={!!x.spin} style={x.spin ? `--spin:${x.spin}s` : ''} use:spinGate><Icon name={x.icon} size={17} stroke={2} /></span>
      </span>
    {/snippet}
    {#snippet accessory()}
      <span class="val num" style="color:{toneColor(x.tone, 'var(--label-2)')}">{x.text}</span>
    {/snippet}
  </ListRow>
{/snippet}

{#if sensors.length}
  <ListGroup header="Sensors" footer={staleNote}>
    {#snippet action()}
      <Pressable class="sys-why" feedback="none" haptic="select" label="{why} Ask the assistant" onclick={() => onwhy(why)}>
        <Icon name="sparkle" size={13} stroke={2.2} />{why}
      </Pressable>
    {/snippet}
    {#each primary as x (x.id)}{@render row(x)}{/each}
    {#if rest.length}
      <ListRow
        title="All sensors"
        subtitle={!showAll && restAlert ? `${restAlert.title} ${restAlert.text}` : undefined}
        value={showAll ? undefined : rest.length}
        onclick={toggleAll}
        haptic="select"
        chevron={false}
      >
        {#snippet leading()}
          <span class="tile {showAll ? 'normal' : (restAlert?.tone ?? 'normal')}"><span class="ic"><Icon name="thermometer" size={17} stroke={2} /></span></span>
        {/snippet}
        {#snippet accessory()}
          <span class="disc" class:open={showAll} aria-hidden="true"><Icon name="chevron-down" size={15} stroke={2.25} /></span>
        {/snippet}
      </ListRow>
      {#if showAll}
        <div class="all" transition:slide={{ duration: settings.reducedMotion ? 0 : 240 }}>
          {#each rest as x (x.id)}{@render row(x)}{/each}
        </div>
      {/if}
    {/if}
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
  /* disclosure: the chevron turns to point down when the group is open */
  .disc {
    display: grid;
    color: var(--label-4);
    transform: rotate(-90deg);
    transition: transform 240ms var(--ease-out);
  }
  .disc.open {
    transform: none;
  }
  /* the folded rows sit in a wrapper (for the slide), so the first one draws its own hairline */
  .all > :global(.lrow:first-child .main)::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .all {
    overflow: hidden;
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
    .disc {
      transition: none;
    }
  }
</style>
