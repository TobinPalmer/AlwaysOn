<!--
  Lighting (performance/lighting): ASUS Aura keyboard backlight — a live preview of the effect,
  effect tiles, colour (swatches + hue), brightness level, speed, off-on-battery — plus Slash /
  AniMe lid lighting and an AI "describe a look". Gated by caps `lighting` / `lid_lighting`.
  Data: topic `lighting`*; GET/POST /lighting*, POST /lighting/lid*.  (* proposed)
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import OfflineBanner from '$lib/ui/OfflineBanner.svelte';
  import KeyboardPreview from './KeyboardPreview.svelte';
  import ColorPicker from './ColorPicker.svelte';
  import LidCard from './LidCard.svelte';
  import LightingAssist from './LightingAssist.svelte';
  import { LightingCtl } from './lighting.svelte.js';
  import { has } from './display.svelte.js';
  import { coalesce } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { AURA_META, LEVEL_LABEL, SPEED_LABEL, colorName, type AuraLevel, type AuraMode, type AuraSpeed, type LightingState } from './types';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const ctl = new LightingCtl();
  let offline = $state(false);
  onMount(() => void ctl.load());

  const s = $derived(ctl.state);
  const dim = $derived(offline || ctl.stale);
  const supported = $derived(has('lighting') && !ctl.missing && s?.supported !== false);

  // ------------------------------------------------------------------ colour (held while dragging)
  let heldColor = $state<string | null>(null);
  const color = $derived(heldColor ?? s?.color ?? '#ffffff');
  const sendColor = coalesce(async (c: string) => {
    try {
      await ctl.sendColor(c);
    } catch {
      /* the release call reports errors */
    }
  }, 140);
  function colorInput(c: string) {
    heldColor = c;
    void sendColor(c);
  }
  async function colorChange(c: string) {
    heldColor = null;
    await set({ color: c });
  }

  async function set(p: Partial<Pick<LightingState, 'mode' | 'color' | 'brightness' | 'speed' | 'battery_off'>>) {
    try {
      await ctl.set(p);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  function pickMode(m: AuraMode) {
    if (!s || m === s.mode) return;
    haptic('select');
    // turning an effect on from Off with the backlight at 0 would look like nothing happened
    void set(m !== 'off' && s.brightness === 0 ? { mode: m, brightness: 2 } : { mode: m });
  }

  const meta = $derived(s ? AURA_META[s.mode] : null);
  const levelOpts = LEVEL_LABEL.map((label, value) => ({ value: String(value), label }));
  const speedOpts = (['slow', 'medium', 'fast'] as AuraSpeed[]).map((value) => ({ value, label: SPEED_LABEL[value] }));
  const summary = $derived.by(() => {
    if (!s) return '';
    if (s.mode === 'off' || s.brightness === 0) return 'Backlight off';
    const bits = [AURA_META[s.mode].label];
    if (AURA_META[s.mode].colored) bits.push(colorName(color));
    bits.push(`${LEVEL_LABEL[s.brightness]} brightness`);
    return bits.join(' · ');
  });
  const zoneNote = $derived(s ? (s.zones === 1 ? 'Single-zone backlight' : s.zones === 4 ? 'Four-zone backlight' : 'Per-key RGB') : undefined);
  const aiCtx = $derived(s ? { topic: 'lighting', title: 'Lighting', data: { mode: s.mode, color: s.color, brightness: s.brightness, speed: s.speed, lid: s.lid ? { enabled: s.lid.enabled, animation: s.lid.animation } : null } } : undefined);
</script>

{#snippet glyph(m: AuraMode, c: string)}
  <span class="g g-{m}" style="--c:{c}" aria-hidden="true">
    {#if m === 'cycle'}<i style="--c:#ff3b30"></i><i style="--c:#34c759"></i><i style="--c:#0a84ff"></i>{/if}
  </span>
{/snippet}

<Page title="Lighting" subtitle={zoneNote} onrefresh={() => ctl.load()}>
  <OfflineBanner bind:offline />
  {#if !supported}
    <div class="empty">
      <EmptyState icon="keyboard" title="No keyboard lighting" body="This PC doesn’t report a controllable keyboard backlight. ASUS ROG and TUF laptops with Armoury Crate do." />
    </div>
  {:else if !s && ctl.error}
    <div class="empty">
      <EmptyState icon="warning" tone="warn" title="Couldn’t load lighting" body={ctl.error} action={{ label: 'Try Again', onclick: () => void ctl.load() }} />
    </div>
  {:else if !s}
    <div class="stack" aria-busy="true">
      <Card><Skeleton h="150px" r="12px" /><div class="gap"><Skeleton h="32px" r="9px" /></div></Card>
      <Card><Skeleton w="30%" h="16px" /><div class="gap"><Skeleton h="120px" r="12px" /></div></Card>
    </div>
  {:else}
    <div class="stack">
      <Card title="Keyboard" icon="keyboard" tint="neutral" stale={dim} ai={aiCtx}>
        <div class="preview">
          <KeyboardPreview mode={s.mode} {color} brightness={s.brightness} speed={s.speed} />
        </div>
        <p class="summary">{summary}</p>
        <div class="field" inert={dim}>
          <div class="flabel">Brightness</div>
          <Segmented options={levelOpts} value={String(s.brightness)} onchange={(v) => set({ brightness: Number(v) as AuraLevel })} label="Keyboard brightness" />
        </div>
      </Card>

      <Card title="Effect" icon="sliders" tint="accent" stale={dim}>
        <div class="modes" role="listbox" aria-label="Lighting effect" inert={dim}>
          {#each s.modes as m (m)}
            <Pressable class="mode" role="option" selected={s.mode === m} onclick={() => pickMode(m)} haptic={false} label={AURA_META[m].label}>
              {@render glyph(m, color)}
              <span class="ml">{AURA_META[m].label}</span>
            </Pressable>
          {/each}
        </div>
        {#if meta}<p class="note">{meta.blurb}</p>{/if}

        {#if meta?.colored}
          <div class="field">
            <div class="flabel">Color</div>
            <ColorPicker value={color} disabled={dim} oninput={colorInput} onchange={colorChange} />
          </div>
        {/if}
        {#if meta?.animated}
          <div class="field" inert={dim}>
            <div class="flabel">Speed</div>
            <Segmented options={speedOpts} value={s.speed} onchange={(v) => set({ speed: v })} label="Effect speed" />
          </div>
        {/if}

        <div class="rows">
          <div class="trow">
            <div class="tt">
              <span class="ttl">Off on Battery</span>
              <span class="tsub">The backlight turns off when you unplug and comes back on power.</span>
            </div>
            <Switch checked={s.battery_off} label="Turn keyboard lighting off on battery" disabled={dim} onchange={(on) => set({ battery_off: on })} />
          </div>
        </div>
      </Card>

      {#if s.lid && has('lid_lighting')}
        <LidCard {ctl} lid={s.lid} disabled={dim} />
      {/if}

      <LightingAssist {ctl} disabled={dim} />
    </div>
  {/if}
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-6);
  }
  .empty {
    padding-top: 15vh;
  }
  .gap {
    margin-top: var(--sp-4);
  }
  .preview {
    max-width: 440px;
    margin: 0 auto;
  }
  .summary {
    margin: var(--sp-2) 0 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .field {
    margin-top: var(--sp-4);
  }
  .flabel {
    margin-bottom: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .modes {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .modes :global(.mode) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 72px;
    padding: var(--sp-2) var(--sp-1);
    border-radius: var(--r-control);
    background: var(--fill-2);
    box-shadow: inset 0 0 0 1.5px transparent;
    transition: box-shadow var(--dur-ui) var(--ease-out), background-color var(--dur-ui) var(--ease-out);
  }
  .modes :global(.mode[aria-selected='true']) {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .ml {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  /* effect glyphs: tiny static diagrams of each effect */
  .g {
    position: relative;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    display: block;
  }
  .g-static {
    background: var(--c);
  }
  .g-breathing {
    background: radial-gradient(circle, var(--c) 0 34%, color-mix(in oklch, var(--c) 45%, transparent) 35% 62%, color-mix(in oklch, var(--c) 18%, transparent) 63%);
  }
  .g-strobe {
    background: repeating-conic-gradient(var(--c) 0 30deg, transparent 30deg 60deg);
  }
  .g-off {
    box-shadow: inset 0 0 0 2px var(--label-3);
  }
  .g-cycle {
    display: flex;
    gap: 2px;
    align-items: center;
    justify-content: center;
    width: 30px;
    border-radius: 0;
  }
  .g-cycle i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--c);
  }
  .g-rainbow {
    width: 30px;
    height: 10px;
    margin: 8px 0;
    border-radius: 5px;
    background: linear-gradient(90deg, #ff3b30, #ffcc00, #34c759, #2fd5e0, #0a84ff, #ff2d92);
  }
  .rows {
    margin: var(--sp-4) calc(-1 * var(--card-pad)) calc(-1 * var(--card-pad) + 2px);
  }
  .trow {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 10px var(--card-pad);
  }
  .trow::before {
    content: '';
    position: absolute;
    left: var(--card-pad);
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .tt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ttl {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .tsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
</style>
