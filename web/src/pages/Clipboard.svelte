<script lang="ts">
  import { onMount, untrack, tick } from 'svelte';
  import { fly, slide } from 'svelte/transition';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { sse } from '$lib/core/sse';
  import { topic, hub } from '$lib/core/live.svelte.js';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { ago } from '$lib/core/format';
  import { appName, bytes, dataUrl, firstLine, loadHidden, loadHistory, loadLang, merge, remember, rememberItem, saveHidden, saveHistory, thumbnail, useLang, type ClipEntry, type PcEntry, type Row, type Source } from './control/clip';
  import { GENERIC, IMAGE_ACTIONS, PROMPTS, SENSITIVE_TTL, actionsFor, cleanLink, detect, mapsUrl, minifyJson, prettyJson, sensitive, type ActId, type SmartAction } from './control/clipboard/detect';
  import { postWithProgress } from './control/clipboard/upload';
  import PcCard from './control/clipboard/PcCard.svelte';
  import SmartTiles from './control/clipboard/SmartTiles.svelte';
  import ResultCard from './control/clipboard/ResultCard.svelte';
  import RecentList from './control/clipboard/RecentList.svelte';
  import ShortcutSheet from './control/clipboard/ShortcutSheet.svelte';
  import LangSheet from './control/clipboard/LangSheet.svelte';
  import type { ClipboardContent, ClipboardHistory, ClipboardTopic, WindowsState } from '$lib/types/desktop';
  import type { FileRoots } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('clipboard'));
  const aiOn = $derived(has('ai'));
  const canPaste = $derived(has('input'));
  const synced = $derived(has('clipboard_history'));
  const filesOn = $derived(has('files'));

  // ------------------------------------------------------------------ PC clipboard (live)
  const live = topic<ClipboardTopic>('clipboard');
  let clip = $state<ClipboardContent | null>(null);
  let err = $state<string | null>(null);
  let fetchedAt = $state(0);
  let refreshing = $state(false);
  let revealed = $state(false);
  let now = $state(Date.now());

  const isPrivate = $derived(!!live.value?.private);
  const hidden = $derived(isPrivate && !revealed);
  const pcText = $derived(!hidden && clip?.kind === 'text' ? clip.text : '');
  const detected = $derived(pcText.trim() ? detect(pcText) : null);
  const changedMs = $derived(live.value?.changed_ms || 0);
  const isLive = $derived(hub.status === 'live' && !!live.value);

  function rel(ms: number): string {
    const s = Math.max(0, Math.floor((now - ms) / 1000));
    if (s < 3) return 'just now';
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    return ago(ms, now);
  }
  const meta = $derived(changedMs ? `Updated ${rel(changedMs)}` : fetchedAt ? `Checked ${rel(fetchedAt)}` : undefined);

  let loadBusy = false;
  async function load(quiet = false) {
    if (!enabled || loadBusy) return;
    loadBusy = true;
    if (!quiet) refreshing = true;
    try {
      const c = await api.get<ClipboardContent>('/clipboard', { timeoutMs: 8000 });
      clip = c;
      fetchedAt = Date.now();
      err = null;
      // agents without the history endpoint: remember PC copies on this phone instead
      if (!synced && c.kind === 'text' && !live.value?.private) history = remember(history, c.text, 'pc');
    } catch (e) {
      err = e instanceof ApiError ? e.message : 'Couldn’t read the PC clipboard';
    } finally {
      loadBusy = false;
      refreshing = false;
    }
  }

  // The `clipboard` topic only says *that* the clipboard changed; fetch the content on each change.
  // History is refetched only when the topic's change stamp or entry count moves (compared with the
  // last *topic* value, never with our merged list, whose length legitimately differs), debounced
  // and single-flight, so nothing is ever left polling.
  let lastMs: number | null | undefined;
  let lastCount: number | undefined;
  let selfUntil = 0; // our own sends also publish a change — no haptic for those
  $effect(() => {
    const v = live.value;
    if (!v) return;
    untrack(() => {
      const first = lastMs === undefined;
      const changed = !first && v.changed_ms !== lastMs;
      lastMs = v.changed_ms;
      if (changed) {
        revealed = false;
        if (Date.now() > selfUntil) haptic('select');
        if (!v.private) load(true);
      }
      if (first || changed || v.count !== lastCount) {
        lastCount = v.count;
        scheduleHist(first ? 0 : 300);
      }
    });
  });

  onMount(() => {
    load(true);
    // no live hub (yet)? still fill Recent once
    const fallback = setTimeout(() => !histLoaded && !histBusy && loadHist(), 1500);
    const t = setInterval(() => {
      if (document.hidden) return;
      now = Date.now();
      pruneSensitive();
    }, 1000);
    const vis = () => {
      if (document.hidden) return;
      now = Date.now();
      load(true);
      scheduleHist(0);
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearTimeout(fallback);
      clearTimeout(histTimer);
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
      ctrl?.abort();
      for (const c of uploads.values()) c.abort();
      // leaving the page within the undo window still deletes what was removed
      for (const t of delTimers.values()) clearTimeout(t);
    };
  });

  function reveal() {
    revealed = true;
    haptic('light');
    load(true);
  }

  async function copyToPhone(text: string, what = 'Copied to this phone') {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.success(what, { icon: 'copy' });
    } catch {
      toast.error('This browser blocked clipboard access');
    }
  }

  async function copyImageToPhone(url: string) {
    try {
      const blob = await (await fetch(url)).blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
      haptic('success');
      toast.success('Image copied to this phone', { icon: 'image' });
    } catch {
      toast.error('This browser can’t copy images — touch and hold the picture to save it');
    }
  }

  function copyCurrent() {
    if (clip?.kind === 'image') return copyImageToPhone(clip.image);
    if (detected?.kind === 'otp' && detected.otp) return copyToPhone(detected.otp, 'Code copied — paste it on this phone');
    if (pcText) copyToPhone(pcText);
  }

  // ------------------------------------------------------------------ history
  let history = $state<ClipEntry[]>(loadHistory());
  $effect(() => saveHistory($state.snapshot(history)));
  let hiddenKeys = $state<string[]>(loadHidden());
  $effect(() => saveHidden($state.snapshot(hiddenKeys)));
  // GET /clipboard/history entries also carry `source_app` (the exe that copied them)
  let pcHist = $state<PcEntry[]>([]);
  let histLoaded = $state(false);
  let histBusy = false;
  let histAgain = false;
  let histTimer: ReturnType<typeof setTimeout> | undefined;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleHist(ms = 300) {
    clearTimeout(histTimer);
    histTimer = setTimeout(loadHist, ms);
  }

  async function loadHist() {
    if (!enabled || !synced || clearTimer) {
      histLoaded = true;
      return;
    }
    if (histBusy) {
      histAgain = true;
      return;
    }
    histBusy = true;
    try {
      const h = await api.get<ClipboardHistory>('/clipboard/history', { timeoutMs: 8000 });
      pcHist = (h.entries ?? []) as PcEntry[];
    } catch {
      /* keep what we have; the PC card shows connection problems */
    } finally {
      histBusy = false;
      histLoaded = true;
      if (histAgain) {
        histAgain = false;
        scheduleHist();
      }
    }
  }

  /** one-time codes and passwords leave Recent two minutes after they were copied (unless pinned) */
  const expired = (kind: string | undefined, text: string, at: number, pinned?: boolean) => (kind ?? 'text') === 'text' && !pinned && now - at > SENSITIVE_TTL && !!sensitive(text);

  function pruneSensitive() {
    if (history.some((e) => expired(e.kind, e.text, e.at, e.pinned))) history = history.filter((e) => !expired(e.kind, e.text, e.at, e.pinned));
  }

  const hiddenSet = $derived(new Set(hiddenKeys));
  const merged = $derived(merge(history, pcHist, hiddenSet));
  const rows = $derived(merged.filter((r) => !expired(r.kind, r.text, r.at, r.pinned)));
  const latestId = $derived(live.value?.latest?.id != null ? String(live.value.latest.id) : null);
  const histLoading = $derived(enabled && synced && !histLoaded);

  function togglePin(r: Row) {
    if (r.local) {
      const id = r.local.id;
      history = history.map((e) => (e.id === id ? { ...e, pinned: !e.pinned } : e));
    } else {
      // pinning a PC-only clip keeps a copy on this phone (pins outlive the PC's 25-entry history)
      history = [{ id: Math.random().toString(36).slice(2, 10), text: r.text, source: 'pc', at: r.at, pinned: true }, ...history];
    }
    toast.show(r.pinned ? 'Unpinned' : 'Pinned to the top', { icon: 'pin' });
  }

  /** Hides the row at once; after the undo toast's 5 s a PC clip is deleted from the PC's history
   *  too (DELETE /clipboard/history/{id}). Older agents without that route keep it hidden here. */
  const delTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function removeRow(r: Row) {
    const before = { history, hiddenKeys };
    if (r.local) history = history.filter((e) => e.id !== r.local!.id);
    if (r.pcKey) hiddenKeys = [...hiddenKeys, r.pcKey];
    const id = synced ? r.pcId : undefined;
    if (id) {
      clearTimeout(delTimers.get(id));
      delTimers.set(
        id,
        setTimeout(async () => {
          delTimers.delete(id);
          try {
            await api.del(`/clipboard/history/${encodeURIComponent(id)}`);
            pcHist = pcHist.filter((e) => String(e.id) !== id);
          } catch {
            /* not on this agent (or already gone): the hidden key keeps it out of Recent */
          }
        }, 5200),
      );
    }
    toast.undo('Removed from Recent', () => {
      if (id) {
        clearTimeout(delTimers.get(id));
        delTimers.delete(id);
      }
      history = before.history;
      hiddenKeys = before.hiddenKeys;
    });
  }

  function clearAll() {
    const before = { history, hiddenKeys, pcHist };
    history = history.filter((e) => e.pinned);
    pcHist = [];
    haptic('warning');
    clearTimeout(clearTimer);
    // give the undo toast its 5 s before wiping the PC's history for real
    clearTimer = setTimeout(async () => {
      clearTimer = undefined;
      if (!synced) return;
      try {
        await api.del('/clipboard/history');
        hiddenKeys = [];
      } catch (e) {
        toast.error(e instanceof ApiError ? e.message : 'Couldn’t clear the PC’s history');
        scheduleHist(0);
      }
    }, 5200);
    toast.undo('Recent cleared', () => {
      clearTimeout(clearTimer);
      clearTimer = undefined;
      history = before.history;
      hiddenKeys = before.hiddenKeys;
      pcHist = before.pcHist;
    });
  }

  async function restore(r: Row) {
    if (r.kind === 'file') return openFile(r);
    if (r.pcId && synced) {
      try {
        selfUntil = Date.now() + 2500;
        await api.post(`/clipboard/history/${encodeURIComponent(r.pcId)}/copy`);
        haptic('success');
        toast.success(r.kind === 'image' ? 'Image back on the PC clipboard' : 'Back on the PC clipboard', { icon: 'laptop' });
        load(true);
        return;
      } catch (e) {
        if (r.kind === 'image') return void toast.error(e instanceof ApiError ? e.message : 'Couldn’t put the image back');
        /* text: fall back to sending it */
      }
    }
    if (r.kind === 'text') sendText(r.text, { source: r.source });
  }

  function editRow(r: Row) {
    draft = r.text;
    tick().then(() => {
      grow();
      sendEl?.scrollIntoView({ behavior: settings.reducedMotion ? 'instant' : 'smooth', block: 'center' });
      ta?.focus({ preventScroll: true });
    });
  }

  function copyRow(r: Row) {
    if (r.kind === 'text') return copyToPhone(r.text);
    if (r.kind === 'file') return openFile(r);
    if (clip?.kind === 'image' && r.pcId && r.pcId === latestId) return copyImageToPhone(clip.image);
    if (r.thumb) return copyImageToPhone(r.thumb);
    toast.show('Only the image on the PC right now can be copied', { icon: 'image' });
  }

  async function openFile(r: { path?: string; name?: string }) {
    if (!r.path) return toast.show('The PC didn’t say where it saved that file', { icon: 'file' });
    try {
      await api.post('/files/open', { path: r.path });
      haptic('success');
      toast.success(`Opened ${r.name ?? 'the file'} on your PC`, { icon: 'laptop' });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t open it on the PC');
    }
  }

  // ------------------------------------------------------------------ send to PC
  let recentEl = $state<HTMLDivElement>();
  /** the nav bar's History button: jump to Recent */
  function showHistory() {
    haptic('light');
    recentEl?.scrollIntoView({ behavior: motion(), block: 'start' });
    recentEl?.focus({ preventScroll: true });
  }
  let draft = $state('');
  let sending = $state<'send' | 'paste' | null>(null);
  let photoInput = $state<HTMLInputElement>();
  let fileInput = $state<HTMLInputElement>();
  let ta = $state<HTMLTextAreaElement>();
  let sendEl = $state<HTMLDivElement>();
  let fromShare = $state(false);

  // the window Ctrl+V lands in (`windows` topic) — named in the paste confirmation
  const wins = topic<WindowsState>('windows');
  const focusedApp = $derived.by(() => {
    const w = wins.value?.windows?.find((x) => x.focused);
    return w ? (appName(w.exe) ?? appName(w.app)) : null;
  });
  /** "Pasted into VS Code" (or "Pasted on your PC" when the focused window isn't known) */
  const pastedInto = (app: string | null | undefined) => (app ? `Pasted into ${app}` : 'Pasted on your PC');

  async function sendText(text: string, opts: { paste?: boolean; source?: Source; clearDraft?: boolean; quiet?: boolean } = {}): Promise<boolean> {
    if (!text.trim() || sending) return false;
    sending = opts.paste ? 'paste' : 'send';
    const target = opts.paste ? focusedApp : null;
    const prev = clip;
    selfUntil = Date.now() + 2500;
    clip = { kind: 'text', text, truncated: false }; // optimistic
    revealed = true;
    try {
      await api.post('/clipboard', { text });
      history = remember(history, text, opts.source ?? 'phone');
      if (opts.paste) await api.post('/input/key', { key: 'v', modifiers: ['ctrl'] });
      haptic('success');
      if (!opts.quiet) toast.success(opts.paste ? pastedInto(target) : 'On your PC’s clipboard', { icon: opts.paste ? 'keyboard' : 'clipboard' });
      if (opts.clearDraft) {
        draft = '';
        fromShare = false;
        tick().then(grow);
      }
      fetchedAt = Date.now();
      return true;
    } catch (e) {
      clip = prev;
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t reach the PC');
      return false;
    } finally {
      sending = null;
    }
  }

  // ---- photos & files, with progress
  interface Transfer {
    id: string;
    kind: 'image' | 'file';
    name: string;
    thumb?: string;
    sent: number;
    total: number;
    state: 'up' | 'done' | 'err';
    path?: string;
    err?: string;
  }
  let transfers = $state<Transfer[]>([]);
  const uploads = new Map<string, AbortController>();
  const tid = () => Math.random().toString(36).slice(2, 10);
  const patch = (id: string, p: Partial<Transfer>) => {
    const t = transfers.find((x) => x.id === id);
    if (t) Object.assign(t, p);
  };
  const dropTransfer = (id: string) => (transfers = transfers.filter((t) => t.id !== id));
  function finishTransfer(id: string) {
    // finished rows fade out on their own; failed ones wait for the user
    setTimeout(() => transfers.find((t) => t.id === id && t.state === 'done') && dropTransfer(id), 9000);
  }
  function cancelTransfer(id: string) {
    uploads.get(id)?.abort();
    uploads.delete(id);
    dropTransfer(id);
    toast.show('Cancelled', { icon: 'close' });
  }

  function imageSize(src: string): Promise<{ width?: number; height?: number }> {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => res({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => res({});
      img.src = src;
    });
  }

  /** puts an image on the PC clipboard; `onprogress` drives a bar for big photos */
  async function sendImage(data: string, opts: { onprogress?: (f: number, sent: number, total: number) => void; signal?: AbortSignal } = {}): Promise<boolean> {
    selfUntil = Date.now() + 4000;
    try {
      await postWithProgress('/clipboard', { image: data }, opts);
      load(true);
      return true;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return false;
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t send the image');
      return false;
    }
  }

  async function sendPhotoFile(file: File) {
    if (file.size > 12 * 1024 * 1024) return toast.error('That image is too large for the clipboard (12 MB max) — send it as a file instead');
    const data = await dataUrl(file);
    const [thumb, dims] = await Promise.all([thumbnail(data), imageSize(data)]);
    const id = tid();
    const c = new AbortController();
    uploads.set(id, c);
    transfers = [...transfers, { id, kind: 'image', name: file.name || 'Photo', thumb: thumb || undefined, sent: 0, total: file.size, state: 'up' }];
    const ok = await sendImage(data, { signal: c.signal, onprogress: (_f, sent, total) => patch(id, { sent, total }) });
    uploads.delete(id);
    if (!ok) return c.signal.aborted ? undefined : patch(id, { state: 'err', err: 'Didn’t go through' });
    patch(id, { state: 'done' });
    haptic('success');
    history = rememberItem(history, { kind: 'image', source: 'phone', thumb: thumb || undefined, ...dims });
    finishTransfer(id);
  }

  async function sendPhoto(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) sendPhotoFile(file);
  }

  let dlDir: string | null | undefined;
  async function downloadsDir(): Promise<string | undefined> {
    if (dlDir === undefined) {
      try {
        const r = await api.get<FileRoots>('/files/roots', { timeoutMs: 6000 });
        dlDir = r.quick.find((q) => q.id === 'downloads')?.path ?? null;
      } catch {
        dlDir = null;
      }
    }
    return dlDir ?? undefined;
  }

  /** files go to the PC's Downloads folder (POST /files/upload) */
  async function uploadFile(file: File, onprogress?: (f: number) => void): Promise<{ path?: string } | null> {
    const id = tid();
    const c = new AbortController();
    uploads.set(id, c);
    transfers = [...transfers, { id, kind: 'file', name: file.name, sent: 0, total: file.size, state: 'up' }];
    try {
      const dir = await downloadsDir();
      const fd = new FormData();
      fd.append('file', file, file.name);
      const r = await postWithProgress<{ uploaded: { name: string | null; path: string; size: number }[] }>('/files/upload', fd, {
        query: dir ? { dir } : undefined,
        signal: c.signal,
        onprogress: (f) => {
          // report the file's own size, not the multipart envelope's
          patch(id, { sent: Math.round(f * file.size), total: file.size });
          onprogress?.(f);
        },
      });
      const path = r.uploaded?.[0]?.path;
      patch(id, { state: 'done', path, sent: file.size });
      history = rememberItem(history, { kind: 'file', source: 'phone', name: file.name, size: file.size, path });
      finishTransfer(id);
      return { path };
    } catch (e) {
      if (c.signal.aborted) return null;
      patch(id, { state: 'err', err: e instanceof ApiError ? e.message : 'Didn’t go through' });
      haptic('error');
      return null;
    } finally {
      uploads.delete(id);
    }
  }

  async function sendFiles(list: File[]) {
    if (!list.length) return;
    if (!filesOn) return toast.error('This PC’s agent can’t receive files');
    let ok = 0;
    for (const f of list) if (await uploadFile(f)) ok++;
    if (ok) {
      haptic('success');
      toast.success(ok === 1 ? 'Saved to Downloads on your PC' : `${ok} files saved to Downloads`, { icon: 'download' });
    }
  }

  function pickFiles(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const list = [...(input.files ?? [])];
    input.value = '';
    sendFiles(list);
  }

  // drag & drop onto the Send card (iPad, desktop browsers)
  let dragging = $state(false);
  $effect(() => {
    const el = sendEl;
    if (!el) return;
    let depth = 0;
    const isFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const enter = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth++;
      dragging = true;
    };
    const over = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) dragging = false;
    };
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth = 0;
      dragging = false;
      const files = [...(e.dataTransfer?.files ?? [])];
      // a single image goes to the clipboard; anything else is saved as a file
      if (files.length === 1 && files[0].type.startsWith('image/') && files[0].size <= 12 * 1024 * 1024) sendPhotoFile(files[0]);
      else sendFiles(files);
    };
    el.addEventListener('dragenter', enter);
    el.addEventListener('dragover', over);
    el.addEventListener('dragleave', leave);
    el.addEventListener('drop', drop);
    return () => {
      el.removeEventListener('dragenter', enter);
      el.removeEventListener('dragover', over);
      el.removeEventListener('dragleave', leave);
      el.removeEventListener('drop', drop);
    };
  });

  async function pasteFromPhone() {
    try {
      const t = await navigator.clipboard.readText();
      if (!t) return toast.show('This phone’s clipboard is empty');
      draft = t;
      haptic('light');
      tick().then(grow);
    } catch {
      toast.show('Touch and hold in the box, then tap Paste', { icon: 'clipboard' });
      ta?.focus();
    }
  }

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 260) + 'px';
  }

  // ------------------------------------------------------------------ smart actions + AI
  let lang = $state(loadLang());
  const smart = $derived.by((): { primary: SmartAction[]; more: SmartAction[] } => {
    if (hidden || !clip) return { primary: [], more: [] };
    if (clip.kind === 'image') return { primary: aiOn ? IMAGE_ACTIONS : [], more: [] };
    if (!detected) return { primary: [], more: [] };
    const base = actionsFor(detected, lang, { ai: aiOn, openPc: has('apps') });
    if (detected.kind === 'otp') return { primary: [], more: [] }; // the card's big Copy Code is the action
    const gen = aiOn ? GENERIC(lang) : [];
    const more = detected.kind === 'code' || detected.kind === 'json' ? gen.filter((g) => g.id !== 'cleanup') : base.more;
    return { primary: base.primary, more };
  });

  interface Result {
    act: SmartAction;
    source: string;
    format: 'md' | 'plain' | 'mono';
    origin?: string;
    err: string | null;
  }
  let res = $state<Result | null>(null);
  const tw = new Typewriter();
  let ctrl: AbortController | null = null;
  let resEl = $state<HTMLDivElement>();
  /** set by the ?action= deep link: the result card is scrolled to the top of the view */
  let autoStart = false;
  /** screen-reader announcement for results (the streaming text itself isn't a live region) */
  let announce = $state('');
  const motion = (): ScrollBehavior => (settings.reducedMotion ? 'instant' : 'smooth');

  const FORMAT: Partial<Record<ActId, Result['format']>> = { cleanup: 'plain', translate: 'plain', ocr: 'plain', 'format-code': 'mono', 'pretty-json': 'mono', 'minify-json': 'mono', 'clean-link': 'mono' };

  function openUrl(url: string) {
    const w = window.open(url, '_blank', 'noopener');
    if (!w) location.href = url;
  }

  async function run(a: SmartAction, input = pcText, origin?: string) {
    const d = detected;
    switch (a.mode) {
      case 'effect':
        if (a.id === 'copy-code' && d?.otp) return copyToPhone(d.otp, 'Code copied');
        if (a.id === 'open-phone' && d?.url) return openUrl(d.url.href);
        if (a.id === 'open-pc' && d?.url) {
          try {
            await api.post('/open-url', { url: d.url.href });
            haptic('success');
            toast.success(`Opened on your PC`, { icon: 'laptop' });
          } catch (e) {
            toast.error(e instanceof ApiError ? e.message : 'Couldn’t open it on the PC');
          }
          return;
        }
        if (a.id === 'maps' || a.id === 'directions') return openUrl(mapsUrl(pcText.trim(), a.id === 'directions'));
        if (a.id === 'compose') return openUrl(`mailto:${pcText.trim()}`);
        return;
      case 'local': {
        start(a, input, origin);
        let out = '';
        if (a.id === 'clean-link' && d?.url) out = cleanLink(d.url);
        else if (a.id === 'pretty-json' && d?.json !== undefined) out = prettyJson(d.json);
        else if (a.id === 'minify-json' && d?.json !== undefined) out = minifyJson(d.json);
        tw.push(out);
        tw.end();
        haptic('success');
        return;
      }
      case 'vision':
        return runVision(a);
      case 'ai':
        return runAi(a, input, origin);
    }
  }

  function start(a: SmartAction, source: string, origin?: string): AbortController {
    ctrl?.abort();
    ctrl = new AbortController();
    tw.reset();
    const fresh = !res;
    res = { act: a, source, format: FORMAT[a.id] ?? 'md', origin, err: null };
    announce = a.mode === 'local' ? '' : `${resultTitle(a)}…`;
    if (autoStart) {
      // deep link: wait for the page to lay out, then bring the result card to the top
      tick().then(() => requestAnimationFrame(() => resEl?.scrollIntoView({ behavior: motion(), block: 'start' })));
    } else if (fresh) {
      tick().then(() => resEl?.scrollIntoView({ behavior: motion(), block: 'nearest' }));
    }
    autoStart = false;
    return ctrl;
  }

  const resultTitle = (a: SmartAction) => (a.id === 'translate' ? `Translation to ${lang}` : a.id === 'pretty-json' ? 'Formatted JSON' : a.label);

  // announce the finished result (or the error) once
  $effect(() => {
    const r = res;
    if (!r) return void (announce = '');
    if (r.err) announce = `${resultTitle(r.act)} failed: ${r.err}`;
    else if (tw.done && tw.target.trim()) {
      const t = tw.target.trim().replace(/\s+/g, ' ');
      announce = `${resultTitle(r.act)} ready: ${t.length > 160 ? t.slice(0, 160) + '…' : t}`;
    }
  });

  async function runAi(a: SmartAction, text: string, origin?: string) {
    if (!text.trim()) return;
    const my = start(a, text, origin);
    const prompt = PROMPTS[a.id]?.(lang, detected ?? undefined) ?? a.label;
    try {
      for await (const chunk of ask(prompt, { topic: `clipboard.${a.id}`, title: 'Clipboard', data: { text, language: a.id === 'translate' ? lang : undefined } }, my.signal)) {
        if (my !== ctrl) return;
        tw.push(chunk);
      }
      if (my === ctrl) tw.end();
    } catch (e) {
      if (my !== ctrl || (e as Error).name === 'AbortError') return;
      tw.end();
      if (res) res.err = (e as Error).message || 'The assistant ran into a problem';
    }
  }

  async function runVision(a: SmartAction) {
    if (clip?.kind !== 'image') return;
    const image = clip.image;
    const my = start(a, '', 'From the image');
    try {
      for await (const ev of sse('/ai/vision', { source: 'image', data_base64: image, prompt: PROMPTS[a.id]?.(lang) }, { signal: my.signal })) {
        if (my !== ctrl) return;
        const j = ev.json as { text?: string; delta?: string; error?: string } | string | undefined;
        if (ev.event === 'delta') {
          const t = typeof j === 'string' ? j : (j?.text ?? j?.delta);
          if (t) tw.push(t);
        } else if (ev.event === 'error') {
          const m = typeof j === 'object' ? j?.error : ev.data;
          if (m !== 'cancelled' && res) res.err = m || 'The assistant couldn’t read the image';
          break;
        } else if (ev.event === 'done') {
          const t = typeof j === 'object' ? j?.text : undefined;
          if (!tw.target && t) tw.push(t);
          break;
        }
      }
      if (my === ctrl) {
        tw.end();
        if (res) res.source = tw.target.trim();
      }
    } catch (e) {
      if (my !== ctrl || (e as Error).name === 'AbortError') return;
      tw.end();
      if (res) res.err = (e as Error).message || 'Image reading is unavailable right now';
    }
  }

  // Translate's target: shown in its row ("Translate · Spanish ›") and as chips on the result;
  // "More…" / the row open the Translate To sheet (recent + this phone's + common languages).
  let langOpen = $state(false);
  /** where the sheet was opened from: the clip's Translate row translates right away */
  let langFrom: 'row' | 'result' = 'row';
  function openLangs(from: 'row' | 'result') {
    langFrom = from;
    langOpen = true;
  }

  function pickLang(l: string) {
    lang = l;
    useLang(l); // default target + recents (persisted)
    if (res && (res.act.id === 'translate' || langFrom === 'result')) return void runAi(res.act, res.source, res.origin);
    if (langFrom === 'row') {
      const t = [...smart.primary, ...smart.more].find((x) => x.id === 'translate');
      if (t) run(t);
    }
  }

  // ?langs=1 opens the Translate To sheet (e.g. from a Shortcut)
  $effect(() => {
    if (params.langs === '1') untrack(() => openLangs('row'));
  });

  function retry() {
    if (!res) return;
    if (res.act.mode === 'vision') runVision(res.act);
    else run(res.act, res.source, res.origin);
  }

  function closeResult() {
    ctrl?.abort();
    ctrl = null;
    res = null;
    tw.reset();
  }

  /** follow-ups on a finished result: translate the text read from an image, etc. */
  const chain = $derived.by((): SmartAction[] => {
    if (!res || !aiOn || res.err) return [];
    const g = GENERIC(lang);
    if (res.act.id === 'ocr') return res.source && !/^No text found/i.test(res.source) ? g.filter((x) => x.id === 'translate' || x.id === 'summarize' || x.id === 'cleanup') : [];
    if (res.act.id === 'describe') return g.filter((x) => x.id === 'translate');
    return [];
  });

  function runChain(a: SmartAction) {
    if (!res) return;
    const from = res.act.id === 'ocr' ? 'From Extract Text' : 'From Describe';
    runAi(a, tw.target.trim(), from);
  }

  async function sendResult(text: string, paste: boolean) {
    await sendText(text, { paste, source: 'ai' });
  }

  // ?action=<id> (cleanup, translate, summarize, explain-code, pretty-json, ocr, …): run one of the
  // current clip's actions as soon as it has loaded, e.g. from a Shortcut — once per link; the
  // result card is scrolled into view and announced
  let autoRan = '';
  $effect(() => {
    const id = params.action;
    if (!id || id === autoRan || !clip) return;
    const a = [...smart.primary, ...smart.more].find((x) => x.id === id);
    if (!a) return;
    autoRan = id;
    untrack(() => {
      autoStart = true;
      run(a); // start() runs synchronously inside run(), so the flag is consumed here
      autoStart = false;
    });
  });

  // ------------------------------------------------------------------ Share Sheet / Shortcuts
  // ?text= [&send=1 | &paste=1]   ·   ?image=<data URL>&send=1   ·   ?file=<data URL>&name=<file name>   ·   ?action=<id>
  interface Banner {
    mode: 'send' | 'paste' | 'image' | 'file';
    text: string;
    prev: ClipboardContent | null;
    /** 0…1 while the item is still on its way */
    progress?: number;
    name?: string;
    path?: string;
    /** the app a paste landed in */
    app?: string | null;
  }
  let banner = $state<Banner | null>(null);
  let shortcutOpen = $state(false);
  const SIG_KEY = 'ao.clipboard.share';

  $effect(() => {
    const p = { text: params.text, send: params.send, paste: params.paste, image: params.image, file: params.file, name: params.name };
    if (!p.text && !p.image && !p.file) return;
    untrack(() => handleShare(p));
  });

  function fileFromDataUrl(data: string, name: string): File | null {
    const m = /^data:([\w.+/-]*)(;[^,]*)?,(.*)$/s.exec(data);
    if (!m) return null;
    try {
      const b64 = /;base64/.test(m[2] ?? '');
      const raw = b64 ? atob(m[3]) : decodeURIComponent(m[3]);
      const buf = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i) & 0xff;
      return new File([buf], name, { type: m[1] || 'application/octet-stream' });
    } catch {
      return null;
    }
  }

  async function handleShare(p: { text?: string; send?: string; paste?: string; image?: string; file?: string; name?: string }) {
    const text = p.text ?? '';
    const image = p.image && /^data:image\/[\w.+-]+;base64,/.test(p.image) ? p.image : '';
    const file = p.file ? fileFromDataUrl(p.file, p.name?.trim() || 'Shared file') : null;
    const go = p.send === '1' || p.paste === '1' || !!file;
    // a reload of the same share link must not send it twice
    const sig = `${go}|${p.paste}|${text.length}:${text.slice(0, 64)}|${image.length}|${p.file?.length ?? 0}:${p.name ?? ''}`;
    let dup = false;
    try {
      const last = JSON.parse(sessionStorage.getItem(SIG_KEY) ?? 'null') as { sig: string; at: number } | null;
      dup = !!last && last.sig === sig && Date.now() - last.at < 120_000;
      sessionStorage.setItem(SIG_KEY, JSON.stringify({ sig, at: Date.now() }));
    } catch {
      /* private mode */
    }

    if (!go || dup || !enabled) {
      if (text) {
        // prefill only: bring the composer (and its Send to PC / Paste on PC row, which stays pinned
        // above the tab bar) into view and focus it, ready to send
        draft = text;
        fromShare = true;
        await tick();
        grow();
        requestAnimationFrame(() => {
          sendEl?.scrollIntoView({ behavior: motion(), block: 'end' });
          ta?.focus({ preventScroll: true });
        });
      } else if (image && !go) {
        toast.show('Add send=1 to the link to copy the image to the PC', { icon: 'image' });
      }
      return;
    }
    if (p.file && !file) return toast.error('That shared file couldn’t be read');
    if (file) {
      if (!filesOn) return toast.error('This PC’s agent can’t receive files');
      banner = { mode: 'file', text: '', prev: null, progress: 0, name: file.name };
      const r = await uploadFile(file, (f) => banner?.mode === 'file' && (banner.progress = f));
      if (!r) banner = null;
      else if (banner) {
        banner.progress = undefined;
        banner.path = r.path;
        haptic('success');
      }
      return;
    }
    const prev = clip ?? (await api.get<ClipboardContent>('/clipboard').catch(() => null));
    if (image) {
      banner = { mode: 'image', text: '', prev, progress: 0 };
      const ok = await sendImage(image, { onprogress: (f) => banner?.mode === 'image' && (banner.progress = f) });
      if (!ok) banner = null;
      else if (banner) {
        banner.progress = undefined;
        haptic('success');
        const [thumb, dims] = await Promise.all([thumbnail(image), imageSize(image)]);
        history = rememberItem(history, { kind: 'image', source: 'phone', thumb: thumb || undefined, ...dims });
      }
    } else if (text) {
      const app = p.paste === '1' ? focusedApp : null;
      if (await sendText(text, { paste: p.paste === '1', source: 'phone', quiet: true })) banner = { mode: p.paste === '1' ? 'paste' : 'send', text, prev, app };
    }
  }

  async function undoShare() {
    const b = banner;
    banner = null;
    if (b?.prev?.kind === 'text') await sendText(b.prev.text, { quiet: true });
    else if (b?.prev?.kind === 'image') await sendImage(b.prev.image);
    toast.show('Put back what was on the PC', { icon: 'arrow-up-circle' });
  }

  const bannerTitle = $derived.by(() => {
    if (!banner) return '';
    const busy = banner.progress !== undefined;
    if (banner.mode === 'file') return busy ? 'Sending to your PC…' : 'Saved to Downloads on your PC';
    if (banner.mode === 'image') return busy ? 'Sending image…' : 'Image on your PC’s clipboard';
    return banner.mode === 'paste' ? pastedInto(banner.app) : 'Sent to your PC clipboard';
  });
  const bannerSub = $derived.by(() => {
    if (!banner) return '';
    if (banner.progress !== undefined) return `${banner.name ?? 'From the Share Sheet'} · ${Math.round(banner.progress * 100)}%`;
    if (banner.mode === 'file') return banner.name ?? 'From the Share Sheet';
    if (banner.mode === 'image') return 'From the Share Sheet';
    return `“${firstLine(banner.text, 60)}”`;
  });
</script>

<Page
  title="Clipboard"
  onrefresh={async () => {
    await Promise.all([load(), loadHist()]);
  }}
>
  {#snippet actions()}
    <Button variant="plain" icon="history" round label="History" onclick={showHistory} />
  {/snippet}

  {#if !enabled}
    <EmptyState icon="clipboard" title="Clipboard unavailable" body="The agent on this PC can’t read or set the clipboard." />
  {:else}
    <div class="stack">
      {#if banner}
        <div class="banner" class:busy={banner.progress !== undefined} role="status" transition:fly={{ y: -8, duration: settings.reducedMotion ? 0 : 240 }}>
          <span class="b-ic">
            {#if banner.progress !== undefined}
              <Icon name="upload" size={22} />
            {:else}
              <Icon name="check-circle" size={22} />
            {/if}
          </span>
          <span class="b-t">
            <strong>{bannerTitle}</strong>
            <span class="metric">{bannerSub}</span>
            {#if banner.progress !== undefined}
              <span class="bar" role="progressbar" aria-label="Sending" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(banner.progress * 100)}>
                <span style="transform: scaleX({banner.progress})"></span>
              </span>
            {/if}
          </span>
          {#if banner.progress === undefined}
            {#if banner.mode === 'file' && banner.path}
              <Button variant="tinted" size="sm" onclick={() => openFile({ path: banner?.path, name: banner?.name })}>Open</Button>
            {:else if banner.prev && banner.prev.kind !== 'empty'}
              <Button variant="tinted" size="sm" onclick={undoShare}>Undo</Button>
            {/if}
            <Button variant="plain" size="sm" icon="close" round label="Dismiss" onclick={() => (banner = null)} />
          {/if}
        </div>
      {/if}

      <PcCard {clip} {detected} {err} {hidden} {meta} live={isLive} stale={live.stale && !!clip} {refreshing} onrefresh={() => load()} oncopy={copyCurrent} onreveal={reveal} />

      <SmartTiles
        primary={smart.primary}
        more={smart.more}
        {lang}
        active={res?.act.id}
        busy={res && !res.err && !tw.done && !tw.shown ? res.act.id : null}
        label={clip?.kind === 'image' ? 'Image tools' : `Actions for this ${detected?.label.toLowerCase() ?? 'clip'}`}
        onrun={(a) => run(a)}
        onlang={() => openLangs('row')}
      />

      {#if res}
        <div bind:this={resEl} class="res" in:fly={{ y: 10, duration: settings.reducedMotion ? 0 : 260 }}>
          <ResultCard
            act={res.act}
            {tw}
            err={res.err}
            format={res.format}
            origin={res.origin}
            {lang}
            {sending}
            {canPaste}
            {chain}
            onlang={(l) => ((langFrom = 'result'), pickLang(l))}
            onmorelangs={() => openLangs('result')}
            onretry={retry}
            onclose={closeResult}
            oncopy={(t) => copyToPhone(t)}
            onsend={sendResult}
            onchain={runChain}
          />
        </div>
      {/if}

      <!-- send: text, photos (to the clipboard) and files (to Downloads); drop files anywhere on the card -->
      <div bind:this={sendEl} class="send" class:dragging>
        <Card title="Send to PC" icon="phone" tint="good" meta={fromShare && draft ? 'From Share Sheet' : undefined}>
          <textarea
            bind:this={ta}
            bind:value={draft}
            oninput={grow}
            rows="3"
            placeholder="Type or paste text for your PC’s clipboard"
            aria-label="Text to send to the PC"
          ></textarea>
          <div class="send-row">
            <Button variant="gray" size="sm" icon="clipboard" onclick={pasteFromPhone}>Paste</Button>
            <Button variant="gray" size="sm" icon="image" onclick={() => photoInput?.click()}>Photo</Button>
            {#if filesOn}
              <Button variant="gray" size="sm" icon="upload" onclick={() => fileInput?.click()}>File</Button>
            {/if}
            <span class="spacer"></span>
            {#if draft}
              <span class="count metric">{draft.length.toLocaleString()}</span>
              <Button variant="plain" size="sm" icon="close" round label="Clear text" onclick={() => ((draft = ''), (fromShare = false), tick().then(grow))} />
            {/if}
          </div>
          <!-- Paste on PC is the primary (filled); Send to PC is the quieter secondary. With nothing
               to send, the whole row fades as one (same disabled look for both variants); while one
               is sending, it keeps its colour + spinner and only the other one dims. With text in the
               box the row sticks above the tab bar while any of the card is on screen. -->
          <div class="row two" class:off={!draft.trim()} class:pin={!!draft.trim()}>
            <Button variant={canPaste ? 'gray' : 'filled'} icon="clipboard" full class={sending === 'paste' ? 'dim' : ''} disabled={!draft.trim() || !!sending} loading={sending === 'send'} onclick={() => sendText(draft, { clearDraft: true })}>Send to PC</Button>
            {#if canPaste}
              <Button
                variant="filled"
                icon="keyboard"
                full
                class={sending === 'send' ? 'dim' : ''}
                label={focusedApp ? `Paste on PC, into ${focusedApp}` : undefined}
                disabled={!draft.trim() || !!sending}
                loading={sending === 'paste'}
                onclick={() => sendText(draft, { paste: true, clearDraft: true })}>Paste on PC</Button
              >
            {/if}
          </div>

          {#if transfers.length}
            <ul class="xfers" aria-label="Transfers">
              {#each transfers as t (t.id)}
                {@const pct = t.total ? Math.min(1, t.sent / t.total) : 0}
                <li class="xf" class:err={t.state === 'err'} transition:slide={{ duration: settings.reducedMotion ? 0 : 200 }}>
                  <span class="xf-lead">
                    {#if t.thumb}
                      <img src={t.thumb} alt="" />
                    {:else}
                      <Icon name={t.kind === 'image' ? 'image' : 'file'} size={18} />
                    {/if}
                  </span>
                  <span class="xf-b">
                    <span class="xf-n">{t.name}</span>
                    <span class="xf-s metric">
                      {#if t.state === 'up'}
                        {bytes(t.sent)} of {bytes(t.total)}
                      {:else if t.state === 'err'}
                        {t.err}
                      {:else if t.kind === 'image'}
                        <Icon name="check-circle" size={12} /> On your PC’s clipboard
                      {:else}
                        <Icon name="check-circle" size={12} /> Saved to Downloads · {bytes(t.total)}
                      {/if}
                    </span>
                    {#if t.state === 'up'}
                      <span class="bar" role="progressbar" aria-label="Sending {t.name}" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
                        <span style="transform: scaleX({pct})"></span>
                      </span>
                    {/if}
                  </span>
                  {#if t.state === 'up'}
                    <Button variant="plain" size="sm" icon="close" round label="Cancel sending {t.name}" onclick={() => cancelTransfer(t.id)} />
                  {:else}
                    {#if t.state === 'done' && t.kind === 'file' && t.path}
                      <Button variant="tinted" size="sm" onclick={() => openFile(t)}>Open</Button>
                    {/if}
                    <Button variant="plain" size="sm" icon="close" round label="Dismiss" onclick={() => dropTransfer(t.id)} />
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}

          <input bind:this={photoInput} type="file" accept="image/*" hidden onchange={sendPhoto} />
          <input bind:this={fileInput} type="file" multiple hidden onchange={pickFiles} />
        </Card>
        {#if dragging}
          <div class="drop" aria-hidden="true">
            <Icon name="download" size={28} />
            <span>Drop to send to your PC</span>
          </div>
        {/if}
      </div>

      <!-- recent (the History button scrolls here) -->
      <div bind:this={recentEl} class="recent" role="region" tabindex="-1" aria-label="History">
      {#if rows.length || histLoading}
        <RecentList
          {rows}
          {pcText}
          {latestId}
          currentImage={clip?.kind === 'image' ? clip.image : undefined}
          {now}
          {canPaste}
          loading={histLoading}
          oncopy={copyRow}
          onrestore={restore}
          onpaste={(r) => sendText(r.text, { paste: true, source: r.source })}
          onedit={editRow}
          onpin={togglePin}
          ondelete={removeRow}
          onopen={openFile}
          onclear={clearAll}
        />
      {:else}
        <p class="empty-h">Things you copy on either device show up here.</p>
      {/if}
      </div>

      <ListGroup footer="Send text, photos and files from any app’s Share button.">
        <ListRow title="Share Sheet Shortcut" icon="shortcut" iconTint="accent" chevron onclick={() => (shortcutOpen = true)} />
      </ListGroup>

      <p class="sr-only" role="status" aria-live="polite">{announce}</p>
    </div>
  {/if}
</Page>

<ShortcutSheet bind:open={shortcutOpen} />
<LangSheet bind:open={langOpen} {lang} onpick={pickLang} />

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    /* the Send card's chips + buttons and the last Recent rows must always scroll clear of the
       floating tab bar */
    padding-bottom: var(--tabbar-space);
  }
  .send {
    scroll-margin-bottom: var(--tabbar-space);
  }
  .stack :global(.group) {
    margin: 0;
  }
  .res,
  .recent {
    scroll-margin-top: 80px;
    scroll-margin-bottom: var(--tabbar-space);
  }
  .recent {
    outline: none;
  }

  /* Send to PC / Paste on PC: pinned above the floating tab bar (and the home indicator) */
  .row.two.pin {
    position: sticky;
    bottom: calc(var(--tabbar-inset) + var(--sp-2));
    z-index: 2;
    margin-inline: -8px;
    padding: 8px;
    border-radius: calc(var(--r-inner) + 8px);
    background: color-mix(in oklch, var(--surface) 82%, transparent);
    backdrop-filter: blur(16px) saturate(1.6);
    -webkit-backdrop-filter: blur(16px) saturate(1.6);
  }

  .banner {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px 8px 10px 14px;
    border-radius: var(--r-card);
    background: color-mix(in oklch, var(--good) 13%, var(--surface));
    box-shadow: var(--shadow-card);
  }
  .banner.busy {
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    padding-right: 14px;
  }
  .b-ic {
    flex: none;
    display: inline-grid;
    color: var(--good);
  }
  .banner.busy .b-ic {
    color: var(--accent);
  }
  .b-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .b-t strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .b-t > span:not(.bar) {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* thin determinate progress bar (scaleX, so it animates on the compositor) */
  .bar {
    display: block;
    height: 4px;
    margin-top: 6px;
    border-radius: 2px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .bar > span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 120ms linear;
  }

  textarea {
    display: block;
    width: 100%;
    min-height: 84px;
    resize: none;
    border: 0;
    border-radius: var(--r-inner);
    padding: 10px 12px;
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1.4;
    outline: none;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  textarea:focus {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  textarea::placeholder {
    color: var(--label-3);
  }
  .send {
    position: relative;
  }
  .drop {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    border-radius: var(--r-card);
    border: 2px dashed var(--accent);
    background: color-mix(in oklch, var(--accent) 14%, color-mix(in oklch, var(--surface) 88%, transparent));
    backdrop-filter: blur(6px);
    color: var(--accent);
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    pointer-events: none;
  }
  .send-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .spacer {
    flex: 1;
  }
  .count {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .row {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .row.two > :global(*) {
    flex: 1;
  }
  /* one disabled treatment for both buttons: keep each variant's own colours and fade the row
     (the shared Button greys a disabled *filled* button but only fades a gray one) */
  .row.two {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .row.two.off {
    opacity: 0.4;
  }
  .row.two :global(.btn.disabled) {
    opacity: 1;
  }
  .row.two :global(.btn.filled.off.disabled) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .row.two :global(.btn.dim) {
    opacity: 0.4;
    transition: opacity var(--dur-ui) var(--ease-out);
  }

  .xfers {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .xf {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 6px 0;
    border-top: 0.5px solid var(--separator);
  }
  .xf-lead {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    overflow: hidden;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .xf-lead img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .xf-b {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .xf-n {
    font-size: var(--fs-subhead);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .xf-s {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .xf:not(.err) .xf-s :global(svg) {
    color: var(--good);
  }
  .xf.err .xf-s {
    color: var(--bad);
  }
  .empty-h {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
</style>
