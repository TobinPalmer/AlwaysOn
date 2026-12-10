<!--
  Trackpad settings sheet: pointer speed, behaviour switches (natural scrolling, tap to click, Windows
  gestures, screen behind the trackpad, dictation clean-up) and an illustrated gesture guide — every gesture
  has an animated finger-dot glyph; tap a row to replay it.

  <SettingsSheet bind:open bind:prefs {canBackdrop} {canAi} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { haptic } from '$lib/core/haptics';
  import GestureGlyph, { type GestureKind } from './GestureGlyph.svelte';
  import type { InputPrefs } from '../inputLink.svelte.js';

  interface Props {
    open: boolean;
    prefs: InputPrefs;
    /** the PC can show its screen (backdrop toggle) */
    canBackdrop?: boolean;
    /** Gemini is available (dictation clean-up toggle) */
    canAi?: boolean;
  }
  let { open = $bindable(false), prefs = $bindable(), canBackdrop = false, canAi = false }: Props = $props();

  type G = { id: string; title: string; how: string; kind: GestureKind };
  const BASIC: G[] = [
    { id: 'click', title: 'Click', how: 'Tap with one finger', kind: 'tap1' },
    { id: 'right', title: 'Right-click', how: 'Tap with two fingers', kind: 'tap2' },
    { id: 'middle', title: 'Middle-click', how: 'Tap with three fingers', kind: 'tap3' },
    { id: 'scroll', title: 'Scroll', how: 'Drag with two fingers', kind: 'scroll2' },
    { id: 'zoom', title: 'Zoom', how: 'Pinch with two fingers — sent as Ctrl + mouse wheel', kind: 'pinch' },
    { id: 'drag', title: 'Drag', how: 'Touch and hold, then move', kind: 'drag' },
  ];
  const WIN: G[] = [
    { id: 'taskview', title: 'Task View', how: 'Swipe up with three fingers', kind: 'swipe-up' },
    { id: 'desktop', title: 'Show desktop', how: 'Swipe down with three fingers', kind: 'swipe-down' },
    { id: 'switch', title: 'Switch desktop', how: 'Swipe left or right with three fingers', kind: 'swipe-lr' },
    { id: 'quick', title: 'Quick Settings', how: 'Tap with four fingers', kind: 'tap4' },
  ];
  const DIRECT: G[] = [
    { id: 'dclick', title: 'Click', how: 'Tap the spot on the screen', kind: 'dtap' },
    { id: 'dright', title: 'Right-click', how: 'Touch and hold the spot', kind: 'dhold' },
    { id: 'dzoom', title: 'Zoom the picture', how: 'Pinch to zoom in, drag with two fingers to pan', kind: 'dpinch' },
  ];

  // tap a row to replay its glyph from the start
  let replay = $state<Record<string, number>>({});
  function play(id: string) {
    replay[id] = (replay[id] ?? 0) + 1;
    haptic('light');
  }
</script>

{#snippet rows(list: G[], dim = false, offset = 0)}
  {#each list as g, i (g.id)}
    <ListRow title={g.title} subtitle={g.how} onclick={() => play(g.id)} haptic={false} chevron={false}>
      {#snippet leading()}
        {#key replay[g.id]}
          <GestureGlyph kind={g.kind} {dim} delay={replay[g.id] ? 0 : (i + offset) * 0.35} />
        {/key}
      {/snippet}
    </ListRow>
  {/each}
{/snippet}

<Sheet bind:open title="Trackpad">
  <div class="sheet">
    <div class="speed">
      <div class="speed-h">
        <span>Pointer speed</span>
        <span class="metric">{Math.round(prefs.speed * 100)}%</span>
      </div>
      <Slider variant="line" label="Pointer speed" bind:value={prefs.speed} icon="cursor" />
    </div>

    <ListGroup class="wrap">
      <ListRow title="Natural scrolling" subtitle="Content follows your fingers" icon="arrow-up" iconTint="accent">
        {#snippet accessory()}
          <Switch label="Natural scrolling" checked={prefs.natural} onchange={(c) => (prefs.natural = c)} />
        {/snippet}
      </ListRow>
      <ListRow title="Tap to click" subtitle={prefs.tapToClick ? 'Tap the pad to click' : 'Press the Left button to click'} icon="hand" iconTint="good">
        {#snippet accessory()}
          <Switch label="Tap to click" checked={prefs.tapToClick} onchange={(c) => (prefs.tapToClick = c)} />
        {/snippet}
      </ListRow>
      <ListRow title="Windows gestures" subtitle="Three- and four-finger swipes and taps" icon="apps" iconTint="neutral">
        {#snippet accessory()}
          <Switch label="Windows gestures" checked={prefs.gestures} onchange={(c) => (prefs.gestures = c)} />
        {/snippet}
      </ListRow>
      {#if canBackdrop}
        <ListRow title="Screen behind trackpad" subtitle="A dimmed live view of the PC under the pad" icon="screen" iconTint="neutral">
          {#snippet accessory()}
            <Switch label="Screen behind trackpad" checked={prefs.backdrop} onchange={(c) => (prefs.backdrop = c)} />
          {/snippet}
        </ListRow>
      {/if}
      {#if canAi}
        <ListRow title="Clean up dictation" subtitle="Gemini adds punctuation and drops “um”s — you check it before it’s typed" icon="sparkle" iconTint="accent">
          {#snippet accessory()}
            <Switch label="Clean up dictation" checked={prefs.cleanup} onchange={(c) => (prefs.cleanup = c)} />
          {/snippet}
        </ListRow>
      {/if}
    </ListGroup>

    <ListGroup header="Gestures" class="wrap" footer="Tap a gesture to see it again.">
      {@render rows(BASIC)}
    </ListGroup>
    <ListGroup header="Windows gestures" class="wrap" footer={prefs.gestures ? undefined : 'Turned off — three- and four-finger touches do nothing.'}>
      {@render rows(WIN, !prefs.gestures, BASIC.length)}
    </ListGroup>
    <ListGroup header="Direct mode" class="wrap">
      {@render rows(DIRECT, false, 2)}
    </ListGroup>
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  /* long titles / gesture descriptions wrap instead of truncating */
  .sheet :global(.wrap .lrow .title),
  .sheet :global(.wrap .lrow .sub) {
    white-space: normal;
    text-wrap: pretty;
  }
  .sheet :global(.wrap .lrow .sub) {
    color: var(--label-2);
  }
  .speed {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .speed-h {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-body);
  }
  .speed-h .metric {
    color: var(--label-2);
  }
</style>
