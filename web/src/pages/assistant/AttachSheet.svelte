<!--
  Attach (the iOS Messages "+" menu): a vertical list of tinted-glyph rows in two groups.
  Pictures: a screenshot of the PC (with the last capture as a thumbnail), a PC-camera snapshot,
  photos from this phone, or a new photo. They go to a vision model automatically; when the message
  already has 4 the rows dim with the reason inline.
  From <PC>: running apps (GET /processes), recent errors (Event Log, falling back to the timeline),
  a file browsed on the PC (PcFilePicker, /files/*) and the PC clipboard. Each becomes a
  `kind:'context'` attachment (see context.ts) handed to `oncontext`; the row spins while it loads,
  failures are toasts.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api, ApiError } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { session } from '$lib/core/session.svelte.js';
  import type { Attachment } from './store.svelte.js';
  import { pcClipboard, recentErrors, runningApps } from './context';
  import PcFilePicker from './PcFilePicker.svelte';

  interface Props {
    open?: boolean;
    canScreen: boolean;
    canCamera: boolean;
    /** images still allowed in this message (max 4) */
    left: number;
    onscreen: () => void;
    oncamera: () => void;
    onfiles: (files: File[]) => void;
    /** PC context (running apps, errors, a file, the clipboard), ready to add to the message */
    oncontext?: (a: Attachment) => void;
    /** the most recent screen capture, for the Screen row's thumbnail */
    lastScreen?: { thumb?: string; ts: number } | null;
    /** what the page is capturing right now ('screen' | 'camera' | 'image'), for a spinner */
    capturing?: string | null;
  }
  let { open = $bindable(false), canScreen, canCamera, left, onscreen, oncamera, onfiles, oncontext, lastScreen = null, capturing = null }: Props = $props();

  const pc = $derived(session.info?.name || 'your PC');
  const full = $derived(left <= 0);

  let library = $state<HTMLInputElement>();
  let camera = $state<HTMLInputElement>();
  /** which context row is loading */
  let loading = $state<string | null>(null);
  /** 'file' shows the PC file browser inside the sheet */
  let page = $state<'main' | 'file'>('main');
  let folder = $state<string | null>(null);
  let picker = $state<ReturnType<typeof PcFilePicker>>();

  // tick "2 min ago" along while the sheet is open
  let now = $state(Date.now());
  $effect(() => {
    if (!open) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });
  // back to the menu each time it opens
  $effect(() => {
    if (open) return;
    page = 'main';
    folder = null;
  });

  // ------------------------------------------------------------------ live previews (what will be sent)
  // Small frames fetched only while the sheet is open; object URLs are revoked when it closes.
  // Screen: GET /screen/shot (cheap, invisible at the PC). PC camera: GET /camera/snapshot turns the
  // webcam light on and toasts at the PC, so it's only previewed while the camera is already in use
  // (light already on); otherwise the row stays a plain row, exactly as before.
  type Preview = { state: 'loading' } | { state: 'ok'; url: string } | { state: 'error' };
  let screenPrev = $state<Preview | null>(null);
  let camPrev = $state<Preview | null>(null);
  const camT = topic<{ active?: boolean }>('camera');
  const camLive = $derived(!!camT.value?.active);

  function preview(path: string, query: Record<string, number>, set: (p: Preview | null) => void) {
    const ac = new AbortController();
    let url: string | null = null;
    set({ state: 'loading' });
    void (async () => {
      try {
        const res = await api.get<Response>(path, { query, raw: true, signal: ac.signal, retries: 0, timeoutMs: 8000 });
        const blob = await res.blob();
        if (ac.signal.aborted) return;
        if (!blob.size || (blob.type && !blob.type.startsWith('image/'))) throw new Error('not an image');
        url = URL.createObjectURL(blob);
        set({ state: 'ok', url });
      } catch {
        if (!ac.signal.aborted) set({ state: 'error' });
      }
    })();
    return () => {
      ac.abort();
      if (url) URL.revokeObjectURL(url);
      set(null);
    };
  }
  // 44×28 pt at 3× → ~132×84 px; ask for a little more so object-fit: cover stays sharp
  $effect(() => {
    if (!open || !canScreen) return;
    return preview('/screen/shot', { monitor: 0, max_width: 176, quality: 60 }, (p) => (screenPrev = p));
  });
  $effect(() => {
    if (!open || !canCamera || !camLive) return;
    return preview('/camera/snapshot', { w: 176, h: 112 }, (p) => (camPrev = p));
  });

  // Tapping a row's thumbnail opens a large preview under it, so you can check what will be sent
  // before attaching (a fresh, larger capture; the attached one is taken when you tap Attach).
  let peek = $state<'screen' | 'pccam' | null>(null);
  let peekPrev = $state<Preview | null>(null);
  $effect(() => {
    if (!open) peek = null;
  });
  $effect(() => {
    if (!open || !peek) return;
    return peek === 'screen'
      ? preview('/screen/shot', { monitor: 0, max_width: 1080, quality: 72 }, (p) => (peekPrev = p))
      : preview('/camera/snapshot', { w: 960, h: 540 }, (p) => (peekPrev = p));
  });
  function togglePeek(id: 'screen' | 'pccam') {
    haptic('light');
    peek = peek === id ? null : id;
  }

  function picked(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = '';
    open = false;
    if (files.length) onfiles(files);
  }

  const msg = (e: unknown) => (e instanceof ApiError && e.offline ? `Can’t reach ${pc} right now.` : e instanceof Error ? e.message : 'Something went wrong.');

  function give(a: Attachment) {
    if (a.kind !== 'context' && full) {
      haptic('warning');
      toast.show('This message already has 4 pictures. Send it first, then add more.', { icon: 'info' });
      return;
    }
    if (!oncontext) {
      toast.error('Attaching PC context isn’t available here.');
      return;
    }
    oncontext(a);
  }

  async function fetchCtx(id: string, run: () => Promise<Attachment>) {
    if (loading) return;
    haptic('select');
    loading = id;
    try {
      const a = await run();
      if (!open) return; // dismissed while loading
      haptic('success');
      give(a);
    } catch (e) {
      haptic('error');
      toast.error(msg(e));
    } finally {
      loading = null;
    }
  }

  function openFiles() {
    haptic('select');
    page = 'file';
  }
  function back() {
    if (picker?.up()) return;
    haptic('tick');
    page = 'main';
    folder = null;
  }

  interface Row {
    id: string;
    icon: IconName;
    tint: string;
    title: string;
    sub: string;
    disabled: boolean;
    run: () => void;
  }

  const FULL = '4 pictures is the most for one message';
  const shot = $derived(lastScreen && now - lastScreen.ts < 6 * 3600e3 ? lastScreen : null);
  const pictures = $derived<Row[]>([
    {
      id: 'screen',
      icon: 'screen',
      tint: 'var(--cool)',
      title: 'Screen',
      sub: !canScreen ? 'Not available on this PC' : capturing === 'screen' ? 'Capturing…' : full ? FULL : shot && screenPrev?.state !== 'ok' ? `Last captured ${ago(shot.ts, now)}` : `Screenshot of ${pc}`,
      disabled: !canScreen || full,
      run: () => ((open = false), onscreen()),
    },
    {
      id: 'pccam',
      icon: 'video',
      tint: 'var(--good)',
      title: 'PC camera',
      sub: !canCamera ? 'No webcam found' : capturing === 'camera' ? 'Taking a snapshot…' : full ? FULL : camLive ? 'Snapshot from the webcam · already in use' : 'Snapshot from the webcam · light turns on briefly',
      disabled: !canCamera || full,
      run: () => ((open = false), oncamera()),
    },
    { id: 'photos', icon: 'image', tint: 'var(--warn)', title: 'Photos', sub: full ? FULL : 'From this phone', disabled: full, run: () => library?.click() },
    { id: 'take', icon: 'camera', tint: 'var(--label-2)', title: 'Take photo', sub: full ? FULL : 'Use this phone’s camera', disabled: full, run: () => camera?.click() },
  ]);
  const fromPc = $derived<Row[]>([
    { id: 'apps', icon: 'apps', tint: 'var(--accent)', title: 'Running apps', sub: 'What’s open and how busy it is', disabled: false, run: () => fetchCtx('apps', () => runningApps(pc)) },
    { id: 'errors', icon: 'warning', tint: 'var(--bad)', title: 'Recent errors', sub: 'Event Log, last 24 hours', disabled: false, run: () => fetchCtx('errors', recentErrors) },
    { id: 'file', icon: 'folder', tint: 'var(--cool)', title: 'A file…', sub: 'Browse the PC for a log, config or script', disabled: false, run: openFiles },
    { id: 'clip', icon: 'clipboard', tint: 'var(--good)', title: 'PC clipboard', sub: 'Whatever you last copied on the PC', disabled: false, run: () => fetchCtx('clip', pcClipboard) },
  ]);

  const subtitle = $derived(page === 'file' ? `On ${pc}` : full ? undefined : left < 4 ? `${left} more picture${left === 1 ? '' : 's'} allowed` : undefined);
</script>

{#snippet back_()}
  {#if page === 'file'}
    <Pressable class="att-back" onclick={back} haptic={false} label={folder ? 'Up one folder' : 'Back to Add to message'}>
      <Icon name="chevron-left" size={22} stroke={2.4} />
    </Pressable>
  {/if}
{/snippet}

{#snippet row(r: Row, spin: boolean, prev?: Preview | null)}
  {@const peekable = (r.id === 'screen' || r.id === 'pccam') && prev?.state === 'ok' && !spin && !r.disabled}
  <div class="rw">
    <Pressable class="arow{peekable ? ' has-peek' : ''}" disabled={r.disabled || (!!loading && loading !== r.id)} onclick={r.run} haptic={r.id === 'screen' || r.id === 'pccam' || r.id === 'photos' || r.id === 'take' ? 'select' : false} feedback="highlight" label="{r.title}: {r.sub}">
      <span class="glyph" class:off={r.disabled} style="--c:{r.tint}" aria-hidden="true"><Icon name={r.icon} size={20} stroke={2} /></span>
      <span class="txt">
        <span class="t" class:off={r.disabled}>{r.title}</span>
        <span class="s" class:why={r.disabled && full && r.sub === FULL}>{r.sub}</span>
      </span>
      {#if spin}
        <Spinner size={18} />
      {:else if prev?.state === 'ok' && !peekable}
        <img class="thumb" class:off={r.disabled} src={prev.url} alt="" />
      {:else if prev?.state === 'loading'}
        <span class="thumb-sk"><Skeleton w={44} h={28} r="6px" delay={0} /></span>
      {:else if r.id === 'file'}
        <Icon name="chevron-right" size={14} stroke={2.6} />
      {/if}
    </Pressable>
    {#if peekable && prev?.state === 'ok'}
      {@const id = r.id as 'screen' | 'pccam'}
      <button class="peekbtn" onclick={() => togglePeek(id)} aria-expanded={peek === id} aria-label={peek === id ? `Hide ${r.title.toLowerCase()} preview` : `Preview ${r.title.toLowerCase()}`}>
        <img class="thumb" src={prev.url} alt="" />
        <span class="zoom" aria-hidden="true"><Icon name={peek === id ? 'chevron-up' : 'maximize'} size={10} stroke={2.8} /></span>
      </button>
    {/if}
    {#if peek === r.id && peekable}
      <div class="peek">
        {#if peekPrev?.state === 'ok'}
          <img class="big" src={peekPrev.url} alt="{r.title} preview" />
        {:else if peekPrev?.state === 'error'}
          <div class="big miss">Couldn’t load a preview</div>
        {:else}
          <div class="big"><Skeleton w="100%" h="100%" r="10px" delay={0} /></div>
        {/if}
        <div class="pk-row">
          <span class="pk-cap">{r.id === 'screen' ? 'Live preview · a fresh screenshot is taken when you attach' : 'Live preview · the camera is already on'}</span>
          <button class="pk-go" onclick={r.run}>Attach</button>
        </div>
      </div>
    {/if}
  </div>
{/snippet}

<Sheet bind:open title={page === 'file' ? (folder ?? 'Choose a file') : 'Add to message'} {subtitle} leading={page === 'file' ? back_ : undefined} detents={page === 'file' ? ['large'] : ['auto']}>
  {#if page === 'file'}
    <PcFilePicker bind:this={picker} bind:folder onpick={(a) => give(a)} />
  {:else}
    <section class="grp">
      <h3 class="gh t-eyebrow">Pictures</h3>
      <div class="list surface">
        {#each pictures as r (r.id)}
          {@render row(r, (r.id === 'screen' && capturing === 'screen') || (r.id === 'pccam' && capturing === 'camera'), r.id === 'screen' ? (screenPrev?.state === 'error' && shot?.thumb ? { state: 'ok', url: shot.thumb } : screenPrev) : r.id === 'pccam' ? camPrev : null)}
        {/each}
      </div>
    </section>
    <section class="grp">
      <h3 class="gh t-eyebrow">From {pc}</h3>
      <div class="list surface">
        {#each fromPc as r (r.id)}
          {@render row(r, loading === r.id)}
        {/each}
      </div>
    </section>
    <p class="note"><Icon name="shield" size={14} stroke={2.2} />Nothing is sent until you tap Send. Pictures go to a vision model for that reply; text from the PC is cut to 6,000 characters.</p>
    <input bind:this={library} type="file" accept="image/*" multiple hidden onchange={picked} />
    <input bind:this={camera} type="file" accept="image/*" capture="environment" hidden onchange={picked} />
  {/if}
</Sheet>

<style>
  .grp {
    display: flex;
    flex-direction: column;
    margin-bottom: var(--sp-5);
  }
  .gh {
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .list {
    overflow: hidden;
    border-radius: var(--r-card);
  }
  .list :global(.arow) {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 58px;
    padding: 8px var(--sp-4);
    text-align: left;
    color: var(--label-3);
  }
  .rw {
    position: relative;
  }
  .list :global(.arow.has-peek) {
    padding-right: calc(var(--sp-4) + 44px + 8px);
  }
  .rw + .rw::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 32px + var(--sp-3));
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .list :global(.arow[aria-disabled='true']),
  .list :global(.arow:disabled) {
    cursor: default;
  }
  .off {
    opacity: 0.4;
  }
  .glyph {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 15%, transparent);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    color: var(--label);
    font-size: var(--fs-body);
  }
  .s {
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .s.why {
    color: var(--warn);
  }
  .thumb {
    flex: none;
    width: 44px;
    height: 28px;
    object-fit: cover;
    border-radius: 6px;
    background: var(--fill-3);
    box-shadow: 0 0 0 0.5px var(--separator);
    animation: thumb-in 200ms var(--ease-out) both;
  }
  .thumb.off {
    opacity: 0.4;
    animation: none;
  }
  .thumb-sk {
    flex: none;
    width: 44px;
  }
  /* the thumbnail is its own 44pt target: tap for a large preview */
  .peekbtn {
    position: absolute;
    top: 0;
    right: calc(var(--sp-4) - 8px);
    display: grid;
    place-items: center;
    width: 60px;
    height: 58px;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .peekbtn:active {
    transform: scale(0.95);
  }
  .peekbtn:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -4px;
    border-radius: 10px;
  }
  .zoom {
    position: absolute;
    right: 4px;
    bottom: 11px;
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    color: var(--label);
    background: var(--material-thick, var(--surface));
    box-shadow: 0 0 0 0.5px var(--separator);
  }
  .peek {
    padding: 0 var(--sp-4) var(--sp-3);
    animation: peek-in var(--dur-spring-smooth, 320ms) var(--spring-smooth, ease-out) both;
  }
  .big {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 10;
    object-fit: contain;
    border-radius: 10px;
    background: var(--fill-3);
    box-shadow: 0 0 0 0.5px var(--separator);
  }
  .big.miss {
    display: grid;
    place-items: center;
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .pk-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: 6px;
  }
  .pk-cap {
    flex: 1;
    min-width: 0;
    color: var(--label-3);
    font-size: var(--fs-caption1);
  }
  .pk-go {
    min-height: 44px;
    padding: 0 4px 0 12px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .pk-go:active {
    opacity: 0.5;
  }
  @keyframes peek-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
  }
  :global([data-motion='reduce']) .peek {
    animation: none;
  }
  @keyframes thumb-in {
    from {
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .thumb {
    animation: none;
  }
  :global(.att-back) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-left: -10px;
    color: var(--accent);
  }
  .note {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 0 var(--sp-2) 4px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .note :global(svg) {
    flex: none;
    margin-top: 2px;
  }
</style>
