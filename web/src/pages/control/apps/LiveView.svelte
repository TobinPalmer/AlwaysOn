<!--
  Live View: a low-latency stream of the display a window is on (WS /stream/screen, ~15 fps at
  960 px), without leaving Apps. Falls back to refreshing GET /screen/shot every 0.8 s when the
  socket can't connect. Switch displays with the segmented control; "Bring to Front" puts a window
  that's on a hidden workspace on screen; "Open in Screen" goes to the full remote-control view.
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

  interface Props {
    /** open on this display; `w` = the window it was opened from (optional) */
    target: { monitor: number; w?: WindowInfo | null } | null;
    displays: Display[];
    onclose: () => void;
    onbring?: (w: WindowInfo) => void;
  }
  let { target, displays, onclose, onbring }: Props = $props();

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
</script>

<Sheet open={!!target} title="Live View" subtitle={w ? `${shortApp(w.app)} · ${d ? d.name : ''}` : d?.name} {onclose} detents={['large']}>
  {#if cur}
    <div class="lv">
      <div class="scr" style="aspect-ratio:{aspect}">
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

      {#if w && hidden}
        <div class="note">
          <Icon name="eye-off" size={18} stroke={2} />
          <span>{shortApp(w.app)} is on workspace {w.workspace}, which isn’t on screen right now.</span>
        </div>
      {/if}

      <div class="btns">
        {#if w && onbring}
          <Button variant="tinted" icon="window" full onclick={() => onbring(w)}>{hidden ? 'Bring to Front' : w.focused ? 'In Front' : 'Bring to Front'}</Button>
        {/if}
        <Button variant="gray" icon="mouse" full onclick={() => (onclose(), nav.push('screen', { monitor: mon }))}>Open in Screen</Button>
      </div>
      <p class="foot">Streams the whole display at up to 15 fps. Use Screen to control it with touch and keyboard.</p>
    </div>
  {/if}
</Sheet>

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
  .btns {
    display: flex;
    gap: var(--sp-2);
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
