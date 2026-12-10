<!--
  Lid lighting: the Slash LED strip (2024 Zephyrus) or AniMe Matrix (dot matrix). On/off in the
  header, a live preview of the chosen built-in animation, the animation list in a sheet,
  brightness and "off on battery". Gated by cap `lid_lighting` + `lighting.lid`.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { LightingCtl } from './lighting.svelte.js';
  import type { LidLighting } from './types';

  interface Props {
    ctl: LightingCtl;
    lid: LidLighting;
    disabled?: boolean;
  }
  let { ctl, lid, disabled = false }: Props = $props();

  const NAME = $derived(lid.kind === 'slash' ? 'Slash Lighting' : 'AniMe Matrix');
  const current = $derived(lid.animations.find((a) => a.id === lid.animation)?.label ?? lid.animation);
  let sheet = $state(false);

  async function set(p: Partial<LidLighting>, say?: string) {
    try {
      await ctl.setLid(p);
      if (say) toast.show(say, { icon: 'laptop' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  function pick(id: string) {
    if (id !== lid.animation) {
      haptic('select');
      void set({ animation: id });
    }
    sheet = false;
  }

  // ------------------------------------------------------------------ preview
  // 7 Slash segments (the real strip has 7 light bars); AniMe: a 9×5 dot field.
  const SEG = 7;
  const PATTERN: Record<string, { kind: 'static' | 'sweep' | 'bounce' | 'fill' | 'blink' | 'random'; dur: number }> = {
    static: { kind: 'static', dur: 0 },
    bounce: { kind: 'bounce', dur: 2.4 },
    slash: { kind: 'sweep', dur: 1.6 },
    loading: { kind: 'fill', dur: 2.2 },
    bitstream: { kind: 'random', dur: 1.4 },
    transmission: { kind: 'sweep', dur: 2.6 },
    flow: { kind: 'sweep', dur: 3.2 },
    flux: { kind: 'random', dur: 2.2 },
    phantom: { kind: 'blink', dur: 3 },
    spectrum: { kind: 'bounce', dur: 3.6 },
    hazard: { kind: 'blink', dur: 0.9 },
    interfacing: { kind: 'random', dur: 1.8 },
    ramp: { kind: 'fill', dur: 1.6 },
    gameover: { kind: 'blink', dur: 1.2 },
    start: { kind: 'fill', dur: 1.2 },
    buzzer: { kind: 'blink', dur: 0.5 },
  };
  const pat = $derived(PATTERN[lid.animation] ?? { kind: 'sweep' as const, dur: 2.4 });
  const delay = (i: number, n: number) => {
    const p = pat;
    if (p.kind === 'random') return -((i * 7919) % 13) / 13 * p.dur;
    if (p.kind === 'blink') return 0;
    return -(p.dur - (i / n) * p.dur);
  };
  const LEVEL = [0, 0.45, 0.75, 1];

  let el = $state<HTMLDivElement>();
  let visible = $state(true);
  onMount(() => {
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    if (el) io.observe(el);
    return () => io.disconnect();
  });
  const still = $derived(settings.reducedMotion || pat.kind === 'static');
</script>

<Card title={NAME} icon="laptop" tint="neutral" stale={disabled}>
  {#snippet accessory()}
    <Switch checked={lid.enabled} label={NAME} {disabled} onchange={(on) => set({ enabled: on }, on ? `${NAME} on` : `${NAME} off`)} />
  {/snippet}

  <div
    bind:this={el}
    class="lid"
    class:off={!lid.enabled}
    class:paused={!visible}
    class:still
    role="img"
    aria-label={lid.enabled ? `Lid preview: ${current}` : 'Lid preview: off'}
    style="--dur:{pat.dur}s;--lvl:{LEVEL[lid.brightness]}"
  >
    <div class="logo" aria-hidden="true"></div>
    {#if lid.kind === 'slash'}
      <div class="strip {pat.kind}">
        {#each Array(SEG) as _, i (i)}<i style="animation-delay:{delay(i, SEG)}s"></i>{/each}
      </div>
    {:else}
      <div class="matrix {pat.kind}">
        {#each Array(45) as _, i (i)}<i style="animation-delay:{delay(i % 9, 9)}s"></i>{/each}
      </div>
    {/if}
  </div>

  <div class="body" class:dim={!lid.enabled}>
    <div class="rows">
      <Pressable class="trow tap" onclick={() => (sheet = true)} disabled={disabled || !lid.enabled} label="Animation: {current}">
        <span class="ttl">Animation</span>
        <span class="val">{current}</span>
        <span class="chev"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
      </Pressable>
      <div class="trow">
        <span class="ttl">Off on Battery</span>
        <Switch checked={lid.battery_off} label="Turn lid lighting off on battery" disabled={disabled || !lid.enabled} onchange={(on) => set({ battery_off: on })} />
      </div>
    </div>
    <div class="field" inert={disabled || !lid.enabled}>
      <Segmented
        size="sm"
        options={[
          { value: '1', label: 'Low' },
          { value: '2', label: 'Medium' },
          { value: '3', label: 'High' },
        ]}
        value={String(lid.brightness)}
        onchange={(v) => set({ brightness: Number(v) as 1 | 2 | 3 })}
        label="{NAME} brightness"
      />
    </div>
  </div>
</Card>

<Sheet bind:open={sheet} title="Animation" detents={['auto']}>
  <ListGroup>
    {#each lid.animations as a (a.id)}
      <ListRow title={a.label} checked={a.id === lid.animation} onclick={() => pick(a.id)} haptic={false} />
    {/each}
  </ListGroup>
</Sheet>

<style>
  .lid {
    position: relative;
    height: 112px;
    border-radius: 14px;
    background: oklch(0.24 0.004 260);
    overflow: hidden;
    display: grid;
    place-items: center;
    box-shadow: inset 0 0 0 0.5px color-mix(in oklch, var(--separator) 60%, transparent);
  }
  :global([data-theme='light']) .lid {
    background: oklch(0.3 0.004 260);
  }
  .logo {
    position: absolute;
    right: 14%;
    top: 22%;
    width: 18px;
    height: 10px;
    border-radius: 2px;
    background: oklch(0.38 0.004 260);
    transform: skewX(-20deg);
  }
  /* Slash: seven bars on a diagonal across the lid */
  .strip {
    display: flex;
    gap: 6px;
    transform: rotate(-28deg);
  }
  .strip i {
    width: 22px;
    height: 7px;
    border-radius: 2px;
    background: #fff;
    opacity: var(--lvl);
    box-shadow: 0 0 10px oklch(1 0 0 / calc(var(--lvl) * 0.7));
  }
  .matrix {
    display: grid;
    grid-template-columns: repeat(9, 7px);
    gap: 5px;
    transform: rotate(-12deg);
  }
  .matrix i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #fff;
    opacity: var(--lvl);
  }
  .sweep i,
  .fill i,
  .random i {
    animation: pulse var(--dur) ease-in-out infinite;
  }
  .fill i {
    animation-name: fill;
  }
  .bounce i {
    animation: pulse var(--dur) ease-in-out infinite alternate;
  }
  .blink i {
    animation: blink var(--dur) steps(1, end) infinite;
  }
  .paused i {
    animation-play-state: paused;
  }
  .still i {
    animation: none;
  }
  .off i {
    opacity: 0.08;
    box-shadow: none;
    animation: none;
  }
  @keyframes pulse {
    0%,
    100% {
      opacity: calc(var(--lvl) * 0.12);
    }
    30% {
      opacity: var(--lvl);
    }
    60% {
      opacity: calc(var(--lvl) * 0.12);
    }
  }
  @keyframes fill {
    0% {
      opacity: calc(var(--lvl) * 0.1);
    }
    20%,
    80% {
      opacity: var(--lvl);
    }
    100% {
      opacity: calc(var(--lvl) * 0.1);
    }
  }
  @keyframes blink {
    0% {
      opacity: var(--lvl);
    }
    50% {
      opacity: calc(var(--lvl) * 0.08);
    }
  }
  .body {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .body.dim {
    opacity: 0.45;
  }
  .rows {
    margin: var(--sp-2) calc(-1 * var(--card-pad)) 0;
  }
  .rows :global(.trow),
  .trow {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 50px;
    padding: 6px var(--card-pad);
  }
  .rows :global(.trow + .trow)::before {
    content: '';
    position: absolute;
    left: var(--card-pad);
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .ttl {
    flex: 1;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .val {
    font-size: var(--fs-body);
    color: var(--label-3);
  }
  .chev {
    display: flex;
    color: var(--label-4);
    margin-right: -4px;
  }
  .field {
    margin-top: var(--sp-2);
  }
</style>
