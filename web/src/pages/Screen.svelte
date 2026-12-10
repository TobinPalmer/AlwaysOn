<!--
  Screen: live view of a PC monitor (/stream/screen JPEG frames) that fits one phone screen.
    View      pinch / double-tap zoom (double-tap fits the window under your finger), "Window" pill
              zooms to the active window, expand button or two-finger double-tap → full screen
    Control   tap = click · hold = right-click · hold + move = drag · two fingers = scroll ·
              key strip (arrows, Esc, Tab, Win, Alt+Tab, Fn page, hold-to-send Ctrl+Alt+Del)
    Keyboard  type / dictate into the focused field, paste from this phone, copy from the PC
    Ask AI    prompt + chips derived from what's on screen (an error dialog → "Fix this"); the answer's
              proposed clicks / keys run as input actions (dangerous ones need a hold)
  Quality, default zoom and rotation live in the ⋯ sheet. The stream runs only while the page is on screen.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { icons, type IconName } from '$lib/ui/icons';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { rate } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps, deviceName } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { InputMsg, Monitor, ScreenServerMsg, ViewerState } from '$lib/types/desktop';
  import { StreamClient, shareImage, stamp } from './media/stream.svelte';
  import { usePageVisible } from './media/visible.svelte';
  import VisionSheet from './media/VisionSheet.svelte';
  import Viewer from './media/screen/Viewer.svelte';
  import KeyStrip from './media/screen/KeyStrip.svelte';
  import Immersive from './media/screen/Immersive.svelte';
  import { copyFromPc, pasteFromPhone } from './media/screen/clip';
  import { Dictation } from './control/input/dictation.svelte';
  import type { SuggestResponse, VisionSuggestion, WinRect } from './media/screen/types';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const canStream = $derived(has('screen_stream') || has('screen'));
  const canControl = $derived(has('input'));
  const canAi = $derived(has('ai'));

  // ---------------------------------------------------------------- preferences
  type Quality = 'saver' | 'balanced' | 'sharp';
  const PRESETS: Record<Quality, { max_width: number; quality: number; fps: number }> = {
    saver: { max_width: 960, quality: 50, fps: 4 },
    balanced: { max_width: 1280, quality: 62, fps: 6 },
    sharp: { max_width: 1600, quality: 74, fps: 8 },
  };
  const QDESC: Record<Quality, string> = {
    saver: 'Smaller, softer picture at 4 fps — about a third of the data. Good on cellular.',
    balanced: 'Clear enough to read most text at 6 fps.',
    sharp: 'Full detail at 8 fps. Best on Wi-Fi.',
  };
  const load = (k: string, d: string) => {
    try {
      return localStorage.getItem(k) ?? d;
    } catch {
      return d;
    }
  };
  const save = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  };
  const initQ = load('ao.screen.quality', 'balanced') as Quality;
  let quality = $state<Quality>(initQ in PRESETS ? initQ : 'balanced');
  let monitor = $state(Number(untrack(() => params.monitor) ?? load('ao.screen.monitor', '0')) || 0);
  let zoomPref = $state<'screen' | 'window'>(load('ao.screen.zoom', 'screen') === 'window' ? 'window' : 'screen');
  let rotate = $state(load('ao.screen.rotate', '1') !== '0');
  const cfg = $derived({ ...PRESETS[quality], monitor });

  $effect(() => save('ao.screen.rotate', rotate ? '1' : '0'));

  // ---------------------------------------------------------------- stream
  let monitors = $state<Monitor[]>([]);
  let info = $state<{ width: number; height: number } | null>(null);
  let capErr = $state<string | null>(null);
  let userPaused = $state(false);

  const stream = new StreamClient<ScreenServerMsg>({
    path: '/stream/screen',
    kind: 'image',
    onjson: (m) => {
      if (m.type === 'monitor') {
        monitors = m.monitors;
        if (m.monitor.index !== monitor) monitor = m.monitor.index;
      } else if (m.type === 'info') {
        info = { width: m.width, height: m.height };
        capErr = null;
      } else if (m.type === 'status') {
        capErr = m.error;
      }
    },
  });

  const vis = usePageVisible();
  const want = $derived(vis.value && !userPaused && canStream);

  $effect(() => {
    if (want) untrack(() => !stream.wanted && stream.open(cfg));
    else stream.close();
  });
  // live config changes (quality, monitor) go over the open socket
  $effect(() => {
    const c = cfg;
    untrack(() => {
      stream.setQuery(c);
      if (stream.ready) stream.send({ type: 'config', ...c });
    });
  });

  $effect(() => {
    if (!canStream) return;
    void api
      .get<{ monitors: Monitor[] }>('/screen/monitors')
      .then((r) => {
        if (!monitors.length) monitors = r.monitors;
      })
      .catch(() => {});
  });

  const viewers = topic<ViewerState>('screen');

  function pickMonitor(i: number) {
    if (i === monitor) return;
    monitor = i;
    save('ao.screen.monitor', String(i));
    viewer?.reset(false);
    fitted = -1;
    info = null;
    winRects = [];
    input.send({ type: 'monitor', index: i } satisfies InputMsg);
  }
  function pickQuality(q: Quality) {
    quality = q;
    save('ao.screen.quality', q);
  }
  function pickZoom(z: 'screen' | 'window') {
    zoomPref = z;
    save('ao.screen.zoom', z);
    if (z === 'window') viewer?.fitActive();
    else viewer?.reset();
  }

  /** "LG ULTRAGEAR" → "LG UltraGear", "Built-in Display" → "Built-in", "\\.\DISPLAY2" → "Display 2" */
  const BRANDS = ['UltraGear', 'UltraSharp', 'UltraFine', 'UltraWide', 'ProArt', 'Odyssey', 'ThinkVision', 'Predator', 'Nitro', 'ROG', 'Alienware', 'Dell', 'Samsung', 'Gigabyte'];
  function monLabel(m: Monitor) {
    let n = m.name?.trim() ?? '';
    if (!n || /^\\\\\.\\DISPLAY/i.test(n) || /^generic/i.test(n)) return m.primary ? 'Main' : `Display ${m.index + 1}`;
    if (/built-?in|internal|laptop|integrated/i.test(n)) return 'Built-in';
    n = n.replace(/\s+(display|monitor)$/i, '');
    const words = n.split(/\s+/).map((w) => {
      const b = BRANDS.find((x) => x.toLowerCase() === w.toLowerCase());
      if (b) return b;
      if (/^[A-Z]{2,3}$/.test(w)) return w; // LG, HP, AOC, MSI
      if (/\d/.test(w)) return w.toUpperCase(); // model numbers
      return w === w.toUpperCase() ? w.charAt(0) + w.slice(1).toLowerCase() : w;
    });
    let s = words.join(' ');
    if (s.length > 14) s = words.filter((w) => !/\d/.test(w)).join(' ') || s;
    return s.length > 16 ? s.slice(0, 15) + '…' : s;
  }

  // ---------------------------------------------------------------- remote control
  let control = $state(untrack(() => params.control) === '1');
  let kbOpen = $state(untrack(() => params.sheet) === 'keyboard');
  let full = $state(untrack(() => params.full) === '1');
  const input = new StreamClient<{ type?: string }>({ path: '/stream/input', kind: 'none' });
  const wantInput = $derived(vis.value && canControl && (control || kbOpen));
  $effect(() => {
    if (wantInput) untrack(() => !input.wanted && input.open({ monitor }));
    else input.close();
  });

  function toggleControl() {
    control = !control;
    haptic(control ? 'medium' : 'light');
  }

  function sendInput(msg: InputMsg) {
    if (input.send(msg)) return;
    void api.post('/input', { ...msg, monitor }).catch((e) => toast.error(e));
  }
  function key(k: string, modifiers: string[] = []) {
    if (!input.send({ type: 'key', key: k, modifiers } satisfies InputMsg)) {
      void api.post('/input/key', { key: k, modifiers }).catch((e) => toast.error(e));
    }
  }
  async function typeText(t: string) {
    if (!input.send({ type: 'text', text: t } satisfies InputMsg)) await api.post('/input/text', { text: t });
  }

  // ---------------------------------------------------------------- keyboard sheet: text, dictation, clipboard
  let text = $state('');
  let thenEnter = $state(false);
  let sending = $state(false);
  async function sendText() {
    const t = text;
    if (!t) return;
    sending = true;
    try {
      await typeText(t);
      if (thenEnter) key('enter');
      haptic('success');
      text = '';
      kbOpen = false;
    } catch (e) {
      toast.error(e);
    } finally {
      sending = false;
    }
  }

  const dict = new Dictation();
  let heard = $state('');
  function dictate() {
    if (dict.listening) {
      haptic('light');
      dict.stop();
      return;
    }
    haptic('medium');
    heard = '';
    dict.start({
      oninterim: (t) => (heard = t),
      onfinal: (t) => {
        heard = t;
        void typeText(t + ' ')
          .then(() => {
            haptic('success');
            toast.show(`Typed “${t.length > 28 ? t.slice(0, 27) + '…' : t}”`, { icon: 'mic', duration: 2200 });
          })
          .catch((e) => toast.error(e));
      },
      onfail: (why) => {
        if (why === 'not-allowed' || why === 'service-not-allowed') toast.error('Microphone access is off for AlwaysOn — use the keyboard’s mic key instead');
        else if (why !== 'unsupported') toast.error("Couldn't hear that — try again");
      },
    });
  }

  const dn = deviceName();
  const phoneName = /iPhone|iPad|Android|Pixel|Galaxy/i.test(dn) || !/PC|Mac|Browser/.test(dn) ? dn : 'this device';
  let clipBusy = $state<'paste' | 'copy' | null>(null);
  async function paste() {
    if (clipBusy) return;
    clipBusy = 'paste';
    try {
      const t = await pasteFromPhone(key, text.trim() ? text : undefined);
      haptic('success');
      toast.success(`Pasted ${t.length} character${t.length === 1 ? '' : 's'} on your PC`, { icon: 'clipboard' });
      if (text.trim()) text = '';
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      clipBusy = null;
    }
  }
  async function copyPc() {
    if (clipBusy) return;
    clipBusy = 'copy';
    try {
      const t = await copyFromPc(key);
      haptic('success');
      toast.success(`Copied “${t.length > 30 ? t.slice(0, 29) + '…' : t}”`, { icon: 'copy' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      clipBusy = null;
    }
  }

  // ---------------------------------------------------------------- viewer, window rects, default zoom
  let viewer = $state<ReturnType<typeof Viewer>>();
  let zoom = $state(1);
  let winRects = $state<WinRect[]>([]);
  let rectsOk = $state(true);
  let fitted = -1;
  $effect(() => {
    if (!want || !rectsOk) return;
    const m = monitor;
    let stop = false;
    const tick = () =>
      api
        .get<{ monitor?: number; windows: WinRect[] }>('/screen/windows', { query: { monitor: m }, retries: 0 })
        .then((r) => {
          if (!stop && (r.monitor ?? m) === m) winRects = r.windows ?? [];
        })
        .catch(() => {
          rectsOk = false; // agent can't report window positions → no window zoom
          winRects = [];
        });
    void tick();
    const t = setInterval(tick, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  });
  // "Active window" default zoom: fit once per monitor when the first frame + rects are in
  $effect(() => {
    if (zoomPref !== 'window' || !stream.frame || !winRects.length || fitted === monitor) return;
    untrack(() => {
      if (viewer?.fitActive(false)) fitted = monitor;
    });
  });

  function enterFull() {
    haptic('medium');
    full = true;
  }

  // ---------------------------------------------------------------- screenshot
  let shot = $state<{ url: string; blob: Blob; name: string } | null>(null);
  let shotOpen = $state(false);
  let shooting = $state(false);
  let flash = $state(0);
  async function screenshot() {
    if (shooting) return;
    shooting = true;
    haptic('medium');
    flash++;
    let b: Blob | null = null;
    try {
      const r = await api.get<Response>('/screen/shot', { query: { monitor, quality: 92, max_width: 3840 }, raw: true, retries: 0 });
      b = await r.blob();
    } catch {
      b = stream.lastBlob;
    }
    shooting = false;
    if (!b) {
      toast.error("Couldn't take a screenshot");
      return;
    }
    if (shot) URL.revokeObjectURL(shot.url);
    shot = { url: URL.createObjectURL(b), blob: b, name: `Screenshot ${stamp()}.jpg` };
    shotOpen = true;
  }
  async function shareShot() {
    if (!shot) return;
    const r = await shareImage(shot.blob, shot.name);
    if (r === 'downloaded') toast.success('Screenshot saved', { icon: 'download' });
    if (r !== 'cancelled') shotOpen = false;
  }

  // ---------------------------------------------------------------- AI: prompt + contextual chips
  const FALLBACK: VisionSuggestion[] = [
    { label: "What's on screen?", prompt: "What's on my screen?", icon: 'eye' },
    { label: 'Summarize this', prompt: 'Summarize this', icon: 'text' },
    { label: 'Any errors?', prompt: 'Are there any errors or problems on my screen I should fix?', icon: 'warning' },
    { label: 'Read the text', prompt: 'Read out the main text on my screen', icon: 'text' },
  ];
  let sugg = $state<SuggestResponse | null>(null);
  let suggOk = true;
  async function refreshSuggestions() {
    if (!suggOk || !canAi) return;
    try {
      const m = monitor;
      const r = await api.post<SuggestResponse>('/ai/vision/suggest', { source: 'screen', monitor: m }, { retries: 0, timeoutMs: 8000 });
      if (m === monitor) sugg = r;
    } catch {
      suggOk = false; // older agent: fall back to the generic chips
      sugg = null;
    }
  }
  $effect(() => {
    if (!want || !canAi) return;
    void monitor;
    untrack(() => void refreshSuggestions());
    const t = setInterval(() => void refreshSuggestions(), 6000);
    return () => clearInterval(t);
  });
  const chips = $derived<VisionSuggestion[]>(sugg?.suggestions?.length ? sugg.suggestions : FALLBACK);
  const dialog = $derived(sugg?.context?.dialog ?? null);
  const iconOf = (n?: string): IconName => (n && n in icons ? (n as IconName) : 'sparkle');

  let aiOpen = $state(false);
  let aiPrompt = $state("What's on my screen?");
  let aiField = $state('');
  let aiBlob: Blob | null = null;
  function ask(q: string, blob: Blob | null = null) {
    if (!q.trim()) return;
    haptic('select');
    aiPrompt = q.trim();
    aiBlob = blob;
    shotOpen = false;
    aiField = '';
    aiOpen = true;
  }
  const followups = $derived(chips.map((c) => c.prompt).filter((p) => p !== aiPrompt).slice(0, 3));

  // ---------------------------------------------------------------- settings sheet + deep links (screenshots)
  let setOpen = $state(untrack(() => params.sheet) === 'settings');
  $effect(() => {
    const a = untrack(() => params.ai);
    if (!a || !canAi) return;
    const t = setTimeout(() => ask(a === '1' ? 'Docker says the engine stopped unexpectedly. Fix this.' : a), 1400);
    return () => clearTimeout(t);
  });

  onDestroy(() => {
    stream.dispose();
    input.dispose();
    dict.stop();
    if (shot) URL.revokeObjectURL(shot.url);
  });

  // ---------------------------------------------------------------- derived view state
  const aspect = $derived(info ? info.width / info.height : 16 / 9);
  const live = $derived(stream.status === 'live' && !!stream.frame && !capErr);
  const hiddenMsg = $derived(
    userPaused ? 'Paused' : vis.reason === 'background' ? 'Paused while AlwaysOn is in the background' : vis.reason ? 'Paused while you’re away from this page' : null,
  );
  const capText = $derived(capErr && /lock|secure|winlogon|uac/i.test(capErr) ? 'Your PC is locked or showing a secure prompt' : capErr);
  /** drop this phone from a viewer list (the agent doesn't say which entry is "you") */
  function others(list: string[], self: boolean) {
    if (!self || !list.length) return list;
    let i = list.findIndex((n) => n.toLowerCase().includes(dn.toLowerCase()));
    if (i < 0) i = 0;
    return list.filter((_, j) => j !== i);
  }
  const watchers = $derived(viewers.value?.viewers ?? []);
  const otherWatchers = $derived(others(watchers, stream.status === 'live'));
  const otherControllers = $derived(others(viewers.value?.controllers ?? [], control && input.status === 'live'));
  const stats = $derived(live ? [rate(stream.bps), info ? `${info.width}×${info.height}` : null, `${stream.fps} fps`].filter(Boolean).join(' · ') : null);
</script>

<Page title="Screen" large={false} bleed>
  {#snippet actions()}
    {#if canStream}
      <Button
        round
        variant={userPaused ? 'tinted' : 'plain'}
        icon={userPaused ? 'play' : 'pause'}
        label={userPaused ? 'Resume stream' : 'Pause stream'}
        haptic="select"
        class={userPaused ? 'paused-btn' : ''}
        onclick={() => (userPaused = !userPaused)}
      />
      <Button round variant="plain" icon="ellipsis" label="Stream settings" haptic="select" onclick={() => (setOpen = true)} />
    {/if}
  {/snippet}

  {#if !canStream}
    <div class="pad">
      <EmptyState icon="screen" title="Screen viewing is off" body="Turn on screen sharing in AlwaysOn on your PC to watch it from here." />
    </div>
  {:else}
    <div class="vwrap" style="--ar:{aspect}">
      <div class="box" class:controlling={control} class:paused={userPaused}>
        <Viewer bind:this={viewer} bind:zoom src={stream.frame} {control} windows={winRects} send={sendInput} onfullscreen={enterFull}>
          {#key flash}{#if flash}<span class="flash" aria-hidden="true"></span>{/if}{/key}

          <div class="chrome top">
            {#if userPaused}
              <span class="pill paused"><Icon name="pause" size={11} stroke={2.6} />Paused</span>
            {:else if live && !hiddenMsg}
              <span class="pill live"><span class="dot"></span>LIVE<span class="sep"></span><span class="num">{stream.fps} fps</span></span>
            {:else if stream.status === 'connecting'}
              <span class="pill"><Spinner size={12} />Connecting</span>
            {/if}
            {#if control && input.status === 'live'}
              <span class="pill ctl"><Icon name="cursor" size={12} stroke={2.4} />Control</span>
            {/if}
            <span class="grow"></span>
            {#if otherWatchers.length}
              <span class="pill" title="Also watching: {otherWatchers.join(', ')}"><Icon name="eye" size={13} stroke={2.2} />{otherWatchers.length + 1}</span>
            {/if}
          </div>
          <button class="expand" aria-label="Full screen" onpointerdown={(e) => e.stopPropagation()} onclick={enterFull}>
            <span class="expand-v"><Icon name="maximize" size={15} stroke={2.4} /></span>
          </button>

          {#if hiddenMsg}
            <div class="veil">
              <span class="veil-ic"><Icon name="pause" size={22} /></span>
              <span class="veil-t">{hiddenMsg}</span>
              {#if userPaused}
                <span role="presentation" onpointerdown={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="filled" icon="play" haptic="select" onclick={() => (userPaused = false)}>Resume</Button>
                </span>
              {/if}
            </div>
          {:else if capErr}
            <div class="veil">
              <span class="veil-ic"><Icon name="lock" size={22} /></span>
              <span class="veil-t">{capText}</span>
              <span class="veil-s">The picture resumes automatically.</span>
            </div>
          {:else if stream.status === 'error'}
            <div class="veil">
              <span class="veil-ic bad"><Icon name="warning" size={22} /></span>
              <span class="veil-t">{stream.error ?? "Couldn't connect to your PC"}</span>
              <span role="presentation" onpointerdown={(e) => e.stopPropagation()}>
                <Button size="sm" variant="filled" icon="refresh" onclick={() => stream.reopen(cfg)}>Try again</Button>
              </span>
            </div>
          {:else if !stream.frame}
            <div class="veil soft">
              <Spinner size={22} />
              <span class="veil-t">Connecting to your PC…</span>
            </div>
          {/if}
        </Viewer>
      </div>
    </div>

    <div class="col">
      {#if monitors.length > 1}
        <Segmented label="Display" size="sm" options={monitors.map((m) => ({ value: String(m.index), label: monLabel(m) }))} value={String(monitor)} onchange={(v) => pickMonitor(Number(v))} />
      {/if}

      <div class="tiles">
        {#if canControl}
          <Pressable class="tile {control ? 'on' : ''}" label={control ? 'Stop remote control' : 'Remote control'} pressed={control} haptic={false} onclick={toggleControl}>
            <span class="tile-ic"><Icon name="cursor" size={21} /></span><span class="tile-l">{control ? 'Controlling' : 'Control'}</span>
          </Pressable>
        {/if}
        <Pressable class="tile" label="Take screenshot" onclick={screenshot} disabled={shooting}>
          <span class="tile-ic">{#if shooting}<Spinner size={20} />{:else}<Icon name="image" size={21} />{/if}</span><span class="tile-l">Screenshot</span>
        </Pressable>
        {#if canControl}
          <Pressable class="tile" label="Keyboard, dictation and clipboard" onclick={() => (kbOpen = true)}>
            <span class="tile-ic"><Icon name="keyboard" size={21} /></span><span class="tile-l">Keyboard</span>
          </Pressable>
          <Pressable class="tile" label="Trackpad" onclick={() => nav.push('input')}>
            <span class="tile-ic"><Icon name="mouse" size={21} /></span><span class="tile-l">Trackpad</span>
          </Pressable>
        {/if}
      </div>

      {#if control}
        <div class="ctl-panel">
          <KeyStrip onkey={key} />
          <p class="hint">Tap to click · hold to right-click · hold and move to drag · two fingers to scroll</p>
        </div>
      {/if}

      {#if canAi}
        <section class="ai" aria-label="Ask AI about your screen">
          {#if dialog}
            <div class="alert" role="status">
              <span class="alert-ic"><Icon name="warning" size={16} stroke={2.2} /></span>
              <span class="alert-t"><strong>{dialog.app}</strong><span>{dialog.title}</span></span>
            </div>
          {/if}
          <form
            class="askf"
            onsubmit={(e) => {
              e.preventDefault();
              ask(aiField);
            }}
          >
            <span class="askf-ic"><Icon name="sparkle" size={17} stroke={2} /></span>
            <input bind:value={aiField} placeholder="Ask about your screen…" enterkeyhint="send" autocomplete="off" aria-label="Ask AI about your screen" />
            <button type="submit" class="send" disabled={!aiField.trim()} aria-label="Ask"><Icon name="arrow-up" size={17} stroke={2.5} /></button>
          </form>
          <div class="chips" role="list" aria-label="Suggestions">
            {#each chips as c (c.label)}
              <Pressable class="chip {c.tone ?? ''}" label={c.label} haptic={false} onclick={() => ask(c.prompt)}>
                <Icon name={iconOf(c.icon)} size={14} stroke={2.2} /><span>{c.label}</span>
              </Pressable>
            {/each}
          </div>
        </section>
      {/if}

      {#if stats || otherWatchers.length || otherControllers.length}
        <div class="foot">
          {#if stats}<span class="num">{stats}</span>{/if}
          {#if otherWatchers.length}<span class="also"><Icon name="eye" size={12} stroke={2.2} />Also watching: {otherWatchers.join(', ')}</span>{/if}
          {#if otherControllers.length}<span class="also"><Icon name="cursor" size={12} stroke={2.2} />{otherControllers.join(', ')} can control too</span>{/if}
        </div>
      {/if}
    </div>
  {/if}
</Page>

<Immersive
  bind:open={full}
  bind:control
  bind:rotate
  src={stream.frame}
  {aspect}
  canControl={canControl}
  windows={winRects}
  fitWindow={zoomPref === 'window'}
  {live}
  paused={userPaused}
  connecting={stream.status === 'connecting'}
  fps={stream.fps}
  send={sendInput}
  onkey={key}
  onkeyboard={() => (kbOpen = true)}
  onresume={() => (userPaused = false)}
/>

<Sheet bind:open={setOpen} title="Stream settings">
  <div class="set">
    <section class="sect">
      <h3 class="t-eyebrow">Quality</h3>
      <Segmented
        label="Stream quality"
        options={[
          { value: 'saver', label: 'Data saver' },
          { value: 'balanced', label: 'Balanced' },
          { value: 'sharp', label: 'Sharp' },
        ]}
        value={quality}
        onchange={(v) => pickQuality(v as Quality)}
      />
      <p class="sect-f">{QDESC[quality]}</p>
    </section>
    <section class="sect">
      <h3 class="t-eyebrow">Start zoomed to</h3>
      <Segmented
        label="Default zoom"
        options={[
          { value: 'screen', label: 'Whole screen' },
          { value: 'window', label: 'Active window' },
        ]}
        value={zoomPref}
        onchange={(v) => pickZoom(v as 'screen' | 'window')}
      />
      <p class="sect-f">
        {rectsOk ? 'Active window fills the width with the window you’re using, so text is readable without pinching.' : 'Your PC’s agent doesn’t report window positions yet, so this falls back to the whole screen.'}
      </p>
    </section>
    <ListGroup header="Full screen" footer="Open full screen with the expand button or a two-finger double-tap.">
      <ListRow title="Turn sideways when upright" subtitle="Rotates the picture if the phone can’t lock to landscape" icon="phone" iconTint="cool">
        {#snippet accessory()}<Switch checked={rotate} label="Turn sideways when upright" onchange={(v) => (rotate = v)} />{/snippet}
      </ListRow>
    </ListGroup>
    <ListGroup header="Right now" footer="The stream only runs while this page is open and stops when AlwaysOn goes to the background.">
      <ListRow title="Data" value={live ? rate(stream.bps) : '—'} icon="activity" iconTint="accent" />
      <ListRow title="Resolution" value={info ? `${info.width}×${info.height}` : '—'} icon="screen" iconTint="neutral" />
      <ListRow title="Watching" value={watchers.length ? watchers.join(', ') : 'Nobody'} icon="eye" iconTint="good" />
      {#if (viewers.value?.controllers ?? []).length}
        <ListRow title="In control" value={(viewers.value?.controllers ?? []).join(', ')} icon="cursor" iconTint="warn" />
      {/if}
    </ListGroup>
  </div>
</Sheet>

<Sheet bind:open={kbOpen} title="Type on your PC" subtitle="Goes to whatever has focus">
  <div class="kb">
    <!-- svelte-ignore a11y_autofocus -->
    <textarea
      bind:value={text}
      rows="3"
      placeholder={dict.listening ? 'Listening…' : 'Type something…'}
      autocapitalize="off"
      autocomplete="off"
      spellcheck="false"
      onkeydown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && sendText()}
    ></textarea>
    {#if dict.listening}
      <p class="heard" aria-live="polite"><span class="rec"></span>{heard || 'Speak now — words are typed on your PC'}</p>
    {/if}
    <label class="kb-row"><span>Press Enter after sending</span><Switch bind:checked={thenEnter} label="Press Enter after sending" /></label>
    <Button variant="filled" full icon="send" loading={sending} disabled={!text} onclick={sendText}>Send to PC</Button>

    <div class="kb-acts">
      <Pressable class="kb-act" label={text.trim() ? 'Paste this text on the PC' : `Paste from ${phoneName}`} onclick={paste} disabled={clipBusy !== null}>
        <span class="kb-act-ic">{#if clipBusy === 'paste'}<Spinner size={18} />{:else}<Icon name="clipboard" size={20} />{/if}</span>
        <span class="kb-act-l">{text.trim() ? 'Paste text' : `Paste from ${phoneName}`}</span>
      </Pressable>
      <Pressable class="kb-act" label="Copy the PC's selection to this phone" onclick={copyPc} disabled={clipBusy !== null}>
        <span class="kb-act-ic">{#if clipBusy === 'copy'}<Spinner size={18} />{:else}<Icon name="copy" size={20} />{/if}</span>
        <span class="kb-act-l">Copy from PC</span>
      </Pressable>
      {#if dict.supported}
        <Pressable class="kb-act {dict.listening ? 'rec-on' : ''}" label={dict.listening ? 'Stop dictation' : 'Dictate'} pressed={dict.listening} haptic={false} onclick={dictate}>
          <span class="kb-act-ic"><Icon name={dict.listening ? 'stop' : 'mic'} size={20} /></span>
          <span class="kb-act-l">{dict.listening ? 'Stop' : 'Dictate'}</span>
        </Pressable>
      {/if}
    </div>

    <KeyStrip onkey={key} />
  </div>
</Sheet>

<Sheet bind:open={shotOpen} title="Screenshot" subtitle={shot?.name.replace('.jpg', '')}>
  {#if shot}
    <div class="shot">
      <img src={shot.url} alt="Screenshot of your PC" />
      <div class="shot-actions">
        <Button variant="filled" full icon="share" onclick={shareShot}>Save or share</Button>
        {#if canAi}<Button variant="tinted" full icon="sparkle" onclick={() => ask('Summarize this', shot?.blob ?? null)}>Ask AI about it</Button>{/if}
      </div>
    </div>
  {/if}
</Sheet>

{#if canAi}
  <VisionSheet
    bind:open={aiOpen}
    source="screen"
    prompt={aiPrompt}
    capture={() => aiBlob ?? stream.lastBlob}
    suggestions={followups}
    onran={() => setTimeout(() => void refreshSuggestions(), 900)}
  />
{/if}

<style>
  .pad {
    padding: var(--sp-8) var(--margin);
  }

  .vwrap {
    display: flex;
    justify-content: center;
    padding: var(--sp-2) var(--margin) 0;
  }
  .box {
    position: relative;
    width: min(100%, calc((100dvh - 430px) * var(--ar)));
    min-width: min(100%, 280px);
    aspect-ratio: var(--ar);
    border-radius: var(--r-card);
    overflow: hidden;
    background: #0b0c0e;
    box-shadow: var(--shadow-card);
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  .box.controlling {
    box-shadow: 0 0 0 2px var(--accent), var(--shadow-card);
  }
  .box.paused {
    box-shadow: 0 0 0 2px var(--warn), var(--shadow-card);
  }

  .flash {
    position: absolute;
    inset: 0;
    background: #fff;
    pointer-events: none;
    animation: flash 420ms var(--ease-out) forwards;
  }
  @keyframes flash {
    from {
      opacity: 0.7;
    }
    to {
      opacity: 0;
    }
  }

  .chrome {
    position: absolute;
    left: 8px;
    right: 52px;
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: none;
  }
  .chrome.top {
    top: 8px;
  }
  .grow {
    flex: 1;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.02em;
  }
  .pill.live .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bad);
    animation: ao-pulse 1.6s ease-in-out infinite;
  }
  .pill .sep {
    width: 1px;
    height: 10px;
    background: rgb(255 255 255 / 0.3);
  }
  .pill.paused {
    background: var(--warn);
    color: #1a1200;
  }
  .pill.ctl {
    background: var(--accent);
    color: var(--on-accent);
  }
  .expand {
    position: absolute;
    top: 0;
    right: 0;
    width: 48px;
    height: 44px;
    display: grid;
    place-items: center;
    padding: 4px 0 0 4px;
    border: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .expand-v {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .expand:active .expand-v {
    transform: scale(0.9);
  }
  .expand:focus-visible .expand-v {
    outline: 2px solid #fff;
  }

  .veil {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    padding: var(--sp-4);
    text-align: center;
    background: rgb(0 0 0 / 0.55);
    -webkit-backdrop-filter: blur(6px) saturate(0.6);
    backdrop-filter: blur(6px) saturate(0.6);
    color: #fff;
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .veil.soft {
    background: transparent;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    color: rgb(255 255 255 / 0.8);
  }
  .veil-ic {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.16);
  }
  .veil-ic.bad {
    color: var(--bad);
  }
  .veil-t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    max-width: 30ch;
  }
  .veil-s {
    font-size: var(--fs-footnote);
    opacity: 0.75;
  }

  :global(.paused-btn) {
    color: var(--warn) !important;
    background: var(--warn-bg) !important;
  }

  .col {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--sp-3) var(--margin) var(--sp-6);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }

  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
    gap: var(--sp-2);
  }
  .tiles :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 64px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
  }
  .tiles :global(.tile.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tile-ic {
    display: grid;
    place-items: center;
    height: 22px;
  }
  .tile-l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }

  .ctl-panel {
    display: flex;
    flex-direction: column;
    gap: 4px;
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .hint {
    margin: 0 var(--sp-1);
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }

  .ai {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .alert {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 12px;
    background: var(--warn-bg);
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .alert-ic {
    display: grid;
    place-items: center;
    color: var(--warn);
  }
  .alert-t {
    display: flex;
    flex-direction: column;
    min-width: 0;
    font-size: var(--fs-footnote);
    line-height: 1.25;
  }
  .alert-t strong {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .alert-t span {
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .askf {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 4px 4px 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
  }
  .askf:focus-within {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .askf-ic {
    display: grid;
    place-items: center;
    color: var(--accent);
  }
  .askf input {
    flex: 1;
    min-width: 0;
    height: 36px;
    border: 0;
    background: none;
    outline: none;
    color: var(--label);
    font: inherit;
    font-size: 16px;
  }
  .askf input::placeholder {
    color: var(--label-3);
  }
  .send {
    flex: none;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-press) var(--spring-press);
  }
  .send:disabled {
    opacity: 0.3;
    cursor: default;
  }
  .send:active {
    transform: scale(0.9);
  }
  .chips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 -12px;
    padding: 0 12px;
    -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 12px, #000 calc(100% - 20px), transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0, #000 12px, #000 calc(100% - 20px), transparent 100%);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.chip) {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 36px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .chips :global(.chip.warn) {
    background: var(--warn);
    color: #1a1200;
  }

  .foot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }
  .also {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--label-2);
  }

  .set {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding: 0 var(--sp-4) var(--sp-6);
  }
  .sect {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sect h3 {
    margin: 0 var(--sp-4);
  }
  .sect-f {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .set :global(.list-group),
  .set :global(section) {
    margin: 0;
  }

  .kb {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .kb textarea {
    width: 100%;
    resize: none;
    border: 0;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    padding: 12px 14px;
    outline: none;
  }
  .kb textarea:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .heard {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .rec {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--bad);
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .kb-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .kb-acts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(90px, 1fr));
    gap: var(--sp-2);
  }
  .kb-acts :global(.kb-act) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 64px;
    padding: 6px;
    border-radius: var(--r-control);
    background: var(--surface);
    color: var(--label);
    box-shadow: var(--shadow-card);
    text-align: center;
  }
  .kb-acts :global(.kb-act.rec-on) {
    background: var(--bad);
    color: #fff;
  }
  .kb-act-ic {
    display: grid;
    place-items: center;
    height: 22px;
    color: var(--accent);
  }
  :global(.kb-act.rec-on) .kb-act-ic {
    color: #fff;
  }
  .kb-act-l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    line-height: 1.2;
  }

  .shot {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .shot img {
    width: 100%;
    border-radius: var(--r-inner);
    box-shadow: var(--shadow-card);
    display: block;
  }
  .shot-actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  @media (prefers-reduced-motion: reduce) {
    .flash,
    .veil,
    .alert,
    .ctl-panel,
    .rec,
    .pill.live .dot {
      transition: none;
      animation: none;
    }
  }
</style>
