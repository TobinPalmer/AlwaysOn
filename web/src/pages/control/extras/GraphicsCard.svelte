<!--
  The display MUX. "Hybrid" (integrated graphics drive the panel, the dGPU sleeps — Optimus)
  vs "dGPU Direct" (the discrete GPU drives the panel — ASUS "Ultimate"). Flipping it needs a
  restart, so picking a side queues it (POST /perf/gpu-mode {mode, on_restart:true}); a queued
  switch shows "Hold to Restart Now" (POST /power/restart {delay_s}) and can be cancelled by
  picking the current side again. Advanced Optimus switches automatically for full-screen games.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { MUX_LABEL, RESTART_DELAY, has, type DisplayCtl, type MuxPos } from './display.svelte.js';

  interface Props {
    ctl: DisplayCtl;
    disabled?: boolean;
  }
  let { ctl, disabled = false }: Props = $props();

  const NOTE: Record<MuxPos, string> = {
    hybrid: 'Integrated graphics drive the display and the discrete GPU wakes only when an app needs it. Best battery life.',
    direct: 'The discrete GPU drives the display itself: lowest latency and a few more frames in games, but it never sleeps, so battery life drops sharply.',
  };
  const options = (Object.keys(MUX_LABEL) as MuxPos[]).map((value) => ({ value, label: MUX_LABEL[value], icon: value === 'hybrid' ? ('leaf' as const) : ('gpu' as const) }));

  let busy = $state(false);
  let restarting = $state(false);
  const queued = $derived(!!ctl.pending && ctl.muxNext !== ctl.muxNow);
  const optimus = $derived(ctl.cfg?.advanced_optimus ?? null);

  async function pick(pos: MuxPos) {
    const from = ctl.muxNow;
    busy = true;
    try {
      const r = await ctl.setMux(pos);
      if (r === 'cancelled') {
        haptic('light');
        toast.show('Graphics switch cancelled', { icon: 'check' });
      } else if (r === 'queued' && from) {
        haptic('warning');
        toast.undo(`${MUX_LABEL[pos]} turns on at the next restart`, () => void ctl.setMux(from).catch(toast.error), { icon: 'gpu' });
      }
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  async function restartNow() {
    restarting = true;
    try {
      await api.post('/power/restart', { delay_s: RESTART_DELAY });
      haptic('success');
      toast.undo(`Restarting in ${RESTART_DELAY} s`, () => void api.post('/power/cancel', {}).then(() => toast.show('Restart cancelled', { icon: 'check' }), toast.error), {
        icon: 'restart',
        duration: 8000,
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      restarting = false;
    }
  }

  async function setOptimus(on: boolean) {
    try {
      await ctl.setOptimus(on);
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
</script>

<Card title="Graphics" icon="gpu" tint="warn" meta={ctl.gpu === 'eco' ? 'Eco mode' : undefined} stale={disabled}>
  {#if !ctl.muxNext}
    <Skeleton h="32px" r="9px" />
    <Skeleton lines={2} />
  {:else}
    <div class:dim={disabled || busy} inert={disabled || busy}>
      <Segmented {options} value={ctl.muxNext} onchange={pick} label="Display connection" />
    </div>
    <p class="note">{NOTE[ctl.muxNext]}</p>
    {#if ctl.gpu === 'eco' && ctl.muxNext === 'hybrid'}
      <p class="note">Eco mode has switched the discrete GPU off. Games will run on integrated graphics until you pick Standard in Performance.</p>
    {/if}

    {#if queued}
      <div class="pending" role="status">
        <span class="pic"><Icon name="restart" size={18} stroke={2.2} /></span>
        <div class="ptext">
          <span class="pt">{MUX_LABEL[ctl.muxNext]} after restart</span>
          <span class="ps">The display connection can only change while Windows starts up. Save your work first.</span>
        </div>
      </div>
      {#if has('power')}
        <HoldButton label="Hold to Restart Now" holdingLabel="Keep holding…" icon="restart" tone="warn" full busy={restarting} {disabled} onconfirm={restartNow} />
      {/if}
      <div class="later">
        <Button variant="plain" size="sm" disabled={busy || disabled} onclick={() => ctl.muxNow && pick(ctl.muxNow)}>Cancel Switch</Button>
      </div>
    {/if}

    {#if optimus?.supported}
      <div class="rows">
        <div class="trow">
          <div class="tt">
            <span class="ttl">Advanced Optimus</span>
            <span class="tsub">
              {ctl.muxNext === 'direct' ? 'Not used while the discrete GPU drives the display.' : 'Hands the display to the discrete GPU for full-screen games, then back. No restart.'}
            </span>
          </div>
          <Switch checked={optimus.enabled} label="Advanced Optimus" disabled={disabled || ctl.muxNext === 'direct'} onchange={setOptimus} />
        </div>
      </div>
    {/if}
  {/if}
</Card>

<style>
  .note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
  .dim {
    opacity: 0.55;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .pending {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    margin: var(--sp-4) 0 var(--sp-3);
    padding: var(--sp-3);
    border-radius: var(--r-control);
    background: var(--warn-bg);
  }
  .pic {
    color: var(--warn);
    display: flex;
    padding-top: 1px;
  }
  .ptext {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .pt {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ps {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .later {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-1);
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
