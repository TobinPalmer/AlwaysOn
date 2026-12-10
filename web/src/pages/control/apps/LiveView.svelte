<!--
  Live View: a low-latency stream of the display a window is on (WS /stream/screen, ~15 fps at
  960 px), without leaving Apps. Falls back to refreshing GET /screen/shot every 0.8 s when the
  socket can't connect. The sheet fits the stream (no empty half). Controls: Snapshot (share/save the
  current frame), Fullscreen (landscape where the browser allows it, else a rotated overlay), Focus on
  PC and Close Window when opened from a window; "Control in Screen" goes to remote control.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { WindowInfo } from '$lib/types/desktop';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import { StreamClient } from '../../media/stream.svelte.js';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { Display } from './displays.svelte.js';
  import { shortApp } from './util';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    /** open on this display; `w` = the window it was opened from (optional) */
    target: { monitor: number; w?: WindowInfo | null } | null;
    displays: Display[];
    onclose: () => void;
    onbring?: (w: WindowInfo) => void;
    /** close the window this was opened from (parent confirms unsaved work) */
    onclosewin?: (w: WindowInfo) => void;
  }
  let { target, displays, onclose, onbring, onclosewin }: Props = $props();

  const s = new StreamClient({ path: '/stream/screen', kind: 'image', retries: 2 });
  let mon = $state(0);
  let poll = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let last = $state<{ monitor: number; w?: WindowInfo | null } | null>(null);

  function stopPoll() {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  async function shot() {
    try {
      const r = await api.get<Response>('/screen/shot', { query: { monitor: mon, max_width: 960, quality: 60 }, raw: true, retries: 0, timeoutMs: 6000 });
      const url = URL.createObjectURL(await r.blob());
      const old = poll;
      poll = url;
      if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
    } catch {
      /* keep the last frame */
    }
  }
  function start(m: number) {
    mon = m;
    stopPoll();
    const q = { monitor: m, fps: 15, max_width: 960, quality: 60 };
    if (s.wanted) s.reopen(q);
    else s.open(q);
  }
  function stop() {
    s.close();
    stopPoll();
  }
  $effect(() => {
    const t = target;
    untrack(() => {
      if (t) {
        last = t;
        start(t.monitor);
      } else stop();
    });
  });
  // socket failed for good: refresh still frames instead
  $effect(() => {
    if (target && s.status === 'error' && !pollTimer) {
      void shot();
      pollTimer = setInterval(shot, 800);
    }
  });
  onDestroy(() => {
    stopPoll();
    s.dispose();
    if (poll) URL.revokeObjectURL(poll);
  });

  const cur = $derived(target ?? last);
  const d = $derived(displays.find((x) => x.index === mon));
  const w = $derived(cur?.w ?? null);
  const hidden = $derived(!!w?.workspace && !displays.some((x) => x.workspace === w.workspace));
  const frame = $derived(s.status === 'live' ? s.frame : (poll ?? s.frame));
  const live = $derived(s.status === 'live' && !!s.frame);
  const aspect = $derived(d ? `${d.width} / ${d.height}` : '16 / 9');

  // ---- Snapshot: share sheet where supported (save to Photos), else a download
  async function snapshot() {
    const src = frame;
    if (!src) return;
    haptic('success');
    try {
      const blob = s.status === 'live' && s.lastBlob ? s.lastBlob : await (await fetch(src)).blob();
      const name = `${(w ? shortApp(w.app) : (d?.name ?? 'Display')).replace(/[^\w-]+/g, '-')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;
      const file = new File([blob], name, { type: blob.type || 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast.success('Snapshot saved');
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') toast.error('Couldn’t save the snapshot');
    }
  }

  // ---- Fullscreen: real fullscreen + landscape lock when available, else a rotated overlay
  let scr = $state<HTMLDivElement>();
  let full = $state(false);
  let portrait = $state(false);
  async function enterFull() {
    haptic('tick');
    const el = scr as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | undefined;
    try {
      if (el?.requestFullscreen) {
        await el.requestFullscreen({ navigationUI: 'hide' });
        try {
          await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape');
        } catch {
          /* orientation lock unsupported */
        }
        return;
      }
    } catch {
      /* fall through to the overlay */
    }
    portrait = innerHeight > innerWidth;
    full = true;
  }
  function exitFull() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    full = false;
  }
  $effect(() => {
    if (!target) exitFull();
  });

  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  type Ctl = { icon: IconName; label: string; run: () => void; tone?: 'bad'; disabled?: boolean };
  const ctls = $derived.by((): Ctl[] => {
    const list: Ctl[] = [
      { icon: 'camera', label: 'Snapshot', run: snapshot, disabled: !frame },
      { icon: 'maximize', label: 'Fullscreen', run: enterFull, disabled: !frame },
    ];
    if (w && onbring) list.push({ icon: 'window', label: w.focused && !hidden ? 'In Front' : 'Focus on PC', run: () => (haptic('light'), onbring(w)) });
    else list.push({ icon: 'mouse', label: 'Control', run: () => (onclose(), nav.push('screen', { monitor: mon })) });
    if (w && onclosewin) list.push({ icon: 'close', label: 'Close Window', run: () => onclosewin(w), tone: 'bad' });
    return list;
  });
</script>

<svelte:window onkeydown={(e) => full && e.key === 'Escape' && exitFull()} />

<Sheet open={!!target} title="Live View" subtitle={w ? `${shortApp(w.app)} · ${d ? d.name : ''}` : d?.name} {onclose} detents={['auto']}>
  {#if cur}
    <div class="lv">
      <div class="scr" style="aspect-ratio:{aspect}" bind:this={scr}>
        {#if frame}
          <img src={frame} alt="Live view of {d?.name ?? 'the display'}" />
        {/if}
        {#if !frame}
          <span class="wait"><Spinner size={22} /> Connecting…</span>
        {/if}
        <span class="badge" class:on={live}>
          <i aria-hidden="true"></i>
          {#if live}LIVE · <span class="num">{s.fps}</span> fps{:else if poll}Refreshing{:else}Connecting{/if}
        </span>
      </div>

      {#if displays.length > 1}
        <div class="seg">
          <Segmented
            label="Display"
            options={displays.map((x) => ({ value: String(x.index), label: `${x.index + 1} · ${x.name}` }))}
            value={String(mon)}
            onchange={(v) => {
              haptic('select');
              start(Number(v));
            }}
          />
        </div>
      {/if}

      <div class="ctls" style="--n:{ctls.length}">
        {#each ctls as c (c.label)}
          <Pressable class="ctl {c.tone ?? ''}" label={c.label} disabled={c.disabled} haptic={false} onclick={c.run}>
            <span class="disc"><Icon name={c.icon} size={20} stroke={2.1} /></span>
            <span class="cl">{c.label}</span>
          </Pressable>
        {/each}
      </div>

      {#if w && hidden}
        <div class="note">
          <Icon name="eye-off" size={18} stroke={2} />
          <span>{shortApp(w.app)} is on workspace {w.workspace}, which isn’t on screen right now.</span>
        </div>
      {/if}

      {#if w && onbring}
        <Button variant="gray" icon="mouse" full onclick={() => (onclose(), nav.push('screen', { monitor: mon }))}>Control in Screen</Button>
      {/if}
      <p class="foot">Streams the whole display at up to 15 fps.</p>
    </div>
  {/if}
</Sheet>

<!-- overlay fullscreen (iOS Safari can't fullscreen a div): lives on <body> so the sheet's transform
     doesn't trap it; rotated to landscape when the phone is upright -->
{#if full && frame}
  <div class="ovl" class:portrait class:rm={settings.reducedMotion} use:portal role="dialog" aria-modal="true" aria-label="Live View, fullscreen">
    <img src={frame} alt="Live view of {d?.name ?? 'the display'}" />
    <span class="badge" class:on={live}><i aria-hidden="true"></i>{#if live}LIVE · <span class="num">{s.fps}</span> fps{:else}Refreshing{/if}</span>
    <Pressable class="xfull" label="Exit Fullscreen" haptic="tick" onclick={exitFull}><Icon name="close" size={18} stroke={2.4} /></Pressable>
  </div>
{/if}

<style>
  .lv {
    padding-top: var(--sp-1);
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .scr {
    position: relative;
    border-radius: 12px;
    overflow: hidden;
    background: #000;
    box-shadow:
      0 10px 30px rgb(0 0 0 / 0.22),
      0 1px 3px rgb(0 0 0 / 0.18);
  }
  .scr img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .wait {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: rgb(255 255 255 / 0.75);
    font-size: var(--fs-footnote);
  }
  .badge {
    position: absolute;
    left: 10px;
    top: 10px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-bold);
    letter-spacing: 0.03em;
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
  }
  .badge i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.5);
  }
  .badge.on i {
    background: #ff453a;
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .seg {
    display: flex;
    justify-content: center;
  }
  .note {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface);
    color: var(--label-2);
    font-size: var(--fs-footnote);
  }
  .ctls {
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .ctls :global(.ctl) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: 44px;
  }
  .ctls :global(.ctl.disabled) {
    opacity: 0.4;
  }
  .disc {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--surface);
    color: var(--accent);
    box-shadow: var(--shadow-card);
  }
  .ctls :global(.ctl.bad .disc) {
    color: var(--bad);
  }
  .cl {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .scr:fullscreen {
    border-radius: 0;
    aspect-ratio: auto !important;
  }
  .ovl {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: #000;
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .ovl img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .ovl.portrait {
    inset: auto;
    left: 50%;
    top: 50%;
    width: 100vh;
    width: 100dvh;
    height: 100vw;
    transform: translate(-50%, -50%) rotate(90deg);
  }
  .ovl .badge {
    top: max(10px, env(safe-area-inset-top));
    left: max(10px, env(safe-area-inset-left));
  }
  .ovl :global(.xfull) {
    position: absolute !important;
    top: max(8px, env(safe-area-inset-top));
    right: max(8px, env(safe-area-inset-right));
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
  }
  .ovl.rm {
    animation: none;
  }
  .foot {
    margin: 0;
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  @media (prefers-reduced-motion: reduce) {
    .badge.on i {
      animation: none;
    }
  }
</style>
