<!--
  Library: browse the Spotify library from Now Playing and play something directly — Liked Songs,
  Made For You mixes, your playlists and saved albums, plus search (songs, artists, playlists,
  albums). Tap a list to open it (Play / Shuffle + its songs); tap a song to play it in that
  context. Touch and hold a song for Play Next / Play Later.
  Backed by GET /media/library, GET /media/library/list?uri=, GET /media/library/search?q= and
  POST /media/play {uri, context_uri, shuffle} — agent extensions (mocked; see the backend gaps).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Button from '$lib/ui/Button.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import Glyph from './Glyph.svelte';
  import { mmss } from './look';
  import type { LibList, LibListDetail, LibSearch, LibTrack, Library, NowPlaying } from './types';

  interface Props {
    open: boolean;
    m: NowPlaying | null;
  }
  let { open = $bindable(), m }: Props = $props();

  let lib = $state<Library | null>(null);
  let libErr = $state<string | null>(null);
  /** the list that's open (null = library home / search) */
  let view = $state<LibListDetail | null>(null);
  let viewHead = $state<LibList | null>(null);
  let viewErr = $state<string | null>(null);
  let query = $state('');
  let results = $state<LibSearch | null>(null);
  let searchErr = $state<string | null>(null);
  let searching = $state(false);
  /** uri of the song / list that's starting */
  let busy = $state<string | null>(null);

  async function load() {
    libErr = null;
    try {
      lib = await api.get<Library>('/media/library', { query: { source: 'spotify' } });
    } catch (e) {
      libErr = (e as Error).message || "Couldn't reach Spotify";
    }
  }
  // fresh start each time the sheet opens; the library itself is cached for the session
  $effect(() => {
    if (!open) return;
    untrack(() => {
      view = null;
      viewHead = null;
      if (!lib) void load();
    });
  });

  // ---------------------------------------------------------------- search (debounced)
  let seq = 0;
  async function runSearch(q: string) {
    const mine = ++seq;
    searching = true;
    searchErr = null;
    try {
      const r = await api.get<LibSearch>('/media/library/search', { query: { q, source: 'spotify' } });
      if (mine === seq) results = r;
    } catch (e) {
      if (mine === seq) searchErr = (e as Error).message || 'Search failed';
    } finally {
      if (mine === seq) searching = false;
    }
  }
  $effect(() => {
    const q = query.trim();
    if (!q) {
      seq++;
      results = null;
      searching = false;
      searchErr = null;
      return;
    }
    const t = setTimeout(() => void runSearch(q), 220);
    return () => clearTimeout(t);
  });

  // ---------------------------------------------------------------- drill-in
  async function openList(l: LibList) {
    haptic('select');
    viewHead = l;
    view = null;
    viewErr = null;
    try {
      const d = await api.get<LibListDetail>('/media/library/list', { query: { uri: l.uri } });
      if (viewHead?.uri === l.uri) view = d;
    } catch (e) {
      if (viewHead?.uri === l.uri) viewErr = (e as Error).message || "Couldn't open that playlist";
    }
  }
  function back() {
    haptic('tick');
    viewHead = null;
    view = null;
    viewErr = null;
  }

  // ---------------------------------------------------------------- play
  async function play(body: { uri?: string; context_uri?: string; shuffle?: boolean }, key: string, name: string) {
    if (busy) return;
    busy = key;
    haptic('select');
    try {
      const r = await api.post<{ playing?: { title: string } }>('/media/play', body);
      haptic('success');
      toast.show(`Playing “${r?.playing?.title ?? name}”`, { icon: 'music' });
      setTimeout(() => (open = false), 250);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  const playTrack = (t: LibTrack, ctx?: LibList | null) => play({ uri: t.uri, context_uri: ctx?.uri }, t.uri, t.title);
  const playList = (l: LibList, shuffle = false) => play({ context_uri: l.uri, shuffle }, l.uri + (shuffle ? ':shuffle' : ''), l.name);

  async function enqueue(t: LibTrack, position: 'next' | 'last') {
    haptic('select');
    try {
      await api.post('/media/queue', { items: [{ title: t.title, artist: t.artist, album: t.album, duration_s: t.duration_s }], position });
      toast.show(position === 'next' ? `“${t.title}” plays next` : `“${t.title}” added to Up Next`, { icon: 'music' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  const trackMenu = (t: LibTrack, ctx?: LibList | null): MenuItem[] => [
    { label: 'Play Now', icon: 'play', run: () => void playTrack(t, ctx) },
    { label: 'Play Next', icon: 'arrow-up', run: () => void enqueue(t, 'next') },
    { label: 'Play Later', icon: 'arrow-down', run: () => void enqueue(t, 'last') },
  ];

  const isNow = (t: LibTrack) => !!m?.active && m.title === t.title && m.artist === t.artist;
  const songs = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'song' : 'songs'}`;
  const kindLabel = (l: LibList) => (l.kind === 'album' ? 'Album' : l.kind === 'artist' ? 'Artist' : l.kind === 'liked' ? 'Playlist' : 'Playlist');
  const sub = (l: LibList) =>
    l.kind === 'album' ? [l.owner, l.year].filter(Boolean).join(' · ') : l.kind === 'artist' ? 'Artist' : [l.owner && l.owner !== 'Tobin' ? `By ${l.owner}` : null, songs(l.count)].filter(Boolean).join(' · ');
  function hm(s: number) {
    const h = Math.floor(s / 3600);
    const min = Math.round((s % 3600) / 60);
    return h ? `${h} hr ${min} min` : `${min} min`;
  }

  const mixes = $derived(lib?.playlists.filter((p) => p.made_for_you) ?? []);
  const mine = $derived(lib?.playlists.filter((p) => !p.made_for_you) ?? []);
  const searchEmpty = $derived(!!results && !results.tracks.length && !results.playlists.length && !results.albums.length && !results.artists.length);
  const title = $derived(viewHead ? kindLabel(viewHead) : 'Library');
  const subtitle = $derived(viewHead ? undefined : lib?.account ? `Spotify · ${lib.account.name}` : 'Spotify');
</script>

{#snippet art(l: LibList | null, size: 'sm' | 'md' | 'lg' | 'tile')}
  <div class="art {size}" class:round={l?.kind === 'artist'} class:liked={l?.kind === 'liked'}>
    {#if l?.kind === 'liked'}
      <Glyph name="heart-fill" size={size === 'sm' ? 22 : size === 'lg' ? 64 : 34} />
    {:else if l?.artwork_url}
      <img src={artUrl(l.artwork_url)} alt="" loading="lazy" draggable="false" />
    {:else}
      <Icon name="music" size={20} />
    {/if}
  </div>
{/snippet}

{#snippet listRow(l: LibList, i: number)}
  <Pressable class="np-lib-row {i > 0 ? 'sep' : ''}" label="{l.name}, {kindLabel(l)}" haptic={false} onclick={() => openList(l)}>
    {@render art(l, 'sm')}
    <span class="tx">
      <span class="t">{l.name}</span>
      <span class="s">{sub(l)}</span>
    </span>
    <span class="chev"><Icon name="chevron-right" size={16} stroke={2.4} /></span>
  </Pressable>
{/snippet}

{#snippet trackRow(t: LibTrack, i: number, ctx: LibList | null, numbered: boolean)}
  {@const now = isNow(t)}
  <ContextMenu items={trackMenu(t, ctx)} title={t.title}>
    <Pressable class="np-lib-row track {i > 0 ? 'sep' : ''} {numbered ? 'numbered' : ''} {now ? 'now' : ''}" label="Play {t.title} by {t.artist}{now ? ', now playing' : ''}" haptic={false} onclick={() => playTrack(t, ctx)}>
      {#if numbered}
        <span class="idx num" aria-hidden="true">{#if now}<Icon name="waveform" size={16} stroke={2.2} />{:else}{i + 1}{/if}</span>
      {:else}
        <div class="art sm">
          {#if t.artwork_url}<img src={artUrl(t.artwork_url)} alt="" loading="lazy" draggable="false" />{/if}
          {#if now}<span class="eq"><Icon name="waveform" size={16} stroke={2.2} /></span>{/if}
        </div>
      {/if}
      <span class="tx">
        <span class="t">{t.title}</span>
        <span class="s">{#if t.explicit}<span class="e" aria-label="Explicit">E</span>{/if}{numbered && ctx?.kind === 'album' ? t.artist : `${t.artist}${t.album && ctx?.kind !== 'artist' ? ` · ${t.album}` : ''}`}</span>
      </span>
      {#if busy === t.uri}<Spinner size={16} />{:else if t.duration_s}<span class="v num">{mmss(t.duration_s)}</span>{/if}
    </Pressable>
  </ContextMenu>
{/snippet}

{#snippet skRows(n: number, header: string)}
  <ListGroup {header}>
    {#each Array.from({ length: n }, (_, k) => k) as k (k)}
      <div class="sk"><Skeleton w={48} h={48} r="8px" /><div class="skt"><Skeleton w="55%" h={15} /><Skeleton w="35%" h={13} /></div></div>
    {/each}
  </ListGroup>
{/snippet}

<Sheet bind:open {title} {subtitle} detents={['large']}>
  {#snippet leading()}
    {#if viewHead}
      <Pressable class="np-lib-back" label="Back to Library" haptic={false} onclick={back}>
        <Icon name="chevron-left" size={22} stroke={2.4} /><span>Library</span>
      </Pressable>
    {/if}
  {/snippet}

  {#if viewHead}
    <!-- ======================================================== a playlist / album / artist -->
    <header class="hero">
      {@render art(viewHead, 'lg')}
      <h2 class="name">{viewHead.name}</h2>
      <p class="owner">{viewHead.kind === 'album' ? viewHead.owner : viewHead.kind === 'artist' ? viewHead.owner : viewHead.owner === 'Spotify' ? 'Made for Tobin by Spotify' : `By ${viewHead.owner ?? 'you'}`}</p>
      <p class="meta num">
        {#if view}
          {[viewHead.kind === 'album' ? viewHead.year : null, viewHead.kind === 'artist' ? `${view.items.length} popular songs` : songs(view.count), view.duration_s && viewHead.kind !== 'liked' ? hm(view.duration_s) : null].filter(Boolean).join(' · ')}
        {:else}&nbsp;{/if}
      </p>
      <div class="cta">
        <Button variant="filled" full icon="play" loading={busy === viewHead.uri} disabled={!view?.items.length} haptic={false} onclick={() => viewHead && playList(viewHead)}>Play</Button>
        <Button variant="tinted" full loading={busy === viewHead.uri + ':shuffle'} disabled={!view?.items.length} haptic={false} onclick={() => viewHead && playList(viewHead, true)}>
          <span class="shuf"><Glyph name="shuffle" size={18} stroke={2.1} />Shuffle</span>
        </Button>
      </div>
      {#if viewHead.description}<p class="desc">{viewHead.description}</p>{/if}
    </header>

    {#if viewErr}
      <EmptyState compact icon="warning" title="Couldn't open {viewHead.name}" body={viewErr} action={{ label: 'Try again', onclick: () => viewHead && openList(viewHead), icon: 'refresh' }} />
    {:else if !view}
      {@render skRows(5, '')}
    {:else if !view.items.length}
      <EmptyState compact icon="music" title="No songs yet" body="Add songs to this playlist in Spotify and they'll show up here." />
    {:else}
      <ListGroup footer={view.items.length < view.count ? `Showing your ${view.items.length} most recent of ${songs(view.count)}.` : undefined}>
        {#each view.items as t, i (t.uri + i)}
          {@render trackRow(t, i, viewHead, viewHead.kind === 'album')}
        {/each}
      </ListGroup>
    {/if}
  {:else}
    <!-- ======================================================== library home / search -->
    <div class="search"><SearchField bind:value={query} placeholder="Songs, artists, playlists" cancel={!!query} oncancel={() => (query = '')} /></div>

    {#if query.trim()}
      {#if searchErr}
        <EmptyState compact icon="warning" title="Search didn't go through" body={searchErr} action={{ label: 'Try again', onclick: () => runSearch(query.trim()), icon: 'refresh' }} />
      {:else if !results || (searching && results.q.trim() !== query.trim() && !results.tracks.length)}
        {@render skRows(4, 'Songs')}
      {:else if searchEmpty}
        <EmptyState compact icon="search" title="No results for “{query.trim()}”" body="Check the spelling, or try an artist, song or playlist name." />
      {:else}
        <div class="results" class:stale={searching}>
          {#if results.tracks.length}
            <ListGroup header="Songs">
              {#each results.tracks as t, i (t.uri)}{@render trackRow(t, i, null, false)}{/each}
            </ListGroup>
          {/if}
          {#if results.artists.length}
            <ListGroup header="Artists">
              {#each results.artists as a, i (a.uri)}
                {@render listRow({ uri: a.uri, kind: 'artist', name: a.name, owner: a.followers ? `${a.followers.toLocaleString('en-US')} followers` : undefined, count: 0, artwork_url: a.artwork_url }, i)}
              {/each}
            </ListGroup>
          {/if}
          {#if results.playlists.length}
            <ListGroup header="Playlists">
              {#each results.playlists as l, i (l.uri)}{@render listRow(l, i)}{/each}
            </ListGroup>
          {/if}
          {#if results.albums.length}
            <ListGroup header="Albums">
              {#each results.albums as l, i (l.uri)}{@render listRow(l, i)}{/each}
            </ListGroup>
          {/if}
        </div>
      {/if}
    {:else if libErr && !lib}
      <EmptyState compact icon="warning" title="Couldn't load your library" body={libErr} action={{ label: 'Try again', onclick: load, icon: 'refresh' }} />
    {:else if !lib}
      <div class="tiles" aria-hidden="true">
        {#each [0, 1, 2] as k (k)}<div class="tile"><Skeleton w="100%" h={104} r="10px" /><Skeleton w="70%" h={13} /></div>{/each}
      </div>
      {@render skRows(4, 'Playlists')}
    {:else}
      <ListGroup>
        <Pressable class="np-lib-row liked-row" label="Liked Songs, {songs(lib.liked.count)}" haptic={false} onclick={() => lib && openList(lib.liked)}>
          {@render art(lib.liked, 'md')}
          <span class="tx">
            <span class="t">Liked Songs</span>
            <span class="s num">{songs(lib.liked.count)}</span>
          </span>
          <span class="chev"><Icon name="chevron-right" size={16} stroke={2.4} /></span>
        </Pressable>
      </ListGroup>

      {#if mixes.length}
        <h3 class="hd t-eyebrow">Made For You</h3>
        <div class="tiles">
          {#each mixes as l (l.uri)}
            <Pressable class="np-lib-tile" label="{l.name}, {l.description ?? 'mix'}" haptic={false} onclick={() => openList(l)}>
              {@render art(l, 'tile')}
              <span class="tt">{l.name}</span>
            </Pressable>
          {/each}
        </div>
      {/if}

      {#if mine.length}
        <ListGroup header="Playlists">
          {#each mine as l, i (l.uri)}{@render listRow(l, i)}{/each}
        </ListGroup>
      {/if}
      {#if lib.albums.length}
        <ListGroup header="Albums">
          {#each lib.albums as l, i (l.uri)}{@render listRow(l, i)}{/each}
        </ListGroup>
      {/if}
    {/if}
  {/if}
</Sheet>

<style>
  .search {
    margin: 0 0 var(--sp-4);
  }
  .hd {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    color: var(--label-2);
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }

  /* rows */
  :global(.np-lib-row) {
    position: relative;
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 64px;
    padding: 8px var(--sp-4);
    background: var(--surface);
    text-align: left;
    -webkit-user-select: none;
    user-select: none;
  }
  :global(.np-lib-row.sep)::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 48px + var(--sp-3));
    height: 0.5px;
    background: var(--separator);
  }
  :global(.np-lib-row.numbered) {
    min-height: 52px;
  }
  :global(.np-lib-row.numbered.sep)::before {
    left: calc(var(--sp-4) + 28px + var(--sp-3));
  }
  :global(.np-lib-row.liked-row) {
    min-height: 76px;
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    font-size: var(--fs-body);
    font-weight: var(--w-medium, 500);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  :global(.np-lib-row.now) .t,
  :global(.np-lib-row.now) .idx {
    color: var(--accent);
  }
  .s {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .e {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 3px;
    background: var(--fill-1, var(--fill-2));
    color: var(--label-2);
    font-size: 9px;
    font-weight: var(--w-bold, 700);
  }
  .v {
    flex: none;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .chev {
    flex: none;
    color: var(--label-3);
    display: grid;
  }
  .idx {
    flex: none;
    width: 28px;
    display: grid;
    place-items: center;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }

  /* artwork */
  .art {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    overflow: hidden;
    border-radius: 8px;
    background: var(--fill-2);
    color: var(--label-3);
  }
  .art.sm {
    width: 48px;
    height: 48px;
  }
  .art.md {
    width: 60px;
    height: 60px;
    border-radius: 10px;
  }
  .art.tile {
    width: 100%;
    aspect-ratio: 1;
    border-radius: 10px;
  }
  .art.lg {
    width: min(212px, 56vw);
    aspect-ratio: 1;
    border-radius: 14px;
    box-shadow: 0 14px 36px rgb(0 0 0 / 0.28);
  }
  .art.round {
    border-radius: 50%;
  }
  .art.liked {
    background: linear-gradient(135deg, #ff5f7e, #d81e4f);
    color: #fff;
  }
  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    pointer-events: none;
  }
  .eq {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: #fff;
    background: rgb(0 0 0 / 0.45);
  }

  /* Made For You tiles */
  .tiles {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-3);
    margin: 0 0 var(--sp-6, 28px);
    padding: 0 var(--sp-1, 4px);
  }
  .tile {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  :global(.np-lib-tile) {
    display: flex !important;
    flex-direction: column;
    gap: 7px;
    min-width: 0;
    text-align: left;
    border-radius: 10px;
  }
  .tt {
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium, 500);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* drill-in header */
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: var(--sp-2) var(--sp-2) var(--sp-5);
  }
  .name {
    margin: var(--sp-4) 0 0;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold, 700);
    color: var(--label);
    letter-spacing: -0.01em;
  }
  .owner {
    margin: 2px 0 0;
    font-size: var(--fs-body);
    color: var(--accent);
  }
  .meta {
    margin: 4px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .desc {
    margin: var(--sp-4) 0 0;
    max-width: 34ch;
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
  }
  .cta {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-3);
    width: 100%;
    max-width: 380px;
    margin-top: var(--sp-4);
  }
  .shuf {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  :global(.np-lib-back) {
    display: inline-flex !important;
    align-items: center;
    min-height: 44px;
    padding-right: 6px;
    margin-left: -8px;
    color: var(--accent);
    font-size: var(--fs-body);
  }

  .results {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .results.stale {
    opacity: 0.6;
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 8px var(--sp-4);
  }
  .skt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
</style>
