<script lang="ts" module>
  import type { Mode } from './everyday/send';
  // drafts survive leaving and coming back to the page
  const draft = { mode: 'notify' as Mode, title: '', body: '', speak: '', url: '', clip: '', rate: 0 };
</script>

<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { AudioState } from '$lib/types/desktop';
  import { onDestroy, tick } from 'svelte';
  import { api } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { caps, session } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte';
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
  import Glyph from './everyday/Glyph.svelte';
  import {
    MODES, cleanRewrite, loadSends, modeMeta, parseLink, saveSends, speakSeconds, withSend,
    type ModeMeta, type Sent, type SendMode,
  } from './everyday/send';

  let { params: _params }: PageProps = $props();

  const pcName = $derived(session.info?.name || session.info?.hostname || 'your PC');
  const aiOn = $derived(!caps.known || caps.has('ai'));
  const avail = (m: ModeMeta) => !m.cap || !caps.known || caps.has(m.cap);

  // ---------------------------------------------------------------- composer state
  let mode = $state<Mode>(draft.mode);
  let title = $state(draft.title);
  let body = $state(draft.body);
  let speakText = $state(draft.speak);
  let url = $state(draft.url);
  let clip = $state(draft.clip);
  let rate = $state(draft.rate);
  $effect(() => {
    Object.assign(draft, { mode, title, body, speak: speakText, url, clip, rate });
  });

  const meta = $derived(modeMeta(mode));
  const ok = $derived(avail(meta));
  const link = $derived(parseLink(url));
  const text = $derived(mode === 'notify' ? body : mode === 'speak' ? speakText : mode === 'clip' ? clip : url);
  const canSend = $derived(
    ok && (mode === 'notify' ? !!(title.trim() || body.trim()) : mode === 'link' ? !!link?.ok : !!text.trim()),
  );

  function setText(v: string) {
    if (mode === 'notify') body = v;
    else if (mode === 'speak') speakText = v;
    else if (mode === 'clip') clip = v;
    else url = v;
  }

  function pickMode(m: ModeMeta) {
    if (m.id === mode) return;
    stopRewrite();
    mode = m.id;
  }

  // ---------------------------------------------------------------- sending
  let busy = $state(false);
  let sent = $state(false);
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  let sends = $state<Sent[]>(loadSends());

  async function deliver(s: { mode: SendMode; title?: string; text: string; rate?: number }) {
    if (s.mode === 'notify') await api.post('/notify', { title: s.title?.trim() || undefined, body: s.text.trim() || undefined });
    else if (s.mode === 'speak') await api.post('/speak', { text: s.text.trim(), rate: s.rate ?? 0 });
    else if (s.mode === 'link') await api.post('/open-url', { url: s.text });
    else await api.post('/clipboard', { text: s.text });
  }

  async function send() {
    if (!canSend || busy || mode === 'find') return;
    const s =
      mode === 'link'
        ? { mode, text: link!.url }
        : mode === 'notify'
          ? { mode, title: title.trim() || undefined, text: body }
          : mode === 'speak'
            ? { mode, text: speakText, rate }
            : { mode, text: clip };
    busy = true;
    stopRewrite();
    try {
      await deliver(s);
      haptic('success');
      sends = withSend(sends, s);
      saveSends(sends);
      if (mode === 'notify') (title = ''), (body = '');
      else setText('');
      sent = true;
      clearTimeout(sentTimer);
      sentTimer = setTimeout(() => (sent = false), 1600);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  let resending = $state<string | null>(null);
  async function sendAgain(s: Sent) {
    const m = modeMeta(s.mode);
    if (!avail(m)) return void toast.warning(m.missing);
    resending = s.id;
    try {
      await deliver(s);
      haptic('success');
      sends = withSend(sends, s);
      saveSends(sends);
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
    if (s.mode === 'notify') (title = s.title ?? ''), (body = s.text);
    else if (s.mode === 'speak') (speakText = s.text), (rate = s.rate ?? 0);
    else if (s.mode === 'link') url = s.text;
    else clip = s.text;
    await tick();
    scroller()?.scrollTo({ top: 0, behavior: 'smooth' });
    focusField();
  }

  function clearSends() {
    const prev = sends;
    sends = [];
    saveSends([]);
    toast.undo('Recents cleared', () => {
      sends = prev;
      saveSends(prev);
    });
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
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

  const PHRASES: Record<'notify' | 'speak', string[]> = {
    notify: ['Dinner’s ready', 'Come downstairs', 'Leaving in 5 minutes', 'Can you call me?', 'Check your phone'],
    speak: ['Dinner’s ready!', 'Time to go!', 'Can you come here for a sec?', 'Bedtime in 10 minutes', 'Call me back'],
  };
  const LINKS = [
    { label: 'YouTube', url: 'youtube.com' },
    { label: 'Spotify', url: 'spotify:' },
    { label: 'Gmail', url: 'mail.google.com' },
    { label: 'Sound Settings', url: 'ms-settings:sound' },
    { label: 'Windows Update', url: 'ms-settings:windowsupdate' },
  ];

  // ---------------------------------------------------------------- AI rewrite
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

  async function rewrite(st: (typeof STYLES)[number]) {
    if (rewriting || !text.trim()) return;
    const before = text;
    const m = mode;
    rwCtl = new AbortController();
    const ctl = rwCtl;
    rewriting = st.id;
    let out = '';
    try {
      for await (const piece of ask(
        st.q,
        { topic: 'notify', title: 'Send to PC', data: { text: before, mode: m, style: st.id } },
        ctl.signal,
      )) {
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

  // ---------------------------------------------------------------- PC volume (speak / find)
  let audio = $state<AudioState | null>(null);
  const audioOn = $derived(!caps.known || caps.has('audio'));
  $effect(() => {
    if ((mode === 'speak' || mode === 'find') && audioOn && !audio) loadAudio();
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

  // ---------------------------------------------------------------- find my PC
  let finding = $state(false);
  let ringing = $state(false);
  let restoreTo = $state<{ volume: number; muted: boolean } | null>(null);
  let ringTimer: ReturnType<typeof setTimeout> | undefined;
  const ttsOn = $derived(!caps.known || caps.has('tts'));
  const notifyOn = $derived(!caps.known || caps.has('notify'));

  async function findPc() {
    finding = true;
    try {
      const a = audio ?? (await api.get<AudioState>('/audio', { timeoutMs: 6000 }).catch(() => null));
      if (a && !restoreTo) restoreTo = { volume: a.volume, muted: a.muted };
      await Promise.all([api.post('/audio/mute', { muted: false }), api.post('/audio/volume', { value: 1 })]);
      if (audio) (audio.volume = 1), (audio.muted = false);
      const jobs: Promise<unknown>[] = [];
      if (ttsOn) jobs.push(api.post('/speak', { text: 'Over here! I’m over here! Over here!', rate: 0 }));
      if (notifyOn) jobs.push(api.post('/notify', { title: 'Find My PC', body: 'Someone is looking for this PC from their phone.' }));
      await Promise.all(jobs);
      haptic('success');
      ringing = true;
      clearTimeout(ringTimer);
      ringTimer = setTimeout(() => (ringing = false), 9000);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      finding = false;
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

  onDestroy(() => {
    stopRewrite();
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
  const recentLine = (s: Sent) => (s.mode === 'notify' ? [s.title, s.text].filter(Boolean).join(' — ') : s.mode === 'link' ? (parseLink(s.text)?.title ?? s.text) : s.text);
  const speakLen = $derived(speakSeconds(speakText, rate));
</script>

{#snippet modeIcon(m: ModeMeta, size: number)}
  {#if m.glyph}<Glyph name={m.glyph} {size} stroke={1.9} />{:else if m.icon}<Icon name={m.icon} {size} stroke={1.9} />{/if}
{/snippet}

<Page title="Send to PC" subtitle={`To ${pcName}`}>
  <div class="snd" bind:this={root}>
    <!-- ================================================================ mode picker -->
    <div class="modes" role="tablist" aria-label="What to send">
      {#each MODES as m (m.id)}
        <Pressable
          class="mode m-{m.id} {m.id === mode ? 'on' : ''} {avail(m) ? '' : 'off'}"
          role="tab"
          selected={m.id === mode}
          haptic="select"
          feedback="scale"
          label={m.label}
          onclick={() => pickMode(m)}
          style="--tone:{m.tone}"
        >
          <span class="mic" aria-hidden="true">{@render modeIcon(m, 24)}</span>
          <span class="mlb">{m.label}</span>
        </Pressable>
      {/each}
    </div>

    {#if !ok}
      <div class="na surface">
        <EmptyState icon="info" title={`${meta.label} isn’t available`} body={meta.missing} compact />
      </div>
    {:else if mode === 'find'}
      <!-- ================================================================ find my PC -->
      <section class="find surface" class:ring={ringing}>
        <div class="rings" aria-hidden="true">
          <span></span><span></span><span></span>
          <div class="core"><Icon name="laptop" size={34} stroke={1.7} /></div>
        </div>
        <h2>{ringing ? `Playing on ${pcName}` : 'Find My PC'}</h2>
        <p>
          {#if ringing}
            Volume is turned all the way up{ttsOn ? ' and your PC is calling out “Over here!”' : ''}{notifyOn ? '. A notification is on screen too.' : '.'}
          {:else}
            Turns the volume all the way up{ttsOn ? ', calls out “Over here!”' : ''}{notifyOn ? ' and shows a notification' : ''} — handy for finding it, or getting someone’s attention.
          {/if}
        </p>
        <div class="fact">
          <HoldButton
            full
            tone="accent"
            icon="volume"
            label={ringing ? 'Hold to Play Again' : 'Hold to Play Sound'}
            holdingLabel="Keep holding…"
            busy={finding}
            onconfirm={findPc}
          />
          {#if restoreTo}
            <Button full variant="gray" size="lg" loading={restoring} onclick={restoreVolume}>
              Restore Volume to {Math.round(restoreTo.volume * 100)}%{restoreTo.muted ? ' and Mute' : ''}
            </Button>
          {/if}
        </div>
      </section>
      {#if !ttsOn}
        <p class="hint t-footnote">This PC can’t speak, so only the volume and notification are used.</p>
      {/if}
    {:else}
      <!-- ================================================================ composer -->
      {#if mode === 'notify'}
        <div class="desk" aria-label="Preview">
          <div class="toast" class:empty={!title.trim() && !body.trim()}>
            <div class="th">
              <span class="tapp"><Icon name="bell" size={11} stroke={2.4} /></span>
              <span>AlwaysOn</span>
              <span class="tnow">now</span>
            </div>
            <strong class="tt">{title.trim() || 'AlwaysOn'}</strong>
            <span class="tb">{body.trim() || 'Your message appears here.'}</span>
          </div>
        </div>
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
            onkeydown={onKey}
          />
          <textarea
            class="fin area"
            data-main
            bind:value={body}
            use:autosize={body}
            readonly={!!rewriting}
            placeholder="Message"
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
              <Spinner size={13} /> Rewriting…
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

      {#if mode === 'speak'}
        <div class="opts surface">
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

      <!-- suggestions when empty, AI rewrite once there's text -->
      {#if (mode === 'notify' || mode === 'speak') && !text.trim() && !(mode === 'notify' && title.trim())}
        <div class="chips" role="group" aria-label="Suggestions">
          {#each PHRASES[mode] as p (p)}
            <Pressable class="chip" haptic="select" onclick={() => (setText(p), focusField())}>{p}</Pressable>
          {/each}
        </div>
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
        <div class="chips" role="group" aria-label="Rewrite with AI">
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
      {:else}
        <div class="chips-gap"></div>
      {/if}

      <div class="go">
        <Button full size="lg" icon={sent ? 'check' : mode === 'link' ? 'external' : mode === 'clip' ? 'copy' : 'send'} loading={busy} disabled={!canSend && !sent} onclick={send}>
          {sent ? (mode === 'clip' ? 'Copied' : mode === 'link' ? 'Opened' : 'Sent') : meta.verb}
        </Button>
      </div>
      {#if mode === 'clip'}
        <p class="hint t-footnote">
          Need what’s on the PC?
          <Pressable class="lnk" haptic="tick" onclick={() => nav.push('clipboard')}>Open Clipboard</Pressable>
        </p>
      {/if}
    {/if}

    <!-- ================================================================ recents -->
    {#if sends.length}
      <ListGroup header="Recent">
        {#snippet action()}
          <Pressable class="gclr" haptic="tick" onclick={clearSends}>Clear</Pressable>
        {/snippet}
        {#each sends as s (s.id)}
          {@const m = modeMeta(s.mode)}
          <div class="rrow" style="--tone:{m.tone}">
            <Pressable class="rmain" feedback="highlight" haptic="tick" onclick={() => reuse(s)} label={`Edit and resend: ${recentLine(s)}`}>
              <span class="ric" aria-hidden="true">{@render modeIcon(m, 17)}</span>
              <span class="rtx">
                <span class="rt">{recentLine(s)}</span>
                <span class="rs">{m.noun}{s.mode === 'speak' && s.rate ? (s.rate < 0 ? ' · Slower' : ' · Faster') : ''} · {ago(s.at, now)}</span>
              </span>
            </Pressable>
            <Pressable class="ragain" haptic="light" disabled={!!resending} onclick={() => sendAgain(s)} label={`Send again: ${recentLine(s)}`}>
              {#if resending === s.id}<Spinner size={16} />{:else}<Icon name="arrow-up-circle" size={24} stroke={1.7} />{/if}
            </Pressable>
          </div>
        {/each}
      </ListGroup>
    {:else if mode !== 'find'}
      <p class="hint t-footnote empty">Things you send show up here so you can send them again with one tap.</p>
    {/if}
  </div>
</Page>

<style>
  .snd {
    padding-bottom: var(--sp-8);
  }

  /* ---------------------------------------------------------------- modes */
  .modes {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 4px;
    margin: 0 0 var(--sp-5);
  }
  .modes :global(.mode) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 2px 0;
    border-radius: var(--r-sm);
  }
  .mic {
    display: grid;
    place-items: center;
    width: 54px;
    height: 54px;
    border-radius: 16px;
    background: var(--surface);
    color: var(--tone);
    box-shadow: var(--shadow-card);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      transform var(--dur-ui) var(--ease-out);
  }
  .modes :global(.mode.on .mic) {
    background: var(--tone);
    color: var(--tile-on-bg);
    transform: scale(1.04);
  }
  .modes :global(.mode.m-clip.on .mic) {
    color: var(--tile-on-fg);
  }
  .mlb {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    letter-spacing: -0.01em;
    white-space: nowrap;
    transition: color var(--dur-ui) var(--ease-out);
  }
  .modes :global(.mode.on .mlb) {
    color: var(--label);
  }
  .modes :global(.mode.off) {
    opacity: 0.45;
  }

  .na {
    border-radius: var(--r-card);
    padding: var(--sp-5) var(--sp-4);
  }

  /* ---------------------------------------------------------------- notification preview */
  .desk {
    position: relative;
    display: flex;
    justify-content: flex-end;
    align-items: flex-end;
    min-height: 132px;
    padding: var(--sp-4);
    margin-bottom: var(--sp-3);
    border-radius: var(--r-card);
    overflow: hidden;
    background:
      radial-gradient(120% 90% at 0% 0%, color-mix(in oklch, var(--cool) 40%, transparent), transparent 60%),
      radial-gradient(90% 80% at 100% 100%, color-mix(in oklch, var(--accent) 34%, transparent), transparent 65%),
      var(--fill-3);
  }
  .desk::after {
    content: '';
    position: absolute;
    inset: auto 0 0 0;
    height: 10px;
    background: color-mix(in srgb, var(--label) 10%, transparent);
  }
  .toast {
    position: relative;
    z-index: 1;
    width: min(100%, 300px);
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px 12px;
    margin-bottom: 6px;
    border-radius: 10px;
    background: var(--material-solid);
    box-shadow: var(--shadow-float);
    border: 0.5px solid var(--hairline);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .toast.empty {
    opacity: 0.72;
  }
  .th {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption2);
    color: var(--label-2);
    margin-bottom: 4px;
  }
  .tapp {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 4px;
    background: var(--accent);
    color: var(--tile-on-bg);
  }
  .tnow {
    margin-left: auto;
    color: var(--label-3);
  }
  .tt {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tb {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .toast.empty .tb {
    color: var(--label-3);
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
  .cfoot :global(.cpaste) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 10px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }

  /* ---------------------------------------------------------------- speak options */
  .opts {
    margin-top: var(--sp-3);
    border-radius: var(--r-card);
    padding: 0 var(--card-pad);
  }
  .orow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-4);
    min-height: 52px;
  }
  .orow + .orow {
    border-top: 0.5px solid var(--separator);
  }
  .olb {
    color: var(--label);
    white-space: nowrap;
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

  /* ---------------------------------------------------------------- chips */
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

  .hint {
    color: var(--label-3);
    text-align: center;
    margin: var(--sp-4) var(--sp-4) 0;
  }
  .hint.empty {
    margin-top: var(--sp-7);
  }
  .hint :global(.lnk) {
    display: inline !important;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }

  /* ---------------------------------------------------------------- find */
  .find {
    border-radius: var(--r-card);
    padding: var(--sp-7) var(--card-pad) var(--card-pad);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }
  .rings {
    position: relative;
    width: 168px;
    height: 168px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-5);
  }
  .rings span {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 1.5px solid var(--good);
    opacity: 0;
    transform: scale(0.45);
    animation: pulse 3.6s var(--ease-out) infinite;
  }
  .rings span:nth-child(2) {
    animation-delay: 1.2s;
  }
  .rings span:nth-child(3) {
    animation-delay: 2.4s;
  }
  .find.ring .rings span {
    animation-duration: 1.5s;
    border-width: 2.5px;
  }
  .find.ring .rings span:nth-child(2) {
    animation-delay: 0.5s;
  }
  .find.ring .rings span:nth-child(3) {
    animation-delay: 1s;
  }
  @keyframes pulse {
    0% {
      opacity: 0;
      transform: scale(0.45);
    }
    15% {
      opacity: 0.7;
    }
    100% {
      opacity: 0;
      transform: scale(1);
    }
  }
  .core {
    position: relative;
    display: grid;
    place-items: center;
    width: 84px;
    height: 84px;
    border-radius: 50%;
    background: var(--good);
    color: var(--tile-on-bg);
    box-shadow: 0 8px 24px color-mix(in oklch, var(--good) 40%, transparent);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .find.ring .core {
    animation: nudge 0.5s var(--ease-in-out) infinite alternate;
  }
  @keyframes nudge {
    from {
      transform: rotate(-4deg) scale(1.03);
    }
    to {
      transform: rotate(4deg) scale(1.03);
    }
  }
  .find h2 {
    margin: 0;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .find p {
    margin: var(--sp-2) 0 var(--sp-6);
    max-width: 34ch;
    color: var(--label-2);
    font-size: var(--fs-subhead);
    line-height: 1.4;
  }
  .fact {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  :global([data-motion='reduce']) .rings span,
  :global([data-motion='reduce']) .core {
    animation: none !important;
  }
  :global([data-motion='reduce']) .rings span {
    opacity: 0.25;
    transform: none;
  }
  :global([data-motion='reduce']) .rings span:nth-child(1) {
    transform: scale(0.66);
  }
  :global([data-motion='reduce']) .rings span:nth-child(2) {
    transform: scale(0.83);
  }

  /* ---------------------------------------------------------------- recents */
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
  .rrow + .rrow::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 32px + 12px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .rrow :global(.rmain) {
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
  .rrow :global(.ragain) {
    display: grid !important;
    place-items: center;
    flex-shrink: 0;
    width: 52px;
    height: 52px;
    margin-right: 2px;
    color: var(--accent);
  }

  :global([data-theme='light']) .mic {
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
  }
</style>
