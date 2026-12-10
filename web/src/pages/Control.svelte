<!--
  Control: an iOS Control-Center grid for the PC. 4 columns of square cells (container-query sized):
    [connectivity 2x2][now playing 2x2]
    [performance wide][miner wide]
    [brightness 1x2][volume 1x2][lock][sleep]
                                [display][screen]
  then scheduled-power banner, privacy indicator and hold-to-confirm Restart / Shut down.
  Everything is optimistic; sliders coalesce requests while dragging.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Tile from '$lib/ui/Tile.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api, authedUrl } from '$lib/core/api';
  import { coalesce, optimistic, runAction } from '$lib/core/actions';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { duration } from '$lib/core/format';
  import type { PerfMode, PerfState, PowerOp, PowerState } from '$lib/types/system';
  import type { AudioState, DisplayState, MediaState, ViewerState } from '$lib/types/desktop';
  import type { MinerStatus } from '$lib/types/miner';
  import type { VpnTopic } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const power = topic<PowerState>('power');
  const audio = topic<AudioState>('audio');
  const display = topic<DisplayState>('display');
  const perf = topic<PerfState>('perf');
  const media = topic<MediaState>('media');
  const miner = topic<MinerStatus>('miner');
  const vpn = topic<VpnTopic>('vpn');
  const camera = topic<ViewerState>('camera');
  const mic = topic<ViewerState>('mic');
  const screen = topic<ViewerState>('screen');

  const has = (c: string) => !caps.known || caps.has(c);

  // ------------------------------------------------------------------ connectivity block
  const awake = $derived(!!power.value?.keep_awake.active);
  const micMuted = $derived(!!audio.value?.mic_muted);
  const muted = $derived(!!audio.value?.muted);
  const vpnOn = $derived(!!vpn.value?.connected);
  let vpnBusy = $state(false);

  function toggleAwake() {
    const on = !awake;
    optimistic({
      apply: () => power.patch((p) => ({ ...p, keep_awake: { ...p.keep_awake, active: on } })),
      rollback: () => power.patch((p) => ({ ...p, keep_awake: { ...p.keep_awake, active: !on } })),
      run: () => api.post('/power/keep-awake', { enabled: on }),
    });
    toast.show(on ? 'Keeping your PC awake' : 'Normal sleep restored', { icon: on ? 'sun' : 'moon', duration: 1800 });
  }
  function toggleMic() {
    const on = !micMuted;
    optimistic({
      apply: () => audio.patch((a) => ({ ...a, mic_muted: on })),
      rollback: () => audio.patch((a) => ({ ...a, mic_muted: !on })),
      run: () => api.post('/audio/mic-mute', { muted: on }),
    });
  }
  function toggleMute() {
    const on = !muted;
    optimistic({
      apply: () => audio.patch((a) => ({ ...a, muted: on })),
      rollback: () => audio.patch((a) => ({ ...a, muted: !on })),
      run: () => api.post('/audio/mute', { muted: on }),
    });
  }
  async function toggleVpn() {
    if (vpnBusy) return;
    vpnBusy = true;
    const on = !vpnOn;
    try {
      await api.post(on ? '/vpn/connect' : '/vpn/disconnect', {});
      vpn.patch((v) => ({ ...v, connected: on }));
      haptic('success');
    } catch (e) {
      toast.error(e);
    } finally {
      vpnBusy = false;
    }
  }

  // ------------------------------------------------------------------ media module
  const m = $derived(media.value);
  const playing = $derived(!!m?.playing);
  const art = $derived.by(() => {
    const u = m?.artwork_url;
    if (!u) return null;
    return u.startsWith('data:') || u.startsWith('http') ? u : authedUrl(u);
  });
  async function mediaCmd(c: 'toggle' | 'next' | 'previous') {
    const prev = m;
    if (c === 'toggle') media.patch((v) => ({ ...v, playing: !v.playing }));
    try {
      await api.post(`/media/${c}`);
    } catch (e) {
      if (prev) media.patch(() => prev);
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ performance + miner
  const MODES: Record<PerfMode, { label: string; icon: IconName; tint: 'cool' | 'accent' | 'bad' }> = {
    silent: { label: 'Silent', icon: 'fan', tint: 'cool' },
    balanced: { label: 'Balanced', icon: 'gauge', tint: 'accent' },
    turbo: { label: 'Turbo', icon: 'bolt', tint: 'bad' },
  };
  const mode = $derived(perf.value?.mode ?? null);
  function cycleMode() {
    const modes = perf.value?.modes ?? [];
    if (!modes.length) return;
    const prev = mode ?? 'balanced';
    const next = modes[(modes.indexOf(prev) + 1) % modes.length];
    optimistic({
      apply: () => perf.patch((p) => ({ ...p, mode: next })),
      rollback: () => perf.patch((p) => ({ ...p, mode: prev })),
      run: () => runAction('perf.set_mode', { mode: next }, { silent: true }),
    });
  }

  const mn = $derived(miner.value);
  const minerRunning = $derived(!!mn && ['mining', 'starting', 'retrying', 'cooling'].includes(mn.state));
  const minerSub = $derived.by(() => {
    if (!mn) return '';
    if (mn.state === 'starting') return 'Starting…';
    if (mn.state === 'stopping') return 'Stopping…';
    if (mn.state === 'mining') return mn.coins.find((c) => c.running)?.hashrate_text ?? 'Mining';
    if (mn.state === 'cooling') return 'Cooling down';
    return mn.rules.hold_reason ? 'On hold' : 'Off';
  });
  let minerBusy = $state(false);
  async function toggleMiner() {
    if (!mn || minerBusy) return;
    minerBusy = true;
    const start = !minerRunning;
    miner.patch((v) => ({ ...v, state: start ? 'starting' : 'stopping' }));
    try {
      const r = await api.post<MinerStatus>(start ? '/miner/start' : '/miner/stop');
      if (r?.state) miner.patch(() => r);
    } catch (e) {
      toast.error(e);
    } finally {
      minerBusy = false;
    }
  }

  // ------------------------------------------------------------------ sliders
  let vol = $state(0);
  let bri = $state(0);
  let volDrag = false;
  let briDrag = false;
  let volT: ReturnType<typeof setTimeout> | undefined;
  let briT: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const v = audio.value?.volume;
    if (!volDrag && v != null) vol = v;
  });
  $effect(() => {
    const b = display.value?.brightness;
    if (!briDrag && b != null) bri = b;
  });
  const sendVol = coalesce((v: number) => api.post('/audio/volume', { value: v }), 90);
  const sendBri = coalesce((v: number) => api.post('/display/brightness', { value: v }), 120);
  function onVol(v: number) {
    volDrag = true;
    clearTimeout(volT);
    if (muted && v > 0) audio.patch((a) => ({ ...a, muted: false }));
    sendVol(v);
  }
  function onBri(v: number) {
    briDrag = true;
    clearTimeout(briT);
    sendBri(v);
  }
  const volIcon = (v: number): IconName => (muted || v === 0 ? 'volume-mute' : 'volume');
  const briIcon = (v: number): IconName => (v < 0.35 ? 'moon' : 'sun');

  // ------------------------------------------------------------------ power
  let busyOp = $state<PowerOp | null>(null);
  async function powerOp(op: PowerOp, msg: string) {
    busyOp = op;
    try {
      await api.post(`/power/${op}`);
      haptic('success');
      toast.success(msg);
    } catch (e) {
      toast.error(e);
    } finally {
      busyOp = null;
    }
  }
  const sched = $derived(power.value?.scheduled ?? null);
  let now = $state(Date.now());
  $effect(() => {
    if (!sched) return;
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });
  async function cancelSched() {
    try {
      await api.post('/power/cancel');
      power.patch((p) => ({ ...p, scheduled: null }));
      toast.success('Cancelled');
    } catch (e) {
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ privacy
  const watchers = $derived(
    [
      camera.value?.active ? { icon: 'camera' as IconName, what: 'Camera', who: camera.value.viewers } : null,
      mic.value?.active ? { icon: 'mic' as IconName, what: 'Microphone', who: mic.value.viewers } : null,
      screen.value?.active ? { icon: 'screen' as IconName, what: 'Screen', who: screen.value.viewers } : null,
    ].filter((x) => !!x),
  );
</script>

<Page title="Control">
  <div class="cc">
    <div class="grid">
      <!-- connectivity -->
      <div class="block conn" role="group" aria-label="Quick toggles">
        <Pressable class="cb {awake ? 'on warn' : ''}" label="Keep awake" pressed={awake} haptic="select" onclick={toggleAwake}>
          <Icon name={awake ? 'sun' : 'moon'} size={22} stroke={2} />
        </Pressable>
        <Pressable class="cb {micMuted ? 'on bad' : ''}" label="Mute microphone" pressed={micMuted} haptic="select" disabled={audio.value?.mic_muted == null} onclick={toggleMic}>
          <Icon name={micMuted ? 'mic-off' : 'mic'} size={22} stroke={2} />
        </Pressable>
        <Pressable class="cb {muted ? 'on bad' : ''}" label="Mute sound" pressed={muted} haptic="select" onclick={toggleMute}>
          <Icon name={muted ? 'volume-mute' : 'volume'} size={22} stroke={2} />
        </Pressable>
        <Pressable class="cb {vpnOn ? 'on accent' : ''}" label="VPN" pressed={vpnOn} haptic="select" disabled={!has('vpn') || vpnBusy} onclick={toggleVpn} onlongpress={() => nav.push('vpn')}>
          <Icon name="vpn" size={22} stroke={2} />
        </Pressable>
      </div>

      <!-- now playing -->
      <div class="block np">
        <Pressable class="np-hit" label="Now Playing" to="media" feedback="none"><span class="sr-only">Now Playing</span></Pressable>
        <div class="np-top">
          <span class="np-art">{#if art}<img src={art} alt="" />{:else}<Icon name="music" size={16} />{/if}</span>
          <span class="np-app">{m?.active ? m.app : ''}</span>
        </div>
        <div class="np-meta">
          <span class="np-title">{m?.active && m.title ? m.title : 'Not Playing'}</span>
          {#if m?.active && m.artist}<span class="np-artist">{m.artist}</span>{/if}
        </div>
        <div class="np-ctl">
          <Pressable class="np-b" label="Previous" disabled={!m?.active} onclick={() => mediaCmd('previous')}><Icon name="previous" size={20} /></Pressable>
          <Pressable class="np-b" label={playing ? 'Pause' : 'Play'} haptic="medium" disabled={!m?.active} onclick={() => mediaCmd('toggle')}>
            <Icon name={playing ? 'pause' : 'play'} size={26} />
          </Pressable>
          <Pressable class="np-b" label="Next" disabled={!m?.active} onclick={() => mediaCmd('next')}><Icon name="next" size={20} /></Pressable>
        </div>
      </div>

      <!-- performance + miner -->
      <div class="span2">
        <Tile
          icon={mode ? MODES[mode].icon : 'gauge'}
          title={mode ? MODES[mode].label : 'Performance'}
          subtitle={mode ? 'Performance' : 'Unavailable'}
          on={!!mode && mode !== 'balanced'}
          tint={mode ? MODES[mode].tint === 'bad' ? 'bad' : MODES[mode].tint : 'accent'}
          disabled={!has('perf') || !perf.value?.modes.length}
          onclick={cycleMode}
          onlongpress={() => nav.push('performance')}
        />
      </div>
      <div class="span2">
        <Tile
          icon="miner"
          title="Miner"
          subtitle={minerSub}
          on={minerRunning}
          tint="warn"
          busy={minerBusy}
          disabled={!has('miner') || !mn}
          haptic="medium"
          onclick={toggleMiner}
          onlongpress={() => nav.push('miner')}
        />
      </div>

      <!-- sliders -->
      <div class="tall">
        <Slider
          bind:value={bri}
          orientation="vertical"
          variant="block"
          icon={briIcon}
          label="Brightness"
          disabled={display.value?.brightness == null}
          oninput={onBri}
          onchange={() => (briT = setTimeout(() => (briDrag = false), 800))}
        />
      </div>
      <div class="tall">
        <Slider
          bind:value={vol}
          orientation="vertical"
          variant="block"
          icon={volIcon}
          label="Volume"
          oninput={onVol}
          onchange={() => (volT = setTimeout(() => (volDrag = false), 800))}
        />
      </div>

      <!-- one-tap buttons -->
      <Pressable class="sq" label="Lock" haptic="medium" disabled={busyOp === 'lock'} onclick={() => powerOp('lock', 'PC locked')}>
        <Icon name="lock" size={24} stroke={2} />
      </Pressable>
      <Pressable class="sq" label="Sleep" haptic="medium" disabled={busyOp === 'sleep'} onclick={() => powerOp('sleep', 'Going to sleep')}>
        <Icon name="sleep" size={24} stroke={2} />
      </Pressable>
      <Pressable class="sq" label="Turn display off" haptic="medium" onclick={() => powerOp('display_off', 'Display off')}>
        <Icon name="eye-off" size={24} stroke={2} />
      </Pressable>
      <Pressable class="sq" label="View screen" to="screen" disabled={!has('screen')}>
        <Icon name="screen" size={24} stroke={2} />
      </Pressable>
    </div>

    {#if sched}
      <div class="banner surface">
        <span class="bi"><Icon name="clock" size={18} stroke={2} /></span>
        <span class="bt">
          <b>{sched.action === 'shutdown' ? 'Shutting down' : sched.action === 'restart' ? 'Restarting' : 'Scheduled'}</b>
          <span class="num">in {duration(Math.max(0, (sched.at_ms - now) / 1000))}</span>
        </span>
        <Button size="sm" variant="tinted" onclick={cancelSched}>Cancel</Button>
      </div>
    {/if}

    {#if watchers.length}
      <div class="privacy" role="status">
        {#each watchers as w (w.what)}
          <span class="pv"><Icon name={w.icon} size={14} stroke={2.25} />{w.what} in use{w.who.length ? ` by ${w.who.join(', ')}` : ''}</span>
        {/each}
      </div>
    {/if}

    <h2 class="sec">Power</h2>
    <div class="power">
      <HoldButton label="Restart" holdingLabel="Keep holding…" icon="restart" tone="warn" full onconfirm={() => powerOp('restart', 'Restarting your PC')} />
      <HoldButton label="Shut Down" holdingLabel="Keep holding…" icon="power" tone="bad" full onconfirm={() => powerOp('shutdown', 'Shutting down')} />
    </div>
    <p class="foot">Hold to confirm. Long-press a tile for more options.</p>
  </div>
</Page>

<style>
  .cc {
    container-type: inline-size;
    padding-top: var(--sp-2);
  }
  .grid {
    --cell: calc((100cqw - 3 * var(--gap)) / 4);
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    grid-auto-rows: var(--cell);
    gap: var(--gap);
  }
  .block {
    grid-column: span 2;
    grid-row: span 2;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    position: relative;
    isolation: isolate;
  }
  .span2 {
    grid-column: span 2;
    display: grid;
  }
  .span2 :global(.tile) {
    min-height: 0;
    height: 100%;
  }
  .tall {
    grid-row: span 2;
    display: grid;
  }
  .tall :global(.slider) {
    height: 100%;
    width: 100%;
  }

  /* connectivity */
  .conn {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    place-items: center;
    padding: 10px;
  }
  .conn :global(.cb) {
    width: min(60px, calc(var(--cell) * 0.72));
    aspect-ratio: 1;
    border-radius: 50%;
    display: grid !important;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .conn :global(.cb.on.warn) {
    background: var(--warn);
    color: oklch(0.22 0.04 70);
  }
  .conn :global(.cb.on.bad) {
    background: var(--bad);
    color: oklch(0.99 0 0);
  }
  .conn :global(.cb.on.accent) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .conn :global(.cb[aria-disabled='true']) {
    opacity: 0.4;
  }

  /* now playing */
  .np {
    display: flex;
    flex-direction: column;
    padding: 12px;
    overflow: hidden;
  }
  .np :global(.np-hit) {
    position: absolute !important;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
  }
  .np-top {
    display: flex;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }
  .np-art {
    width: 38px;
    height: 38px;
    border-radius: 9px;
    overflow: hidden;
    background: var(--fill);
    color: var(--label-3);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .np-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .np-app {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .np-meta {
    display: flex;
    flex-direction: column;
    margin-top: auto;
    min-width: 0;
    pointer-events: none;
  }
  .np-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .np-artist {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .np-ctl {
    display: flex;
    justify-content: space-between;
    margin: 4px -6px -6px;
  }
  .np-ctl :global(.np-b) {
    flex: 1;
    height: 40px;
    display: grid !important;
    place-items: center;
    color: var(--label);
    border-radius: 12px;
  }
  .np-ctl :global(.np-b[aria-disabled='true']) {
    color: var(--label-4);
  }

  /* square buttons */
  .grid :global(.sq) {
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    display: grid !important;
    place-items: center;
    color: var(--label);
  }
  .grid :global(.sq[aria-disabled='true']) {
    color: var(--label-4);
  }

  .banner {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--gap);
    padding: 12px 12px 12px 14px;
    border-radius: var(--r-card);
  }
  .bi {
    color: var(--warn);
    display: grid;
  }
  .bt {
    flex: 1;
    display: flex;
    flex-direction: column;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bt b {
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .privacy {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: var(--sp-4);
  }
  .pv {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: var(--r-pill);
    background: var(--warn-bg, var(--fill));
    color: var(--warn);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .sec {
    margin: var(--sp-7) 0 var(--sp-2) var(--sp-1);
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
  }
  .power {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
  }
  .foot {
    margin-top: var(--sp-3);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
