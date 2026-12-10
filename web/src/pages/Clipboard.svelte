<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { ago } from '$lib/core/format';
  import { AI_KINDS, LANGS, PROMPTS, firstLine, loadHistory, remember, saveHistory, stats, type AiKind, type ClipEntry } from './control/clip';
  import type { ClipboardContent } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('clipboard'));
  const aiOn = $derived(!caps.known || caps.has('ai'));

  // ------------------------------------------------------------------ PC clipboard
  let clip = $state<ClipboardContent | null>(null);
  let err = $state<string | null>(null);
  let fetchedAt = $state(0);
  let refreshing = $state(false);
  let expanded = $state(false);
  let now = $state(Date.now());

  let history = $state<ClipEntry[]>(loadHistory());
  $effect(() => saveHistory($state.snapshot(history)));

  const pcText = $derived(clip?.kind === 'text' ? clip.text : '');

  async function load(quiet = false) {
    if (!enabled) return;
    if (!quiet) refreshing = true;
    try {
      const c = await api.get<ClipboardContent>('/clipboard', { timeoutMs: 8000 });
      const changed = c.kind !== clip?.kind || (c.kind === 'text' && clip?.kind === 'text' && c.text !== clip.text) || (c.kind === 'image' && clip?.kind === 'image' && c.image !== clip.image);
      if (changed) {
        clip = c;
        expanded = false;
        if (c.kind === 'text') history = remember(history, c.text, 'pc');
      }
      fetchedAt = Date.now();
      err = null;
    } catch (e) {
      err = e instanceof ApiError ? e.message : 'Couldn’t read the PC clipboard';
    } finally {
      refreshing = false;
    }
  }

  onMount(() => {
    load(true);
    const poll = setInterval(() => {
      now = Date.now();
      if (!document.hidden) load(true);
    }, 5000);
    const vis = () => !document.hidden && load(true);
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', vis);
    };
  });

  async function copyToPhone(text: string, what = 'Copied to this phone') {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      toast.success(what, { icon: 'copy' });
    } catch {
      toast.error('This browser blocked clipboard access');
    }
  }

  async function copyImageToPhone(dataUrl: string) {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
      haptic('success');
      toast.success('Image copied to this phone', { icon: 'image' });
    } catch {
      toast.error('This browser can’t copy images — touch and hold the picture to save it');
    }
  }

  // ------------------------------------------------------------------ send to PC
  let draft = $state('');
  let sending = $state<'send' | 'paste' | 'image' | null>(null);
  let photoInput = $state<HTMLInputElement>();
  let ta = $state<HTMLTextAreaElement>();

  async function sendText(text: string, opts: { paste?: boolean; source?: ClipEntry['source']; clearDraft?: boolean } = {}) {
    const t = text;
    if (!t.trim()) return;
    sending = opts.paste ? 'paste' : 'send';
    const prev = clip;
    clip = { kind: 'text', text: t, truncated: false }; // optimistic
    try {
      await api.post('/clipboard', { text: t });
      history = remember(history, t, opts.source ?? 'phone');
      if (opts.paste) await api.post('/input/key', { key: 'v', modifiers: ['ctrl'] });
      haptic('success');
      toast.success(opts.paste ? 'Pasted on PC' : 'Copied to PC clipboard', { icon: opts.paste ? 'keyboard' : 'clipboard' });
      if (opts.clearDraft) draft = '';
      fetchedAt = Date.now();
    } catch (e) {
      clip = prev;
      haptic('error');
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t reach the PC');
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
      queueMicrotask(grow);
    } catch {
      toast.show('Touch and hold in the box, then tap Paste', { icon: 'clipboard' });
      ta?.focus();
    }
  }

  async function sendPhoto(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = '';
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) return toast.error('That image is too large (12 MB max)');
    sending = 'image';
    try {
      const data = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(file);
      });
      await api.post('/clipboard', { image: data }, { timeoutMs: 30000 });
      haptic('success');
      toast.success('Image copied to PC clipboard', { icon: 'image' });
      load(true);
    } catch (err) {
      haptic('error');
      toast.error(err instanceof ApiError ? err.message : 'Couldn’t send the image');
    } finally {
      sending = null;
    }
  }

  function grow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 260) + 'px';
  }

  // ------------------------------------------------------------------ AI
  let aiKind = $state<AiKind | null>(null);
  let aiSource = $state('');
  let aiErr = $state<string | null>(null);
  let lang = $state(localStorage.getItem('ao.clipboard.lang') ?? 'Spanish');
  const tw = new Typewriter();
  let ctrl: AbortController | null = null;

  async function runAi(kind: AiKind, text = pcText) {
    if (!text.trim()) return;
    ctrl?.abort();
    ctrl = new AbortController();
    const my = ctrl;
    aiKind = kind;
    aiSource = text;
    aiErr = null;
    tw.reset();
    haptic('light');
    try {
      for await (const d of ask(PROMPTS[kind](lang), { topic: `clipboard.${kind}`, title: 'Clipboard', data: { text, language: kind === 'translate' ? lang : undefined } }, my.signal)) {
        if (my !== ctrl) return;
        tw.push(d);
      }
      if (my === ctrl) {
        tw.end();
        if (!tw.target.trim()) aiErr = 'The assistant returned nothing.';
      }
    } catch (e) {
      if (my !== ctrl || (e as Error).name === 'AbortError') return;
      tw.end();
      aiErr = (e as Error).message || 'The assistant ran into a problem';
    }
  }

  function pickLang(l: string) {
    lang = l;
    localStorage.setItem('ao.clipboard.lang', l);
    haptic('select');
    runAi('translate', aiSource);
  }

  function closeAi() {
    ctrl?.abort();
    ctrl = null;
    aiKind = null;
    tw.reset();
  }

  const aiMeta = $derived(AI_KINDS.find((k) => k.id === aiKind));
  const aiBusy = $derived(!!aiKind && !aiErr && !tw.done);

  // ------------------------------------------------------------------ history
  function entryMenu(e: ClipEntry): MenuItem[] {
    return [
      { label: 'Copy to This Phone', icon: 'copy', run: () => copyToPhone(e.text) },
      { label: 'Send to PC', icon: 'laptop', run: () => sendText(e.text, { source: e.source }) },
      { label: 'Edit Before Sending', icon: 'edit', run: () => ((draft = e.text), queueMicrotask(grow), ta?.focus()) },
      { label: e.pinned ? 'Unpin' : 'Pin', icon: 'star', run: () => togglePin(e) },
      { label: 'Delete', icon: 'trash', destructive: true, run: () => removeEntry(e) },
    ];
  }
  function togglePin(e: ClipEntry) {
    const list = history.map((x) => (x.id === e.id ? { ...x, pinned: !x.pinned } : x));
    history = [...list.filter((x) => x.pinned), ...list.filter((x) => !x.pinned)];
    haptic('select');
  }
  function removeEntry(e: ClipEntry) {
    const before = history;
    history = history.filter((x) => x.id !== e.id);
    toast.undo('Removed from history', () => (history = before));
  }
  function clearHistory() {
    const before = history;
    history = history.filter((x) => x.pinned);
    haptic('warning');
    toast.undo('History cleared', () => (history = before));
  }

  const SRC: Record<ClipEntry['source'], { label: string; icon: 'laptop' | 'phone' | 'sparkle'; tint: 'accent' | 'good' | 'cool' }> = {
    pc: { label: 'From PC', icon: 'laptop', tint: 'accent' },
    phone: { label: 'From phone', icon: 'phone', tint: 'good' },
    ai: { label: 'AI result', icon: 'sparkle', tint: 'cool' },
  };
</script>

<Page title="Clipboard" onrefresh={() => load()}>
  {#if !enabled}
    <EmptyState icon="clipboard" title="Clipboard unavailable" body="The agent on this PC can’t read or set the clipboard." />
  {:else}
    <div class="stack">
      <!-- PC clipboard -->
      <Card title="On Your PC" icon="laptop" tint="accent" meta={fetchedAt ? (now - fetchedAt < 8000 ? 'Live' : ago(fetchedAt, now)) : undefined} stale={!!err && !!clip}>
        {#snippet accessory()}
          <Button variant="plain" size="sm" icon="refresh" round label="Refresh" loading={refreshing} onclick={() => load()} />
        {/snippet}

        {#if !clip && !err}
          <div class="sk">
            <Skeleton lines={3} />
          </div>
        {:else if !clip && err}
          <EmptyState compact tone="bad" icon="warning" title="Couldn’t read the clipboard" body={err}>
            {#snippet action()}
              <Button variant="tinted" size="sm" onclick={() => load()}>Try Again</Button>
            {/snippet}
          </EmptyState>
        {:else if clip?.kind === 'empty'}
          <EmptyState compact icon="clipboard" title="Nothing copied" body="Copy something on your PC and it shows up here." />
        {:else if clip?.kind === 'image'}
          <figure class="img">
            <img src={clip.image} alt="Copied on the PC" style:aspect-ratio="{clip.width} / {clip.height}" />
            <figcaption>Image · {clip.width}×{clip.height}</figcaption>
          </figure>
          <div class="row">
            <Button variant="tinted" icon="copy" full onclick={() => clip?.kind === 'image' && copyImageToPhone(clip.image)}>Copy to Phone</Button>
          </div>
        {:else if clip?.kind === 'text'}
          {@const long = clip.text.length > 280 || clip.text.split('\n').length > 6}
          <div class="text selectable" class:clamp={long && !expanded}>{clip.text}</div>
          <div class="foot">
            <span>{stats(clip.text)}{clip.truncated ? ' · truncated' : ''}</span>
            {#if long}
              <button type="button" class="more" onclick={() => (expanded = !expanded)}>{expanded ? 'Show Less' : 'Show All'}</button>
            {/if}
          </div>
          <div class="row">
            <Button variant="tinted" icon="copy" full onclick={() => copyToPhone(pcText)}>Copy to Phone</Button>
          </div>
        {/if}
      </Card>

      <!-- AI -->
      {#if aiOn && clip?.kind === 'text' && pcText.trim()}
        <section class="ai" aria-label="AI tools">
          {#each AI_KINDS as k (k.id)}
            <Pressable class="ai-t {aiKind === k.id ? 'on' : ''}" label="{k.label} the PC clipboard" haptic={false} onclick={() => runAi(k.id)}>
              <span class="ai-ic"><Icon name={k.icon} size={18} /></span>
              <span class="ai-l">{k.label}</span>
            </Pressable>
          {/each}
        </section>
      {/if}

      {#if aiKind && aiMeta}
        <Card title={aiMeta.label} icon="sparkle" tint="cool" meta={aiBusy ? `${aiMeta.verb}…` : undefined}>
          {#snippet accessory()}
            <Button variant="plain" size="sm" icon="close" round label="Discard" onclick={closeAi} />
          {/snippet}
          {#if aiKind === 'translate'}
            <div class="langs" role="listbox" aria-label="Language">
              {#each LANGS as l (l)}
                <Pressable class="lang {l === lang ? 'on' : ''}" role="option" selected={l === lang} haptic={false} onclick={() => l !== lang && pickLang(l)}>{l}</Pressable>
              {/each}
            </div>
          {/if}
          {#if aiErr}
            <EmptyState compact tone="bad" icon="warning" title="Couldn’t finish" body={aiErr}>
              {#snippet action()}
                <Button variant="tinted" size="sm" onclick={() => aiKind && runAi(aiKind, aiSource)}>Try Again</Button>
              {/snippet}
            </EmptyState>
          {:else if !tw.shown}
            <div class="sk ai-sk">
              <Skeleton lines={3} />
            </div>
          {:else}
            <div class="text result selectable" class:typing={!tw.done} aria-live="polite">{tw.shown}</div>
          {/if}
          {#if tw.done && !aiErr}
            <div class="row two">
              <Button variant="gray" icon="copy" full onclick={() => copyToPhone(tw.target.trim())}>Copy</Button>
              <Button variant="filled" icon="laptop" full loading={sending === 'send'} onclick={() => sendText(tw.target.trim(), { source: 'ai' })}>Send to PC</Button>
            </div>
            <p class="fine">AI can make mistakes — check it before you paste.</p>
          {/if}
        </Card>
      {/if}

      <!-- send -->
      <Card title="Send to PC" icon="phone" tint="good">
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
          <Button variant="gray" size="sm" icon="image" loading={sending === 'image'} onclick={() => photoInput?.click()}>Photo</Button>
          <span class="spacer"></span>
          {#if draft}
            <span class="count metric">{draft.length.toLocaleString()}</span>
          {/if}
        </div>
        <div class="row two">
          <Button variant="tinted" icon="keyboard" full disabled={!draft.trim() || !!sending} loading={sending === 'paste'} onclick={() => sendText(draft, { paste: true, clearDraft: true })}>Send & Paste</Button>
          <Button variant="filled" icon="send" full disabled={!draft.trim() || !!sending} loading={sending === 'send'} onclick={() => sendText(draft, { clearDraft: true })}>Copy to PC</Button>
        </div>
        <input bind:this={photoInput} type="file" accept="image/*" hidden onchange={sendPhoto} />
      </Card>

      <!-- history -->
      {#if history.length}
        <ListGroup header="Recent" footer="Kept on this phone. Tap to copy, touch and hold for more.">
          {#snippet action()}
            {#if history.some((e) => !e.pinned)}
              <button type="button" class="clear" onclick={clearHistory}>Clear</button>
            {/if}
          {/snippet}
          {#each history as e (e.id)}
            <ContextMenu items={entryMenu(e)} title={firstLine(e.text, 40)}>
              <ListRow title={firstLine(e.text) || '(whitespace)'} subtitle="{SRC[e.source].label} · {ago(e.at, now)}" icon={SRC[e.source].icon} iconTint={SRC[e.source].tint} haptic={false} onclick={() => copyToPhone(e.text)}>
                {#snippet accessory()}
                  {#if e.pinned}<span class="pin"><Icon name="star" size={14} /></span>{/if}
                  {#if pcText && e.text === pcText}<span class="now">On PC</span>{/if}
                {/snippet}
              </ListRow>
            </ContextMenu>
          {/each}
        </ListGroup>
      {:else if clip}
        <p class="empty-h">Things you copy on either device show up here.</p>
      {/if}

      {#if sending && sending !== 'image'}
        <span class="sr" role="status"><Spinner size={12} /> Sending…</span>
      {/if}
    </div>
  {/if}
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
  }
  .stack :global(.group) {
    margin: 0;
  }
  .sk {
    padding: var(--sp-1) 0 var(--sp-2);
  }
  .ai-sk {
    padding-top: var(--sp-3);
  }

  .text {
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: none;
  }
  .text.clamp {
    max-height: calc(1.45em * 6);
    overflow: hidden;
    mask-image: linear-gradient(to bottom, black 60%, transparent);
    -webkit-mask-image: linear-gradient(to bottom, black 60%, transparent);
  }
  .result {
    margin-top: var(--sp-3);
  }
  .text.typing::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--accent);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .more,
  .clear {
    appearance: none;
    border: 0;
    background: none;
    padding: 6px 0;
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .clear {
    font-size: var(--fs-subhead);
    font-weight: var(--w-regular);
  }
  .row {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .row.two > :global(*) {
    flex: 1;
  }
  .img {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .img img {
    display: block;
    width: 100%;
    max-height: 320px;
    object-fit: contain;
    border-radius: var(--r-inner);
    background: var(--fill-3);
  }
  .img figcaption {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  /* AI tiles */
  .ai {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .ai :global(.ai-t) {
    display: flex !important;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    padding: 12px;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    min-height: 80px;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .ai :global(.ai-t.on) {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--cool);
  }
  .ai-ic {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--cool) 16%, transparent);
    color: var(--cool);
  }
  .ai-l {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }

  .langs {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--card-pad));
    padding: 2px var(--card-pad);
  }
  .langs::-webkit-scrollbar {
    display: none;
  }
  .langs :global(.lang) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    min-height: 32px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .langs :global(.lang.on) {
    background: var(--cool);
    color: var(--on-accent);
  }
  .fine {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }

  /* send */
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

  .pin {
    color: var(--warn);
    display: inline-grid;
  }
  .now {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: var(--accent-soft);
    padding: 2px 8px;
    border-radius: var(--r-pill);
    white-space: nowrap;
  }
  .empty-h {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  :global([data-motion='reduce']) .text.typing::after {
    animation: none;
  }
</style>
