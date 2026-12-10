<script lang="ts">
  import { onMount, untrack, tick } from 'svelte';
  import { fly } from 'svelte/transition';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { sse } from '$lib/core/sse';
  import { topic, hub } from '$lib/core/live.svelte';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import { ago } from '$lib/core/format';
  import { dataUrl, firstLine, loadHidden, loadHistory, loadLang, merge, remember, saveHidden, saveHistory, saveLang, type ClipEntry, type Row, type Source } from './control/clip';
  import { GENERIC, IMAGE_ACTIONS, PROMPTS, actionsFor, cleanLink, detect, mapsUrl, minifyJson, prettyJson, type ActId, type SmartAction } from './control/clipboard/detect';
  import PcCard from './control/clipboard/PcCard.svelte';
  import SmartTiles from './control/clipboard/SmartTiles.svelte';
  import ResultCard from './control/clipboard/ResultCard.svelte';
  import RecentList from './control/clipboard/RecentList.svelte';
  import ShortcutSheet from './control/clipboard/ShortcutSheet.svelte';
  import type { ClipboardContent, ClipboardHistory, ClipboardHistoryEntry, ClipboardTopic } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('clipboard'));
  const aiOn = $derived(has('ai'));
  const canPaste = $derived(has('input'));
  const synced = $derived(has('clipboard_history'));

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

  async function load(quiet = false) {
    if (!enabled) return;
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
      refreshing = false;
    }
  }

  // The `clipboard` topic only says *that* the clipboard changed; fetch the content on each change.
  let lastMs: number | null | undefined;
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
      if (first || changed || v.count !== pcHist.length) loadHist();
    });
  });

  onMount(() => {
    load(true);
    const t = setInterval(() => !document.hidden && (now = Date.now()), 1000);
    const vis = () => {
      if (document.hidden) return;
      now = Date.now();
      load(true);
      loadHist();
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
      ctrl?.abort();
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
  let pcHist = $state<ClipboardHistoryEntry[]>([]);
  let pcMax = $state(25);
  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  async function loadHist() {
    if (!enabled || !synced || clearTimer) return;
    try {
      const h = await api.get<ClipboardHistory>('/clipboard/history', { timeoutMs: 8000 });
      pcHist = h.entries ?? [];
      pcMax = h.max || 25;
    } catch {
      /* keep what we have; the PC card shows connection problems */
    }
  }

  const hiddenSet = $derived(new Set(hiddenKeys));
  const rows = $derived(merge(history, pcHist, hiddenSet));
  const latestId = $derived(live.value?.latest?.id != null ? String(live.value.latest.id) : null);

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

  function removeRow(r: Row) {
    const before = { history, hiddenKeys };
    if (r.local) history = history.filter((e) => e.id !== r.local!.id);
    if (r.pcKey) hiddenKeys = [...hiddenKeys, r.pcKey];
    toast.undo('Removed from Recent', () => {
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
        loadHist();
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
    if (r.kind !== 'text') return;
    if (r.pcId && synced) {
      try {
        selfUntil = Date.now() + 2500;
        await api.post(`/clipboard/history/${encodeURIComponent(r.pcId)}/copy`);
        haptic('success');
        toast.success('Back on the PC clipboard', { icon: 'laptop' });
        load(true);
        return;
      } catch {
        /* fall back to sending the text */
      }
    }
    sendText(r.text, { source: r.source });
  }

  function editRow(r: Row) {
    draft = r.text;
    tick().then(() => {
      grow();
      sendEl?.scrollIntoView({ behavior: settings.reducedMotion ? 'instant' : 'smooth', block: 'center' });
      ta?.focus();
    });
  }

  function copyRow(r: Row) {
    if (r.kind === 'text') return copyToPhone(r.text);
    if (clip?.kind === 'image' && r.pcId === latestId) return copyImageToPhone(clip.image);
    toast.show('Only the image on the PC right now can be copied', { icon: 'image' });
  }

  // ------------------------------------------------------------------ send to PC
  let draft = $state('');
  let sending = $state<'send' | 'paste' | 'image' | null>(null);
  let photoInput = $state<HTMLInputElement>();
  let ta = $state<HTMLTextAreaElement>();
  let sendEl = $state<HTMLDivElement>();
  let fromShare = $state(false);

  async function sendText(text: string, opts: { paste?: boolean; source?: Source; clearDraft?: boolean; quiet?: boolean } = {}): Promise<boolean> {
    if (!text.trim() || sending) return false;
    sending = opts.paste ? 'paste' : 'send';
    const prev = clip;
    selfUntil = Date.now() + 2500;
    clip = { kind: 'text', text, truncated: false }; // optimistic
    revealed = true;
    try {
      await api.post('/clipboard', { text });
      history = remember(history, text, opts.source ?? 'phone');
      if (opts.paste) await api.post('/input/key', { key: 'v', modifiers: ['ctrl'] });
      haptic('success');
      if (!opts.quiet) toast.success(opts.paste ? 'Pasted on your PC' : 'On your PC’s clipboard', { icon: opts.paste ? 'keyboard' : 'clipboard' });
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

  async function sendImage(data: string, quiet = false): Promise<boolean> {
    sending = 'image';
    selfUntil = Date.now() + 2500;
    try {
      await api.post('/clipboard', { image: data }, { timeoutMs: 30000 });
      haptic('success');
      if (!quiet) toast.success('Image on your PC’s clipboard', { icon: 'image' });
      load(true);
      return true;
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t send the image');
      return false;
    } finally {
      sending = null;
    }
  }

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

  async function sendPhoto(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) return toast.error('That image is too large (12 MB max)');
    sendImage(await dataUrl(file));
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
    if (fresh) tick().then(() => resEl?.scrollIntoView({ behavior: settings.reducedMotion ? 'instant' : 'smooth', block: 'nearest' }));
    return ctrl;
  }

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

  function pickLang(l: string) {
    lang = l;
    saveLang(l);
    if (res) runAi(res.act, res.source, res.origin);
  }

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

  // ------------------------------------------------------------------ Share Sheet / Shortcuts: ?text= &send=1 &paste=1 &image=
  interface Banner {
    mode: 'send' | 'paste' | 'image';
    text: string;
    prev: ClipboardContent | null;
  }
  let banner = $state<Banner | null>(null);
  let shortcutOpen = $state(false);
  const SIG_KEY = 'ao.clipboard.share';

  $effect(() => {
    const p = { text: params.text, send: params.send, paste: params.paste, image: params.image };
    if (!p.text && !p.image) return;
    untrack(() => handleShare(p));
  });

  async function handleShare(p: { text?: string; send?: string; paste?: string; image?: string }) {
    const text = p.text ?? '';
    const image = p.image && /^data:image\/[\w.+-]+;base64,/.test(p.image) ? p.image : '';
    const go = p.send === '1' || p.paste === '1';
    // a reload of the same share link must not send it twice
    const sig = `${go}|${p.paste}|${text.length}:${text.slice(0, 64)}|${image.length}`;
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
        draft = text;
        fromShare = true;
        await tick();
        grow();
        sendEl?.scrollIntoView({ behavior: 'instant', block: 'center' });
      } else if (image && !go) {
        toast.show('Add send=1 to the link to copy the image to the PC', { icon: 'image' });
      }
      return;
    }
    const prev = clip ?? (await api.get<ClipboardContent>('/clipboard').catch(() => null));
    if (image) {
      if (await sendImage(image, true)) banner = { mode: 'image', text: '', prev };
    } else if (text && (await sendText(text, { paste: p.paste === '1', source: 'phone', quiet: true }))) {
      banner = { mode: p.paste === '1' ? 'paste' : 'send', text, prev };
    }
  }

  async function undoShare() {
    const b = banner;
    banner = null;
    if (b?.prev?.kind === 'text') await sendText(b.prev.text, { quiet: true });
    else if (b?.prev?.kind === 'image') await sendImage(b.prev.image, true);
    toast.show('Put back what was on the PC', { icon: 'arrow-up-circle' });
  }

  const bannerTitle = $derived(banner?.mode === 'paste' ? 'Pasted on your PC' : banner?.mode === 'image' ? 'Image sent to your PC' : 'Sent to your PC clipboard');
</script>

<Page
  title="Clipboard"
  onrefresh={async () => {
    await Promise.all([load(), loadHist()]);
  }}
>
  {#snippet actions()}
    <Button variant="plain" icon="shortcut" round label="Share Sheet shortcut" onclick={() => (shortcutOpen = true)} />
  {/snippet}

  {#if !enabled}
    <EmptyState icon="clipboard" title="Clipboard unavailable" body="The agent on this PC can’t read or set the clipboard." />
  {:else}
    <div class="stack">
      {#if banner}
        <div class="banner" role="status" transition:fly={{ y: -8, duration: settings.reducedMotion ? 0 : 240 }}>
          <span class="b-ic"><Icon name="check-circle" size={22} /></span>
          <span class="b-t">
            <strong>{bannerTitle}</strong>
            <span>{banner.mode === 'image' ? 'From the Share Sheet' : `“${firstLine(banner.text, 60)}”`}</span>
          </span>
          {#if banner.prev && banner.prev.kind !== 'empty'}
            <Button variant="tinted" size="sm" onclick={undoShare}>Undo</Button>
          {/if}
          <Button variant="plain" size="sm" icon="close" round label="Dismiss" onclick={() => (banner = null)} />
        </div>
      {/if}

      <PcCard {clip} {detected} {err} {hidden} {meta} live={isLive} stale={live.stale && !!clip} {refreshing} onrefresh={() => load()} oncopy={copyCurrent} onreveal={reveal} />

      <SmartTiles primary={smart.primary} more={smart.more} active={res?.act.id} busy={res && !res.err && !tw.done && !tw.shown ? res.act.id : null} label={clip?.kind === 'image' ? 'Image tools' : `Actions for this ${detected?.label.toLowerCase() ?? 'clip'}`} onrun={(a) => run(a)} />

      {#if res}
        <div bind:this={resEl} class="res" in:fly={{ y: 10, duration: settings.reducedMotion ? 0 : 260 }}>
          <ResultCard
            act={res.act}
            {tw}
            err={res.err}
            format={res.format}
            origin={res.origin}
            {lang}
            sending={sending === 'send' || sending === 'paste' ? sending : null}
            {canPaste}
            {chain}
            onlang={pickLang}
            onretry={retry}
            onclose={closeResult}
            oncopy={(t) => copyToPhone(t)}
            onsend={sendResult}
            onchain={runChain}
          />
        </div>
      {/if}

      <!-- send -->
      <div bind:this={sendEl}>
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
            <Button variant="gray" size="sm" icon="image" loading={sending === 'image'} disabled={!!sending && sending !== 'image'} onclick={() => photoInput?.click()}>Photo</Button>
            <span class="spacer"></span>
            {#if draft}
              <span class="count metric">{draft.length.toLocaleString()}</span>
              <Button variant="plain" size="sm" icon="close" round label="Clear text" onclick={() => ((draft = ''), (fromShare = false), tick().then(grow))} />
            {/if}
          </div>
          <!-- both buttons share the same disabled look; once there's text, Send & Paste is the filled primary -->
          <div class="row two">
            <Button variant={draft.trim() && canPaste ? 'gray' : 'filled'} icon="clipboard" full disabled={!draft.trim() || !!sending} loading={sending === 'send'} onclick={() => sendText(draft, { clearDraft: true })}>Copy to PC</Button>
            {#if canPaste}
              <Button variant="filled" icon="keyboard" full disabled={!draft.trim() || !!sending} loading={sending === 'paste'} onclick={() => sendText(draft, { paste: true, clearDraft: true })}>Send &amp; Paste</Button>
            {/if}
          </div>
          <input bind:this={photoInput} type="file" accept="image/*" hidden onchange={sendPhoto} />
        </Card>
      </div>

      <!-- recent -->
      {#if rows.length}
        <RecentList
          {rows}
          {pcText}
          {latestId}
          {now}
          {canPaste}
          {synced}
          max={pcMax}
          oncopy={copyRow}
          onrestore={restore}
          onpaste={(r) => sendText(r.text, { paste: true, source: r.source })}
          onedit={editRow}
          onpin={togglePin}
          ondelete={removeRow}
          onclear={clearAll}
        />
      {:else if clip}
        <p class="empty-h">Things you copy on either device show up here.</p>
      {/if}

      <ListGroup footer="Send text, links or photos from any app’s Share button straight to your PC.">
        <ListRow title="Share Sheet Shortcut" subtitle="Add “Send to PC” to Shortcuts" icon="shortcut" iconTint="cool" chevron onclick={() => (shortcutOpen = true)} />
      </ListGroup>
    </div>
  {/if}
</Page>

<ShortcutSheet bind:open={shortcutOpen} />

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  .stack :global(.group) {
    margin: 0;
  }
  .res {
    scroll-margin: 80px;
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
  .b-ic {
    flex: none;
    display: inline-grid;
    color: var(--good);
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
  .b-t span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
  .empty-h {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
</style>
