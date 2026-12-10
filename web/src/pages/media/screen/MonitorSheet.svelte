<!--
  Display picker with live thumbnails. The current display uses the stream's latest frame; the
  others get a small /screen/shot each time the sheet opens (and every 15 s while it stays open).
    <MonitorSheet bind:open {monitors} current={monitor} frame={stream.frame} label={monLabel} onpick={pickMonitor} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import type { Monitor } from '$lib/types/desktop';

  interface Props {
    open?: boolean;
    monitors: Monitor[];
    current: number;
    /** latest frame of the current display (object URL) */
    frame: string | null;
    label: (m: Monitor) => string;
    onpick: (index: number) => void;
  }
  let { open = $bindable(false), monitors, current, frame, label, onpick }: Props = $props();

  let thumbs = $state<Record<number, string>>({});
  let failed = $state<Record<number, boolean>>({});

  async function fetchThumb(i: number) {
    try {
      const r = await api.get<Response>('/screen/shot', { query: { monitor: i, max_width: 360, quality: 55 }, raw: true, retries: 0 });
      const url = URL.createObjectURL(await r.blob());
      const old = thumbs[i];
      thumbs = { ...thumbs, [i]: url };
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
      failed = { ...failed, [i]: false };
    } catch {
      failed = { ...failed, [i]: true };
    }
  }
  $effect(() => {
    if (!open) return;
    const others = monitors.filter((m) => m.index !== current).map((m) => m.index);
    const all = () => others.forEach((i) => void fetchThumb(i));
    all();
    const t = setInterval(all, 15_000);
    return () => clearInterval(t);
  });
  $effect(() => () => Object.values(thumbs).forEach((u) => URL.revokeObjectURL(u)));

  function pick(i: number) {
    haptic('select');
    onpick(i);
    open = false;
  }
  const res = (m: Monitor) => `${m.width}×${m.height}`;
</script>

<Sheet bind:open title="Display" subtitle="Choose which screen to watch">
  <div class="grid" role="radiogroup" aria-label="Display">
    {#each monitors as m (m.index)}
      {@const src = m.index === current ? frame : thumbs[m.index]}
      <Pressable class="mon {m.index === current ? 'sel' : ''}" label={`${label(m)}, ${res(m)}${m.primary ? ', main display' : ''}`} pressed={m.index === current} haptic={false} onclick={() => pick(m.index)}>
        <span class="shot" class:sel={m.index === current}>
          {#if src}
            <img {src} alt="" draggable="false" />
          {:else if failed[m.index]}
            <span class="ph"><Icon name="screen" size={22} stroke={1.8} /></span>
          {:else}
            <span class="ph sk"></span>
          {/if}
          {#if m.index === current}<span class="tick" aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>{/if}
        </span>
        <span class="meta">
          <span class="name">{label(m)}</span>
          <span class="sub num">{res(m)}{m.primary ? ' · Main' : ''}</span>
        </span>
      </Pressable>
    {/each}
  </div>
</Sheet>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
    gap: var(--sp-3);
    padding: var(--sp-1) var(--sp-4) var(--sp-6);
  }
  .grid :global(.mon) {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
    border-radius: var(--r-card);
    background: var(--surface);
    color: var(--label);
    text-align: left;
  }
  .shot {
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 16 / 10;
    border-radius: 10px;
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: 0 0 0 1px var(--hairline);
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .shot.sel {
    box-shadow: 0 0 0 2.5px var(--accent);
  }
  .shot img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .ph {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: rgb(255 255 255 / 0.4);
  }
  .ph.sk {
    background: var(--skeleton);
  }
  .tick {
    position: absolute;
    right: 6px;
    bottom: 6px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.3);
  }
  .meta {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 0 2px 2px;
    min-width: 0;
  }
  .name {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
</style>
