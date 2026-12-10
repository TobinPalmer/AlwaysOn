<!--
  Quick Look sheet for one file: preview (image, HEIC via server transcode, PDF first page,
  streaming video/audio from /files/download?inline=1, text), quick actions (Save to Photos/Phone,
  Share, Share Link, Open on PC), AI summary for text, info, and Move/Copy/Rename/Favorite/Delete.
-->
<script lang="ts">
  import type { FileEntry, FileRoots } from '$lib/types/system';
  import { untrack } from 'svelte';
  import { api, authedUrl } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { bytes } from '$lib/core/format';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import AiAnswer from '../AiAnswer.svelte';
  import FileIcon from '../FileIcon.svelte';
  import { previewUrl, thumbUrl } from '../FileThumb.svelte';
  import { isFav, toggleFav } from '../prefs.svelte.js';
  import { KIND_LABEL, baseName, kindOf, parentPath, previewKind, textual, when } from '../files';
  import { BLOB_MAX, copyText, openOnPc, saveLabel, saveToPhone, shareFiles } from './ops';

  interface Props {
    open: boolean;
    entry: FileEntry | null;
    roots: FileRoots | null;
    aiOn: boolean;
    /** start the AI summary as soon as the text is loaded */
    summarize?: boolean;
    locked?: boolean;
    onrename: (e: FileEntry) => void;
    onmove: (e: FileEntry, op: 'move' | 'copy') => void;
    onsharelink: (e: FileEntry) => void;
    ondelete: (e: FileEntry) => void;
    onshowinfolder: (e: FileEntry) => void;
  }
  let { open = $bindable(false), entry, roots, aiOn, summarize = false, locked = false, onrename, onmove, onsharelink, ondelete, onshowinfolder }: Props = $props();

  type Pv =
    | { kind: 'image' | 'heic'; url: string }
    | { kind: 'pdf'; url: string; pages: number | null }
    | { kind: 'video'; url: string | null; duration: number | null }
    | { kind: 'text'; text: string; more: boolean };
  let pv = $state<Pv | null>(null);
  let pvErr = $state(false);
  let sumNonce = $state(0);
  let busy = $state<Record<string, boolean>>({});
  let ctl: AbortController | null = null;

  const kind = $derived(entry ? previewKind(entry) : null);

  $effect(() => {
    const e = entry;
    if (!open || !e) return;
    pv = null;
    pvErr = false;
    sumNonce = 0;
    playing = false;
    vidErr = false;
    // untracked: resetAudio reads the bound <audio> element; tracking it would re-run this
    // effect when audio mounts, clearing aSrc and unmounting it again (loop).
    untrack(resetAudio);
    ctl?.abort();
    const c = (ctl = new AbortController());
    const pk = previewKind(e);
    const done = (v: Pv | null) => {
      if (c.signal.aborted) return;
      if (v) pv = v;
      else pvErr = true;
    };
    if (pk === 'image') void thumbUrl(e.path, e.modified_ms, 1024).then((u) => done(u ? { kind: 'image', url: u } : null));
    else if (pk === 'heic') void previewUrl(e.path, e.modified_ms, 1024).then((h) => done(h ? { kind: 'heic', url: h.url } : null));
    else if (pk === 'pdf') void previewUrl(e.path, e.modified_ms, 900).then((h) => done(h ? { kind: 'pdf', url: h.url, pages: h.pages ?? null } : null));
    else if (pk === 'video') void previewUrl(e.path, e.modified_ms, 900).then((h) => !c.signal.aborted && (pv = { kind: 'video', url: h?.url ?? null, duration: h?.duration ?? null }));
    else if (pk === 'text') {
      api
        .get<Response>('/files/download', { query: { path: e.path }, raw: true, headers: { Range: 'bytes=0-65535' }, signal: c.signal })
        .then((r) => r.text())
        .then((t) => {
          if (c.signal.aborted) return;
          pv = { kind: 'text', text: t.slice(0, 65536), more: (e.size ?? 0) > 65536 };
          if (summarize && aiOn) sumNonce = Date.now();
        })
        .catch(() => !c.signal.aborted && (pvErr = true));
    }
    return () => c.abort();
  });

  const inline = (e: FileEntry) => authedUrl('/files/download', { path: e.path, inline: 1 });
  const dur = (s: number | null | undefined) => {
    if (!s || !isFinite(s)) return '0:00';
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const ss = String(Math.floor(s % 60)).padStart(2, '0');
    return h ? `${h}:${String(m % 60).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };

  // ---------------------------------------------------------------- video
  let playing = $state(false);
  let vidErr = $state(false);
  function playVideo() {
    haptic('light');
    playing = true;
  }

  // ---------------------------------------------------------------- audio
  let audio = $state<HTMLAudioElement>();
  let aSrc = $state<string | null>(null);
  let aPlaying = $state(false);
  let aTime = $state(0);
  let aDur = $state(0);
  let aErr = $state(false);
  let aLoading = $state(false);
  function resetAudio() {
    audio?.pause();
    aSrc = null;
    aPlaying = false;
    aTime = 0;
    aDur = 0;
    aErr = false;
    aLoading = false;
  }
  async function toggleAudio() {
    if (!entry) return;
    haptic('light');
    if (!aSrc) {
      aSrc = inline(entry);
      aLoading = true;
      await Promise.resolve();
    }
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => ((aErr = true), (aLoading = false)));
    else audio.pause();
  }
  function seek(ev: Event) {
    const v = Number((ev.currentTarget as HTMLInputElement).value);
    if (audio && aDur) audio.currentTime = v;
    aTime = v;
  }

  $effect(() => {
    if (!open) {
      audio?.pause();
      ctl?.abort();
    }
  });

  // ---------------------------------------------------------------- misc
  const sumContext = $derived(
    entry && pv?.kind === 'text'
      ? { topic: 'file', title: entry.name, data: { name: entry.name, path: entry.path, size: entry.size, truncated: pv.more, text: pv.text.slice(0, 16000) } }
      : { topic: 'file' },
  );
  const fullDate = (ms: number | null) => {
    if (!ms) return '–';
    const d = new Date(ms);
    const w = when(ms);
    if (/^(Today|Yesterday)/.test(w)) return w;
    return d.toLocaleString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' });
  };
  const where = (e: FileEntry) => {
    const p = parentPath(e.path);
    return p ? (roots?.quick.find((r) => r.path && r.path.toLowerCase() === p.toLowerCase())?.name ?? baseName(p)) : '';
  };
  async function run(key: string, fn: () => Promise<void>) {
    busy[key] = true;
    try {
      await fn();
    } finally {
      busy[key] = false;
    }
  }
  let fav = $state(false);
  $effect(() => {
    fav = entry ? isFav(entry.path) : false;
  });
  function favToggle() {
    if (!entry) return;
    fav = toggleFav(entry);
    haptic(fav ? 'success' : 'light');
  }
</script>

<Sheet bind:open title={entry?.name ?? ''} subtitle={entry ? `${KIND_LABEL[kindOf(entry)]} · ${bytes(entry.size)}` : undefined} onclose={() => (ctl?.abort(), audio?.pause())}>
  {#if entry}
    {@const e = entry}
    <div class="ql-pv ql-{kind ?? 'none'}">
      {#if kind === 'image' || kind === 'heic'}
        {#if pv && (pv.kind === 'image' || pv.kind === 'heic')}
          <img class="ql-img" src={pv.url} alt={e.name} onerror={() => ((pv = null), (pvErr = true))} />
          {#if kind === 'heic'}<span class="ql-badge">{(e.ext ?? 'heic').toUpperCase()} · converted on your PC</span>{/if}
        {:else if pvErr}
          <div class="ql-ic"><FileIcon kind="image" ext={e.ext} size={88} /><span>{kind === 'heic' ? 'Your PC couldn’t convert this photo' : 'Preview unavailable'}</span></div>
        {:else}
          <Skeleton w="100%" h={260} r="14px" delay={0} />
        {/if}
      {:else if kind === 'pdf'}
        {#if pv?.kind === 'pdf'}
          <div class="ql-page"><img src={pv.url} alt="First page of {e.name}" onerror={() => ((pv = null), (pvErr = true))} /></div>
          <div class="ql-pdfbar">
            <span>Page 1{pv.pages ? ` of ${pv.pages}` : ''}</span>
            <Button variant="plain" size="sm" icon="external" onclick={() => window.open(inline(e), '_blank', 'noopener')}>Open Full PDF</Button>
          </div>
        {:else if pvErr}
          <div class="ql-ic"><FileIcon kind="pdf" size={88} /><span>Preview unavailable</span><Button variant="tinted" size="sm" icon="external" onclick={() => window.open(inline(e), '_blank', 'noopener')}>Open PDF</Button></div>
        {:else}
          <div class="ql-page sk"><Skeleton w="100%" h="100%" r="4px" delay={0} /></div>
        {/if}
      {:else if kind === 'video'}
        <div class="ql-video">
          {#if playing && !vidErr}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video src={inline(e)} poster={pv?.kind === 'video' ? (pv.url ?? undefined) : undefined} controls autoplay playsinline preload="metadata" onerror={() => (vidErr = true)}></video>
          {:else}
            {#if pv?.kind === 'video' && pv.url}
              <img src={pv.url} alt="" />
            {:else if !pv}
              <Skeleton w="100%" h="100%" r="0" delay={0} />
            {:else}
              <span class="ql-vph"><Icon name="film" size={40} stroke={1.6} /></span>
            {/if}
            {#if vidErr}
              <div class="ql-verr">
                <Icon name="warning" size={18} stroke={2.2} />
                <span>This video can’t stream to your phone. Open it on your PC or save it.</span>
              </div>
            {:else}
              <Pressable class="ql-play" onclick={playVideo} label="Play {e.name}"><Icon name="play" size={30} stroke={0} /></Pressable>
            {/if}
            {#if pv?.kind === 'video' && pv.duration}<span class="ql-dur">{dur(pv.duration)}</span>{/if}
          {/if}
        </div>
      {:else if kind === 'audio'}
        <div class="ql-audio">
          <span class="ql-art"><FileIcon kind="audio" ext={e.ext} size={64} /></span>
          <div class="ql-am">
            <span class="ql-an">{e.name.replace(/\.[^.]+$/, '')}</span>
            {#if aErr}
              <span class="ql-ae">Can’t play this format on your phone</span>
            {:else}
              <input class="ql-seek" type="range" min="0" max={aDur || 1} step="0.1" value={aTime} oninput={seek} disabled={!aDur} aria-label="Position" style="--p:{aDur ? (aTime / aDur) * 100 : 0}%" />
              <span class="ql-at"><span>{dur(aTime)}</span><span>{aDur ? `-${dur(aDur - aTime)}` : (e.ext ?? '').toUpperCase()}</span></span>
            {/if}
          </div>
          <Pressable class="ql-ap" onclick={toggleAudio} disabled={aErr} label={aPlaying ? 'Pause' : 'Play'}>
            {#if aLoading && !aPlaying}<span class="spin"></span>{:else}<Icon name={aPlaying ? 'pause' : 'play'} size={22} stroke={0} />{/if}
          </Pressable>
          {#if aSrc}
            <audio
              bind:this={audio}
              src={aSrc}
              preload="none"
              onplay={() => ((aPlaying = true), (aLoading = false))}
              onpause={() => (aPlaying = false)}
              onended={() => ((aPlaying = false), (aTime = 0))}
              ontimeupdate={() => audio && (aTime = audio.currentTime)}
              onloadedmetadata={() => audio && (aDur = audio.duration)}
              onerror={() => ((aErr = true), (aLoading = false), (aPlaying = false))}
            ></audio>
          {/if}
        </div>
      {:else if kind === 'text'}
        {#if pv?.kind === 'text'}
          <pre class="ql-txt">{pv.text}{pv.more ? '\n…' : ''}</pre>
        {:else if pvErr}
          <div class="ql-ic"><FileIcon kind={kindOf(e)} ext={e.ext} size={88} /><span>Preview unavailable</span></div>
        {:else}
          <div class="ql-tsk"><Skeleton w="82%" h={12} r="6px" delay={0} /><Skeleton w="64%" h={12} r="6px" delay={0} /><Skeleton w="90%" h={12} r="6px" delay={0} /><Skeleton w="48%" h={12} r="6px" delay={0} /></div>
        {/if}
      {:else}
        <div class="ql-ic"><FileIcon kind={kindOf(e)} ext={e.ext} size={96} /></div>
      {/if}
    </div>

    <div class="ql-acts">
      <Pressable class="ql-act" onclick={() => run('save', () => saveToPhone(e))} disabled={busy.save} label={saveLabel(e)}>
        <span class="aci">{#if busy.save}<span class="spin"></span>{:else}<Icon name={kindOf(e) === 'image' || kindOf(e) === 'video' ? 'image' : 'download'} size={22} stroke={2} />{/if}</span>
        <span class="acl">{saveLabel(e).replace('Save to ', 'Save to\u00a0')}</span>
      </Pressable>
      <Pressable class="ql-act" onclick={() => run('share', () => shareFiles([e]))} disabled={busy.share || (e.size ?? 0) > BLOB_MAX} label="Share">
        <span class="aci">{#if busy.share}<span class="spin"></span>{:else}<Icon name="share" size={22} stroke={2} />{/if}</span>
        <span class="acl">Share</span>
      </Pressable>
      <Pressable class="ql-act" onclick={() => onsharelink(e)} label="Share Link">
        <span class="aci"><Icon name="link" size={22} stroke={2} /></span>
        <span class="acl">Share Link</span>
      </Pressable>
      <Pressable class="ql-act" onclick={() => openOnPc(e)} label="Open on PC">
        <span class="aci"><Icon name="screen" size={22} stroke={2} /></span>
        <span class="acl">Open on PC</span>
      </Pressable>
    </div>

    {#if textual(e) && aiOn}
      <div class="ql-ai">
        {#if sumNonce}
          <AiAnswer context={sumContext} question="Summarize this file in a few bullet points. Mention anything I need to act on." title="Summary" nonce={sumNonce} onclose={() => (sumNonce = 0)} />
        {:else}
          <Button full variant="tinted" icon="sparkle" disabled={pv?.kind !== 'text'} onclick={() => (sumNonce = Date.now())}>Summarize This File</Button>
        {/if}
      </div>
    {/if}

    <ListGroup>
      <ListRow title="Kind" value={KIND_LABEL[kindOf(e)]} />
      <ListRow title="Size" value={e.size != null ? bytes(e.size) : '–'} />
      <ListRow title="Modified" value={fullDate(e.modified_ms)} />
      {#if parentPath(e.path)}
        <ListRow title="Where" value={where(e)} onclick={() => ((open = false), onshowinfolder(e))} chevron />
      {/if}
    </ListGroup>
    <Pressable class="ql-path" onclick={() => copyText(e.path, 'Path copied')} label="Copy path">
      <span class="fpt">{e.path}</span>
      <span class="fpc" aria-hidden="true"><Icon name="copy" size={16} stroke={2} /></span>
    </Pressable>

    <ListGroup>
      <ListRow title={fav ? 'Remove from Favorites' : 'Add to Favorites'} icon="star" iconTint="warn" onclick={favToggle} />
      {#if !locked}
        <ListRow title="Move…" icon="folder" iconTint="accent" onclick={() => onmove(e, 'move')} chevron />
      {/if}
      <ListRow title="Copy…" icon="copy" iconTint="neutral" onclick={() => onmove(e, 'copy')} chevron />
      {#if !locked}
        <ListRow title="Rename" icon="edit" iconTint="neutral" onclick={() => onrename(e)} />
      {/if}
    </ListGroup>
    {#if !locked}
      <ListGroup>
        <ListRow title="Move to Recycle Bin" icon="trash" iconTint="bad" destructive onclick={() => ((open = false), ondelete(e))} />
      </ListGroup>
    {/if}
  {/if}
</Sheet>

<style>
  .ql-pv {
    position: relative;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-4);
  }
  .ql-text {
    place-items: stretch;
  }
  .ql-img {
    display: block;
    width: 100%;
    max-height: 46vh;
    object-fit: contain;
    border-radius: 14px;
    background: var(--fill-3);
    animation: ql-fade 280ms var(--ease-out);
  }
  .ql-badge {
    position: absolute;
    left: 10px;
    bottom: 10px;
    padding: 4px 9px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: #fff;
    background: rgb(0 0 0 / 0.45);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  .ql-page {
    width: min(78%, 300px);
    aspect-ratio: 8.5 / 11;
    border-radius: 4px;
    overflow: hidden;
    background: #fff;
    box-shadow: 0 0 0 0.5px var(--separator), 0 10px 30px rgb(0 0 0 / 0.18);
    animation: ql-fade 280ms var(--ease-out);
  }
  .ql-page.sk {
    background: none;
    box-shadow: none;
  }
  .ql-page img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top;
  }
  .ql-pdfbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: min(78%, 300px);
    padding-top: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .ql-pdfbar :global(button) {
    margin-right: -10px;
  }
  .ql-video {
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: 14px;
    overflow: hidden;
    background: #000;
    display: grid;
    place-items: center;
  }
  .ql-video img,
  .ql-video video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #000;
  }
  .ql-video img {
    object-fit: cover;
    animation: ql-fade 280ms var(--ease-out);
  }
  .ql-vph {
    color: rgb(255 255 255 / 0.5);
  }
  .ql-video :global(.ql-play) {
    position: relative;
    display: grid !important;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    color: #fff;
    background: rgb(0 0 0 / 0.38);
    backdrop-filter: blur(14px) saturate(1.4);
    -webkit-backdrop-filter: blur(14px) saturate(1.4);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.22);
  }
  .ql-video :global(.ql-play svg) {
    margin-left: 3px;
  }
  .ql-dur {
    position: absolute;
    right: 10px;
    bottom: 10px;
    padding: 3px 8px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: #fff;
    background: rgb(0 0 0 / 0.5);
  }
  .ql-verr {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 10px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 12px;
    border-radius: 12px;
    font-size: var(--fs-footnote);
    color: #fff;
    background: rgb(0 0 0 / 0.6);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  .ql-audio {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    padding: 14px;
    border-radius: 16px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .ql-art {
    flex: none;
    display: grid;
    place-items: center;
    width: 72px;
    height: 72px;
    border-radius: 12px;
    background: var(--fill-3);
  }
  .ql-am {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ql-an {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ql-ae {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .ql-seek {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 18px;
    margin: 0;
    background: transparent;
  }
  .ql-seek::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--label-2) var(--p), var(--track) var(--p));
  }
  .ql-seek::-moz-range-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--label-2) var(--p), var(--track) var(--p));
  }
  .ql-seek::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 12px;
    height: 12px;
    margin-top: -4px;
    border-radius: 50%;
    background: var(--label);
  }
  .ql-seek::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border: 0;
    border-radius: 50%;
    background: var(--label);
  }
  .ql-seek:disabled::-webkit-slider-thumb {
    opacity: 0;
  }
  .ql-at {
    display: flex;
    justify-content: space-between;
    margin-top: -4px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .ql-audio :global(.ql-ap) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    color: var(--on-accent, #fff);
    background: var(--accent);
  }
  .ql-txt {
    width: 100%;
    margin: 0;
    max-height: 28vh;
    overflow: auto;
    padding: 14px 16px;
    border-radius: 14px;
    background: var(--fill-3);
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.55;
    color: var(--label-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    animation: ql-fade 280ms var(--ease-out);
  }
  .ql-tsk {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px;
    border-radius: 14px;
    background: var(--fill-3);
  }
  .ql-ic {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  @keyframes ql-fade {
    from {
      opacity: 0;
    }
  }
  .ql-acts {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
    margin-bottom: var(--sp-4);
  }
  :global(.ql-act) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 5px;
    min-height: 74px;
    padding: 11px 4px 9px !important;
    border-radius: 14px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .aci {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    color: var(--accent);
  }
  .acl {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label);
    text-align: center;
    line-height: 1.2;
  }
  .spin {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 2.4px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: ql-spin 800ms linear infinite;
  }
  :global(.ql-ap) .spin {
    border-color: rgb(255 255 255 / 0.35);
    border-top-color: #fff;
  }
  @keyframes ql-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .ql-ai {
    margin-bottom: var(--sp-4);
  }
  :global(.ql-path) {
    display: flex !important;
    align-items: flex-start;
    gap: 10px;
    width: 100%;
    margin: calc(-1 * var(--sp-3)) 0 var(--sp-4);
    padding: 10px var(--sp-4) !important;
    border-radius: 12px;
    text-align: left;
  }
  .fpt {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow-wrap: anywhere;
  }
  .fpc {
    flex: none;
    color: var(--accent);
    display: grid;
    padding-top: 1px;
  }
  :global([data-motion='reduce']) .ql-img,
  :global([data-motion='reduce']) .ql-page,
  :global([data-motion='reduce']) .ql-txt,
  :global([data-motion='reduce']) .ql-video img {
    animation: none;
  }
</style>
