<!--
  Assistant tab: a chat with your PC. Streaming replies (SSE /ai/chat), chats kept on the phone and
  synced with the agent, model picker, voice in / spoken replies, screenshot / PC-camera / photo
  attachments, proposed actions that always ask first, and Auto-run (say it → it happens).

  Deep links (tab roots don't get route params, so we read the hash ourselves):
    #/assistant?ask=Why%20is%20it%20loud      ask straight away        (&cmd=1 → Auto-run, &screen=1 → attach screen)
    #/assistant?thread=<id>                   open a chat
    #/assistant?threads=1 | sheet=model | sheet=attach | sheet=memory | sheet=allowed | sheet=share
    ?share=1&title=…&text=…&url=…#/assistant  Web Share Target (manifest share_target, GET) → new chat composer
    #/assistant?demo=voice                    dictation panel with a synthetic level (screenshots)
    #/assistant?demo=live | voice=1           full voice conversation (mock transport → demo script)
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
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import CoachMark, { coachSeen, markCoach } from '$lib/ui/CoachMark.svelte';
  import ContextMenu, { type MenuItem, type MenuEntry, type MenuSeparator } from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { computers } from '$lib/core/computers.svelte.js';
  import { runAction, listActions } from '$lib/core/actions';
  import { runProposed } from '$lib/core/ai';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { hub, topic } from '$lib/core/live.svelte.js';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { dayDate, timeOfDay } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import type { PageProps } from '$lib/router/routes';
  import type { AiModelsResponse, AiStatus } from '$lib/types/ai';
  import type { SystemSample } from '$lib/types/system';
  import type { MinerStatus } from '$lib/types/miner';
  import type { PackagesTopic } from '$lib/types/packages';
  import type { CalendarTopic, WeatherTopic } from '$lib/types/extras';
  import type { MediaState } from '$lib/types/desktop';
  import type { IconName } from '$lib/ui/icons';
  import { chat, uid, type Attachment, type PinnedPrompt } from './assistant/store.svelte.js';
  import { loadModels, shortName, lastModelLabel, rememberModelLabel } from './assistant/models';
  import { insight as findInsight, suggestions, irreversible, type Anomaly, type Suggestion } from './assistant/suggest';
  import { reversal, snapshot } from './assistant/undo';
  import { prepareFile, thumbOf } from './assistant/images';
  import Message from './assistant/Message.svelte';
  import Composer from './assistant/Composer.svelte';
  import ThreadsSheet from './assistant/ThreadsSheet.svelte';
  import ModelSheet from './assistant/ModelSheet.svelte';
  import AttachSheet from './assistant/AttachSheet.svelte';
  import AllowedSheet from './assistant/AllowedSheet.svelte';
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
  /** photos / screenshots / camera frames (the 4-per-message cap); attached context doesn't count */
  const imgCount = $derived(atts.filter((a) => a.kind !== 'context').length);
  let capturing = $state<string | null>(null);
  /** the newest screen capture (offered again in the attach sheet) */
  let lastScreen = $state<{ thumb?: string; ts: number } | null>(null);
  let threadsOpen = $state(false);
  let modelOpen = $state(false);
  let attachOpen = $state(false);
  let allowedOpen = $state(false);
  let viewerOpen = $state(false);
  let viewerSrc = $state('');
  let viewerName = $state<string | undefined>(undefined);
  let memoryOpen = $state(false);
  /** memory ids from a reply's "Used N memories" footer: the sheet lists just those (Edit/Forget inline) */
  let memoryOnly = $state<string[] | null>(null);
  let demoVoice = $state(false);
  let voiceOpen = $state(false);
  let voiceDemo = $state(false);
  let composerFocused = $state(false);
  let dictating = $state(false);
  /** the minimized tab bar was tapped: show the full bar until the composer is used again */
  let tabsPeek = $state(false);

  let models = $state<AiModelsResponse | null>(null);
  let modelsError = $state<string | null>(null);
  let status = $state<AiStatus | null>(null);
  let canCameraAction = $state(false);

  let composer = $state<ReturnType<typeof Composer>>();
  let menu = $state<ReturnType<typeof ContextMenu>>();
  let wrap = $state<HTMLDivElement>();
  let tilesEl = $state<HTMLDivElement>();
  let scroller: HTMLElement | null = null;
  let dockH = $state(76);
  let kb = $state(0);
  let pinned = $state(true);
  let fab = $state(false);
  /** content has scrolled under the top bar: show its material */
  let underBar = $state(false);

  const hasCap = $derived(!caps.known || caps.has('ai'));
  const offline = $derived(hub.status === 'offline');
  const aiOff = $derived(status?.enabled === false);
  const notReady = $derived(!!status && status.enabled && !status.ready);
  const pcName = $derived(session.info?.name || 'your PC');
  const msgs = $derived(chat.current?.messages ?? []);
  /** messages typed offline for the open chat ("Will send when … is back") */
  const queued = $derived(chat.outbox.filter((q) => q.thread === chat.currentId));
  const empty = $derived(!msgs.length && !queued.length && !chat.loadingThread);
  const lastBotId = $derived([...msgs].reverse().find((m) => m.role === 'assistant')?.id);
  const canScreen = $derived(!caps.known || caps.has('screen'));
  const canCamera = $derived(canCameraAction || caps.has('camera'));

  // model pill: "Auto" when Auto is picked; otherwise the live name once models load, the last-known
  // name before that, or a shimmer (never a generic label)
  const lastModel = lastModelLabel() ?? '';
  const modelLabel = $derived(
    !chat.model ? 'Auto' : models ? shortName(models.models.find((m) => m.id === chat.model), chat.model) : lastModel || '',
  );
  $effect(() => {
    if (models && chat.model) rememberModelLabel(modelLabel);
  });
  const defaultName = $derived(models?.defaults.chat ? shortName(models.models.find((m) => m.id === models?.defaults.chat), models.defaults.chat) : '');
  const modelName = (id: string | undefined) => (id ? shortName(models?.models.find((m) => m.id === id), id) : (chat.model ? modelLabel : defaultName) || 'Assistant');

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

  // dismissing the insight: "Not now" hides that topic for 4 hours; "Don't warn about this" hides it for
  // good on this phone and saves a note to the assistant's memory so it stops raising it in chat too.
  // Keyed by topic (the icon: GPU heat, miner, updates…) so "GPU hot for 2 hours" stays dismissed at 3 hours.
  const HIDE_KEY = 'ao.assistant.insight-hide';
  const TOPIC: Partial<Record<IconName, string>> = { thermometer: 'GPU temperature', miner: 'the miner stopping', package: 'failed updates', memory: 'high memory use', disk: 'disk problems', wifi: 'network hiccups' };
  const readHidden = (): Record<string, number> => {
    try {
      return JSON.parse(localStorage.getItem(HIDE_KEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  };
  let hidden = $state<Record<string, number>>(readHidden());
  const isHidden = (k: string) => hidden[k] != null && (hidden[k] < 0 || hidden[k] > Date.now());
  function setHidden(k: string, until: number | null) {
    const next = { ...hidden };
    if (until == null) delete next[k];
    else next[k] = until;
    hidden = next;
    try {
      localStorage.setItem(HIDE_KEY, JSON.stringify(next));
    } catch {
      /* private mode */
    }
  }

  // the insight's one-tap fix ("Switch to Silent"): tap → inline confirm → runs through the proposal flow,
  // then the card itself becomes the result ("Silent on · about 5 °C cooler · Undo") instead of a toast
  let fix = $state<'idle' | 'confirm' | 'running' | 'done'>('idle');
  let fixUsed = false;
  let insightOpen = $state(false);
  let insightClamped = $state(false);
  /** the insight as it was when its fix ran (kept on screen as the result even if the live insight clears) */
  let doneTile = $state<Suggestion | null>(null);
  let fixUndo = $state<{ action: string; args: Record<string, unknown> } | null>(null);
  let undoingFix = $state(false);
  const card = $derived(doneTile ?? (insightTile && !isHidden(insightTile.icon) && !(insightTile.kind && isHidden(`kind:${insightTile.kind}`)) ? insightTile : null));
  const fixAct = $derived(card?.proposal ?? null);
  let dismissMenu = $state<ReturnType<typeof ContextMenu>>();

  function askFix() {
    if (!fixAct) return;
    if (fixAct.dangerous) return void pickSuggestion(card!);
    haptic('light');
    fix = 'confirm';
  }
  async function runFix() {
    const p = fixAct;
    if (!p || !card || fix === 'running') return;
    haptic('medium');
    fix = 'running';
    const undo = reversal(p.action, p.args, snapshot());
    try {
      await runProposed({ id: p.proposal_id ?? p.action, action: p.action, title: p.title, args: p.args, dangerous: p.dangerous, proposal_id: fixUsed ? undefined : p.proposal_id });
      fixUsed = true;
      doneTile = card;
      fixUndo = undo ?? null;
      fix = 'done';
      haptic('success');
    } catch (e) {
      fix = 'idle';
      haptic('error');
      toast.error(e instanceof Error ? e.message : `${p.title} didn’t work`);
    }
  }
  async function undoFix() {
    const u = fixUndo;
    if (!u || undoingFix) return;
    undoingFix = true;
    haptic('light');
    try {
      await runAction(u.action, u.args, { silent: true });
      fix = 'idle';
      doneTile = null;
      fixUndo = null;
      haptic('success');
    } catch {
      haptic('error');
      toast.error('Couldn’t undo that');
    } finally {
      undoingFix = false;
    }
  }
  /** \"Silent on\" + \"about 5 °C cooler…\" for the result card (falls back to the proposal's own effect line) */
  function resultOf(p: NonNullable<typeof fixAct>): { title: string; sub?: string } {
    const mode = typeof p.args.mode === 'string' ? p.args.mode : '';
    const title = p.done ?? (p.action === 'perf.set_mode' && mode ? `${mode[0].toUpperCase()}${mode.slice(1)} on` : `${p.title}: done`);
    return { title, sub: p.expect ?? p.effect };
  }
  /** the result card's ✕: it's handled, so just clear it */
  function clearResult() {
    haptic('light');
    if (doneTile) setHidden(doneTile.icon, Date.now() + 4 * 3600e3);
    doneTile = null;
    fixUndo = null;
    fix = 'idle';
  }
  function snoozeInsight() {
    const s = card;
    if (!s) return;
    haptic('light');
    setHidden(s.icon, Date.now() + 4 * 3600e3);
    fix = 'idle';
    toast.undo('Hidden for 4 hours', () => setHidden(s.icon, null));
  }
  async function muteInsight() {
    const s = card;
    if (!s) return;
    haptic('medium');
    setHidden(s.icon, -1);
    fix = 'idle';
    const topic = TOPIC[s.icon] ?? `“${s.title}”`;
    const note = { id: uid(), text: `Don’t warn me about ${topic} unless it’s urgent.`, created_ms: Date.now(), source: 'user' as const };
    let saved = false;
    try {
      const r = await api.get<{ items?: { id: string }[] }>('/ai/memory');
      await api.put('/ai/memory', { items: [...(r.items ?? []), note] });
      saved = true;
    } catch {
      /* older agents: no memory endpoint — still hidden on this phone */
    }
    toast.undo(saved ? 'Won’t warn about this. Saved to Memory.' : 'Won’t warn about this on this phone.', async () => {
      setHidden(s.icon, null);
      if (!saved) return;
      try {
        const r = await api.get<{ items?: { id: string }[] }>('/ai/memory');
        await api.put('/ai/memory', { items: (r.items ?? []).filter((x) => x.id !== note.id) });
      } catch {
        /* left in memory; editable in the Memory sheet */
      }
    });
  }
  /** "Don't suggest this again": silences this kind of suggestion (e.g. Silent-for-cooling) for good, here and in chat */
  async function muteKind() {
    const s = card;
    if (!s?.kind) return;
    haptic('medium');
    const k = `kind:${s.kind}`;
    setHidden(k, -1);
    fix = 'idle';
    const what = s.proposal ? `“${s.proposal.title}”` : 'tips like this';
    const note = { id: uid(), text: `Don’t suggest ${what} for ${TOPIC[s.icon] ?? 'this'} again; I’m fine with it as it is.`, created_ms: Date.now(), source: 'user' as const };
    let saved = false;
    try {
      const r = await api.get<{ items?: { id: string }[] }>('/ai/memory');
      await api.put('/ai/memory', { items: [...(r.items ?? []), note] });
      saved = true;
    } catch {
      /* no memory endpoint: still silenced on this phone */
    }
    toast.undo(saved ? 'Won’t suggest this again. Saved to Memory.' : 'Won’t suggest this again on this phone.', async () => {
      setHidden(k, null);
      if (!saved) return;
      try {
        const r = await api.get<{ items?: { id: string }[] }>('/ai/memory');
        await api.put('/ai/memory', { items: (r.items ?? []).filter((x) => x.id !== note.id) });
      } catch {
        /* left in memory; editable in the Memory sheet */
      }
    });
  }
  // Not now for anything; alerts can be muted by topic ("Don't warn about this"), suggestions by kind
  const dismissItems = $derived<MenuItem[]>([
    { label: 'Not now', icon: 'clock', run: snoozeInsight },
    ...(card?.level !== 'alert' && card?.kind ? [{ label: card.proposal ? 'Don’t suggest this again' : 'Don’t show tips like this', icon: 'eye-off', run: () => void muteKind() } satisfies MenuItem] : []),
    ...(card?.level === 'alert' || !card?.level ? [{ label: 'Don’t warn about this', icon: 'bell-off', run: () => void muteInsight() } satisfies MenuItem] : []),
  ]);

  /** shows "More" only when the insight text really runs past three lines */
  function clampWatch(node: HTMLElement) {
    const check = () => (insightClamped = node.scrollHeight > node.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }

  // ------------------------------------------------------------ suggestions (picked once per empty chat so they don't reshuffle; "Shuffle" pages through)
  // The order is seeded once per session (sessionStorage): coming back to the tab shows the same grid even
  // though live numbers moved the scores; only Shuffle pages through (and that's remembered too).
  type Tile = Suggestion & { pin?: PinnedPrompt };
  const ORDER_KEY = 'ao.assistant.suggest-order';
  type Seed = { order: string[]; page: number };
  const readSeed = (): Seed | null => {
    try {
      return JSON.parse(sessionStorage.getItem(ORDER_KEY) ?? 'null');
    } catch {
      return null;
    }
  };
  const writeSeed = (s: Seed) => {
    try {
      sessionStorage.setItem(ORDER_KEY, JSON.stringify(s));
    } catch {
      /* private mode */
    }
  };
  /** apply this session's order (new topics go after the known ones, by score) */
  function seeded(list: Suggestion[], persist: boolean): { list: Suggestion[]; page: number } {
    let seed = readSeed();
    if (!seed) {
      if (!persist) return { list, page: 0 };
      seed = { order: list.map((s) => s.icon), page: 0 };
    } else {
      const fresh = list.map((s) => s.icon).filter((k) => !seed!.order.includes(k));
      if (fresh.length) seed = { ...seed, order: [...seed.order, ...fresh] };
    }
    if (persist) writeSeed(seed);
    const at = (s: Suggestion) => seed!.order.indexOf(s.icon);
    return { list: [...list].sort((a, b) => at(a) - at(b)), page: seed.page };
  }
  let pool = $state<Suggestion[]>([]);
  let page = $state(0);
  let picked = $state(false);
  let wide = $state(false);
  $effect(() => {
    if (picked) return;
    const st = { ...live, anomaly: null, gpuHotMin: 0 };
    untrack(() => {
      wide = typeof matchMedia !== 'undefined' && matchMedia('(min-width: 640px)').matches;
      const s = seeded(suggestions(st), !!st.system);
      pool = s.list;
      page = s.page;
      if (st.system) picked = true;
    });
  });
  const pinTiles = $derived<Tile[]>(
    chat.pinnedPrompts.map((p) => ({
      icon: (p.icon as IconName) ?? 'pin',
      tint: (p.tint as Suggestion['tint']) ?? 'accent',
      title: p.title,
      hint: p.schedule ? `${p.schedule.days === 'weekdays' ? 'Weekdays' : 'Every day'} at ${p.schedule.time}` : p.command ? (irreversible(p.prompt) ? 'Asks first' : 'Runs now') : 'Pinned',
      prompt: p.prompt,
      command: p.command,
      screen: p.screen,
      score: 0,
      pin: p,
    })),
  );
  // a phone shows the insight plus four tiles; pinned ones come first and take slots from the ideas
  const slots = $derived(wide ? (card ? 3 : 6) : 4);
  const rest = $derived(pool.filter((s) => s.icon !== card?.icon && !chat.isPinned(s.prompt)));
  const perPage = $derived(Math.max(2, slots - pinTiles.length));
  const picks = $derived.by(() => {
    if (rest.length <= perPage) return rest;
    const start = (page * perPage) % rest.length;
    return [...rest, ...rest].slice(start, start + perPage);
  });
  const tiles = $derived<Tile[]>([...pinTiles, ...picks]);
  const moreIdeas = $derived(rest.length > perPage);

  // entrance stagger on first mount only; Shuffle crossfades the grid instead of re-staggering
  let intro = $state(true);
  let introTimer: ReturnType<typeof setTimeout> | 0 = 0;
  $effect(() => {
    if (introTimer || !tiles.length) return;
    introTimer = setTimeout(() => (intro = false), 700 + tiles.length * 40);
  });
  let fading = $state(false);
  function nextPage() {
    page++;
    const seed = readSeed();
    if (seed) writeSeed({ ...seed, page });
  }
  function shuffle() {
    haptic('tick');
    if (settings.reducedMotion) return nextPage();
    fading = true;
    setTimeout(() => {
      nextPage();
      fading = false;
    }, 150);
  }

  function tileMenu(s: Tile): MenuItem[] {
    const isPin = !!s.pin;
    return [
      isPin
        ? { label: 'Unpin', icon: 'pin-off', run: () => unpin(s) }
        : { label: 'Pin to top', icon: 'pin', run: () => pin(s) },
      { label: 'Edit before sending', icon: 'edit', run: () => editSuggestion(s) },
      ...(isPin ? [{ label: s.pin?.schedule ? 'Change schedule…' : 'Schedule…', icon: 'clock' as IconName, run: () => openSchedule(s.pin!) }] : []),
    ];
  }
  function pin(s: Suggestion) {
    chat.pinPrompt({ title: s.title, prompt: s.prompt, icon: s.icon, tint: s.tint, command: s.command, screen: s.screen });
    haptic('success');
    toast.show('Pinned. It stays at the top of your ideas.', { icon: 'pin', duration: 2400 });
  }
  function unpin(s: Tile) {
    const p = s.pin;
    if (!p) return;
    chat.unpinPrompt(p.prompt);
    haptic('light');
    toast.undo('Unpinned', () => chat.pinPrompt({ title: p.title, prompt: p.prompt, icon: p.icon, tint: p.tint, command: p.command, screen: p.screen, schedule: p.schedule }));
  }

  // ------------------------------------------------------------ scheduled prompts (a real automation: time trigger → ai.ask)
  let scheduleOpen = $state(false);
  let scheduleFor = $state<PinnedPrompt | null>(null);
  let schedTime = $state('08:00');
  let schedDays = $state<'daily' | 'weekdays'>('daily');
  let scheduling = $state(false);
  function openSchedule(p: PinnedPrompt) {
    haptic('light');
    scheduleFor = p;
    schedTime = p.schedule?.time ?? '08:00';
    schedDays = p.schedule?.days ?? 'daily';
    scheduleOpen = true;
  }
  const clock12 = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
  async function saveSchedule() {
    const p = scheduleFor;
    if (!p || scheduling) return;
    scheduling = true;
    try {
      // replacing a schedule: switch the old automation off first
      if (p.schedule?.automation_id) await runAction('automation.set_enabled', { id: p.schedule.automation_id, enabled: false }, { silent: true }).catch(() => {});
      const r = await runAction<{ automation?: { id?: string; enabled?: boolean } }>(
        'automations.create',
        {
          name: `Ask: ${p.title}`.slice(0, 60),
          description: 'Scheduled from the Assistant',
          enabled: true,
          trigger: { type: 'schedule', time: schedTime, ...(schedDays === 'weekdays' ? { weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] } : {}) },
          actions: [{ action: 'ai.ask', args: { question: p.prompt, topic: 'general' } }],
          notify: true,
        },
        { silent: true },
      );
      chat.setPinSchedule(p.prompt, { automation_id: r?.automation?.id, time: schedTime, days: schedDays });
      scheduleOpen = false;
      haptic('success');
      const off = r?.automation?.enabled === false;
      toast.show(off ? `Saved. Turn it on in Automations to run ${schedDays === 'weekdays' ? 'weekdays' : 'daily'} at ${clock12(schedTime)}.` : `Scheduled: ${schedDays === 'weekdays' ? 'weekdays' : 'every day'} at ${clock12(schedTime)}`, {
        icon: 'clock',
        duration: 4200,
        action: { label: 'View', run: () => nav.push('automations') },
      });
    } catch (e) {
      haptic('error');
      toast.error(e instanceof Error ? e.message : 'Couldn’t create the automation');
    } finally {
      scheduling = false;
    }
  }
  async function removeSchedule() {
    const p = scheduleFor;
    if (!p?.schedule) return;
    if (p.schedule.automation_id) await runAction('automation.set_enabled', { id: p.schedule.automation_id, enabled: false }, { silent: true }).catch(() => {});
    chat.setPinSchedule(p.prompt, undefined);
    scheduleOpen = false;
    haptic('light');
    toast.show('Schedule turned off', { icon: 'clock' });
  }

  // ------------------------------------------------------------ status chips (tap → the page, hold → ask about it)
  interface Chip {
    icon: IconName;
    label: string;
    tone: 'good' | 'warn' | 'bad' | 'neutral';
    prompt: string;
    to: string;
    page: string;
  }
  // Tones carry meaning: neutral unless something is actually wrong (or, for the miner, actually running).
  const chips = $derived.by(() => {
    const out: Chip[] = [];
    const s = sysT.value;
    if (s) {
      const c = Math.round(s.cpu.usage);
      out.push({ icon: 'cpu', label: `CPU ${c}%`, tone: c >= 95 ? 'bad' : c >= 85 ? 'warn' : 'neutral', prompt: `My CPU is at ${c}%. What's using it?`, to: 'processes', page: 'Processes' });
      const g = s.gpu?.[0];
      if (g?.temp_c != null) out.push({ icon: 'thermometer', label: `GPU ${Math.round(g.temp_c)}°`, tone: g.temp_c >= 85 ? 'bad' : g.temp_c >= 80 ? 'warn' : 'neutral', prompt: `My GPU is at ${Math.round(g.temp_c)}°C. Is that OK?`, to: 'system', page: 'System' });
    }
    const m = minerT.value;
    if (m) {
      const down = m.state === 'failed' || m.state === 'offline';
      out.push({
        icon: 'miner',
        label: m.state === 'mining' ? (m.earnings?.today_usd != null ? `Mining · $${m.earnings.today_usd.toFixed(2)}` : 'Mining') : down ? 'Miner down' : 'Miner idle',
        tone: m.state === 'mining' ? 'good' : down ? 'bad' : 'neutral',
        prompt: down ? 'The miner stopped. Why, and how do I get it running again?' : 'How is the miner doing?',
        to: 'miner',
        page: 'Miner',
      });
    }
    const p = pkgT.value;
    if (p && p.total_updates > 0) {
      const failed = p.job && (p.job.status === 'failed' || p.job.status === 'partial') && p.job.finished_ms && Date.now() - p.job.finished_ms < 24 * 3600e3;
      out.push({ icon: 'package', label: failed ? 'Update failed' : `${p.total_updates} update${p.total_updates === 1 ? '' : 's'}`, tone: failed ? 'bad' : 'neutral', prompt: failed ? 'My last update failed. What went wrong?' : `Summarize my ${p.total_updates} pending updates.`, to: 'packages', page: 'Updates' });
    }
    const w = wxT.value;
    if (w?.current) out.push({ icon: 'cloud-sun', label: `${Math.round(w.current.temp)}° ${w.current.condition}`, tone: 'neutral', prompt: 'What will the weather be like for the rest of the day?', to: 'weather', page: 'Weather' });
    return out;
  });
  function openChip(c: Chip) {
    haptic('light');
    nav.push(c.to);
  }
  function askChip(c: Chip) {
    if (composerDisabled || offline || chat.busy) return;
    haptic('medium');
    markCoach('assistant-hold-chip');
    void sendChat(c.prompt);
  }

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

  /**
   * The floating chrome (composer dock, plus the tab bar when it's shown) is measured with a
   * ResizeObserver: the dock grows with multi-line text, attachments, the dictation bar and the
   * "Attach screen" hint, and the spacer at the end of the conversation follows it, so the last row
   * (follow-up chips included) always clears the composer and its fade scrim in every tab state.
   */
  // will-change only while the dock's lift is animating (design rule: no permanent composited layer under the blur)
  let dockMoving = $state(false);
  function dockMotion(e: TransitionEvent) {
    if (e.target !== e.currentTarget || e.propertyName !== 'transform') return;
    dockMoving = e.type === 'transitionrun';
  }
  function measureDock(node: HTMLElement) {
    const ro = new ResizeObserver(([e]) => {
      const h = Math.round(e.borderBoxSize?.[0]?.blockSize ?? node.offsetHeight);
      if (h && h !== dockH) dockH = h;
    });
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }

  // status chips: fade the trailing edge only when they overflow (and the leading edge once scrolled)
  let chipsOver = $state(false);
  let chipsEl = $state<HTMLDivElement>();
  let chipsScrolled = $state(false);
  let chipsEnd = $state(false);
  function chipScroll(node: HTMLElement) {
    const check = () => {
      chipsOver = node.scrollWidth > node.clientWidth + 1;
      chipsScrolled = node.scrollLeft > 4;
      chipsEnd = node.scrollLeft + node.clientWidth >= node.scrollWidth - 4;
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(node);
    // chips arrive one topic at a time (system, miner, updates…): the row's own box doesn't resize when
    // they do, so watch its children too, or the trailing fade never turns on
    const mo = new MutationObserver(() => requestAnimationFrame(check));
    mo.observe(node, { childList: true, subtree: true, characterData: true });
    node.addEventListener('scroll', check, { passive: true });
    return {
      destroy: () => {
        ro.disconnect();
        mo.disconnect();
        node.removeEventListener('scroll', check);
      },
    };
  }

  function measure() {
    if (!scroller) return;
    const d = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    pinned = d < 96;
    fab = d > 280;
    underBar = scroller.scrollTop > 2;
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
    void queued.length;
    void msgs[msgs.length - 1]?.status;
    void msgs[msgs.length - 1]?.props?.length;
    void spacer;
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
    if (offline) {
      // the hub is away: keep the words, send them the moment it's back
      if (!t.trim()) return void toast.warning(`Photos and screenshots need ${pcName} online.`);
      if (a.length) toast.warning('Attachments can’t wait offline. Only the text will be sent.');
      chat.enqueue(t);
      text = '';
      atts = [];
      pinned = true;
      haptic('success');
      void tick().then(() => toBottom(true));
      return;
    }
    text = '';
    atts = [];
    pinned = true;
    void chat.send(t, a);
    void tick().then(() => toBottom(true));
  }

  async function flushOutbox() {
    if (!chat.outbox.length || offline) return;
    const n = await chat.flushOutbox();
    if (n) toast.success(`${pcName} is back. Sent ${n === 1 ? 'your message' : `${n} messages`}.`);
  }

  /** Always a chat reply (even when Auto-run is on). */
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
      const thumb = await thumbOf(r.image);
      lastScreen = { thumb, ts: Date.now() };
      return { id: uid(), kind: 'screen', data: r.image, thumb, name: 'Screen' };
    } catch {
      toast.error('Couldn’t capture the screen. Is the PC awake?');
      haptic('error');
      return null;
    } finally {
      capturing = null;
    }
  }

  /** a tile that does something: run it, then offer Undo for whatever changed */
  async function runCommandTile(prompt: string) {
    await chat.runCommand(prompt);
    const m = [...(chat.current?.messages ?? [])].reverse().find((x) => x.role === 'assistant' && x.mode === 'command');
    const ran = m?.ran ?? [];
    const ok = ran.filter((r) => r.ok);
    if (!m || !ok.length) return;
    const what = ok.map((r) => r.title).join(', ');
    const undoable = ran.map((r, i) => (r.ok && r.undo && !r.undone ? i : -1)).filter((i) => i >= 0);
    if (!undoable.length) return void toast.success(`Done: ${what}`);
    toast.undo(`Done: ${what}`, async () => {
      try {
        for (const i of undoable) await chat.undoRan(m, i);
        toast.show('Put back the way it was', { icon: 'check-circle' });
      } catch {
        toast.error('Couldn’t undo all of it');
      }
    });
  }

  async function pickSuggestion(s: Suggestion) {
    haptic('light');
    if (chat.busy) return;
    if (s.command) {
      // one tap only for things that come with an Undo; lock / sleep / restart… get a confirm card first
      const c = s.confirm ?? irreversible(s.prompt);
      if (c) {
        pinned = true;
        chat.proposeLocal(s.prompt, { ...c, reason: 'From your suggestions' });
        return;
      }
      return runCommandTile(s.prompt);
    }
    if (s.screen) {
      chat.newChat();
      const a = await captureScreen();
      if (a) await sendChat(s.prompt, [a]);
      return;
    }
    await sendChat(s.prompt);
  }

  /** put a tile's prompt in the composer to tweak before sending */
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

  // "what's this error" / "on my screen" while typing → offer the screen in one tap
  const DEICTIC = /\b(what('?s| is) (this|that)\b|this (error|window|screen|dialog|popup|pop-up|message|warning|page)|on (my|the) screen|what am i looking at|see my screen)/i;
  const deictic = $derived(canScreen && !offline && !capturing && DEICTIC.test(text) && !atts.some((a) => a.kind === 'screen') && imgCount < 4);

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
    const room = Math.max(0, 4 - imgCount);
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
    haptic('warning');
    const r = chat.remove(t.id);
    const timer = setTimeout(r.commit, 5200);
    // Undo puts the chat back in the list and re-opens it (store.remove's undo re-selects it too, but
    // only if nothing else was opened meanwhile), so you land back in the conversation, not an empty one.
    toast.undo('Chat deleted', () => {
      clearTimeout(timer);
      r.undo();
      if (chat.currentId !== t.id) void chat.open(t.id);
    });
  }

  // Rename works one way everywhere: inline in the Chats list (iOS Notes / Messages). The ••• menu's
  // Rename opens the list with this chat's row already in edit mode, name selected.
  let threadRename = $state<string | null>(null);
  function openRename() {
    if (!chat.current) return;
    threadRename = chat.current.id;
    threadsOpen = true;
  }

  function setCommand(on: boolean) {
    chat.commandMode = on;
    chat.savePrefs();
    toast.show(on ? 'Auto-run on: safe actions run as soon as you send. Dangerous ones still need hold-to-confirm.' : 'Auto-run off: every action asks first.', { icon: 'bolt', duration: on ? 3800 : 2200 });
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
    chat.setThreadModel(id);
    haptic('select');
    const target = id || models?.defaults.chat;
    if (target) void api.post('/ai/warm', { model: target }).catch(() => {});
  }

  // iOS menu sections: this chat · the assistant · sharing in · delete last (red, on its own).
  // New chat lives here and in the Chats sheet (not as a 4th top-bar button), so the bar stays
  // history · model · ••• with the model pill centred. Auto-run lives in the composer.
  const menuItems = $derived<MenuEntry[]>([
    ...(chat.current ? [{ separator: true, label: 'This Chat' } satisfies MenuSeparator] : []),
    ...(chat.current && !empty ? [{ label: 'New chat', icon: 'plus', run: newChat } satisfies MenuItem] : []),
    ...(chat.current
      ? [
          { label: 'Rename', icon: 'pencil', run: openRename } satisfies MenuItem,
          { label: chat.current.pinned ? 'Unpin' : 'Pin', icon: chat.current.pinned ? 'pin-off' : 'pin', run: () => chat.current && chat.togglePin(chat.current.id) } satisfies MenuItem,
          { label: 'Share chat', icon: 'share', run: shareChat, disabled: !chat.current.messages.length } satisfies MenuItem,
        ]
      : []),
    { separator: true, label: 'Assistant' },
    { label: 'Model', icon: 'sliders', run: () => (modelOpen = true) },
    { label: 'Memory', icon: 'memory', run: () => (memoryOpen = true) },
    { label: 'AI usage', icon: 'chart', run: () => nav.push('usage') },
    { label: 'Allowed actions', icon: 'shield', run: () => (allowedOpen = true) },
    { label: chat.speakReplies ? 'Stop reading replies' : 'Read replies aloud', icon: chat.speakReplies ? 'volume-mute' : 'volume', run: toggleSpeak },
    { label: 'Share to the Assistant…', icon: 'shortcut', run: () => (shareHelpOpen = true) },
    // the top bar has no room for Page's computer chip (history · model · •••), so switching lives here
    ...(computers.multiple ? [{ label: 'Switch computer…', icon: 'sidebar', run: () => (computers.drawer = true) } satisfies MenuItem] : []),
    ...(chat.current ? [{ separator: true } satisfies MenuSeparator, { label: 'Delete chat', icon: 'trash', destructive: true, run: deleteChat } satisfies MenuItem] : []),
  ]);
  const menuTitle = $derived(modelLabel ? `Runs on ${pcName} · ${modelLabel}` : `Runs on ${pcName}`);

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
    else if (sh === 'allowed') allowedOpen = true;
    else if (sh === 'share') shareHelpOpen = true;
    if (q.get('demo') === 'voice') demoVoice = true;
    // full voice conversation; `demo=live` always runs the scripted demo (screenshots)
    const liveDemo = q.get('demo') === 'live';
    if (q.get('voice') === '1' || liveDemo) {
      voiceDemo = liveDemo || transport().kind === 'mock';
      voiceOpen = true;
    }
    if (ask || q.get('voice') === '1') history.replaceState(history.state, '', '#/assistant');
  }

  // ------------------------------------------------------------ share into the assistant
  // Android / desktop installs: the manifest's share_target (GET) opens `./?share=1&title&text&url#/assistant`.
  // The shared text / link lands in a new chat's composer so you can add your question before sending.
  // iOS web apps can't be share targets, so the help sheet offers a Shortcut that opens `#/assistant?ask=…`.
  let shareHelpOpen = $state(false);
  const askUrl = $derived(`${typeof location !== 'undefined' ? location.origin + location.pathname : ''}#/assistant?ask=`);
  function readShare() {
    const q = new URLSearchParams(location.search);
    if (!q.has('share') && !q.has('text') && !q.has('url')) return;
    const title = q.get('title')?.trim() ?? '';
    const body = q.get('text')?.trim() ?? '';
    const url = q.get('url')?.trim() ?? '';
    // apps put the link in `text`, `url` or both; keep it once
    const parts = [title && !body.includes(title) ? title : '', body, url && !body.includes(url) ? url : ''].filter(Boolean);
    history.replaceState(history.state, '', `${location.pathname}#/assistant`);
    if (!parts.length) return;
    const shared = parts.join('\n');
    if (chat.current) chat.newChat();
    picked = false;
    text = `${shared.length > 400 ? `${shared.slice(0, 400)}…` : shared}\n\n`;
    haptic('success');
    toast.show('Shared to the Assistant. Add a question, then send.', { icon: 'share', duration: 3200 });
    void tick().then(() => composer?.focus());
  }
  async function copyAskUrl() {
    try {
      await navigator.clipboard.writeText(askUrl);
      haptic('success');
      toast.success('Link copied');
    } catch {
      toast.error('Couldn’t copy on this device');
    }
  }
  const isIOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  // ------------------------------------------------------------ keyboard (keep the composer above it)
  let vvTop = $state(0);
  let vvTimers: ReturnType<typeof setTimeout>[] = [];
  function onViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    const box = wrap?.getBoundingClientRect();
    const bottom = box ? box.bottom : innerHeight;
    const top = box ? box.top : 0;
    const height = box ? box.height : innerHeight;
    const open = height - vv.height > 60;
    kb = open ? Math.max(0, Math.round(bottom - (vv.offsetTop + vv.height))) : 0;
    vvTop = open ? Math.max(0, Math.round(vv.offsetTop - top)) : 0;
  }
  $effect(() => {
    void composerFocused;
    onViewport();
    vvTimers.forEach(clearTimeout);
    vvTimers = [setTimeout(onViewport, 80), setTimeout(onViewport, 220), setTimeout(onViewport, 400)];
    return () => {
      vvTimers.forEach(clearTimeout);
      vvTimers = [];
    };
  });

  // reconnects → resync chats and send anything typed while away
  let wasOffline = false;
  $effect(() => {
    const off = offline;
    if (wasOffline && !off) {
      void chat.refresh();
      void getStatus();
      void flushOutbox();
    }
    wasOffline = off;
  });

  onMount(() => {
    scroller = wrap?.querySelector<HTMLElement>('[data-page-scroller]') ?? null;
    scroller?.addEventListener('scroll', measure, { passive: true });
    readHash();
    readShare();
    addEventListener('hashchange', readHash);
    window.visualViewport?.addEventListener('resize', onViewport);
    window.visualViewport?.addEventListener('scroll', onViewport);
    void chat.refresh().then(() => {
      if (chat.currentId) void chat.open(chat.currentId);
      void flushOutbox();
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
      if (introTimer) clearTimeout(introTimer);
    };
  });

  // ------------------------------------------------------------ bottom chrome
  // ONE source of truth for the tab bar and the dock (iOS 26 style):
  //   'shown'  full tab bar, composer floats above it
  //   'min'    reading a chat: the tab bar shrinks to a glass capsule beside a narrower composer
  //   'hidden' typing / dictating / keyboard up: no tab bar, the composer takes the full width
  // (TabBar has no hide API yet, so the bar itself is hidden by a page-scoped rule on an <html> attribute.)
  const onPage = $derived(nav.activeTab === 'assistant' && nav.depth === 0);
  const tabsMode = $derived<'shown' | 'min' | 'hidden'>(
    !onPage || !hasCap || aiOff ? 'shown' : composerFocused || dictating || kb > 0 ? 'hidden' : !!chat.current && !empty && !tabsPeek ? 'min' : 'shown',
  );
  $effect(() => {
    const el = document.documentElement;
    if (!onPage) return void el.removeAttribute('data-ao-tabs');
    el.setAttribute('data-ao-tabs', tabsMode === 'shown' ? 'shown' : 'hidden');
  });
  $effect(() => () => document.documentElement.removeAttribute('data-ao-tabs'));
  // a new chat or a focused composer ends the peek
  $effect(() => {
    if (composerFocused || dictating) untrack(() => (tabsPeek = false));
  });
  $effect(() => {
    void chat.currentId;
    untrack(() => (tabsPeek = false));
  });
  function showTabs() {
    haptic('tick');
    tabsPeek = true;
  }

  // The dock sits at the lowest spot and is lifted with a transform (GPU-only motion): above the tab bar,
  // or above the keyboard (visualViewport offset).
  const dockLift = $derived(kb ? `calc(${kb + 8}px - var(--tabbar-bottom) - 2px)` : tabsMode === 'shown' ? 'calc(var(--tabbar-h) + 6px)' : '0px');
  // `scrim` = the dock's fade (::before, 36px above it): a conversation's last row must clear it too, not
  // just the dock (the empty hero is sized to fit the screen exactly, so it only needs a small gap)
  const scrim = $derived(empty ? 8 : 36);
  const spacer = $derived(
    kb ? `calc(${dockH + kb + 8 + scrim - 16}px - var(--tabbar-space) + 16px)` : tabsMode !== 'shown' ? `calc(${dockH + scrim - 14}px - var(--tabbar-h))` : `${dockH + scrim - 8}px`,
  );
  // offline still takes messages (they're queued); only a missing / disabled AI blocks the composer
  const composerDisabled = $derived(!hasCap || aiOff);
  const tilesOff = $derived(composerDisabled || offline || chat.busy);
</script>

<div class="root" bind:this={wrap} style="--kb-top:{vvTop}px">
  <Page title="" large={false} back={false} computerChip={false} class="as-page">
    <h1 class="sr-only">Assistant{chat.current ? ` — ${chat.current.title}` : ''}</h1>

    <div class="col">
      {#if !hasCap}
        <div class="center">
          <EmptyState icon="assistant" title="Assistant isn’t set up" body="Set up Antigravity on this computer or enable the Purdue backup in Assistant & Privacy." />
        </div>
      {:else if aiOff}
        <div class="center">
          <EmptyState icon="assistant" title="Assistant is turned off" body="AI is disabled in the agent’s settings on {pcName}.">
            {#snippet action()}<Button variant="tinted" icon="laptop" onclick={() => nav.push('settings/agent')}>Agent settings</Button>{/snippet}
          </EmptyState>
        </div>
      {:else}
        {#if offline}
          <div class="banner" role="status"><Icon name="cloud" size={16} />Can’t reach {pcName}. You can still type; messages send when it’s back.</div>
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
            <div class="mark" aria-hidden="true"><Icon name="sparkle" size={22} stroke={2.2} /></div>
            <h2 class="hello">{greeting}</h2>
            <p class="sub">{chat.commandMode ? `Tell ${pcName} what to do.` : `Ask anything about ${pcName}.`}</p>

            {#if chips.length}
              <div class="chips" class:over={chipsOver} class:scrolled={chipsScrolled} class:end={chipsEnd} role="group" aria-label="Right now on {pcName}" use:chipScroll bind:this={chipsEl}>
                {#each chips as c (c.icon)}
                  <Pressable class="as-chip {c.tone}" onclick={() => openChip(c)} onlongpress={() => askChip(c)} haptic={false} label="{c.label}. Opens {c.page}. Hold to ask the assistant about it.">
                    <Icon name={c.icon} size={14} stroke={2.2} />{c.label}
                  </Pressable>
                {/each}
              </div>
            {/if}

            {#if card}
              {@const s = card}
              {#if fix === 'done' && fixAct}
                {@const r = resultOf(fixAct)}
                <!-- the fix ran: the card becomes its result, with Undo right there -->
                <div class="as-tile insight resolved" role="status" aria-label="{r.title}. {r.sub ?? ''}">
                  <span class="in-head">
                    <span class="t-ic good"><Icon name="check" size={18} stroke={2.6} /></span>
                    <span class="in-ttl">
                      <span class="t-title">{r.title}</span>
                      {#if r.sub}<span class="in-sub">{r.sub}</span>{/if}
                    </span>
                    {#if fixUndo}
                      <button class="in-undo" onclick={undoFix} disabled={undoingFix} aria-label="Undo: {fixAct.title}">{undoingFix ? 'Undoing…' : 'Undo'}</button>
                    {/if}
                    <button class="in-x" onclick={clearResult} aria-label="Close"><Icon name="close" size={13} stroke={2.6} /></button>
                  </span>
                </div>
              {:else}
                {@const lvl = s.level ?? 'alert'}
                <div class="as-tile insight {lvl} {lvl === 'alert' ? (s.tint ?? 'warn') : ''}" role="group" aria-label="{lvl === 'alert' ? 'Alert' : lvl === 'suggestion' ? 'Suggestion' : 'Insight'}: {s.title}">
                  <span class="in-head">
                    <span class="t-ic {s.tint ?? 'warn'}"><Icon name={s.icon} size={18} stroke={2.1} /></span>
                    <span class="in-ttl">
                      <span class="in-eyebrow"><Icon name="sparkle" size={11} stroke={2.4} />{s.hint}</span>
                      <span class="t-title">{s.title}</span>
                    </span>
                    <ContextMenu items={dismissItems} title={lvl === 'alert' ? 'Hide this alert' : 'Hide this suggestion'} bind:this={dismissMenu}>
                      <button class="in-x" onclick={() => { haptic('tick'); dismissMenu?.show(); }} aria-label="Dismiss insight" aria-haspopup="menu"><Icon name="close" size={13} stroke={2.6} /></button>
                    </ContextMenu>
                  </span>
                  <p class="in-body" class:open={insightOpen} use:clampWatch>{s.insight}</p>
                  {#if insightClamped || insightOpen}
                    <button class="in-more" onclick={() => { haptic('tick'); insightOpen = !insightOpen; }} aria-expanded={insightOpen}>{insightOpen ? 'Less' : 'More'}</button>
                  {/if}
                  <div class="in-acts">
                    {#if fixAct && fix === 'confirm'}
                      <span class="in-confirm" role="status">{fixAct.effect ?? `${fixAct.title} now?`}</span>
                      <span class="in-row">
                        <Button size="sm" variant="gray" onclick={() => (fix = 'idle')}>Cancel</Button>
                        <Button size="sm" variant="filled" icon="check" haptic={false} onclick={runFix}>{fixAct.title}</Button>
                      </span>
                    {:else}
                      {#if fixAct}
                        <Button size="sm" variant="filled" icon="bolt" loading={fix === 'running'} disabled={tilesOff} haptic={false} onclick={askFix}>{fixAct.title}</Button>
                      {/if}
                      <button class="in-cta" onclick={() => pickSuggestion(s)} disabled={tilesOff}>Ask what to do<Icon name="chevron-right" size={13} stroke={2.6} /></button>
                    {/if}
                  </div>
                </div>
              {/if}
            {/if}

            {#if tiles.length}
              <div class="tiles-head">
                <h3>Suggestions</h3>
                {#if moreIdeas}
                  <button class="shuffle" onclick={shuffle} disabled={chat.busy}><Icon name="refresh" size={14} stroke={2.4} />Shuffle</button>
                {/if}
              </div>
              <div class="tiles" class:intro class:fading bind:this={tilesEl}>
                {#each tiles as s (s.pin ? `pin:${s.prompt}` : s.title)}
                  <ContextMenu items={tileMenu(s)} disabled={tilesOff}>
                    <Pressable class="as-tile" onclick={() => pickSuggestion(s)} disabled={tilesOff} haptic={false} label="{s.pin ? 'Pinned: ' : ''}{s.title}. {s.consequence ?? s.hint}">
                      <span class="t-ic {s.tint ?? 'accent'}"><Icon name={s.icon} size={18} stroke={2.1} /></span>
                      {#if s.pin}<span class="t-pin" aria-hidden="true"><Icon name="pin" size={13} stroke={2.2} /></span>{/if}
                      <span class="t-title">{s.title}</span>
                      <span class="t-hint" class:act={s.command}>
                        {#if s.command && (s.confirm || irreversible(s.prompt))}<Icon name="shield" size={11} stroke={2.4} />{:else if s.command}<Icon name="bolt" size={11} stroke={2.4} />{:else if s.screen}<Icon name="screen" size={11} stroke={2.4} />{:else if s.pin?.schedule}<Icon name="clock" size={11} stroke={2.4} />{/if}
                        {s.hint}
                      </span>
                    </Pressable>
                  </ContextMenu>
                {/each}
              </div>
              {#if coachSeen('assistant-hold-chip') || !chips.length}<CoachMark id="assistant-hold-tile" title="Hold a suggestion" body="Edit it before sending, pin it to the top, or schedule it." icon="pin" anchor={tilesEl} />{/if}
            {/if}
            <!-- hold-to-ask on the status chips: taught once, before the tile tip (one coach mark at a time) -->
            {#if chips.length && !coachSeen('assistant-hold-chip')}
              <CoachMark id="assistant-hold-chip" title="Hold a chip to ask about it" body="Tap opens the page. Touch and hold asks the assistant, like “Is 66° OK for the GPU?”" icon="hand" anchor={chipsEl} placement="bottom" delay={900} />
            {/if}
          </section>
        {:else}
          <div class="list" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
            {#each msgs as m, i (m.id)}
              {@const stamp = stampBefore(i)}
              {#if stamp}<div class="stamp">{stamp}</div>{/if}
              <Message {m} last={m.id === lastBotId} {modelName} auto={!chat.model} onmemories={(ids) => { memoryOnly = ids; memoryOpen = true; }} onimage={showImage} onfollowup={(t) => { pinned = true; chat.followup(t); }} />
            {/each}
            {#each queued as q (q.id)}
              <div class="queued">
                <div class="q-bubble">{q.text}</div>
                <div class="q-meta">
                  <Icon name="clock" size={12} stroke={2.4} />Will send when {pcName} is back
                  <button class="q-cancel" onclick={() => { haptic('light'); chat.dequeue(q.id); }} aria-label="Cancel queued message">Cancel</button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
      <div style="height:{spacer}" aria-hidden="true"></div>
    </div>
  </Page>

  <!-- top bar: chats · model · menu / new chat (Page's compact nav supplies the material behind it) -->
  <div class="topbar" class:solid={underBar && !empty}>
    <div class="tb-side">
      <button class="tb-btn" onclick={() => { haptic('tick'); threadsOpen = true; }} aria-label="Chats">
        <Icon name="history" size={22} stroke={2} />
        {#if (chat.syncing && !chat.threads.length) || chat.busy}<span class="tb-dot" class:live={chat.busy} aria-hidden="true"></span>{/if}
      </button>
    </div>
    <button class="pill" onclick={() => { haptic('tick'); modelOpen = true; }} aria-label={modelLabel ? `Model: ${modelLabel}. Change model` : 'Change model'} disabled={!hasCap || aiOff}>
      {#if modelLabel}<span class="pill-name">{modelLabel}</span>{:else if !models && !modelsError}<span class="pill-shimmer" aria-hidden="true"></span>{:else}<span class="pill-name">{chat.model?.split(/[/:]/).pop() || 'Model'}</span>{/if}
      {#if chat.commandMode}<span class="pill-cmd" title="Auto-run is on"><Icon name="bolt" size={12} stroke={2.4} /></span>{/if}
      <Icon name="chevron-down" size={14} stroke={2.6} />
    </button>
    <div class="tb-side end">
      <ContextMenu items={menuItems} title={menuTitle} bind:this={menu}>
        <button class="tb-btn" onclick={() => menu?.show()} aria-label="More" aria-haspopup="menu"><Icon name="ellipsis" size={22} stroke={2} /></button>
      </ContextMenu>
    </div>
  </div>

  {#if fab && !empty}
    <button class="fab" style="bottom:calc(var(--tabbar-bottom) + 2px + {dockH}px + 8px); transform: translateY(calc(-1 * {dockLift}))" onclick={jump} aria-label="Scroll to latest">
      <Icon name="arrow-down" size={18} stroke={2.4} />
    </button>
  {/if}

  {#if hasCap && !aiOff}
    <div
      class="dock"
      class:narrow={tabsMode === 'min'}
      class:dictating
      class:moving={dockMoving}
      style="transform: translateY(calc(-1 * {dockLift}))"
      use:measureDock
      ontransitionrun={dockMotion}
      ontransitionend={dockMotion}
      ontransitioncancel={dockMotion}
    >
      {#if tabsMode === 'min'}
        <button class="tabs-btn" onclick={showTabs} aria-label="Show tabs">
          <Icon name="assistant-fill" size={20} />
          <Icon name="chevron-up" size={12} stroke={2.8} />
        </button>
      {/if}
      <div class="dock-main">
        {#if deictic}
          <button class="deictic" onclick={() => { haptic('light'); void attachScreen(); }}>
            <Icon name="screen" size={15} stroke={2.2} />Attach screen
          </button>
        {/if}
        <Composer
          bind:this={composer}
          bind:text
          bind:atts
          busy={chat.busy}
          disabled={composerDisabled}
          commandMode={chat.commandMode}
          placeholder={offline ? `Message (sends when ${pcName} is back)` : undefined}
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
          onlisteningchange={(l) => (dictating = l)}
          voiceTip={!empty || ((coachSeen('assistant-hold-chip') || !chips.length) && coachSeen('assistant-hold-tile'))}
        />
      </div>
    </div>
  {/if}
</div>

<ThreadsSheet bind:open={threadsOpen} bind:renameId={threadRename} onpick={openThread} onask={askNew} />
<MemorySheet bind:open={memoryOpen} bind:only={memoryOnly} />
<AllowedSheet bind:open={allowedOpen} />
<ImageViewer bind:open={viewerOpen} src={viewerSrc} name={viewerName} />
<VoiceMode bind:open={voiceOpen} demo={voiceDemo} onclose={() => (voiceDemo = false)} />
<ModelSheet bind:open={modelOpen} data={models} error={modelsError} selected={chat.model} {status} onselect={selectModel} onretry={() => getModels(true)} />
<AttachSheet
  bind:open={attachOpen}
  {canScreen}
  {canCamera}
  left={4 - imgCount}
  onscreen={attachScreen}
  oncamera={attachCamera}
  onfiles={attachFiles}
  oncontext={(a) => {
    attachOpen = false;
    atts = [...atts, a];
  }}
  {lastScreen}
  {capturing}
/>

<Sheet bind:open={shareHelpOpen} title="Share to the Assistant" detents={['auto', 'large']}>
  <div class="share-help">
    {#snippet iosSteps()}
      <ListGroup header="iPhone and iPad" footer="iOS doesn’t let web apps appear in the Share menu, so a Shortcut does the hand-off. The same Shortcut works from Siri and the Action button.">
        <ol class="steps">
          <li><span class="n">1</span><span>In <b>Shortcuts</b>, make a new shortcut and turn on <b>Show in Share Sheet</b> (accepts Text and URLs).</span></li>
          <li><span class="n">2</span><span>Add <b>URL Encode</b> on the Shortcut Input.</span></li>
          <li><span class="n">3</span><span>Add <b>Open URLs</b> with this link, followed by the encoded text:</span></li>
        </ol>
        <div class="url-row">
          <code>{askUrl}</code>
          <Button size="sm" variant="gray" icon="copy" onclick={copyAskUrl}>Copy</Button>
        </div>
      </ListGroup>
    {/snippet}
    {#snippet otherSteps()}
      <ListGroup header="Android and computers" footer="Text and links open in a new chat with your words ready to send. Add a question first if you like.">
        <ol class="steps">
          <li><span class="n">1</span><span>Install AlwaysOn from the browser menu (<b>Install app</b> or <b>Add to Home screen</b>).</span></li>
          <li><span class="n">2</span><span>In any app, tap <b>Share</b> and pick <b>AlwaysOn</b>.</span></li>
        </ol>
      </ListGroup>
    {/snippet}
    {#if isIOS}{@render iosSteps()}{@render otherSteps()}{:else}{@render otherSteps()}{@render iosSteps()}{/if}
  </div>
</Sheet>

<Sheet bind:open={scheduleOpen} title="Schedule prompt" subtitle={scheduleFor?.title} detents={['auto']}>
  <div class="sheet-form">
    <label class="row-field">
      <span>Time</span>
      <input class="field time" type="time" bind:value={schedTime} required />
    </label>
    <Segmented
      label="Repeat"
      options={[
        { value: 'daily', label: 'Every day' },
        { value: 'weekdays', label: 'Weekdays' },
      ]}
      bind:value={schedDays}
    />
    <p class="foot-note"><Icon name="automation" size={14} />Runs as an automation on {pcName}. You’ll get a notification each time it runs.</p>
    <Button variant="filled" full icon="clock" loading={scheduling} disabled={!schedTime} haptic={false} onclick={saveSchedule}>{scheduleFor?.schedule ? 'Update schedule' : 'Schedule'}</Button>
    {#if scheduleFor?.schedule}
      <Button variant="plain" full onclick={removeSchedule}>Turn off schedule</Button>
    {/if}
  </div>
</Sheet>

<style>
  .root {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  :global(.as-page > .nav) {
    padding-top: calc(var(--safe-top) + var(--kb-top, 0px)) !important;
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

  /* ----- top bar (overlays Page's compact nav, which supplies the shared blurred material + hairline when scrolled) ----- */
  .topbar {
    position: absolute;
    top: var(--kb-top, 0px);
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
    position: relative;
    pointer-events: auto;
  }
  /* Solid header bar above the scroller (no blur/bleed at the top on iOS). */
  .topbar::before {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--bg-grouped);
    box-shadow: 0 0.5px 0 transparent;
    transition: box-shadow var(--dur-fast) var(--ease-out);
    pointer-events: none;
  }
  .topbar.solid::before {
    box-shadow: 0 0.5px 0 var(--separator);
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
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  .tb-btn:active {
    opacity: 0.45;
  }
  .tb-dot {
    position: absolute;
    top: 10px;
    right: 10px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  /* a reply is streaming: the only time the dot moves */
  .tb-dot.live {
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
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  /* models still loading and nothing remembered yet: a quiet placeholder, never a generic label.
     Only rendered while the request is in flight (an error falls back to the model id). */
  .pill-shimmer {
    width: 92px;
    height: 14px;
    border-radius: 7px;
    background: linear-gradient(90deg, var(--fill-3) 25%, var(--fill-2) 50%, var(--fill-3) 75%);
    background-size: 200% 100%;
    animation: ao-shimmer 1.4s ease-in-out infinite;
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
    justify-content: safe center;
    text-align: center;
    min-height: calc(100dvh - var(--safe-top) - var(--nav-h) - var(--tabbar-space) - var(--dock) - 8px);
    padding: 0 0 12px;
  }
  /* the mark: a flat tinted sparkle that scales in once (no gradients, nothing looping) */
  .mark {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 11px;
    margin-bottom: 8px;
    background: var(--accent-soft);
    color: var(--accent);
    animation: mark-in var(--dur-spring) var(--spring-smooth) both;
  }
  @keyframes mark-in {
    from {
      transform: scale(0.95);
      opacity: 0;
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
    margin-top: 3px;
    color: var(--label-2);
    font-size: var(--fs-body);
    animation: ao-rise-in var(--dur-ui) var(--ease-out) 80ms both;
  }
  /* status chips: one row that scrolls sideways, fading at the edges */
  .chips {
    display: flex;
    flex-wrap: nowrap;
    justify-content: safe center;
    gap: 6px;
    align-self: stretch;
    margin: 8px calc(-1 * var(--margin-r)) 0 calc(-1 * var(--margin));
    padding: 7px var(--margin-r) 7px var(--margin);
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    animation: ao-fade-in var(--dur-ui) var(--ease-out) 120ms both;
  }
  /* overflowing: the trailing edge fades (a firm ~36pt ramp, clear at the very edge) so the row reads as
     scrollable, not cut off; the leading edge fades too once scrolled, and the trailing fade goes away at the end */
  .chips.over {
    -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 44px), transparent calc(100% - 8px));
    mask-image: linear-gradient(90deg, #000 calc(100% - 44px), transparent calc(100% - 8px));
  }
  .chips.over.scrolled {
    -webkit-mask-image: linear-gradient(90deg, transparent 8px, #000 44px, #000 calc(100% - 44px), transparent calc(100% - 8px));
    mask-image: linear-gradient(90deg, transparent 8px, #000 44px, #000 calc(100% - 44px), transparent calc(100% - 8px));
  }
  .chips.over.scrolled.end {
    -webkit-mask-image: linear-gradient(90deg, transparent 8px, #000 44px);
    mask-image: linear-gradient(90deg, transparent 8px, #000 44px);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.as-chip) {
    position: relative;
    flex: none;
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
    white-space: nowrap;
  }
  /* 44pt hit area around the 30pt chip */
  .chips :global(.as-chip::before) {
    content: '';
    position: absolute;
    inset: -7px -3px;
  }
  .chips :global(.as-chip svg) {
    color: var(--label-3);
  }
  .chips :global(.as-chip.good svg) {
    color: var(--good);
  }
  .chips :global(.as-chip.warn svg) {
    color: var(--warn);
  }
  .chips :global(.as-chip.bad svg) {
    color: var(--bad);
  }
  .chips :global(.as-chip.bad) {
    color: var(--bad);
    background: var(--bad-bg);
  }

  /* ----- tiles (global: ContextMenu lifts a copy of the tile into a portal) ----- */
  :global(.as-tile) {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    width: 100%;
    height: 100%;
    min-height: 88px;
    padding: 12px 14px;
    border-radius: var(--r-card);
    background: var(--surface);
    text-align: left;
  }
  :global(.as-tile .t-ic) {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    margin-bottom: 3px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  :global(.as-tile .t-ic.good) {
    background: var(--good-bg);
    color: var(--good);
  }
  :global(.as-tile .t-ic.warn) {
    background: var(--warn-bg);
    color: var(--warn);
  }
  :global(.as-tile .t-ic.bad) {
    background: var(--bad-bg);
    color: var(--bad);
  }
  :global(.as-tile .t-ic.cool) {
    background: var(--fill-3);
    color: var(--cool);
  }
  :global(.as-tile .t-pin) {
    position: absolute;
    top: 12px;
    right: 12px;
    color: var(--label-3);
  }
  :global(.as-tile .t-title) {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    line-height: 1.25;
    color: var(--label);
  }
  /* the glyph sits on the first line of a two-line hint instead of floating between the lines */
  :global(.as-tile .t-hint) {
    display: inline-flex;
    align-items: flex-start;
    gap: 4px;
    font-size: var(--fs-caption1);
    color: var(--label-2);
    line-height: 1.3;
  }
  :global(.as-tile .t-hint svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }
  :global(.as-tile .t-hint.act svg) {
    color: var(--accent);
  }

  /* proactive insight: full width, a flat severity tint (fill only, like iOS), three lines max with a one-tap fix */
  .insight {
    align-self: stretch;
    width: auto;
    height: auto;
    min-height: 0;
    margin-top: 6px;
    background: color-mix(in oklab, var(--warn) 10%, var(--surface));
    animation: ao-rise-in var(--dur-spring) var(--spring-smooth) 140ms both;
  }
  .insight.bad {
    background: color-mix(in oklab, var(--bad) 10%, var(--surface));
  }
  /* within spec: a plain card (the accent icon carries the hue); only real alerts get the warm wash */
  .insight.suggestion,
  .insight.info {
    background: var(--surface);
  }
  /* after the fix: the same card, now the result (a crossfade, nothing slides) */
  .insight.resolved {
    background: color-mix(in oklab, var(--good) 10%, var(--surface));
    animation: ao-fade-in var(--dur-ui) var(--ease-out) both;
  }
  .insight.resolved .in-head {
    margin-bottom: 0;
  }
  .in-sub {
    color: var(--label-2);
    font-size: var(--fs-footnote);
    line-height: 1.3;
  }
  .in-undo {
    position: relative;
    flex: none;
    height: 30px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .in-undo::before {
    content: '';
    position: absolute;
    inset: -7px -2px;
  }
  .in-undo:active {
    opacity: 0.5;
  }
  .in-undo:disabled {
    opacity: 0.5;
  }
  /* trailing ✕: a small grey disc with a 44pt hit area */
  .in-head :global(.cm-host) {
    margin-left: auto;
    flex: none;
    align-self: flex-start;
  }
  .in-x {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 24px;
    height: 24px;
    margin: -2px -4px 0 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .resolved .in-x {
    margin: 0 -4px 0 0;
    align-self: center;
  }
  .in-x::before {
    content: '';
    position: absolute;
    inset: -10px;
  }
  .in-x:active {
    opacity: 0.5;
  }
  .in-head {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    margin-bottom: 4px;
  }
  .in-head .t-ic {
    margin-bottom: 0;
  }
  .in-ttl {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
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
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .in-body.open {
    display: block;
    -webkit-line-clamp: unset;
    line-clamp: none;
  }
  .in-more {
    position: relative;
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .in-more::before {
    content: '';
    position: absolute;
    inset: -12px -10px;
  }
  .in-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    width: 100%;
    margin-top: 6px;
  }
  .in-confirm {
    flex: 1 1 100%;
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium, 500);
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  .in-row {
    display: flex;
    gap: 8px;
  }
  .in-cta {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .in-cta::before {
    content: '';
    position: absolute;
    inset: -12px -8px;
  }
  .in-cta:disabled {
    opacity: 0.4;
  }

  .tiles-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    align-self: stretch;
    margin: 12px 2px 6px;
  }
  .tiles-head h3 {
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .shuffle {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .shuffle::before {
    content: '';
    position: absolute;
    inset: -13px -10px;
  }
  .shuffle:active {
    opacity: 0.45;
  }
  .shuffle:disabled {
    opacity: 0.4;
  }
  .tiles {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    width: 100%;
    transition: opacity 150ms var(--ease-out);
  }
  @media (min-width: 640px) {
    .tiles {
      grid-template-columns: 1fr 1fr 1fr;
    }
  }
  /* entrance stagger: first mount only (Shuffle crossfades the grid instead) */
  .tiles.intro > :global(.cm-host) {
    animation: ao-rise-in var(--dur-spring) var(--spring-smooth) both;
  }
  .tiles.intro > :global(.cm-host:nth-child(2)) {
    animation-delay: 40ms;
  }
  .tiles.intro > :global(.cm-host:nth-child(3)) {
    animation-delay: 80ms;
  }
  .tiles.intro > :global(.cm-host:nth-child(4)) {
    animation-delay: 120ms;
  }
  .tiles.intro > :global(.cm-host:nth-child(5)) {
    animation-delay: 160ms;
  }
  .tiles.intro > :global(.cm-host:nth-child(n + 6)) {
    animation-delay: 200ms;
  }
  .tiles.fading {
    opacity: 0;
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
  /* typed while the PC was away: waits here, sent on reconnect */
  .queued {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    animation: ao-rise-in var(--dur-spring) var(--spring-smooth) both;
  }
  .q-bubble {
    max-width: min(82vw, 560px);
    padding: 10px 15px;
    border-radius: 21px 21px 7px 21px;
    background: var(--fill-2);
    color: var(--label);
    font-size: var(--fs-body);
    line-height: 1.4;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    opacity: 0.6;
  }
  .q-meta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .q-cancel {
    position: relative;
    margin-left: 6px;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .q-cancel::before {
    content: '';
    position: absolute;
    inset: -14px -8px;
  }

  /* ----- composer dock ----- */
  /* parked at the bottom and lifted with a transform (above the tab bar or the keyboard): GPU-only motion */
  .dock {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(var(--tabbar-bottom) + 2px);
    z-index: calc(var(--z-tabbar) - 1);
    max-width: calc(760px + var(--margin) + var(--margin-r));
    margin: 0 auto;
    padding: 0 var(--margin-r) 0 var(--margin);
    display: flex;
    align-items: flex-end;
    gap: 8px;
    transition: transform var(--dur-spring) var(--spring-smooth);
  }
  /* promoted to its own layer only while it's lifting (keyboard / tab bar), not for the page's lifetime */
  .dock.moving {
    will-change: transform;
  }
  .dock-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    container: dock / inline-size;
  }
  .dock-main > :global(*:last-child) {
    align-self: stretch;
  }
  /* scrim: replies fade out behind the composer (and the dictation panel) instead of showing through */
  .dock::before {
    content: '';
    position: absolute;
    left: calc(50% - 50vw);
    right: calc(50% - 50vw);
    top: -36px;
    bottom: -240px;
    z-index: -1;
    background: linear-gradient(to bottom, color-mix(in oklab, var(--bg) 0%, transparent), color-mix(in oklab, var(--bg) 92%, transparent) 30px, var(--bg) 52px);
    pointer-events: none;
  }
  .dock.dictating::before {
    top: -56px;
  }
  /* minimized tab bar (iOS 26): a glass capsule with the current tab's icon brings the tabs back */
  .tabs-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    width: 60px;
    height: 48px;
    margin-bottom: 2px;
    border-radius: var(--r-pill);
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(20px) saturate(1.8);
    backdrop-filter: blur(20px) saturate(1.8);
    box-shadow:
      var(--shadow-float),
      inset 0 0 0 0.5px var(--hairline);
    color: var(--accent);
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .tabs-btn :global(svg:last-child) {
    color: var(--label-3);
  }
  .tabs-btn:active {
    transform: scale(0.92);
  }
  /* "what's this error?" → the screen, one tap away */
  .deictic {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    margin-left: 4px;
    padding: 0 13px;
    border-radius: var(--r-pill);
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(20px) saturate(1.8);
    backdrop-filter: blur(20px) saturate(1.8);
    box-shadow:
      var(--shadow-float),
      inset 0 0 0 0.5px var(--hairline);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    animation: ao-rise-in var(--dur-spring) var(--spring-smooth) both;
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .deictic:active {
    transform: scale(0.95);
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
    /* thick material (not the regular one): it floats over body text, so it must read as a control */
    background: var(--material-solid);
    -webkit-backdrop-filter: saturate(180%) blur(20px);
    backdrop-filter: saturate(180%) blur(20px);
    box-shadow: var(--shadow-float);
    border: 0.5px solid var(--separator);
    animation: ao-fade-in var(--dur-ui) var(--ease-out) both;
    transition: transform var(--dur-spring) var(--spring-smooth);
  }

  /* ----- share help ----- */
  .share-help {
    padding: 4px 0 8px;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 6px 16px;
  }
  .steps li {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 8px 0;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label);
  }
  .steps li + li {
    border-top: 0.5px solid var(--separator);
  }
  .steps .n {
    display: grid;
    place-items: center;
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
  }
  .steps b {
    font-weight: var(--w-semibold);
  }
  .url-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 16px 12px;
    padding: 8px 8px 8px 12px;
    border-radius: var(--r-control);
    background: var(--fill-3);
  }
  .url-row code {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }

  /* ----- sheets ----- */
  .sheet-form {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 4px 0 8px;
  }
  .field {
    width: 100%;
    height: 48px;
    padding: 0 14px;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-body);
  }
  .row-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .field.time {
    width: auto;
    min-width: 132px;
    font-variant-numeric: tabular-nums;
  }
  .foot-note {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .foot-note :global(svg) {
    flex: none;
    margin-top: 1px;
  }

  /* Tab bar out of the way while typing / dictating / reading a chat (page-scoped until TabBar grows a hide API) */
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
  :global([data-motion='reduce']) .hero :global(.cm-host),
  :global([data-motion='reduce']) .fab,
  :global([data-motion='reduce']) .tabs-btn,
  :global([data-motion='reduce']) .deictic,
  :global([data-motion='reduce']) .queued,
  :global([data-motion='reduce']) .banner {
    animation: none !important;
  }
  :global([data-motion='reduce']) .dock,
  :global([data-motion='reduce']) .fab,
  :global([data-motion='reduce']) .tiles,
  :global(html[data-motion='reduce'][data-ao-tabs] .tabbar) {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .mark,
    .insight,
    .tiles.intro > :global(.cm-host),
    .tabs-btn,
    .deictic {
      animation: none !important;
    }
    .dock {
      transition: none;
    }
  }
</style>
