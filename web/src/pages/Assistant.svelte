<!--
  Assistant tab: a chat with your PC. Streaming replies (SSE /ai/chat), chats kept on the phone and
  synced with the agent, model picker, voice in / spoken replies, screenshot / PC-camera / photo
  attachments, proposed actions that always ask first, and Command mode (say it → it happens).

  Deep links (tab roots don't get route params, so we read the hash ourselves):
    #/assistant?ask=Why%20is%20it%20loud      ask straight away        (&cmd=1 → Command mode, &screen=1 → attach screen)
    #/assistant?thread=<id>                   open a chat
    #/assistant?threads=1 | sheet=model | sheet=attach | demo=voice
  From code: `askAssistant(text, { command, screen })` in ./assistant/store.svelte.
-->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { runAction, listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { hub, topic } from '$lib/core/live.svelte';
  import { caps, session } from '$lib/core/session.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { dayDate, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { AiModelsResponse, AiStatus } from '$lib/types/ai';
  import type { SystemSample } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { CalendarTopic, WeatherTopic } from '$lib/types/extras';
  import type { MediaState } from '$lib/types/desktop';
  import type { IconName } from '$lib/ui/icons';
  import { chat, uid, type Attachment } from './assistant/store.svelte';
  import { loadModels, shortName } from './assistant/models';
  import { insight as findInsight, suggestions, type Anomaly, type Suggestion } from './assistant/suggest';
  import { prepareFile, thumbOf } from './assistant/images';
  import Message from './assistant/Message.svelte';
  import Composer from './assistant/Composer.svelte';
  import ThreadsSheet from './assistant/ThreadsSheet.svelte';
  import ModelSheet from './assistant/ModelSheet.svelte';
  import AttachSheet from './assistant/AttachSheet.svelte';
  import VoiceMode from './assistant/VoiceMode.svelte';
  import MemorySheet from './assistant/MemorySheet.svelte';
  import ImageViewer from './assistant/ImageViewer.svelte';
  import { transport } from '$lib/core/transport';

  let { params: _params }: PageProps = $props();

  chat.init();

  // ------------------------------------------------------------ live PC state (suggestions + chips)
  const sysT = topic<SystemSample>('system');
  const minerT = topic<MinerStatus>('miner');
  const pkgT = topic<PackagesTopic>('packages');
  const calT = topic<CalendarTopic>('calendar');
  const wxT = topic<WeatherTopic>('weather');
  const mediaT = topic<MediaState>('media');

  // ------------------------------------------------------------ page state
  let text = $state('');
  let atts = $state<Attachment[]>([]);
  let capturing = $state<string | null>(null);
  let threadsOpen = $state(false);
  let modelOpen = $state(false);
  let attachOpen = $state(false);
  let viewerOpen = $state(false);
  let viewerSrc = $state('');
  let viewerName = $state<string | undefined>(undefined);
  let memoryOpen = $state(false);
  let demoVoice = $state(false);
  let voiceOpen = $state(false);
  let voiceDemo = $state(false);
  let composerFocused = $state(false);
  /** the minimized tab bar was tapped: show the full bar until the composer is used again */
  let tabsPeek = $state(false);

  let models = $state<AiModelsResponse | null>(null);
  let modelsError = $state<string | null>(null);
  let status = $state<AiStatus | null>(null);
  let canCameraAction = $state(false);

  let composer = $state<ReturnType<typeof Composer>>();
  let menu = $state<ReturnType<typeof ContextMenu>>();
  let wrap = $state<HTMLDivElement>();
  let scroller: HTMLElement | null = null;
  let dockH = $state(76);
  let kb = $state(0);
  let pinned = $state(true);
  let fab = $state(false);

  const hasCap = $derived(!caps.known || caps.has('ai'));
  const offline = $derived(hub.status === 'offline');
  const aiOff = $derived(status?.enabled === false);
  const notReady = $derived(!!status && status.enabled && !status.ready);
  const pcName = $derived(session.info?.name || 'your PC');
  const msgs = $derived(chat.current?.messages ?? []);
  const empty = $derived(!msgs.length && !chat.loadingThread);
  const lastBotId = $derived([...msgs].reverse().find((m) => m.role === 'assistant')?.id);
  const canScreen = $derived(!caps.known || caps.has('screen'));
  const canCamera = $derived(canCameraAction || caps.has('camera'));

  const modelObj = $derived(models?.models.find((m) => m.id === (chat.model || models?.defaults.chat)) ?? null);
  const modelLabel = $derived(models || chat.model ? shortName(modelObj, chat.model || models?.defaults.chat || '') : 'Assistant');
  const modelName = (id: string | undefined) => (id ? shortName(models?.models.find((m) => m.id === id), id) : modelLabel);

  // ------------------------------------------------------------ insight (the one thing worth knowing right now)
  let anomaly = $state<Anomaly | null>(null);
  let gpuHotMin = $state(0);
  async function getInsights() {
    const [a, h] = await Promise.allSettled([
      api.get<{ recent?: Anomaly[] }>('/ai/anomalies'),
      api.get<{ points?: { ts: number; gpu_temp?: number | null }[] }>('/system/history', { query: { points: 90, window_ms: 3 * 3600e3 } }),
    ]);
    if (a.status === 'fulfilled') anomaly = [...(a.value.recent ?? [])].filter((x) => !(x as { error?: string }).error).sort((x, y) => y.ts - x.ts)[0] ?? null;
    if (h.status === 'fulfilled') {
      // how long the GPU has been at 80°C+ without a break, counting back from now
      const pts = h.value.points ?? [];
      let since: number | null = null;
      for (let i = pts.length - 1; i >= 0 && (pts[i].gpu_temp ?? 0) >= 80; i--) since = pts[i].ts;
      gpuHotMin = since && pts.length ? (pts[pts.length - 1].ts - since) / 60e3 : 0;
    }
  }
  const live = $derived({ system: sysT.value, miner: minerT.value, packages: pkgT.value, calendar: calT.value, weather: wxT.value, media: mediaT.value, screen: canScreen, anomaly, gpuHotMin });
  const insightTile = $derived(findInsight(live));

  // ------------------------------------------------------------ suggestions (picked once per empty chat so they don't reshuffle; "More ideas" pages through)
  let pool = $state<Suggestion[]>([]);
  let page = $state(0);
  let picked = $state(false);
  let wide = $state(false);
  $effect(() => {
    if (picked) return;
    const st = { ...live, anomaly: null, gpuHotMin: 0 };
    untrack(() => {
      wide = typeof matchMedia !== 'undefined' && matchMedia('(min-width: 640px)').matches;
      pool = suggestions(st);
      page = 0;
      if (st.system) picked = true;
    });
  });
  const perPage = $derived(insightTile ? (wide ? 3 : 2) : wide ? 6 : 4);
  const picks = $derived.by(() => {
    const list = pool.filter((s) => s.icon !== insightTile?.icon);
    if (list.length <= perPage) return list;
    const start = (page * perPage) % list.length;
    return [...list, ...list].slice(start, start + perPage);
  });
  const moreIdeas = $derived(pool.filter((s) => s.icon !== insightTile?.icon).length > perPage);
  function shuffle() {
    haptic('tick');
    page++;
  }

  interface Chip {
    icon: IconName;
    label: string;
    tone: 'good' | 'warn' | 'bad' | 'neutral';
    prompt: string;
  }
  // Tones carry meaning: neutral unless something is actually wrong (or, for the miner, actually running).
  const chips = $derived.by(() => {
    const out: Chip[] = [];
    const s = sysT.value;
    if (s) {
      const c = Math.round(s.cpu.usage);
      out.push({ icon: 'cpu', label: `CPU ${c}%`, tone: c >= 95 ? 'bad' : c >= 85 ? 'warn' : 'neutral', prompt: `My CPU is at ${c}%. What's using it?` });
      const g = s.gpu?.[0];
      if (g?.temp_c != null) out.push({ icon: 'thermometer', label: `GPU ${Math.round(g.temp_c)}°`, tone: g.temp_c >= 85 ? 'bad' : g.temp_c >= 80 ? 'warn' : 'neutral', prompt: `My GPU is at ${Math.round(g.temp_c)}°C. Is that OK?` });
    }
    const m = minerT.value;
    if (m) {
      const down = m.state === 'failed' || m.state === 'offline';
      out.push({
        icon: 'miner',
        label: m.state === 'mining' ? (m.earnings?.today_usd != null ? `Mining · $${m.earnings.today_usd.toFixed(2)}` : 'Mining') : down ? 'Miner down' : 'Miner idle',
        tone: m.state === 'mining' ? 'good' : down ? 'bad' : 'neutral',
        prompt: down ? 'The miner stopped. Why, and how do I get it running again?' : 'How is the miner doing?',
      });
    }
    const p = pkgT.value;
    if (p && p.total_updates > 0) {
      const failed = p.job && (p.job.status === 'failed' || p.job.status === 'partial') && p.job.finished_ms && Date.now() - p.job.finished_ms < 24 * 3600e3;
      out.push({ icon: 'package', label: failed ? 'Update failed' : `${p.total_updates} update${p.total_updates === 1 ? '' : 's'}`, tone: failed ? 'bad' : 'neutral', prompt: failed ? 'My last update failed. What went wrong?' : `Summarize my ${p.total_updates} pending updates.` });
    }
    const w = wxT.value;
    if (w?.current) out.push({ icon: 'cloud-sun', label: `${Math.round(w.current.temp)}° ${w.current.condition}`, tone: 'neutral', prompt: 'What will the weather be like for the rest of the day?' });
    return out;
  });

  const greeting = $derived.by(() => {
    const h = new Date().getHours();
    return h < 5 ? 'Up late?' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  });

  // ------------------------------------------------------------ loading
  async function getModels(force = false) {
    modelsError = null;
    try {
      models = await loadModels(force);
    } catch (e) {
      modelsError = e instanceof Error ? e.message : 'Couldn’t load models';
    }
  }

  async function getStatus() {
    try {
      status = await api.get<AiStatus>('/ai/status');
    } catch {
      /* older agents: no status endpoint */
    }
  }

  // ------------------------------------------------------------ scrolling
  const reduced = () => settings.reducedMotion;

  function measure() {
    if (!scroller) return;
    const d = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    pinned = d < 96;
    fab = d > 280;
  }
  function toBottom(smooth = false) {
    // the empty hero reads top-down; only conversations stick to the bottom
    if (!scroller || untrack(() => empty)) return;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !reduced() ? 'smooth' : 'auto' });
  }
  function jump() {
    haptic('tick');
    pinned = true;
    toBottom(true);
  }

  // follow the reply while it streams (unless you've scrolled up to read)
  $effect(() => {
    void chat.tw.shown.length;
    void msgs.length;
    void msgs[msgs.length - 1]?.status;
    void msgs[msgs.length - 1]?.props?.length;
    void dockH;
    if (untrack(() => pinned)) requestAnimationFrame(() => toBottom());
  });

  // new chat opened → start at the latest message
  $effect(() => {
    void chat.currentId;
    untrack(() => {
      pinned = true;
      fab = false;
      void tick().then(() => requestAnimationFrame(() => toBottom()));
    });
  });

  // ------------------------------------------------------------ sending
  function sendFromComposer() {
    const t = text;
    const a = atts;
    text = '';
    atts = [];
    pinned = true;
    void chat.send(t, a);
    void tick().then(() => toBottom(true));
  }

  /** Always a chat reply (even when Command mode is on). */
  function sendChat(t: string, a: Attachment[] = []) {
    const was = chat.commandMode;
    chat.commandMode = false;
    const p = chat.send(t, a);
    chat.commandMode = was;
    pinned = true;
    return p;
  }

  async function captureScreen(): Promise<Attachment | null> {
    capturing = 'screen';
    try {
      const r = await runAction<{ image?: string }>('screen.screenshot', { format: 'jpeg', max_width: 1600, quality: 80 }, { silent: true });
      if (!r?.image) throw new Error('No image');
      return { id: uid(), kind: 'screen', data: r.image, thumb: await thumbOf(r.image), name: 'Screen' };
    } catch {
      toast.error('Couldn’t capture the screen. Is the PC awake?');
      haptic('error');
      return null;
    } finally {
      capturing = null;
    }
  }

  async function pickSuggestion(s: Suggestion) {
    haptic('light');
    if (chat.busy) return;
    if (s.command) return chat.runCommand(s.prompt);
    if (s.screen) {
      chat.newChat();
      const a = await captureScreen();
      if (a) await sendChat(s.prompt, [a]);
      return;
    }
    await sendChat(s.prompt);
  }

  /** long-press a tile: put its prompt in the composer to tweak before sending */
  function editSuggestion(s: Suggestion) {
    haptic('medium');
    text = s.prompt;
    void tick().then(() => composer?.focus());
  }

  async function runPending(p: { text: string; command?: boolean; screen?: boolean }) {
    if (chat.busy) chat.stop();
    chat.newChat();
    await tick();
    if (p.command) return chat.runCommand(p.text);
    if (p.screen) {
      const a = await captureScreen();
      return sendChat(p.text, a ? [a] : []);
    }
    return sendChat(p.text);
  }

  $effect(() => {
    const p = chat.pending;
    if (!p) return;
    untrack(() => {
      chat.pending = null;
      void runPending(p);
    });
  });

  // ------------------------------------------------------------ attachments
  async function attachScreen() {
    attachOpen = false;
    const a = await captureScreen();
    if (a) {
      atts = [...atts, a];
      haptic('success');
    }
  }

  async function attachCamera() {
    attachOpen = false;
    if (canCameraAction) {
      capturing = 'camera';
      try {
        const r = await runAction<{ image?: string }>('camera.snapshot', { max_width: 1280 }, { silent: true });
        if (r?.image) {
          atts = [...atts, { id: uid(), kind: 'camera', data: r.image, thumb: await thumbOf(r.image), name: 'PC camera' }];
          haptic('success');
          return;
        }
      } catch {
        /* fall back to letting the agent grab it */
      } finally {
        capturing = null;
      }
    }
    // the agent captures the frame itself when it receives the message
    atts = [...atts, { id: uid(), kind: 'camera', name: 'PC camera' }];
    haptic('tick');
  }

  async function attachFiles(files: File[]) {
    attachOpen = false;
    const room = Math.max(0, 4 - atts.length);
    if (files.length > room) toast.warning(`Up to 4 images per message — added ${room}.`);
    capturing = 'image';
    try {
      for (const f of files.slice(0, room)) {
        try {
          const p = await prepareFile(f);
          atts = [...atts, { id: uid(), kind: 'image', data: p.data, thumb: p.thumb, name: p.name }];
        } catch {
          toast.error(`Couldn’t read ${f.name || 'that image'}`);
        }
      }
    } finally {
      capturing = null;
    }
    void tick().then(() => composer?.focus());
  }

  function showImage(src: string, name?: string) {
    viewerSrc = src;
    viewerName = name;
    viewerOpen = true;
    haptic('light');
  }

  /** "Ask about “query”" from the chats search: a fresh chat with that question */
  function askNew(q: string) {
    threadsOpen = false;
    chat.newChat();
    picked = false;
    void tick().then(() => sendChat(q));
  }

  // ------------------------------------------------------------ chats + menu
  function openThread(id: string | null) {
    threadsOpen = false;
    if (id === chat.currentId) return;
    if (id) void chat.open(id);
    else newChat();
  }

  function newChat() {
    if (!chat.current) return composer?.focus();
    haptic('light');
    chat.newChat();
    text = '';
    atts = [];
    picked = false;
  }

  async function shareChat() {
    const t = chat.current;
    if (!t) return;
    const body = chat.transcript(t);
    if (navigator.share) {
      try {
        await navigator.share({ title: t.title, text: body });
      } catch {
        /* cancelled */
      }
    } else {
      await navigator.clipboard?.writeText(body);
      toast.success('Chat copied');
    }
  }

  function deleteChat() {
    const t = chat.current;
    if (!t) return;
    const r = chat.remove(t.id);
    toast.undo('Chat deleted', r.undo);
    setTimeout(r.commit, 5200);
  }

  function setCommand(on: boolean) {
    chat.commandMode = on;
    chat.savePrefs();
    if (on) toast.show('Run without asking: safe actions run as soon as you send. Risky ones still ask first.', { icon: 'bolt', duration: 3200 });
  }

  function toggleSpeak() {
    chat.speakReplies = !chat.speakReplies;
    chat.savePrefs();
    if (!chat.speakReplies) chat.stopSpeaking();
    toast.show(chat.speakReplies ? 'Replies will be read aloud' : 'Replies won’t be read aloud', { icon: chat.speakReplies ? 'volume' : 'volume-mute' });
  }

  function selectModel(id: string) {
    modelOpen = false;
    if (id === chat.model) return;
    chat.model = id;
    chat.savePrefs();
    haptic('select');
    const target = id || models?.defaults.chat;
    if (target) void api.post('/ai/warm', { model: target }).catch(() => {});
  }

  const menuItems = $derived<MenuItem[]>([
    { label: 'New chat', icon: 'edit', run: newChat, disabled: !chat.current },
    { label: 'Chats', icon: 'history', run: () => (threadsOpen = true) },
    { label: chat.speakReplies ? 'Stop reading replies' : 'Read replies aloud', icon: chat.speakReplies ? 'volume-mute' : 'volume', run: toggleSpeak },
    { label: chat.commandMode ? 'Turn off Run without asking' : 'Run without asking', icon: 'bolt', run: () => setCommand(!chat.commandMode) },
    { label: 'Memory', icon: 'sparkle', run: () => (memoryOpen = true) },
    { label: 'AI usage', icon: 'chart', run: () => nav.push('usage') },
    { label: 'Share chat', icon: 'share', run: shareChat, disabled: !chat.current?.messages.length },
    { label: 'Delete chat', icon: 'trash', destructive: true, run: deleteChat, disabled: !chat.current },
  ]);

  // ------------------------------------------------------------ time stamps between turns
  function stampBefore(i: number): string | null {
    const m = msgs[i];
    const prev = msgs[i - 1];
    if (prev && m.ts - prev.ts < 45 * 60e3) return null;
    const d = new Date(m.ts);
    const today = new Date();
    const sameDay = d.toDateString() === today.toDateString();
    return sameDay ? `Today ${timeOfDay(m.ts)}` : `${dayDate(m.ts)} · ${timeOfDay(m.ts)}`;
  }

  // ------------------------------------------------------------ hash deep links
  function readHash() {
    if (!location.hash.startsWith('#/assistant')) return;
    const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const thread = q.get('thread');
    if (thread && thread !== chat.currentId) void chat.open(thread);
    const ask = q.get('ask');
    if (ask) chat.pending = { text: ask, command: q.get('cmd') === '1', screen: q.get('screen') === '1' };
    if (q.get('threads') === '1') threadsOpen = true;
    const sh = q.get('sheet');
    if (sh === 'model') modelOpen = true;
    else if (sh === 'attach') attachOpen = true;
    else if (sh === 'memory') memoryOpen = true;
    if (q.get('demo') === 'voice') demoVoice = true;
    if (q.get('voice') === '1') {
      voiceDemo = transport().kind === 'mock';
      voiceOpen = true;
    }
    if (ask || q.get('voice') === '1') history.replaceState(history.state, '', '#/assistant');
  }

  // ------------------------------------------------------------ keyboard (keep the composer above it)
  function onViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const k = Math.round(innerHeight - vv.height - vv.offsetTop);
    kb = k > 60 ? k : 0;
  }

  // reconnects → resync chats
  let wasOffline = false;
  $effect(() => {
    const off = offline;
    if (wasOffline && !off) {
      void chat.refresh();
      void getStatus();
    }
    wasOffline = off;
  });

  onMount(() => {
    scroller = wrap?.querySelector<HTMLElement>('[data-page-scroller]') ?? null;
    scroller?.addEventListener('scroll', measure, { passive: true });
    readHash();
    addEventListener('hashchange', readHash);
    window.visualViewport?.addEventListener('resize', onViewport);
    window.visualViewport?.addEventListener('scroll', onViewport);
    void chat.refresh().then(() => {
      if (chat.currentId) void chat.open(chat.currentId);
    });
    void getModels();
    void getStatus();
    void getInsights();
    void listActions()
      .then((l) => (canCameraAction = l.some((a) => a.id === 'camera.snapshot')))
      .catch(() => {});
    return () => {
      scroller?.removeEventListener('scroll', measure);
      removeEventListener('hashchange', readHash);
      window.visualViewport?.removeEventListener('resize', onViewport);
      window.visualViewport?.removeEventListener('scroll', onViewport);
    };
  });

  // ------------------------------------------------------------ bottom chrome
  // While you're typing or reading a chat, the floating tab bar gets out of the way (iOS 26 style): the
  // composer drops to the bottom edge and a small round button brings the tabs back.
  // (TabBar has no hide API yet, so this is a page-scoped rule keyed on an <html> attribute.)
  const onPage = $derived(nav.activeTab === 'assistant' && nav.depth === 0);
  const tabsHidden = $derived(onPage && hasCap && !aiOff && (composerFocused || (!!chat.current && !empty && !tabsPeek)));
  $effect(() => {
    const el = document.documentElement;
    if (!onPage) return void el.removeAttribute('data-ao-tabs');
    el.setAttribute('data-ao-tabs', tabsHidden ? 'hidden' : 'shown');
  });
  $effect(() => () => document.documentElement.removeAttribute('data-ao-tabs'));
  // a new chat or a focused composer ends the peek
  $effect(() => {
    if (composerFocused) untrack(() => (tabsPeek = false));
  });
  $effect(() => {
    void chat.currentId;
    untrack(() => (tabsPeek = false));
  });
  function showTabs() {
    haptic('tick');
    tabsPeek = true;
  }

  const dockBottom = $derived(kb ? `${kb + 8}px` : tabsHidden ? 'calc(var(--tabbar-bottom) + 2px)' : 'calc(var(--tabbar-h) + var(--tabbar-bottom) + 8px)');
  const spacer = $derived(kb ? `calc(${dockH + kb + 8}px - var(--tabbar-space) + 16px)` : tabsHidden ? `calc(${dockH + 4}px - var(--tabbar-h))` : `${dockH}px`);
  const composerDisabled = $derived(!hasCap || aiOff || offline);
</script>

<div class="root" bind:this={wrap}>
  <Page title="" large={false} back={false}>
    <h1 class="sr-only">Assistant{chat.current ? ` — ${chat.current.title}` : ''}</h1>

    <div class="col">
      {#if !hasCap}
        <div class="center">
          <EmptyState icon="assistant" title="Assistant isn’t set up" body="This PC’s agent doesn’t have AI turned on. Install the Antigravity CLI (agy) on the PC and enable AI in the agent’s config." />
        </div>
      {:else if aiOff}
        <div class="center">
          <EmptyState icon="assistant" title="Assistant is turned off" body="AI is disabled in the agent’s settings on {pcName}.">
            {#snippet action()}<Button variant="tinted" icon="laptop" onclick={() => nav.push('settings/agent')}>Agent settings</Button>{/snippet}
          </EmptyState>
        </div>
      {:else}
        {#if offline}
          <div class="banner" role="status"><Icon name="cloud" size={16} />Can’t reach {pcName}. Your chats are still here; replies need the PC.</div>
        {:else if notReady}
          <div class="banner" role="status"><Icon name="warning" size={16} />The AI runtime on {pcName} isn’t ready yet. Replies may fail.</div>
        {/if}

        {#if chat.loadingThread && !msgs.length}
          <div class="list" aria-busy="true" aria-label="Loading chat">
            <div class="sk-user"><Skeleton w="62%" h={40} r="20px" /></div>
            <Skeleton lines={4} delay={80} />
            <div class="sk-user"><Skeleton w="44%" h={40} r="20px" delay={160} /></div>
            <Skeleton lines={3} delay={240} />
          </div>
        {:else if empty && chat.current && chat.syncError}
          <div class="center">
            <EmptyState icon="warning" tone="warn" title="Couldn’t load this chat" body={chat.syncError} compact>
              {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => chat.current && chat.open(chat.current.id)}>Try again</Button>{/snippet}
            </EmptyState>
          </div>
        {:else if empty}
          <section class="hero" style="--dock:{dockH}px" aria-label="Start a chat">
            <div class="mark" class:thinking={chat.busy || !!capturing} aria-hidden="true"><span class="mark-glow"></span><Icon name="sparkle" size={22} stroke={2.2} /></div>
            <h2 class="hello">{greeting}</h2>
            <p class="sub">{chat.commandMode ? `Tell ${pcName} what to do.` : `Ask anything about ${pcName}.`}</p>

            {#if chips.length}
              <div class="chips" role="group" aria-label="Right now on {pcName}">
                {#each chips as c (c.icon)}
                  <button class="chip {c.tone}" onclick={() => { haptic('light'); void sendChat(c.prompt); }} disabled={composerDisabled || chat.busy}>
                    <Icon name={c.icon} size={14} stroke={2.2} />{c.label}
                  </button>
                {/each}
              </div>
            {/if}

            <div class="tiles">
              {#if insightTile}
                {@const s = insightTile}
                <Pressable class="tile insight {s.tint ?? 'warn'}" onclick={() => pickSuggestion(s)} onlongpress={() => editSuggestion(s)} disabled={composerDisabled || chat.busy} label="Insight: {s.title}. {s.insight}">
                  <span class="in-head">
                    <span class="t-ic {s.tint ?? 'warn'}"><Icon name={s.icon} size={18} stroke={2.1} /></span>
                    <span class="in-eyebrow"><Icon name="sparkle" size={11} stroke={2.4} />{s.hint}</span>
                  </span>
                  <span class="t-title">{s.title}</span>
                  <span class="in-body">{s.insight}</span>
                  <span class="in-cta">Ask what to do<Icon name="chevron-right" size={13} stroke={2.6} /></span>
                </Pressable>
              {/if}
              {#each picks as s, i (s.title)}
                <Pressable class="tile" onclick={() => pickSuggestion(s)} onlongpress={() => editSuggestion(s)} disabled={composerDisabled || chat.busy} label="{s.title}. {s.consequence ?? s.hint}" style="animation-delay:{i * 40}ms">
                  <span class="t-ic {s.tint ?? 'accent'}"><Icon name={s.icon} size={18} stroke={2.1} /></span>
                  <span class="t-title">{s.title}</span>
                  <span class="t-hint" class:act={s.command}>
                    {#if s.command}<Icon name="bolt" size={11} stroke={2.4} />{:else if s.screen}<Icon name="screen" size={11} stroke={2.4} />{/if}
                    {s.hint}
                  </span>
                </Pressable>
              {/each}
            </div>

            <div class="foot">
              <p><Icon name="shield" size={13} />Runs on {pcName} with {modelLabel}. Hold a suggestion to edit it.</p>
              {#if moreIdeas}
                <button class="more" onclick={shuffle} disabled={chat.busy}><Icon name="refresh" size={13} stroke={2.4} />More ideas</button>
              {/if}
            </div>
          </section>
        {:else}
          <div class="list" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
            {#each msgs as m, i (m.id)}
              {@const stamp = stampBefore(i)}
              {#if stamp}<div class="stamp">{stamp}</div>{/if}
              <Message {m} last={m.id === lastBotId} {modelName} onimage={showImage} onfollowup={(t) => { pinned = true; chat.followup(t); }} />
            {/each}
          </div>
        {/if}
      {/if}
      <div style="height:{spacer}" aria-hidden="true"></div>
    </div>
  </Page>

  <!-- top bar: chats · model · menu / new chat -->
  <div class="topbar">
    <div class="tb-side">
      <button class="tb-btn" onclick={() => { haptic('tick'); threadsOpen = true; }} aria-label="Chats">
        <Icon name="history" size={22} stroke={2} />
        {#if chat.syncing && !chat.threads.length}<span class="tb-dot" aria-hidden="true"></span>{/if}
      </button>
    </div>
    <button class="pill" onclick={() => { haptic('tick'); modelOpen = true; }} aria-label="Model: {modelLabel}. Change model" disabled={!hasCap || aiOff}>
      <span class="pill-name">{modelLabel}</span>
      {#if chat.commandMode}<span class="pill-cmd" title="Run without asking"><Icon name="bolt" size={12} stroke={2.4} /></span>{/if}
      <Icon name="chevron-down" size={14} stroke={2.6} />
    </button>
    <div class="tb-side end">
      <ContextMenu items={menuItems} bind:this={menu}>
        <button class="tb-btn" onclick={() => menu?.show()} aria-label="More" aria-haspopup="menu"><Icon name="ellipsis" size={22} stroke={2} /></button>
      </ContextMenu>
      <button class="tb-btn" onclick={newChat} aria-label="New chat" disabled={!chat.current && !text}><Icon name="edit" size={21} stroke={2} /></button>
    </div>
  </div>

  {#if fab && !empty}
    <button class="fab" style="bottom:calc({dockBottom} + {dockH}px + 12px)" onclick={jump} aria-label="Scroll to latest">
      <Icon name="arrow-down" size={18} stroke={2.4} />
    </button>
  {/if}

  {#if hasCap && !aiOff}
    <div class="dock" class:tabs-hidden={tabsHidden && !kb && !composerFocused} style="bottom:{dockBottom}" bind:clientHeight={dockH}>
      {#if tabsHidden && !kb && !composerFocused}
        <button class="tabs-btn" onclick={showTabs} aria-label="Show tabs"><Icon name="assistant" size={22} stroke={2} /></button>
      {/if}
      <div class="dock-main">
        <Composer
          bind:this={composer}
          bind:text
          bind:atts
          busy={chat.busy}
          disabled={composerDisabled}
          commandMode={chat.commandMode}
          placeholder={offline ? 'Waiting for your PC…' : undefined}
          {capturing}
          {demoVoice}
          onsend={sendFromComposer}
          onstop={() => chat.stop()}
          onattach={() => (attachOpen = true)}
          oncommand={setCommand}
          onimage={showImage}
          onvoicemode={() => {
            voiceDemo = false;
            voiceOpen = true;
          }}
          onfocuschange={(f) => (composerFocused = f)}
        />
      </div>
    </div>
  {/if}
</div>

<ThreadsSheet bind:open={threadsOpen} onpick={openThread} onask={askNew} />
<MemorySheet bind:open={memoryOpen} />
<ImageViewer bind:open={viewerOpen} src={viewerSrc} name={viewerName} />
<VoiceMode bind:open={voiceOpen} demo={voiceDemo} onclose={() => (voiceDemo = false)} />
<ModelSheet bind:open={modelOpen} data={models} error={modelsError} selected={chat.model} {status} onselect={selectModel} onretry={() => getModels(true)} />
<AttachSheet bind:open={attachOpen} {canScreen} {canCamera} left={4 - atts.length} onscreen={attachScreen} oncamera={attachCamera} onfiles={attachFiles} />

<style>
  .root {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .col {
    max-width: 760px;
    margin: 0 auto;
  }
  .center {
    padding-top: 12vh;
  }

  /* ----- top bar (overlays Page's nav, which supplies the blurred material when scrolled) ----- */
  .topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: calc(var(--z-nav) + 1);
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    height: calc(var(--safe-top) + var(--nav-h));
    padding: var(--safe-top) calc(var(--margin-r) - 10px) 0 calc(var(--margin) - 10px);
    pointer-events: none;
  }
  /* its own backing: page colour fading out over 24px, so scrolled replies never sit crisply behind the controls */
  .topbar::before {
    content: '';
    position: absolute;
    inset: 0 0 -24px;
    z-index: -1;
    background: linear-gradient(to bottom, var(--bg) 0, var(--bg) calc(100% - 24px), color-mix(in oklab, var(--bg) 0%, transparent));
    pointer-events: none;
  }
  .topbar > * {
    pointer-events: auto;
  }
  .tb-side {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .tb-side.end {
    justify-content: flex-end;
  }
  .tb-btn {
    position: relative;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--r-pill);
    color: var(--label);
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .tb-btn:active {
    opacity: 0.45;
  }
  .tb-btn:disabled {
    color: var(--label-3);
  }
  .tb-dot {
    position: absolute;
    top: 10px;
    right: 10px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
    animation: ao-pulse 1.2s ease-in-out infinite;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 36px;
    max-width: 56vw;
    padding: 0 12px 0 14px;
    border-radius: var(--r-pill);
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: -0.014em;
    color: var(--label);
    transition:
      background-color var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out);
  }
  .pill :global(svg:last-child) {
    color: var(--label-3);
    flex: none;
  }
  .pill:active {
    background: var(--fill-3);
    transform: scale(0.97);
  }
  .pill-name {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .pill-cmd {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }

  /* ----- banners ----- */
  .banner {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 4px 0 12px;
    padding: 10px 14px;
    border-radius: var(--r-control);
    background: var(--warn-bg);
    color: var(--label);
    font-size: var(--fs-footnote);
    line-height: 1.35;
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  .banner :global(svg) {
    color: var(--warn);
    flex: none;
  }

  /* ----- empty hero ----- */
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    min-height: calc(100dvh - var(--safe-top) - var(--nav-h) - var(--tabbar-space) - var(--dock) - 8px);
    padding: 8px 0 12px;
  }
  /* the mark: a slowly turning accent gradient that breathes while idle and spins while working */
  .mark {
    position: relative;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 14px;
    overflow: hidden;
    color: #fff;
    margin-bottom: 12px;
    box-shadow: 0 6px 18px -8px var(--accent);
    animation:
      ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both,
      mark-breathe 4.8s ease-in-out 600ms infinite;
  }
  .mark :global(svg) {
    position: relative;
    filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.18));
  }
  .mark-glow {
    position: absolute;
    inset: -40%;
    background: conic-gradient(from 0deg, var(--accent), var(--cool), oklch(0.78 0.13 calc(var(--hue) - 70)), var(--accent));
    animation: mark-spin 14s linear infinite;
  }
  .mark.thinking .mark-glow {
    animation-duration: 1.4s;
  }
  @keyframes mark-spin {
    to {
      transform: rotate(1turn);
    }
  }
  @keyframes mark-breathe {
    0%,
    100% {
      transform: scale(1);
    }
    50% {
      transform: scale(1.06);
    }
  }
  .hello {
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    line-height: 1.15;
    animation: ao-rise-in var(--dur-ui) var(--ease-out) 40ms both;
  }
  .sub {
    margin-top: 4px;
    color: var(--label-2);
    font-size: var(--fs-body);
    animation: ao-rise-in var(--dur-ui) var(--ease-out) 80ms both;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    margin: 14px 0 2px;
    max-width: 520px;
    animation: ao-fade-in var(--dur-ui) var(--ease-out) 120ms both;
  }
  .chip {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 11px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    transition: transform var(--dur-fast) var(--ease-out);
  }
  /* 44pt hit area around the 30pt chip */
  .chip::before {
    content: '';
    position: absolute;
    inset: -7px 0;
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip :global(svg) {
    color: var(--label-3);
  }
  .chip.good :global(svg) {
    color: var(--good);
  }
  .chip.warn :global(svg) {
    color: var(--warn);
  }
  .chip.bad :global(svg) {
    color: var(--bad);
  }
  .chip.bad {
    color: var(--bad);
    background: var(--bad-bg);
  }
  .tiles {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    width: 100%;
    margin-top: 16px;
  }
  @media (min-width: 640px) {
    .tiles {
      grid-template-columns: 1fr 1fr 1fr;
    }
  }
  .tiles :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    min-height: 100px;
    padding: 14px;
    border-radius: var(--r-card);
    background: var(--surface);
    text-align: left;
    animation: ao-rise-in var(--dur-ui) var(--ease-out) both;
  }
  /* proactive insight: spans the row, tinted by severity, with the watcher's one-line explanation */
  .tiles :global(.tile.insight) {
    grid-column: 1 / -1;
    min-height: 0;
    gap: 3px;
    background: color-mix(in oklab, var(--warn) 9%, var(--surface));
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--warn) 28%, transparent);
  }
  .tiles :global(.tile.insight.bad) {
    background: color-mix(in oklab, var(--bad) 9%, var(--surface));
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--bad) 28%, transparent);
  }
  .in-head {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
  }
  .in-head .t-ic {
    margin-bottom: 4px;
  }
  .in-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .in-eyebrow :global(svg) {
    color: var(--accent);
  }
  .in-body {
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .in-cta {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin-top: 4px;
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .t-ic {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    margin-bottom: 6px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .t-ic.good {
    background: var(--good-bg);
    color: var(--good);
  }
  .t-ic.warn {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .t-ic.bad {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .t-ic.cool {
    background: var(--fill-3);
    color: var(--cool);
  }
  .t-title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    line-height: 1.25;
    color: var(--label);
  }
  .t-hint {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
    line-height: 1.3;
  }
  .t-hint.act :global(svg) {
    color: var(--accent);
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 6px 12px;
    margin-top: 14px;
  }
  .foot p {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    text-align: left;
  }
  .foot :global(svg) {
    flex: none;
  }
  .more {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .more::before {
    content: '';
    position: absolute;
    inset: -7px 0;
  }
  .more:active {
    transform: scale(0.95);
  }

  /* ----- conversation ----- */
  .list {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: 8px 0 12px;
  }
  .sk-user {
    display: flex;
    justify-content: flex-end;
  }
  .stamp {
    align-self: center;
    margin: 4px 0 -6px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }

  /* ----- composer dock ----- */
  .dock {
    position: absolute;
    left: 0;
    right: 0;
    z-index: calc(var(--z-tabbar) - 1);
    max-width: calc(760px + var(--margin) + var(--margin-r));
    margin: 0 auto;
    padding: 0 var(--margin-r) 0 var(--margin);
    transition: bottom var(--dur-ui) var(--ease-out);
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .dock-main {
    flex: 1;
    min-width: 0;
  }
  /* scrim: replies fade out behind the composer (and the tab bar) instead of showing through */
  .dock::before {
    content: '';
    position: absolute;
    left: calc(50% - 50vw);
    right: calc(50% - 50vw);
    top: -32px;
    bottom: -240px;
    z-index: -1;
    background: linear-gradient(to bottom, color-mix(in oklab, var(--bg) 0%, transparent), color-mix(in oklab, var(--bg) 90%, transparent) 32px);
    pointer-events: none;
  }
  /* minimized tab bar (iOS 26): a round button beside the composer brings the tabs back */
  .tabs-btn {
    flex: none;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    margin-bottom: 2px;
    border-radius: 50%;
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(20px) saturate(1.8);
    backdrop-filter: blur(20px) saturate(1.8);
    box-shadow:
      var(--shadow-float),
      inset 0 0 0 0.5px var(--hairline);
    color: var(--accent);
    animation: ao-rise-in var(--dur-ui) var(--spring-bouncy) both;
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .tabs-btn:active {
    transform: scale(0.92);
  }
  .fab {
    position: absolute;
    left: 50%;
    z-index: calc(var(--z-tabbar) - 1);
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-left: -22px;
    border-radius: 50%;
    color: var(--label);
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(20px) saturate(1.8);
    backdrop-filter: blur(20px) saturate(1.8);
    box-shadow: var(--shadow-float);
    border: 0.5px solid var(--separator);
    animation: ao-rise-in var(--dur-ui) var(--spring-bouncy) both;
  }
  .fab:active {
    transform: scale(0.92);
  }

  /* Tab bar out of the way while typing / reading a chat (page-scoped until TabBar grows a hide API) */
  :global(html[data-ao-tabs] .tabbar) {
    transition:
      transform var(--dur-spring-snappy) var(--spring-snappy),
      opacity var(--dur-ui) var(--ease-out);
  }
  :global(html[data-ao-tabs='hidden'] .tabbar) {
    transform: translateX(-50%) translateY(calc(100% + var(--tabbar-bottom) + 16px));
    opacity: 0;
    pointer-events: none;
  }

  :global([data-motion='reduce']) .hero *,
  :global([data-motion='reduce']) .fab,
  :global([data-motion='reduce']) .tabs-btn,
  :global([data-motion='reduce']) .banner {
    animation: none !important;
  }
  :global([data-motion='reduce']) .dock,
  :global(html[data-motion='reduce'][data-ao-tabs] .tabbar) {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .mark,
    .mark-glow {
      animation: none !important;
    }
  }
</style>
