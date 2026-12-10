<!--
  One monitor: live brightness (coalesced while dragging, held locally so server frames don't
  yank the thumb, rolled back on failure), refresh rate, HDR and — on the built-in panel — the
  "60 Hz on battery" panel power saver. Externals dim over DDC/CI when the monitor allows it.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { coalesce } from '$lib/core/actions';
  import { untrack } from 'svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { AskContext } from '$lib/core/ai';
  import { has, hzLabel, pctLabel, type DisplayCtl } from './display.svelte.js';
  import type { DisplayMonitor } from './types';

  interface Props {
    ctl: DisplayCtl;
    m: DisplayMonitor;
    disabled?: boolean;
    ai?: AskContext;
  }
  let { ctl, m, disabled = false, ai }: Props = $props();

  // ------------------------------------------------------------------ brightness
  let held = $state<number | null>(null);
  let dragStart: number | null = null;
  let failedThisDrag = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const shown = $derived(held ?? m.brightness ?? 0);

  const send = coalesce(
    async (v: number) => {
      try {
        await ctl.postBrightness(m, v);
      } catch (e) {
        if (failedThisDrag) return;
        failedThisDrag = true;
        held = null;
        if (dragStart != null) ctl.patchMonitor(m.id, { brightness: dragStart });
        haptic('error');
        toast.error(e);
      }
    },
    untrack(() => (m.brightness_via === 'ddc' ? 260 : 110)),
  );
  function onInput(v: number) {
    if (held == null) {
      dragStart = m.brightness;
      failedThisDrag = false;
    }
    clearTimeout(settle);
    held = v;
    send(v);
  }
  function onChange(v: number) {
    onInput(v);
    // keep the local value until the agent has had time to echo it back
    settle = setTimeout(() => {
      if (!failedThisDrag) ctl.patchMonitor(m.id, { brightness: v });
      held = null;
      dragStart = null;
    }, 700);
  }

  // ------------------------------------------------------------------ refresh / HDR / power saver
  let hzBusy = $state(false);
  let hdrBusy = $state(false);
  async function setHz(hz: number) {
    hzBusy = true;
    try {
      await ctl.setRefresh(m, hz);
      haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      hzBusy = false;
    }
  }
  async function setHdr(on: boolean) {
    hdrBusy = true;
    try {
      await ctl.setHdr(m, on);
      toast.show(on ? `HDR on for ${short}` : `HDR off for ${short}`, { icon: 'sun' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      hdrBusy = false;
    }
  }
  async function setAuto(on: boolean) {
    try {
      await ctl.setAutoHz(m, on);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  const short = $derived(m.internal ? 'the built-in display' : m.name.split(' ').slice(0, 2).join(' '));
  const spec = $derived(
    [m.size_in ? `${m.size_in}″` : null, m.panel, m.width ? `${m.width} × ${m.height}` : null, m.vrr].filter(Boolean).join(' · '),
  );
  const hzOptions = $derived(m.modes.map((hz) => ({ value: String(hz), label: m.modes.length > 3 ? String(hz) : hzLabel(hz) })));
  const showRefresh = $derived(has('display_modes') && m.modes.length > 1);
  const showHdr = $derived(has('hdr') && m.hdr_supported);
  const showAuto = $derived(has('display_modes') && m.auto_hz != null);
  const top = $derived(m.modes.length ? m.modes[m.modes.length - 1] : 0);
  const hzNote = $derived.by(() => {
    if (hzBusy) return 'Switching… the screen may blink for a moment.';
    if (m.hz <= 60) return m.internal ? 'Lowest power. Scrolling and games look less fluid.' : 'Lowest refresh rate. Fine for documents and video.';
    if (m.hz < top) return `${top} Hz is the smoothest this display goes.`;
    return m.internal
      ? `Smoothest motion${m.vrr ? `, with ${m.vrr}` : ''}. 60 Hz uses about 1.5 W less on battery.`
      : `Native refresh rate${m.vrr ? `, with ${m.vrr}` : ''}.`;
  });
</script>

<Card title={m.name} icon={m.internal ? 'laptop' : 'desktop'} tint="cool" meta={m.primary && ctl.monitors.length > 1 ? 'Main display' : undefined} stale={disabled} {ai}>
  {#if spec}<p class="spec num">{spec}</p>{/if}

  {#if m.brightness != null}
    <Slider
      value={shown}
      label="Brightness"
      icon={(v) => (v < 0.35 ? 'moon' : 'sun')}
      showLabel
      showValue
      format={pctLabel}
      {disabled}
      oninput={onInput}
      onchange={onChange}
    />
    {#if m.brightness_via === 'ddc'}<p class="note">Sent over DDC/CI, so the monitor can take a moment to catch up.</p>{/if}
  {:else}
    <p class="note first">Use the buttons on the monitor to change its brightness. It doesn’t accept DDC/CI commands.</p>
  {/if}

  {#if showRefresh}
    <div class="field">
      <div class="flabel">
        <span>Refresh Rate</span>
        {#if hzBusy}<Spinner size={14} />{:else}<span class="fval num">{hzLabel(m.hz)}</span>{/if}
      </div>
      <div class:dim={disabled} inert={disabled}>
        <Segmented options={hzOptions} value={String(m.hz)} onchange={(v) => setHz(Number(v))} label="{m.name} refresh rate" />
      </div>
      <p class="note">{hzNote}</p>
    </div>
  {/if}

  {#if showHdr || showAuto}
    <div class="rows">
      {#if showHdr}
        <div class="trow">
          <div class="tt">
            <span class="ttl">HDR</span>
            <span class="tsub">{m.internal && m.panel === 'OLED' ? 'DisplayHDR True Black 500. Brighter highlights, more power.' : 'Brighter highlights for HDR games and video.'}</span>
          </div>
          {#if hdrBusy}<Spinner size={16} />{/if}
          <Switch checked={m.hdr} label="HDR on {m.name}" disabled={disabled || hdrBusy} onchange={setHdr} />
        </div>
      {/if}
      {#if showAuto}
        <div class="trow">
          <div class="tt">
            <span class="ttl">60 Hz on Battery</span>
            <span class="tsub">Drops to 60 Hz when you unplug and back to {hzLabel(top)} on power.</span>
          </div>
          <Switch checked={!!m.auto_hz} label="60 Hz on battery" {disabled} onchange={setAuto} />
        </div>
      {/if}
    </div>
  {/if}
</Card>

<style>
  .spec {
    margin: calc(-1 * var(--sp-1)) 0 var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .note.first {
    margin-top: 0;
  }
  .field {
    margin-top: var(--sp-4);
  }
  .flabel {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    min-height: 20px;
  }
  .fval {
    font-weight: 400;
    color: var(--label-3);
  }
  .dim {
    opacity: 0.45;
  }
  .rows {
    margin: var(--sp-3) calc(-1 * var(--card-pad)) calc(-1 * var(--card-pad) + 2px);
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
