<!--
  Entry rows for Performance: "Display" and "Lighting" with live summaries, linking to the
  performance/display and performance/lighting sub-pages. Each row is capability-gated and hides
  itself when the agent doesn't support it; renders nothing when neither applies.
    <HardwareRows />                    // ListGroup with a "Hardware" header
    <HardwareRows header={null} />      // no header
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { DisplayCtl, MUX_LABEL, has, hzLabel, pctLabel } from './display.svelte.js';
  import { LightingCtl } from './lighting.svelte.js';
  import { AURA_META, LEVEL_LABEL, colorName, isNeutral } from './types';

  interface Props {
    header?: string | null;
    footer?: string;
  }
  let { header = 'Hardware', footer }: Props = $props();

  const disp = new DisplayCtl();
  const light = new LightingCtl();
  const showDisplay = $derived(has('brightness') || has('display_modes') || has('gpu_mux'));
  const showLighting = $derived(has('lighting') && !light.missing && light.state?.supported !== false);
  onMount(() => {
    if (showDisplay) void disp.load();
    if (has('lighting')) void light.load();
  });

  // ------------------------------------------------------------------ display summary
  const panel = $derived(disp.internal ?? disp.monitors[0] ?? null);
  const displayValue = $derived.by(() => {
    if (!panel) return '';
    const bits = [panel.brightness != null ? pctLabel(panel.brightness) : null, panel.hz ? hzLabel(panel.hz) : null];
    return bits.filter(Boolean).join(' · ');
  });
  const displaySub = $derived.by(() => {
    if (disp.pending && disp.muxNext && disp.muxNext !== disp.muxNow) return `${MUX_LABEL[disp.muxNext]} after restart`;
    const bits: string[] = [];
    if (disp.muxSupported && disp.muxNow) bits.push(disp.muxNow === 'direct' ? 'dGPU Direct' : 'Hybrid graphics');
    if (panel?.hdr) bits.push('HDR');
    if (disp.monitors.length > 1) bits.push(`${disp.monitors.length} displays`);
    return bits.join(' · ') || 'Brightness and refresh rate';
  });
  const displayLoading = $derived(!disp.cfg && !disp.error);

  // ------------------------------------------------------------------ lighting summary
  const ls = $derived(light.state);
  const lightOff = $derived(!!ls && (ls.mode === 'off' || ls.brightness === 0));
  const lightValue = $derived(!ls ? '' : lightOff ? 'Off' : AURA_META[ls.mode].label);
  const lightSub = $derived.by(() => {
    if (!ls) return '';
    const bits: string[] = [];
    if (!lightOff) {
      if (AURA_META[ls.mode].colored) bits.push(colorName(ls.color));
      bits.push(LEVEL_LABEL[ls.brightness]);
    }
    if (ls.lid && has('lid_lighting')) bits.push(`${ls.lid.kind === 'slash' ? 'Slash' : 'AniMe'} ${ls.lid.enabled ? 'on' : 'off'}`);
    return bits.join(' · ') || 'Keyboard backlight';
  });
  /** the row's icon chip glows in the keyboard colour (neutral when white / off / multicolour) */
  const lightChip = $derived(ls && !lightOff && AURA_META[ls.mode].colored && !isNeutral(ls.color) ? `color-mix(in oklch, ${ls.color} 84%, black)` : undefined);
</script>

{#if showDisplay || showLighting}
  <ListGroup header={header ?? undefined} {footer}>
    {#if showDisplay}
      <ListRow title="Display" subtitle={displayLoading ? undefined : displaySub} value={displayValue} icon="screen" iconTint="cool" to="performance/display">
        {#if displayLoading}<Skeleton w="72px" />{/if}
      </ListRow>
    {/if}
    {#if showLighting}
      <ListRow title="Lighting" subtitle={ls ? lightSub : undefined} value={lightValue} icon="keyboard" iconTint={lightChip ? undefined : 'neutral'} iconColor={lightChip} to="performance/lighting">
        {#if !ls && !light.error}<Skeleton w="64px" />{/if}
      </ListRow>
    {/if}
  </ListGroup>
{/if}
