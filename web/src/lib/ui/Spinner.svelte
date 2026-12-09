<script lang="ts">
  // iOS activity indicator: 8 fading spokes.
  let { size = 20, class: cls = '' }: { size?: number; class?: string } = $props();
</script>

<span class="spinner {cls}" style="width:{size}px;height:{size}px" role="progressbar" aria-label="Loading">
  {#each Array(8) as _, i (i)}
    <i style="transform: rotate({i * 45}deg); animation-delay: {(i - 8) * 0.1}s"></i>
  {/each}
</span>

<style>
  .spinner {
    position: relative;
    display: inline-block;
    color: var(--label-3);
  }
  i {
    position: absolute;
    left: 50%;
    top: 0;
    width: 9%;
    height: 28%;
    margin-left: -4.5%;
    border-radius: 99px;
    background: currentColor;
    transform-origin: 50% 178%;
    animation: fade 0.8s linear infinite;
  }
  @keyframes fade {
    from { opacity: 1; }
    to { opacity: 0.18; }
  }
</style>
