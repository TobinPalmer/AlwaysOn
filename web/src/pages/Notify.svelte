<script lang="ts" module>
  import type { Mode } from './everyday/send';
  // drafts survive leaving and coming back to the page
  const draft = {
    mode: 'notify' as Mode,
    title: '',
    body: '',
    speak: '',
    url: '',
    clip: '',
    attn: '',
    rate: 0,
    voice: null as string | null,
    replies: [] as string[],
    attnVol: 1,
    dest: 'desktop' as 'desktop' | 'clipboard',
  };
</script>

<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { AudioState, TtsVoices } from '$lib/types/desktop';
  import type { FileRoots } from '$lib/types/system';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { api } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { on, topic } from '$lib/core/live.svelte.js';
  import { caps, session } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Glyph from './everyday/Glyph.svelte';
  import ModePicker from './everyday/notify/ModePicker.svelte';
  import PhraseChips from './everyday/notify/PhraseChips.svelte';
  import ScheduleSheet from './everyday/notify/ScheduleSheet.svelte';
  import VoiceSheet from './everyday/notify/VoiceSheet.svelte';
  import Desk, { type DeskFile, type DeskToast } from './everyday/notify/Desk.svelte';
  import {
    MAX_REPLIES, MODES, REPLY_PRESETS, cleanRewrite, filesLine, fmtBytes, isMode, modeMeta, newId, parseLink, recentLine,
    speakSeconds, splitDraft, withSend, type ModeMeta, type Sent,
  } from './everyday/send';
  import {
    addHistory, clearHistory, hasReplies, hasSchedule, loadHistory, loadLocal, loadScheduled, removeHistory, restoreHistory,
    saveLocal, schedule, unschedule, type Scheduled,
  } from './everyday/notify/history';
  import { deviceName } from './everyday/wx';

  let { params }: PageProps = $props();

  const pcName = $derived(session.info?.name || session.info?.hostname || 'your PC');
  const aiOn = $derived(!caps.known || caps.has('ai'));
  const avail = (m: ModeMeta) => !m.cap || !caps.known || m.cap.some((c) => caps.has(c));
  /** "iPhone" — recorded on each send so other phones can tell who sent it */
  const myDevice = deviceName().replace(/^This /, '').replace(/^phone$/, 'Phone').replace(/^device$/, 'Phone');

  // ---------------------------------------------------------------- composer state
  // deep-link ?mode= seeds the initial mode once (each navigation mounts a fresh page)
  const initialMode = untrack(() => params.mode);
  let mode = $state<Mode>(isMode(initialMode) ? initialMode : draft.mode);
  let title = $state(draft.title);
  let body = $state(draft.body);
  let speakText = $state(draft.speak);
  let url = $state(draft.url);
  let clip = $state(draft.clip);
  let attn = $state(draft.attn);
  let rate = $state(draft.rate);
  let voice = $state<string | null>(draft.voice);
  let replies = $state<string[]>(draft.replies);
  let attnVol = $state(draft.attnVol);
  let dest = $state<'desktop' | 'clipboard'>(draft.dest);
  $effect(() => {
    Object.assign(draft, { mode, title, body, speak: speakText, url, clip, attn, rate, voice, replies, attnVol, dest });
  });

  const meta = $derived(modeMeta(mode));
  const ok = $derived(avail(meta));
  const link = $derived(parseLink(url));
  const text = $derived(
    mode === 'notify' ? body : mode === 'speak' ? speakText : mode === 'clip' ? clip : mode === 'attention' ? attn : mode === 'link' ? url : '',
  );
  const repliesOn = $derived(hasReplies());
  const canSchedule = $derived(hasSchedule() && (mode === 'notify' || mode === 'speak' || mode === 'attention'));

  function setText(v: string) {
    if (mode === 'notify') body = v;
    else if (mode === 'speak') speakText = v;
    else if (mode === 'clip') clip = v;
    else if (mode === 'attention') attn = v;
    else if (mode === 'link') url = v;
  }

  function pickMode(m: ModeMeta) {
    if (m.id === mode) return;
    stopRewrite();
    mode = m.id;
  }

  // ---------------------------------------------------------------- history (server when the agent keeps it)
  let sends = $state<Sent[]>(loadLocal());
  let server = $state(false);
  let histLoading = $state(true);
  let scheduled = $state<Scheduled[] | null>(null);

  async function loadAll() {
    const [h, s] = await Promise.allSettled([loadHistory(), loadScheduled()]);
    if (h.status === 'fulfilled') (sends = h.value.list), (server = h.value.server);
    if (s.status === 'fulfilled') scheduled = s.value;
    histLoading = false;
  }

  function remember(s: Sent) {
    sends = withSend(sends, s);
    saveLocal(sends);
    void addHistory(s, server).then((saved) => {
      sends = sends.map((x) => (x.id === s.id ? { ...saved, reply: saved.reply ?? x.reply } : x));
      saveLocal(sends);
    });
  }

  // ---------------------------------------------------------------- live preview + replies
  let delivered = $state<DeskToast | null>(null);
  let awaiting = $state<string | null>(null);
  let replied = $state<string | null>(null);
  let arrival = $state(0);
  const liveToast = $derived<DeskToast>({ title, body, actions: repliesOn ? replies : [] });
  // typing a new message clears the "delivered" state of the last one
  $effect(() => {
    void title;
    void body;
    void replies.length;
    untrack(() => {
      if (delivered && (title || body)) (delivered = null), (replied = null);
    });
  });

  interface ReplyEvent {
    id: string;
    reply: string;
    at_ms: number;
    by?: string | null;
  }
  const offReply = on<ReplyEvent>('notify.reply', (d) => {
    if (!d?.id) return;
    sends = sends.map((s) => (s.id === d.id ? { ...s, reply: { text: d.reply, at: d.at_ms, by: d.by ?? undefined } } : s));
    saveLocal(sends);
    if (d.id === awaiting) {
      replied = d.reply;
      awaiting = null;
    }
    haptic('success');
    toast.success(`${d.by ?? pcName} replied “${d.reply}”`, { icon: 'check-circle' });
  });

  function toggleReply(r: string) {
    if (replies.includes(r)) replies = replies.filter((x) => x !== r);
    else if (replies.length >= MAX_REPLIES) return void toast.show(`Up to ${MAX_REPLIES} replies fit on a notification`);
    else replies = [...replies, r];
  }

  // ---------------------------------------------------------------- sending
  let busy = $state(false);
  let sent = $state(false);
  let sentTimer: ReturnType<typeof setTimeout> | undefined;

  async function deliver(s: Sent): Promise<string | null> {
    if (s.mode === 'notify') {
      const r = await api.post<{ ok: boolean; id?: string }>('/notify', {
        title: s.title?.trim() || undefined,
        body: s.text.trim() || undefined,
        actions: s.actions?.length ? s.actions : undefined,
      });
      return r?.id ?? null;
    }
    if (s.mode === 'speak') await api.post('/speak', { text: s.text.trim(), rate: s.rate ?? 0, voice: s.voice || undefined });
    else if (s.mode === 'link') await api.post('/open-url', { url: s.text });
    else if (s.mode === 'clip') await api.post('/clipboard', { text: s.text });
    return null;
  }

  function compose(): Sent | null {
    const base = { id: newId(), device: myDevice, at: Date.now() };
    if (mode === 'notify') return { ...base, mode, title: title.trim() || undefined, text: body, actions: repliesOn && replies.length ? [...replies] : undefined };
    if (mode === 'speak') return { ...base, mode, text: speakText, rate, voice: voice ?? undefined };
    if (mode === 'link') return link?.ok ? { ...base, mode, text: link.url } : null;
    if (mode === 'clip') return { ...base, mode, text: clip };
    return null;
  }

  // drop: files picked on this phone (declared early, canSend reads them)
  let files = $state<File[]>([]);
  const isImage = (f: File | undefined) => !!f && /^image\/(png|jpe?g|webp|gif)$/i.test(f.type);

  const canSend = $derived(
    ok &&
      (mode === 'notify'
        ? !!(title.trim() || body.trim())
        : mode === 'link'
          ? !!link?.ok
          : mode === 'drop'
            ? files.length > 0 && (dest === 'desktop' || isImage(files[0]))
            : mode === 'attention'
              ? true
              : !!text.trim()),
  );

  async function send() {
    if (!canSend || busy) return;
    if (mode === 'drop') return dropFiles();
    if (mode === 'attention') return getAttention();
    const s = compose();
    if (!s) return;
    busy = true;
    stopRewrite();
    try {
      const id = await deliver(s);
      if (id) s.id = id;
      haptic('success');
      remember(s);
      if (s.mode === 'notify') {
        delivered = { title: s.title ?? '', body: s.text, actions: s.actions ?? [] };
        replied = null;
        awaiting = s.actions?.length ? s.id : null;
        arrival++;
        title = '';
        body = '';
      } else setText('');
      flashSent();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  function flashSent() {
    sent = true;
    clearTimeout(sentTimer);
    sentTimer = setTimeout(() => (sent = false), 1600);
  }

  let resending = $state<string | null>(null);
  async function sendAgain(s: Sent) {
    const m = modeMeta(s.mode);
    if (!avail(m)) return void toast.warning(m.missing);
    if (s.mode === 'drop') return void reuse(s);
    resending = s.id;
    try {
      const again: Sent = { ...s, id: newId(), reply: null, device: myDevice, at: Date.now() };
      const id = await deliver(again);
      if (id) again.id = id;
      haptic('success');
      remember(again);
      if (again.mode === 'notify' && again.actions?.length) awaiting = again.id;
      toast.success(s.mode === 'clip' ? 'Copied to PC again' : s.mode === 'link' ? 'Opened on PC' : s.mode === 'speak' ? 'Speaking on PC' : 'Notification sent');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      resending = null;
    }
  }

  async function reuse(s: Sent) {
    stopRewrite();
    mode = s.mode;
    if (s.mode === 'notify') (title = s.title ?? ''), (body = s.text), (replies = s.actions?.slice(0, MAX_REPLIES) ?? replies);
    else if (s.mode === 'speak') (speakText = s.text), (rate = s.rate ?? 0), (voice = s.voice ?? voice);
    else if (s.mode === 'link') url = s.text;
    else if (s.mode === 'clip') clip = s.text;
    else if (s.mode === 'drop') {
      dest = s.dest ?? 'desktop';
      await tick();
      return pickFiles();
    }
    await tick();
    scroller()?.scrollTo({ top: 0, behavior: 'smooth' });
    focusField();
  }

  function removeSend(s: Sent) {
    const prev = sends;
    sends = sends.filter((x) => x.id !== s.id);
    saveLocal(sends);
    removeHistory(s.id, server).catch(() => {});
    toast.undo('Removed', () => {
      sends = prev;
      saveLocal(prev);
      void addHistory(s, server);
    });
  }

  function clearSends() {
    const prev = sends;
    sends = [];
    saveLocal([]);
    clearHistory(server).catch((e) => toast.error(e));
    toast.undo('History cleared', () => {
      sends = prev;
      saveLocal(prev);
      void restoreHistory(prev, server);
    });
  }

  const rowMenu = (s: Sent): MenuItem[] => [
    ...(s.mode === 'drop' ? [] : [{ label: 'Send Again', icon: 'send' as const, run: () => sendAgain(s) }]),
    { label: s.mode === 'drop' ? 'Send More Files' : 'Edit & Resend', icon: 'edit', run: () => reuse(s) },
    ...(s.mode !== 'drop' && s.mode !== 'link' ? [{ label: 'Copy Text', icon: 'copy' as const, run: () => copyText(s.text) }] : []),
    { label: 'Remove', icon: 'trash', destructive: true, run: () => removeSend(s) },
  ];
  async function copyText(t: string) {
    try {
      await navigator.clipboard.writeText(t);
      haptic('light');
      toast.success('Copied');
    } catch {
      toast.show(t);
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
  }

  // ---------------------------------------------------------------- schedule
  let schedOpen = $state(false);
  const schedSummary = $derived(
    `${meta.noun} · ${(mode === 'notify' ? [title.trim(), body.trim()].filter(Boolean).join(' — ') : text.trim()) || (mode === 'attention' ? 'Over here!' : '')}`,
  );
  async function confirmSchedule(at: number) {
    const s = compose();
    const item =
      mode === 'attention'
        ? { at, mode: 'attention' as const, text: attn.trim() || 'Over here!', device: myDevice }
        : s && s.mode !== 'drop'
          ? { at, mode: s.mode, title: s.title, text: s.text, rate: s.rate, voice: s.voice, actions: s.actions, device: myDevice }
          : null;
    if (!item) return;
    try {
      const r = await schedule(item);
      scheduled = [...(scheduled ?? []), r].sort((a, b) => a.at - b.at);
      haptic('success');
      toast.success(`Scheduled for ${when(r.at)}`, { icon: 'clock' });
      if (mode === 'notify') (title = ''), (body = '');
      else setText('');
    } catch (e) {
      haptic('error');
      toast.error(e);
      throw e;
    }
  }
  function cancelScheduled(s: Scheduled) {
    const prev = scheduled ?? [];
    scheduled = prev.filter((x) => x.id !== s.id);
    haptic('light');
    unschedule(s.id).catch((e) => {
      scheduled = prev;
      toast.error(e);
    });
    toast.undo('Scheduled send cancelled', async () => {
      try {
        const { id: _id, ...rest } = s;
        const r = await schedule(rest);
        scheduled = [...(scheduled ?? []), r].sort((a, b) => a.at - b.at);
      } catch (e) {
        toast.error(e);
      }
    });
  }
  function when(t: number) {
    const d = new Date(t);
    const today = new Date();
    const tm = new Date(today);
    tm.setDate(tm.getDate() + 1);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return `today at ${time}`;
    if (d.toDateString() === tm.toDateString()) return `tomorrow at ${time}`;
    return `${d.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
  }

  // ---------------------------------------------------------------- fields
  let root = $state<HTMLElement>();
  const scroller = () => root?.closest<HTMLElement>('[data-page-scroller]') ?? null;
  function focusField() {
    root?.querySelector<HTMLElement>('[data-main]')?.focus({ preventScroll: true });
  }

  function autosize(node: HTMLTextAreaElement, _v: string) {
    const fit = () => {
      node.style.height = 'auto';
      node.style.height = `${node.scrollHeight}px`;
    };
    requestAnimationFrame(fit);
    return { update: () => requestAnimationFrame(fit) };
  }

  const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;
  async function paste() {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!t) return void toast.show('Your clipboard is empty');
      haptic('light');
      if (mode === 'link') url = t;
      else setText(text ? `${text.replace(/\s+$/, '')}\n${t}` : t);
    } catch {
      toast.warning('Allow clipboard access to paste');
    }
  }

  const LINKS = [
    { label: 'YouTube', url: 'youtube.com' },
    { label: 'Spotify', url: 'spotify:' },
    { label: 'Gmail', url: 'mail.google.com' },
    { label: 'Sound Settings', url: 'ms-settings:sound' },
    { label: 'Windows Update', url: 'ms-settings:windowsupdate' },
  ];

  // ---------------------------------------------------------------- PC clipboard (what's on it now)
  interface ClipTopic {
    changed_ms: number;
    latest: { kind: 'text' | 'image'; preview: string | null; width: number | null; height: number | null } | null;
  }
  const pcClip = topic<ClipTopic>('clipboard');
  const pcClipLatest = $derived(mode === 'clip' ? (pcClip.value?.latest ?? null) : null);

  // ---------------------------------------------------------------- AI: draft from intent + rewrite
  const STYLES = [
    { id: 'friendly', label: 'Friendlier', q: 'Rewrite this message to sound warmer and friendlier. Keep it short. Reply with only the rewritten message.' },
    { id: 'shorter', label: 'Shorter', q: 'Make this message as short as possible while keeping its meaning. Reply with only the rewritten message.' },
    { id: 'fix', label: 'Fix Typos', q: 'Fix spelling, grammar and punctuation without changing the wording otherwise. Reply with only the corrected message.' },
  ] as const;
  let rewriting = $state<string | null>(null);
  let rwCtl: AbortController | null = null;

  function stopRewrite() {
    rwCtl?.abort();
    rwCtl = null;
    rewriting = null;
  }

  /** "dinner in 10" → a finished notification (title + message) or something nice to say out loud */
  async function writeIt() {
    if (rewriting || !text.trim()) return;
    const intent = text.trim();
    const m = mode;
    const before = { title, body: text };
    const wantTitle = m === 'notify' && !title.trim();
    rwCtl = new AbortController();
    const ctl = rwCtl;
    rewriting = 'draft';
    let out = '';
    try {
      const q =
        m === 'notify'
          ? `Turn this into a short desktop notification for someone at my PC: "${intent}". ${wantTitle ? 'Line 1: a title of at most 4 words. Line 2: the message, one friendly sentence.' : 'Reply with only the message, one friendly sentence.'}`
          : `Turn this into one short, friendly sentence my PC will say out loud to whoever is nearby: "${intent}". Reply with only the sentence.`;
      for await (const piece of ask(q, { topic: 'notify.draft', title: 'Send to PC', data: { intent, mode: m } }, ctl.signal)) {
        if (ctl.signal.aborted) return;
        out += piece;
        const d = splitDraft(out, wantTitle);
        setText(d.body || cleanRewrite(out));
      }
      const d = splitDraft(out, wantTitle);
      if (!d.body) return void setText(before.body);
      if (wantTitle && d.title) title = d.title;
      setText(d.body);
      haptic('light');
      toast.undo('Written for you', () => {
        if (mode !== m) return;
        title = before.title;
        setText(before.body);
      });
    } catch (e) {
      if (!ctl.signal.aborted) {
        setText(before.body);
        toast.error(e);
      }
    } finally {
      if (rwCtl === ctl) (rwCtl = null), (rewriting = null);
    }
  }

  async function rewrite(st: (typeof STYLES)[number]) {
    if (rewriting || !text.trim()) return;
    const before = text;
    const m = mode;
    rwCtl = new AbortController();
    const ctl = rwCtl;
    rewriting = st.id;
    let out = '';
    try {
      for await (const piece of ask(st.q, { topic: 'notify', title: 'Send to PC', data: { text: before, mode: m, style: st.id } }, ctl.signal)) {
        if (ctl.signal.aborted) return;
        out += piece;
        setText(cleanRewrite(out));
      }
      const final = cleanRewrite(out);
      if (!final) return void setText(before);
      setText(final);
      if (final !== before) {
        haptic('light');
        toast.undo('Rewritten', () => {
          if (mode === m) setText(before);
        });
      }
    } catch (e) {
      if (!ctl.signal.aborted) {
        setText(before);
        toast.error(e);
      }
    } finally {
      if (rwCtl === ctl) (rwCtl = null), (rewriting = null);
    }
  }

  // ---------------------------------------------------------------- PC volume + voice (speak)
  let audio = $state<AudioState | null>(null);
  const audioOn = $derived(!caps.known || caps.has('audio'));
  $effect(() => {
    if ((mode === 'speak' || mode === 'attention') && audioOn && !audio) untrack(loadAudio);
  });
  async function loadAudio() {
    try {
      audio = await api.get<AudioState>('/audio', { timeoutMs: 6000 });
    } catch {
      /* the slider just stays hidden */
    }
  }
  let volTimer: ReturnType<typeof setTimeout> | undefined;
  function setVol(v: number, now = false) {
    if (!audio) return;
    audio.volume = v;
    clearTimeout(volTimer);
    volTimer = setTimeout(() => api.post('/audio/volume', { value: v }).catch((e) => toast.error(e)), now ? 0 : 120);
  }
  async function unmute() {
    if (!audio) return;
    audio.muted = false;
    haptic('light');
    await api.post('/audio/mute', { muted: false }).catch((e) => toast.error(e));
  }

  let voiceOpen = $state(false);
  let voices = $state<TtsVoices | null>(null);
  const voiceLabel = $derived((voice ?? voices?.default ?? 'Default').replace(/^Microsoft\s+/, '').replace(/\s+Desktop$/, ''));

  // ---------------------------------------------------------------- drop (files from this phone)
  let deskFiles = $state<DeskFile[]>([]);
  let landed = $state(0);
  let fileInput = $state<HTMLInputElement>();
  let desktopDir: string | null = null;
  const totalSize = $derived(files.reduce((n, f) => n + f.size, 0));

  function pickFiles() {
    fileInput?.click();
  }
  function onFiles(e: Event) {
    const list = Array.from((e.currentTarget as HTMLInputElement).files ?? []);
    (e.currentTarget as HTMLInputElement).value = '';
    if (!list.length) return;
    revokeThumbs();
    files = list;
    deskFiles = list.map((f) => ({ name: f.name, thumb: f.type.startsWith('image/') ? URL.createObjectURL(f) : null }));
    if (list.length > 1 || !isImage(list[0])) dest = 'desktop';
    haptic('select');
  }
  function revokeThumbs() {
    for (const f of deskFiles) if (f.thumb?.startsWith('blob:')) URL.revokeObjectURL(f.thumb);
  }
  function clearFiles() {
    revokeThumbs();
    files = [];
    deskFiles = [];
  }
  async function desktop(): Promise<string | null> {
    if (desktopDir) return desktopDir;
    try {
      const r = await api.get<FileRoots>('/files/roots', { timeoutMs: 8000 });
      const d = r.quick.find((q) => q.id === 'desktop')?.path ?? (r.home ? `${r.home}${r.separator}Desktop` : null);
      desktopDir = d;
      return d;
    } catch {
      return null;
    }
  }
  const readDataUrl = (f: File) =>
    new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = () => rej(new Error('Couldn’t read that file'));
      r.readAsDataURL(f);
    });

  async function dropFiles() {
    if (!files.length || busy) return;
    busy = true;
    try {
      const names = files.map((f) => f.name);
      if (dest === 'clipboard') {
        await api.post('/clipboard', { image: await readDataUrl(files[0]) }, { timeoutMs: 60000 });
      } else {
        const dir = await desktop();
        if (!dir) throw new Error('Couldn’t find the Desktop folder on your PC');
        const fd = new FormData();
        for (const f of files) fd.append('file', f, f.name);
        await api.post('/files/upload', fd, { query: { dir }, timeoutMs: 0 });
      }
      haptic('success');
      landed++;
      remember({ id: newId(), mode: 'drop', text: filesLine(names), dest, size: totalSize, device: myDevice, at: Date.now() });
      toast.success(dest === 'clipboard' ? `Image copied to ${pcName}’s clipboard` : `${filesLine(names)} on ${pcName}’s desktop`, { icon: 'check-circle' });
      files = [];
      flashSent();
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  // ---------------------------------------------------------------- get attention (POST /find-pc)
  let ringing = $state(false);
  let flashes = $state(0);
  let restoreTo = $state<{ volume: number; muted: boolean } | null>(null);
  let ringTimer: ReturnType<typeof setTimeout> | undefined;
  const ttsOn = $derived(!caps.known || caps.has('tts'));
  const notifyOn = $derived(!caps.known || caps.has('notify'));

  interface FindResult {
    ok: boolean;
    spoke: boolean;
    notified: boolean;
    restore: { volume: number; muted: boolean } | null;
  }
  async function getAttention() {
    busy = true;
    try {
      const r = await api.post<FindResult>('/find-pc', { message: attn.trim() || undefined, volume: attnVol, flash: true }, { timeoutMs: 20000 });
      if (r.restore && !restoreTo) restoreTo = r.restore;
      if (audio) (audio.volume = attnVol), (audio.muted = false);
      haptic('success');
      flashes++;
      ringing = true;
      clearTimeout(ringTimer);
      ringTimer = setTimeout(() => (ringing = false), 9000);
      if (!r.spoke && !r.notified) toast.warning('The volume went up, but your PC couldn’t speak or show a notification');
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  let restoring = $state(false);
  async function restoreVolume() {
    if (!restoreTo) return;
    restoring = true;
    try {
      await api.post('/audio/volume', { value: restoreTo.volume });
      if (restoreTo.muted) await api.post('/audio/mute', { muted: true });
      if (audio) (audio.volume = restoreTo.volume), (audio.muted = restoreTo.muted);
      haptic('light');
      toast.success(`Volume back to ${Math.round(restoreTo.volume * 100)}%${restoreTo.muted ? ', muted' : ''}`);
      restoreTo = null;
      ringing = false;
    } catch (e) {
      toast.error(e);
    } finally {
      restoring = false;
    }
  }

  // ---------------------------------------------------------------- lifecycle
  onMount(() => {
    void loadAll();
    // deep links: ?mode=speak&text=…  ?sheet=voice|schedule
    if (typeof params.text === 'string' && params.text) untrack(() => setText(params.text as string));
    if (params.sheet === 'voice' && mode === 'speak') voiceOpen = true;
    else if (params.sheet === 'schedule' && hasSchedule()) schedOpen = true;
  });
  onDestroy(() => {
    stopRewrite();
    offReply();
    revokeThumbs();
    clearTimeout(sentTimer);
    clearTimeout(ringTimer);
    clearTimeout(volTimer);
  });

  // ---------------------------------------------------------------- recents display
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000);
    return () => clearInterval(t);
  });
  const speakLen = $derived(speakSeconds(speakText, rate));
  const subline = (s: Sent) => {
    const bits: string[] = [modeMeta(s.mode).noun];
    if (s.mode === 'speak' && s.rate) bits.push(s.rate < 0 ? 'Slower' : 'Faster');
    if (s.mode === 'drop') bits.push(s.dest === 'clipboard' ? 'Clipboard' : 'Desktop', ...(s.size ? [fmtBytes(s.size)] : []));
    if (s.device && s.device !== myDevice) bits.push(`from ${s.device}`);
    bits.push(ago(s.at, now));
    return bits.join(' · ');
  };
  const goVerb = $derived(
    sent
      ? mode === 'clip'
        ? 'Copied'
        : mode === 'link'
          ? 'Opened'
          : mode === 'drop'
            ? 'Sent'
            : 'Sent'
      : mode === 'drop' && dest === 'clipboard'
        ? 'Copy to PC Clipboard'
        : meta.verb,
  );
</script>

{#snippet modeIcon(m: ModeMeta, size: number)}
  {#if m.glyph}<Glyph name={m.glyph} {size} stroke={1.9} />{:else if m.icon}<Icon name={m.icon} {size} stroke={1.9} />{/if}
{/snippet}

{#snippet aiChips()}
  <div class="chips" role="group" aria-label="Write with AI">
    <Pressable
      class="chip ai {rewriting === 'draft' ? 'on' : ''}"
      haptic="select"
      disabled={!!rewriting && rewriting !== 'draft'}
      onclick={() => (rewriting === 'draft' ? stopRewrite() : writeIt())}
      label={rewriting === 'draft' ? 'Stop writing' : 'Write it for me'}
    >
      {#if rewriting === 'draft'}<Spinner size={13} />{:else}<Icon name="wand" size={14} stroke={2.1} />{/if}
      <span>Write It</span>
    </Pressable>
    {#each STYLES as st (st.id)}
      <Pressable
        class="chip ai {rewriting === st.id ? 'on' : ''}"
        haptic="select"
        disabled={!!rewriting && rewriting !== st.id}
        onclick={() => (rewriting === st.id ? stopRewrite() : rewrite(st))}
        label={rewriting === st.id ? 'Stop rewriting' : `Rewrite: ${st.label}`}
      >
        {#if rewriting === st.id}<Spinner size={13} />{:else}<Icon name="sparkle" size={14} stroke={2.1} />{/if}
        <span>{st.label}</span>
      </Pressable>
    {/each}
  </div>
{/snippet}

{#snippet goRow()}
  <div class="go" class:split={canSchedule}>
    <Button
      full
      size="lg"
      icon={sent ? 'check' : mode === 'link' ? 'external' : mode === 'clip' || (mode === 'drop' && dest === 'clipboard') ? 'copy' : mode === 'drop' ? 'upload' : 'send'}
      loading={busy}
      disabled={!canSend && !sent}
      onclick={send}
    >
      {goVerb}
    </Button>
    {#if canSchedule}
      <Button size="lg" variant="gray" icon="clock" label="Later" disabled={!canSend} onclick={() => (schedOpen = true)} />
    {/if}
  </div>
{/snippet}

<Page title="Send to PC" subtitle={`To ${pcName}`}>
  <div class="snd" bind:this={root}>
    <ModePicker modes={MODES} value={mode} available={avail} onchange={pickMode} />

    {#if !ok}
      <div class="na surface">
        <EmptyState icon="info" title={`${meta.label} isn’t available`} body={meta.missing} compact />
      </div>
    {:else if mode === 'attention'}
      <!-- ================================================================ get attention -->
      <Desk kind="attention" message={attn} {flashes} {pcName} />
      <div class="comp surface">
        <input
          class="fin url"
          data-main
          bind:value={attn}
          placeholder="Over here!"
          aria-label="What your PC calls out"
          maxlength="200"
          enterkeyhint="done"
          autocomplete="off"
          readonly={!!rewriting}
        />
        <div class="orow vol inset">
          <span class="olb">Volume</span>
          <div class="vsl">
            <Slider variant="line" label="Alert volume" icon={(v) => (v < 0.4 ? 'volume-mute' : 'volume')} step={0.05} value={attnVol} oninput={(v) => (attnVol = Math.max(0.1, v))} />
          </div>
          <span class="vpc t-footnote">{Math.round(attnVol * 100)}%</span>
        </div>
      </div>
      {#if !attn.trim()}
        <div class="pchips"><PhraseChips kind="attention" onpick={(p) => (attn = p)} /></div>
      {:else if aiOn}
        {@render aiChips()}
      {:else}
        <div class="chips-gap"></div>
      {/if}
      <div class="go" class:split={canSchedule}>
        <HoldButton
          full
          tone="warn"
          icon="volume"
          label={ringing ? 'Hold to Call Out Again' : 'Hold to Get Attention'}
          holdingLabel="Keep holding…"
          busy={busy}
          onconfirm={getAttention}
        />
        {#if canSchedule}
          <Button size="lg" variant="gray" icon="clock" label="Later" onclick={() => (schedOpen = true)} />
        {/if}
      </div>
      {#if restoreTo}
        <div class="restore">
          <Button full variant="tinted" size="lg" icon="volume" loading={restoring} onclick={restoreVolume}>
            Restore Volume to {Math.round(restoreTo.volume * 100)}%{restoreTo.muted ? ' and Mute' : ''}
          </Button>
        </div>
      {/if}
      <p class="hint t-footnote">
        {#if ringing}
          {pcName} is at {Math.round(attnVol * 100)}%{ttsOn ? `, calling out “${attn.trim() || 'Over here!'}”` : ''}{notifyOn ? ' with a notification on screen' : ''}.
        {:else}
          Unmutes {pcName}, sets the volume{ttsOn ? ', says your message out loud' : ''}{notifyOn ? ', flashes the screen and shows it as a notification' : ''}. Also handy for finding a misplaced laptop.
        {/if}
      </p>
    {:else if mode === 'drop'}
      <!-- ================================================================ drop files -->
      <Desk kind="drop" files={deskFiles} {dest} {landed} {pcName} />
      <input bind:this={fileInput} type="file" multiple class="sr-file" onchange={onFiles} aria-hidden="true" tabindex="-1" />
      <div class="comp surface">
        {#if files.length}
          <div class="flist">
            {#each files.slice(0, 4) as f, i (f.name + i)}
              <div class="frow">
                <span class="fth" aria-hidden="true">
                  {#if deskFiles[i]?.thumb}<img src={deskFiles[i].thumb} alt="" />{:else}<Icon name="file" size={18} stroke={1.9} />{/if}
                </span>
                <span class="ftx">
                  <span class="ft">{f.name}</span>
                  <span class="fs">{fmtBytes(f.size)}</span>
                </span>
              </div>
            {/each}
            {#if files.length > 4}<p class="fmore t-footnote">and {files.length - 4} more · {fmtBytes(totalSize)} total</p>{/if}
          </div>
          <div class="cfoot">
            <span class="cmeta t-footnote">{files.length} {files.length === 1 ? 'file' : 'files'} · {fmtBytes(totalSize)}</span>
            <span class="facts">
              <Pressable class="cpaste" haptic="tick" onclick={pickFiles} label="Choose different files"><span>Change</span></Pressable>
              <Pressable class="cpaste muted" haptic="tick" onclick={clearFiles} label="Clear files"><span>Clear</span></Pressable>
            </span>
          </div>
        {:else}
          <Pressable class="pick" feedback="highlight" haptic="light" onclick={pickFiles} label="Choose photos or files">
            <span class="pic" aria-hidden="true"><Icon name="image" size={26} stroke={1.8} /></span>
            <span class="pt">Choose Photos or Files</span>
            <span class="ps t-footnote">They land on {pcName}’s desktop, ready to use</span>
          </Pressable>
        {/if}
      </div>
      {#if files.length === 1 && isImage(files[0]) && (!caps.known || caps.has('clipboard'))}
        <div class="opts surface">
          <div class="orow">
            <span class="olb">Send to</span>
            <div class="oseg">
              <Segmented
                size="sm"
                label="Destination"
                value={dest}
                options={[
                  { value: 'desktop', label: 'Desktop' },
                  { value: 'clipboard', label: 'Clipboard' },
                ]}
                onchange={(v) => (dest = v as 'desktop' | 'clipboard')}
              />
            </div>
          </div>
        </div>
      {/if}
      <div class="chips-gap"></div>
      {@render goRow()}
      <p class="hint t-footnote">
        Need something already on the PC?
        <Pressable class="lnk" haptic="tick" onclick={() => nav.push('files')}>Open Files</Pressable>
      </p>
    {:else}
      <!-- ================================================================ composer -->
      {#if mode === 'notify'}
        <Desk kind="toast" toast={liveToast} {delivered} {replied} {arrival} {pcName} />
      {/if}

      <div class="comp surface" class:busy={!!rewriting}>
        {#if mode === 'notify'}
          <input
            class="fin ttl"
            bind:value={title}
            placeholder="Title (optional)"
            aria-label="Notification title"
            maxlength="120"
            enterkeyhint="next"
            autocomplete="off"
            readonly={!!rewriting}
            onkeydown={onKey}
          />
          <textarea
            class="fin area"
            data-main
            bind:value={body}
            use:autosize={body}
            readonly={!!rewriting}
            placeholder="Message — or a few words for AI to write it"
            aria-label="Message"
            rows="2"
            maxlength="1000"
            onkeydown={onKey}
          ></textarea>
        {:else if mode === 'speak'}
          <textarea
            class="fin area big"
            data-main
            bind:value={speakText}
            use:autosize={speakText}
            readonly={!!rewriting}
            placeholder="What should your PC say?"
            aria-label="Text to speak"
            rows="3"
            maxlength="2000"
            onkeydown={onKey}
          ></textarea>
        {:else if mode === 'link'}
          <div class="lrow">
            <input
              class="fin url"
              data-main
              bind:value={url}
              placeholder="Website, link or search"
              aria-label="Link to open"
              inputmode="url"
              autocapitalize="off"
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="go"
              onkeydown={(e) => (e.key === 'Enter' ? (e.preventDefault(), send()) : onKey(e))}
            />
            {#if url}
              <Pressable class="clr" label="Clear" onclick={() => ((url = ''), focusField())}><Icon name="close" size={12} stroke={2.8} /></Pressable>
            {/if}
          </div>
          {#if link}
            <div class="dest" class:bad={!link.ok}>
              <span class="dic" aria-hidden="true">
                {#if link.glyph}<Glyph name={link.glyph} size={20} />{:else if link.icon}<Icon name={link.icon} size={20} />{/if}
              </span>
              <span class="dtx">
                <span class="dt">{link.title}</span>
                <span class="dd">{link.detail}</span>
              </span>
            </div>
          {/if}
        {:else}
          <textarea
            class="fin area big"
            data-main
            bind:value={clip}
            use:autosize={clip}
            readonly={!!rewriting}
            placeholder="Text to copy to your PC’s clipboard"
            aria-label="Text for the PC clipboard"
            rows="3"
            onkeydown={onKey}
          ></textarea>
        {/if}

        <div class="cfoot">
          <span class="cmeta t-footnote">
            {#if rewriting}
              <Spinner size={13} /> {rewriting === 'draft' ? 'Writing…' : 'Rewriting…'}
            {:else if mode === 'speak' && speakText.trim()}
              About {speakLen} {speakLen === 1 ? 'second' : 'seconds'}
            {:else if mode === 'clip' && clip}
              {clip.length.toLocaleString()} {clip.length === 1 ? 'character' : 'characters'}
            {:else if mode === 'notify' && body.length > 200}
              {body.length}/1000
            {:else if mode === 'link' && !link}
              Opens on {pcName}
            {/if}
          </span>
          {#if canPaste}
            <Pressable class="cpaste" haptic="tick" onclick={paste} label="Paste from this phone">
              <Icon name="clipboard" size={15} stroke={2} /><span>Paste</span>
            </Pressable>
          {/if}
        </div>
      </div>

      {#if mode === 'notify' && repliesOn}
        <div class="opts surface replies">
          <div class="rhead">
            <span class="olb">Quick Replies</span>
            <span class="rcount t-footnote">{replies.length ? `${replies.length} of ${MAX_REPLIES}` : 'Off'}</span>
          </div>
          <div class="rchips" role="group" aria-label="Reply buttons on the notification">
            {#each REPLY_PRESETS as r (r)}
              {@const onr = replies.includes(r)}
              <Pressable class="rchip {onr ? 'on' : ''}" haptic="select" selected={onr} onclick={() => toggleReply(r)} label={`${onr ? 'Remove' : 'Add'} reply “${r}”`}>
                {#if onr}<Icon name="check" size={13} stroke={2.8} />{/if}<span>{r}</span>
              </Pressable>
            {/each}
          </div>
          <p class="rnote t-footnote">Buttons on the notification — whoever’s at the PC taps one and you’ll see it here.</p>
        </div>
      {/if}

      {#if mode === 'speak'}
        <div class="opts surface">
          <Pressable class="orow vrow" feedback="highlight" haptic="tick" onclick={() => (voiceOpen = true)} label={`Voice: ${voiceLabel}`}>
            <span class="olb">Voice</span>
            <span class="oval">{voiceLabel}<Icon name="chevron-right" size={14} stroke={2.4} /></span>
          </Pressable>
          <div class="orow">
            <span class="olb">Speed</span>
            <div class="oseg">
              <Segmented
                size="sm"
                label="Speaking speed"
                value={rate < 0 ? 'slow' : rate > 0 ? 'fast' : 'normal'}
                options={[
                  { value: 'slow', label: 'Slower' },
                  { value: 'normal', label: 'Normal' },
                  { value: 'fast', label: 'Faster' },
                ]}
                onchange={(v) => (rate = v === 'slow' ? -3 : v === 'fast' ? 3 : 0)}
              />
            </div>
          </div>
          {#if audio}
            <div class="orow vol">
              {#if audio.muted}
                <span class="olb">PC is muted</span>
                <Button size="sm" variant="tinted" icon="volume" onclick={unmute}>Unmute</Button>
              {:else}
                <span class="olb">Volume</span>
                <div class="vsl">
                  <Slider
                    variant="line"
                    label="PC volume"
                    icon={(v) => (v < 0.02 ? 'volume-mute' : 'volume')}
                    value={audio.volume}
                    oninput={(v) => setVol(v)}
                    onchange={(v) => setVol(v, true)}
                  />
                </div>
                <span class="vpc t-footnote">{Math.round(audio.volume * 100)}%</span>
              {/if}
            </div>
          {/if}
        </div>
      {/if}

      <!-- your phrases when empty, AI once there's text -->
      {#if (mode === 'notify' || mode === 'speak') && !text.trim() && !(mode === 'notify' && title.trim())}
        <div class="pchips"><PhraseChips kind={mode} onpick={(p) => (setText(p), focusField())} /></div>
      {:else if mode === 'link' && !url.trim()}
        <div class="chips" role="group" aria-label="Quick links">
          {#each LINKS as l (l.label)}
            {@const info = parseLink(l.url)}
            <Pressable class="chip" haptic="select" onclick={() => (url = l.url)}>
              {#if info?.glyph}<Glyph name={info.glyph} size={15} stroke={2} />{:else if info?.icon}<Icon name={info.icon} size={15} stroke={2} />{/if}
              <span>{l.label}</span>
            </Pressable>
          {/each}
        </div>
      {:else if aiOn && mode !== 'link' && text.trim()}
        {@render aiChips()}
      {:else}
        <div class="chips-gap"></div>
      {/if}

      {@render goRow()}

      {#if mode === 'clip'}
        {#if pcClipLatest}
          <Pressable class="pcclip surface" feedback="highlight" haptic="tick" onclick={() => nav.push('clipboard')} label="Open the PC clipboard">
            <span class="pci" aria-hidden="true"><Icon name={pcClipLatest.kind === 'image' ? 'image' : 'clipboard'} size={16} stroke={2} /></span>
            <span class="pctx">
              <span class="pcl t-footnote">On {pcName} now</span>
              <span class="pcv">{pcClipLatest.kind === 'image' ? `Image · ${pcClipLatest.width ?? '?'}×${pcClipLatest.height ?? '?'}` : (pcClipLatest.preview ?? '')}</span>
            </span>
            <Icon name="chevron-right" size={14} stroke={2.4} />
          </Pressable>
        {:else}
          <p class="hint t-footnote">
            Need what’s on the PC?
            <Pressable class="lnk" haptic="tick" onclick={() => nav.push('clipboard')}>Open Clipboard</Pressable>
          </p>
        {/if}
      {/if}
    {/if}

    <!-- ================================================================ scheduled -->
    {#if scheduled?.length}
      <ListGroup header="Scheduled" footer="Your PC sends these itself, even when this phone is off.">
        {#each scheduled as s (s.id)}
          {@const m = modeMeta(s.mode)}
          <div class="rrow" style="--tone:{m.tone}">
            <div class="rmain static">
              <span class="ric" aria-hidden="true"><Icon name="clock" size={17} stroke={1.9} /></span>
              <span class="rtx">
                <span class="rt">{s.mode === 'notify' ? [s.title, s.text].filter(Boolean).join(' — ') : s.text}</span>
                <span class="rs">{m.noun} · {when(s.at).replace(/^./, (c) => c.toUpperCase())}</span>
              </span>
            </div>
            <Pressable class="ragain cancel" haptic="light" onclick={() => cancelScheduled(s)} label={`Cancel scheduled send: ${s.text}`}>
              <Icon name="close" size={14} stroke={2.6} />
            </Pressable>
          </div>
        {/each}
      </ListGroup>
    {/if}

    <!-- ================================================================ history -->
    {#if sends.length}
      <ListGroup header="Recent" footer={server ? 'Shared with every phone paired to this PC. Long-press for more.' : 'Long-press for more.'}>
        {#snippet action()}
          <Pressable class="gclr" haptic="tick" onclick={clearSends}>Clear</Pressable>
        {/snippet}
        {#each sends as s (s.id)}
          {@const m = modeMeta(s.mode)}
          <ContextMenu title={recentLine(s)} items={rowMenu(s)}>
            <div class="rrow" style="--tone:{m.tone}">
              <Pressable class="rmain" feedback="highlight" haptic="tick" onclick={() => reuse(s)} label={`Edit and resend: ${recentLine(s)}`}>
                <span class="ric" aria-hidden="true">{@render modeIcon(m, 17)}</span>
                <span class="rtx">
                  <span class="rt">{recentLine(s)}</span>
                  <span class="rs">{subline(s)}</span>
                  {#if s.reply}
                    <span class="rreply"><Icon name="check-circle" size={13} stroke={2.2} />“{s.reply.text}”{s.reply.by ? ` — ${s.reply.by}` : ''} · {ago(s.reply.at, now)}</span>
                  {:else if s.actions?.length && s.id === awaiting}
                    <span class="rwait"><Spinner size={11} /> Waiting for a reply…</span>
                  {/if}
                </span>
              </Pressable>
              {#if s.mode !== 'drop'}
                <Pressable class="ragain" haptic="light" disabled={!!resending} onclick={() => sendAgain(s)} label={`Send again: ${recentLine(s)}`}>
                  {#if resending === s.id}<Spinner size={16} />{:else}<Icon name="arrow-up-circle" size={24} stroke={1.7} />{/if}
                </Pressable>
              {/if}
            </div>
          </ContextMenu>
        {/each}
      </ListGroup>
    {:else if !histLoading}
      <p class="hint t-footnote empty">Things you send show up here so you can send them again with one tap.</p>
    {/if}
  </div>
</Page>

<ScheduleSheet bind:open={schedOpen} summary={schedSummary} tone={meta.tone} {pcName} onconfirm={confirmSchedule} />
<VoiceSheet bind:open={voiceOpen} value={voice} onchange={(v) => ((voice = v), haptic('select'))} bind:voices />

<style>
  .snd {
    padding-bottom: var(--sp-8);
  }
  .snd :global(.modes) {
    margin-bottom: var(--sp-5);
  }

  .na {
    border-radius: var(--r-card);
    padding: var(--sp-5) var(--sp-4);
  }
  .snd :global(.desk) {
    margin-bottom: var(--sp-3);
  }

  /* ---------------------------------------------------------------- composer */
  .comp {
    border-radius: var(--r-card);
    overflow: hidden;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .fin {
    display: block;
    width: 100%;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1.35;
    padding: 13px var(--card-pad);
    resize: none;
  }
  .fin::placeholder {
    color: var(--label-3);
  }
  .ttl {
    font-weight: var(--w-semibold);
    border-bottom: 0.5px solid var(--separator);
    min-height: 48px;
  }
  .area {
    min-height: 76px;
    max-height: 40vh;
    overflow-y: auto;
  }
  .area.big {
    min-height: 112px;
    font-size: var(--fs-title3);
    line-height: 1.3;
    letter-spacing: -0.01em;
  }
  .comp.busy .area {
    color: var(--label-2);
  }
  .lrow {
    display: flex;
    align-items: center;
  }
  .url {
    flex: 1;
    min-width: 0;
    min-height: 52px;
    font-size: var(--fs-headline);
  }
  .lrow :global(.clr) {
    display: grid !important;
    place-items: center;
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    margin-right: 4px;
    color: var(--label-3);
  }
  .lrow :global(.clr svg) {
    width: 20px;
    height: 20px;
    padding: 4px;
    border-radius: 50%;
    background: var(--fill);
    color: var(--label-2);
  }
  .dest {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 0 var(--card-pad);
    padding: 12px 0 4px;
    border-top: 0.5px solid var(--separator);
  }
  .dic {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: color-mix(in oklch, var(--cool) 16%, transparent);
    color: var(--cool);
  }
  .dest.bad .dic {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .dtx {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .dt {
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dest.bad .dt {
    color: var(--bad);
  }
  .dd {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .cfoot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 44px;
    padding: 0 6px 0 var(--card-pad);
  }
  .cmeta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .comp :global(.cpaste) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 10px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .comp :global(.cpaste.muted) {
    color: var(--label-2);
  }
  .facts {
    display: inline-flex;
  }

  /* ---------------------------------------------------------------- options (speak / replies / drop / attention) */
  .opts {
    margin-top: var(--sp-3);
    border-radius: var(--r-card);
    padding: 0 var(--card-pad);
  }
  .orow,
  .opts :global(.orow) {
    display: flex !important;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-4);
    min-height: 52px;
    width: 100%;
  }
  .orow + .orow,
  .opts :global(.orow + .orow) {
    border-top: 0.5px solid var(--separator);
  }
  .orow.inset {
    margin: 0 var(--card-pad);
    width: auto;
    border-top: 0.5px solid var(--separator);
  }
  .olb {
    color: var(--label);
    white-space: nowrap;
  }
  .oval {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--label-2);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .oval :global(svg) {
    color: var(--label-3);
    flex-shrink: 0;
  }
  .oseg {
    flex: 0 1 230px;
    min-width: 0;
  }
  .vsl {
    flex: 1;
    min-width: 0;
  }
  .vpc {
    width: 3.2em;
    text-align: right;
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }

  .replies {
    padding-bottom: var(--sp-3);
  }
  .rhead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 46px;
  }
  .rcount {
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .rchips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .rchips :global(.rchip) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 34px;
    padding: 0 13px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    position: relative;
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .rchips :global(.rchip)::before {
    content: '';
    position: absolute;
    inset: -5px 0;
  }
  .rchips :global(.rchip.on) {
    background: color-mix(in oklch, var(--accent) 16%, transparent);
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .rnote {
    margin: var(--sp-3) 0 0;
    color: var(--label-3);
    line-height: 1.35;
  }

  /* ---------------------------------------------------------------- drop */
  .sr-file {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
  .comp :global(.pick) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    width: 100%;
    padding: var(--sp-6) var(--card-pad);
    text-align: center;
  }
  .pic {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    margin-bottom: var(--sp-2);
    border-radius: 16px;
    background: color-mix(in oklch, var(--good) 16%, transparent);
    color: var(--good);
  }
  .pt {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ps {
    color: var(--label-2);
  }
  .flist {
    padding: 6px 0 0;
  }
  .frow {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 0 var(--card-pad);
  }
  .frow + .frow .ftx {
    border-top: 0.5px solid var(--separator);
  }
  .fth {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 40px;
    height: 40px;
    border-radius: 8px;
    overflow: hidden;
    background: var(--fill-3);
    color: var(--label-2);
  }
  .fth img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .ftx {
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .ft {
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fs {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .fmore {
    margin: 4px var(--card-pad) 0;
    color: var(--label-3);
  }

  /* ---------------------------------------------------------------- chips */
  .pchips {
    margin: var(--sp-3) 0 var(--sp-4);
  }
  .chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: var(--sp-3) calc(-1 * var(--margin)) var(--sp-4);
    padding: 2px var(--margin);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips-gap {
    height: var(--sp-4);
  }
  .chips :global(.chip) {
    flex-shrink: 0;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    position: relative;
  }
  .chips :global(.chip)::before {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .chips :global(.chip:not(.ai) svg) {
    color: var(--label-2);
  }
  .chips :global(.chip.ai) {
    color: var(--accent);
  }
  .chips :global(.chip.ai.on) {
    background: var(--accent-soft);
  }

  .go {
    margin-top: 0;
  }
  .go.split {
    display: flex;
    gap: var(--sp-2);
    align-items: stretch;
  }
  .go.split > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }
  .restore {
    margin-top: var(--sp-3);
  }

  .hint {
    color: var(--label-3);
    text-align: center;
    margin: var(--sp-4) var(--sp-4) 0;
    line-height: 1.4;
  }
  .hint.empty {
    margin-top: var(--sp-7);
  }
  .hint :global(.lnk) {
    display: inline !important;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }

  .snd :global(.pcclip) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    margin-top: var(--sp-4);
    padding: 10px var(--card-pad);
    border-radius: var(--r-card);
    color: var(--label-3);
    text-align: left;
  }
  .pci {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: color-mix(in oklch, var(--warn) 16%, transparent);
    color: var(--warn);
  }
  .pctx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .pcl {
    color: var(--label-2);
  }
  .pcv {
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ---------------------------------------------------------------- recents / scheduled */
  .snd :global(.group) {
    margin-top: var(--sp-7);
  }
  .snd :global(.gclr) {
    display: inline-flex !important;
    align-items: center;
    min-height: 44px;
    margin: -16px 0 -8px;
    color: var(--accent);
    font-size: var(--fs-subhead);
  }
  .rrow {
    position: relative;
    display: flex;
    align-items: center;
  }
  .snd :global(.ctx + .ctx .rrow::before),
  .rrow + .rrow::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 32px + 12px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .rrow :global(.rmain),
  .rmain.static {
    flex: 1;
    min-width: 0;
    display: flex !important;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 8px 0 8px var(--card-pad);
  }
  .ric {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: color-mix(in oklch, var(--tone) 16%, transparent);
    color: var(--tone);
  }
  .rtx {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .rt {
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rs {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .rreply,
  .rwait {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: 3px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--good);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rwait {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .rrow :global(.ragain) {
    display: grid !important;
    place-items: center;
    flex-shrink: 0;
    width: 52px;
    height: 52px;
    margin-right: 2px;
    color: var(--accent);
  }
  .rrow :global(.ragain.cancel) {
    color: var(--label-2);
  }
  .rrow :global(.ragain.cancel svg) {
    width: 24px;
    height: 24px;
    padding: 5px;
    border-radius: 50%;
    background: var(--fill);
  }
</style>
