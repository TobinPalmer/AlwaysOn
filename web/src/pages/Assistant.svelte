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
  import Sheet from '$lib/ui/Sheet.svelte';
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
  import { chat, uid, type Attachment, type Msg } from './assistant/store.svelte';
  import { loadModels, shortName } from './assistant/models';
  import { suggestions, type Suggestion } from './assistant/suggest';
  import { prepareFile, thumbOf } from './assistant/images';
  import Message from './assistant/Message.svelte';
  import Composer from './assistant/Composer.svelte';
  import ThreadsSheet from './assistant/ThreadsSheet.svelte';
  import ModelSheet from './assistant/ModelSheet.svelte';
  import AttachSheet from './assistant/AttachSheet.svelte';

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
  let demoVoice = $state(false);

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

  // ------------------------------------------------------------ suggestions (picked once per empty chat so they don't reshuffle)
  let picks = $state<Suggestion[]>([]);
  let picked = $state(false);
  $effect(() => {
    if (picked) return;
    const st = { system: sysT.value, miner: minerT.value, packages: pkgT.value, calendar: calT.value, weather: wxT.value, media: mediaT.value, screen: canScreen };
    untrack(() => {
      const wide = typeof matchMedia !== 'undefined' && matchMedia('(min-width: 640px)').matches;
      picks = suggestions(st).slice(0, wide ? 6 : 4);
      if (st.system) picked = true;
    });
  });

  interface Chip {
    icon: IconName;
    label: string;
    tone: 'good' | 'warn' | 'bad' | 'neutral';
    prompt: string;
  }
  const chips = $derived.by(() => {
    const out: Chip[] = [];
    const s = sysT.value;
    if (s) {
      const c = Math.round(s.cpu.usage);
      out.push({ icon: 'cpu', label: `CPU ${c}%`, tone: c > 85 ? 'bad' : c > 60 ? 'warn' : 'good', prompt: `My CPU is at ${c}%. What's using it?` });
      const g = s.gpu?.[0];
      if (g?.temp_c != null) out.push({ icon: 'thermometer', label: `GPU ${Math.round(g.temp_c)}°`, tone: g.temp_c >= 82 ? 'bad' : g.temp_c >= 72 ? 'warn' : 'good', prompt: `My GPU is at ${Math.round(g.temp_c)}°C. Is that OK?` });
    }
    const m = minerT.value;
    if (m) out.push({ icon: 'miner', label: m.state === 'mining' ? (m.earnings?.today_usd != null ? `Mining · $${m.earnings.today_usd.toFixed(2)}` : 'Mining') : 'Miner idle', tone: m.state === 'mining' ? 'good' : 'neutral', prompt: 'How is the miner doing?' });
    const p = pkgT.value;
    if (p && p.total_updates > 0) out.push({ icon: 'package', label: `${p.total_updates} update${p.total_updates === 1 ? '' : 's'}`, tone: 'warn', prompt: `Summarize my ${p.total_updates} pending updates.` });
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

  function showImage(src: string) {
    viewerSrc = src;
    viewerOpen = true;
    haptic('light');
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

  function edit(m: Msg) {
    text = m.text;
    void tick().then(() => composer?.focus());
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
    if (on) toast.show('Command mode: tell your PC what to do. Risky actions still ask first.', { icon: 'command', duration: 3200 });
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
    { label: chat.commandMode ? 'Turn off Command mode' : 'Command mode', icon: 'command', run: () => setCommand(!chat.commandMode) },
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
    if (q.get('demo') === 'voice') demoVoice = true;
    if (ask) history.replaceState(history.state, '', '#/assistant');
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

  const dockBottom = $derived(kb ? `${kb + 8}px` : 'calc(var(--tabbar-h) + var(--tabbar-bottom) + 8px)');
  const spacer = $derived(kb ? `calc(${dockH + kb + 8}px - var(--tabbar-space) + 16px)` : `${dockH}px`);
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
            <div class="mark" aria-hidden="true"><Icon name="sparkle" size={28} stroke={2} /></div>
            <h2 class="hello">{greeting}</h2>
            <p class="sub">{chat.commandMode ? `Tell ${pcName} what to do.` : `Ask anything about ${pcName}.`}</p>

            {#if chips.length}
              <div class="chips" role="group" aria-label="Right now on {pcName}">
                {#each chips as c (c.label)}
                  <button class="chip {c.tone}" onclick={() => { haptic('light'); void sendChat(c.prompt); }} disabled={composerDisabled || chat.busy}>
                    <Icon name={c.icon} size={14} stroke={2.2} />{c.label}
                  </button>
                {/each}
              </div>
            {/if}

            <div class="tiles">
              {#each picks as s, i (s.title)}
                <Pressable class="tile" onclick={() => pickSuggestion(s)} disabled={composerDisabled || chat.busy} label={s.title} style="animation-delay:{i * 40}ms">
                  <span class="t-ic {s.tint ?? 'accent'}"><Icon name={s.icon} size={18} stroke={2.1} /></span>
                  <span class="t-title">{s.title}</span>
                  <span class="t-hint">
                    {#if s.command}<Icon name="command" size={11} stroke={2.4} />{:else if s.screen}<Icon name="screen" size={11} stroke={2.4} />{/if}
                    {s.hint}
                  </span>
                </Pressable>
              {/each}
            </div>

            <p class="foot">
              <Icon name="shield" size={13} />
              Runs on {pcName} with {modelLabel}. Actions always ask before they run.
            </p>
          </section>
        {:else}
          <div class="list" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
            {#each msgs as m, i (m.id)}
              {@const stamp = stampBefore(i)}
              {#if stamp}<div class="stamp">{stamp}</div>{/if}
              <Message {m} last={m.id === lastBotId} {modelName} onedit={edit} onimage={showImage} />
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
      {#if chat.commandMode}<span class="pill-cmd" title="Command mode"><Icon name="command" size={12} stroke={2.4} /></span>{/if}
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
    <button class="fab material" style="bottom:calc({dockBottom} + {dockH}px + 10px)" onclick={jump} aria-label="Scroll to latest">
      <Icon name="arrow-down" size={18} stroke={2.4} />
    </button>
  {/if}

  {#if hasCap && !aiOff}
    <div class="dock" style="bottom:{dockBottom}" bind:clientHeight={dockH}>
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
      />
    </div>
  {/if}
</div>

<ThreadsSheet bind:open={threadsOpen} onpick={openThread} />
<ModelSheet bind:open={modelOpen} data={models} error={modelsError} selected={chat.model} onselect={selectModel} onretry={() => getModels(true)} />
<AttachSheet bind:open={attachOpen} {canScreen} {canCamera} left={4 - atts.length} onscreen={attachScreen} oncamera={attachCamera} onfiles={attachFiles} />
<Sheet bind:open={viewerOpen} title="Image" detents={['large']} closeButton>
  {#if viewerSrc}<img class="viewer" src={viewerSrc} alt="Attachment preview" />{/if}
</Sheet>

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
  .mark {
    display: grid;
    place-items: center;
    width: 60px;
    height: 60px;
    border-radius: 20px;
    background: var(--accent-soft);
    color: var(--accent);
    margin-bottom: 14px;
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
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
    margin: 18px 0 4px;
    max-width: 520px;
    animation: ao-fade-in var(--dur-ui) var(--ease-out) 120ms both;
  }
  .chip {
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
  .chip:active {
    transform: scale(0.95);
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
  }
  .tiles {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    width: 100%;
    margin-top: 18px;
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
    min-height: 112px;
    padding: 14px;
    border-radius: var(--r-card);
    background: var(--surface);
    text-align: left;
    animation: ao-rise-in var(--dur-ui) var(--ease-out) both;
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
  .foot {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 18px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    max-width: 320px;
    text-align: left;
  }
  .foot :global(svg) {
    flex: none;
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
  }
  .fab {
    position: absolute;
    left: 50%;
    z-index: calc(var(--z-tabbar) - 1);
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-left: -20px;
    border-radius: 50%;
    color: var(--label);
    box-shadow: var(--shadow-float);
    border: 0.5px solid var(--separator);
    animation: ao-rise-in var(--dur-ui) var(--spring-bouncy) both;
  }
  .fab:active {
    transform: scale(0.92);
  }
  .viewer {
    display: block;
    width: 100%;
    height: auto;
    border-radius: var(--r-control);
    background: var(--fill-3);
  }

  :global([data-motion='reduce']) .hero *,
  :global([data-motion='reduce']) .fab,
  :global([data-motion='reduce']) .banner {
    animation: none !important;
  }
  :global([data-motion='reduce']) .dock {
    transition: none;
  }
</style>
