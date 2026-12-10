<!--
  Transport row: previous · play/pause · next. Pressing previous/next shrinks the glyph to 0.85 inside
  a circular highlight that fades out on release (Apple Music); play/pause cross-fades between its two
  glyphs instead of swapping them.
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    playing: boolean;
    canPrevious?: boolean;
    canNext?: boolean;
    onprevious: () => void;
    ontoggle: () => void;
    onnext: () => void;
  }
  let { playing, canPrevious = true, canNext = true, onprevious, ontoggle, onnext }: Props = $props();
</script>

<div class="transport">
  <Pressable class="tb" feedback="highlight" label="Previous track" disabled={!canPrevious} haptic={false} onclick={onprevious}>
    <span class="g"><Icon name="previous" size={34} /></span>
  </Pressable>
  <Pressable class="tb play" feedback="highlight" label={playing ? 'Pause' : 'Play'} haptic={false} onclick={ontoggle}>
    <span class="g pp">
      <span class="glyph" class:on={!playing}><Icon name="play" size={48} /></span>
      <span class="glyph" class:on={playing}><Icon name="pause" size={48} /></span>
    </span>
  </Pressable>
  <Pressable class="tb" feedback="highlight" label="Next track" disabled={!canNext} haptic={false} onclick={onnext}>
    <span class="g"><Icon name="next" size={34} /></span>
  </Pressable>
</div>

<style>
  .transport {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: clamp(16px, 8vw, 44px);
    height: 72px;
  }
  .transport :global(.tb) {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    color: var(--label);
    background-color: transparent;
    transition: background-color 380ms var(--ease-out);
  }
  .transport :global(.tb.play) {
    width: 76px;
    height: 76px;
  }
  .transport :global(.tb[data-pressed]) {
    background-color: color-mix(in srgb, var(--label) 12%, transparent) !important;
    transition-duration: 60ms;
  }
  .g {
    display: grid;
    place-items: center;
    transition: transform var(--dur-spring-press) var(--spring-bouncy);
  }
  :global(.tb[data-pressed]) .g {
    transform: scale(0.85);
    transition: transform var(--dur-press) var(--ease-out);
  }
  .pp {
    display: grid;
  }
  .glyph {
    grid-area: 1 / 1;
    display: grid;
    opacity: 0;
    transform: scale(0.55);
    transition:
      opacity 180ms var(--ease-out),
      transform 360ms var(--spring-bouncy);
  }
  .glyph.on {
    opacity: 1;
    transform: scale(1);
  }
  :global([data-motion='reduce']) .glyph,
  :global([data-motion='reduce']) .g {
    transition: opacity 120ms linear;
    transform: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .glyph,
    .g {
      transition: opacity 120ms linear;
      transform: none;
    }
  }
</style>
