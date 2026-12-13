<!--
  Now Playing (Apple Music–style): the cover over a blurred, colour-matched backdrop; swipe the cover
  to skip, hold it for more. Growing line scrubber, transport, master volume with the current output
  named underneath, then lyrics · shuffle · AirPlay · repeat · Up Next. Love sits beside ••• in the
  title row (Music's star) and a running sleep timer replaces the source pill under the scrubber,
  so the whole hero ends above the floating tab bar at rest (the cover shrinks on short screens).
  Below: per-app mixer with presets (own skeleton) and an assistant that previews real changes
  (queue, mixer, automations) as chips for you to confirm.
  The library button (nav bar, ••• menu, or the empty state) opens the Spotify library sheet: Liked
  Songs, Made For You, playlists, albums and search, and plays a pick straight away.
  `#/media?sheet=queue|lyrics|meaning|output|library` opens a sheet directly (the sheets mount before the track arrives).
  The header is always the large "Now Playing" title (matches the route placeholder, so no jump on
  cold load); the hero is masked off under the nav bar as you scroll so nothing ghosts through it,
  and a compact play/pause appears in the bar once the transport has scrolled away.
  The current track is mirrored to the phone's lock screen via the Media Session API.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { topic, hub } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { clamp } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { optimistic, coalesce } from '$lib/core/actions';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import type { AudioDevice, MediaCommand } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';
  import { ambientOf, type Hsl } from './media/ambient';
  import { shortName } from './media/audio';
  import Artwork from './media/nowplaying/Artwork.svelte';
  import Scrubber from './media/nowplaying/Scrubber.svelte';
  import Transport from './media/nowplaying/Transport.svelte';
  import Glyph from './media/nowplaying/Glyph.svelte';
  import Mixer from './media/nowplaying/Mixer.svelte';
  import AudioAssist from './media/nowplaying/AudioAssist.svelte';
  import QueueSheet from './media/nowplaying/QueueSheet.svelte';
  import LyricsSheet from './media/nowplaying/LyricsSheet.svelte';
  import OutputSheet from './media/nowplaying/OutputSheet.svelte';
  import LibrarySheet from './media/nowplaying/LibrarySheet.svelte';
  import { appLook, appBrand, mmss } from './media/nowplaying/look';
  import { setMetadata, setPosition, bindHandlers } from './media/nowplaying/session';
  import { untrack } from 'svelte';
  import type { Audio, NowPlaying, RepeatMode } from './media/nowplaying/types';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);

  const mt = topic<NowPlaying>('media');
  const at = topic<Audio>('audio');
  const m = $derived(mt.value);
  const a = $derived(at.value);
  const active = $derived(!!m?.active && !!m.title);

  // ---------------------------------------------------------------- reachability
  // The topic normally answers within a second. If nothing arrives in ~6 s, ask REST directly;
  // if that fails too, say so instead of showing a skeleton forever.
  let failed = $state(false);
  let probing = $state(false);
  async function probe() {
    probing = true;
    try {
      hub.inject('media', await api.get<NowPlaying>('/media'));
      failed = false;
    } catch {
      failed = true;
    } finally {
      probing = false;
    }
  }
  $effect(() => {
    if (m) {
      failed = false;
      return;
    }
    const id = setTimeout(probe, 6000);
    return () => clearTimeout(id);
  });

  // ---------------------------------------------------------------- position
  let now = $state(Date.now());
  $effect(() => {
    if (!m?.playing) return;
    const id = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(id);
  });
  const pos = $derived.by(() => {
    if (!m || m.position_s == null) return null;
    const p = m.playing && m.position_ts ? m.position_s + (now - m.position_ts) / 1000 : m.position_s;
    return m.duration_s ? clamp(p, 0, m.duration_s) : Math.max(0, p);
  });
  const dur = $derived(m?.duration_s ?? null);
  let scrub = $state<number | null>(null);
  let scrubbing = $state(false);
  const frac = $derived(scrub ?? (pos != null && dur ? pos / dur : 0));
  const shownPos = $derived(scrub != null && dur ? scrub * dur : pos);
  const canSeek = $derived(!!dur && m?.can_seek !== false);

  async function seekTo(position_s: number) {
    if (!m) return;
    const prev = m;
    position_s = Math.round(position_s * 10) / 10;
    mt.patch((x) => ({ ...x, position_s, position_ts: Date.now() }));
    now = Date.now();
    scrub = null;
    try {
      await api.post('/media/seek', { position_s });
    } catch (e) {
      mt.patch(() => prev);
      toast.error(e);
    }
  }
  const seek = (v: number) => (dur ? seekTo(v * dur) : undefined);

  // ---------------------------------------------------------------- artwork + ambient
  const art = $derived(active ? artUrl(m?.artwork_url) : null);
  let amb = $state<Hsl | null>(null);
  $effect(() => {
    const src = art;
    if (!src) {
      amb = null;
      return;
    }
    let live = true;
    void ambientOf(src).then((c) => live && (amb = c));
    return () => {
      live = false;
    };
  });
  const washStyle = $derived(amb ? `--h:${Math.round(amb.h * 360)};--s:${Math.round(amb.s * 100)}%;--l:${Math.round(amb.l * 100)}%` : '');
  let artwork = $state<ReturnType<typeof Artwork>>();

  // ---------------------------------------------------------------- transport
  async function cmd(c: MediaCommand, times = 1) {
    if (!m) return;
    const prev = m;
    haptic(c === 'toggle' ? 'medium' : 'light');
    if (c === 'toggle') mt.patch((v) => ({ ...v, playing: !v.playing, position_s: pos, position_ts: Date.now() }));
    if (c === 'previous' && times === 1 && (pos ?? 0) > 3) mt.patch((v) => ({ ...v, position_s: 0, position_ts: Date.now() }));
    try {
      for (let i = 0; i < times; i++) await api.post(`/media/${c}`);
    } catch (e) {
      mt.patch(() => prev);
      toast.error(e);
    }
  }
  /** previous: restart the song if we're past 3 s (no slide), else go back with the cover animation */
  function previous() {
    if ((pos ?? 0) > 3) void cmd('previous');
    else artwork?.skip('previous');
  }
  /** from the artwork (swipe or skip()) — a swipe back always means the previous song */
  function onskip(dir: 'next' | 'previous') {
    if (dir === 'next') void cmd('next');
    else void cmd('previous', (pos ?? 0) > 3 ? 2 : 1);
  }

  // ---------------------------------------------------------------- library extras (agent extension)
  const lib = $derived(!!m && (m.shuffle !== undefined || m.repeat !== undefined));
  function flip<K extends 'shuffle' | 'repeat' | 'liked'>(key: K, value: NowPlaying[K], path: string, body: Record<string, unknown>, msg: string) {
    if (!m) return;
    const old = m[key];
    void optimistic({
      apply: () => mt.patch((x) => ({ ...x, [key]: value })),
      rollback: () => mt.patch((x) => ({ ...x, [key]: old })),
      run: () => api.post(path, body),
      errorMessage: msg,
    });
  }
  function toggleShuffle() {
    if (!m) return;
    haptic('select');
    flip('shuffle', !m.shuffle, '/media/shuffle', { on: !m.shuffle }, "Couldn't change shuffle");
  }
  const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };
  function cycleRepeat() {
    if (!m) return;
    haptic('select');
    const to = NEXT_REPEAT[m.repeat ?? 'off'];
    flip('repeat', to, '/media/repeat', { mode: to }, "Couldn't change repeat");
  }
  let heartPop = $state(0);
  function toggleLike() {
    if (!m) return;
    const to = !m.liked;
    haptic(to ? 'success' : 'light');
    if (to) heartPop++;
    flip('liked', to, '/media/like', { liked: to }, "Couldn't update your library");
  }

  // ---------------------------------------------------------------- menu (artwork long-press / ••• button)
  let launching = $state(false);
  async function openApp() {
    launching = true;
    try {
      await api.post('/apps/launch', { name: m?.app || 'Spotify' });
      toast.success(`Opening ${m?.app || 'Spotify'} on your PC`, { icon: 'music' });
    } catch (e) {
      toast.error(e);
    } finally {
      launching = false;
    }
  }
  async function copyTitle() {
    if (!m) return;
    try {
      await navigator.clipboard.writeText(`${m.title} — ${m.artist}`);
      toast.show('Copied song title', { icon: 'copy' });
    } catch {
      toast.error("Couldn't copy");
    }
  }
  function askAbout() {
    if (!m) return;
    overlays.openExplain({ topic: 'media', title: 'Now Playing', data: { title: m.title, artist: m.artist, album: m.album, app: m.app } }, `Tell me about “${m.title}” by ${m.artist}`);
  }
  // ---------------------------------------------------------------- sleep timer (agent extension)
  const sleepLeft = $derived(m?.sleep_ends_ms ? Math.max(1, Math.ceil((m.sleep_ends_ms - now) / 60000)) : null);
  const songLeft = $derived(dur && pos != null ? Math.max(1, Math.ceil((dur - pos) / 60)) : null);
  async function setSleep(minutes: number | null, label?: string) {
    if (!m) return;
    haptic('select');
    const prev = m.sleep_ends_ms ?? null;
    const ends = minutes ? Date.now() + minutes * 60000 : null;
    now = Date.now();
    const ok = await optimistic({
      apply: () => mt.patch((x) => ({ ...x, sleep_ends_ms: ends })),
      rollback: () => mt.patch((x) => ({ ...x, sleep_ends_ms: prev })),
      run: () => api.post('/media/sleep', { minutes }),
      errorMessage: "Couldn't change the sleep timer",
    });
    if (ok !== undefined) toast.show(minutes ? (label ?? `Music stops in ${minutes} min`) : 'Sleep timer off', { icon: 'moon' });
  }

  const menu = $derived<MenuItem[]>([
    { label: 'Copy Title', icon: 'copy', run: copyTitle },
    ...(has('apps') ? [{ label: `Open in ${m?.app || 'Spotify'}`, icon: 'external' as const, run: openApp }] : []),
    { label: 'Ask AI About This Song', icon: 'sparkle', run: askAbout },
    { label: 'Browse Library', icon: 'music', run: () => (libraryOpen = true) },
    ...(lib ? [{ label: m?.liked ? 'Remove from Liked Songs' : 'Add to Liked Songs', icon: 'star' as const, run: toggleLike }] : []),
    ...(m?.sleep_ends_ms !== undefined
      ? m?.sleep_ends_ms
        ? [{ label: 'Turn Off Sleep Timer', icon: 'moon' as const, run: () => setSleep(null) }]
        : [
            { label: 'Sleep Timer · 30 Min', icon: 'moon' as const, run: () => setSleep(30) },
            ...(songLeft ? [{ label: 'Stop at End of Song', icon: 'moon' as const, run: () => setSleep(songLeft, 'Music stops after this song') }] : []),
          ]
      : []),
  ]);
  let moreMenu = $state<ReturnType<typeof ContextMenu>>();

  // ---------------------------------------------------------------- volume
  let volActive = $state(false);
  const sendVol = coalesce((v: number) => api.post('/audio/volume', { value: Math.round(v * 100) / 100 }), 120);
  function setVol(v: number) {
    at.patch((x) => ({ ...x, volume: v, muted: false }));
    void sendVol(v);
  }
  function toggleMute() {
    if (!a) return;
    const to = !a.muted;
    haptic('select');
    void optimistic({
      apply: () => at.patch((x) => ({ ...x, muted: to })),
      rollback: () => at.patch((x) => ({ ...x, muted: !to })),
      run: () => api.post('/audio/mute', { muted: to }),
    });
  }

  // ---------------------------------------------------------------- sheets
  let outputOpen = $state(false);
  let queueOpen = $state(false);
  let lyricsOpen = $state(false);
  let lyricsMode = $state<'lyrics' | 'meaning'>('lyrics');
  let libraryOpen = $state(false);
  $effect(() => {
    if (params.sheet === 'library') libraryOpen = true;
    if (params.sheet === 'output') outputOpen = true;
    if (params.sheet === 'queue') queueOpen = true;
    if (params.sheet === 'lyrics') lyricsOpen = true;
    if (params.sheet === 'meaning') {
      lyricsMode = 'meaning';
      lyricsOpen = true;
    }
  });
  const output = $derived(a?.devices.find((d) => d.default) ?? null);

  async function pickOutput(d: AudioDevice) {
    if (!a || d.default) {
      outputOpen = false;
      return;
    }
    const prev = a.devices;
    haptic('select');
    await optimistic({
      apply: () => at.patch((x) => ({ ...x, devices: x.devices.map((y) => ({ ...y, default: y.id === d.id })) })),
      rollback: () => at.patch((x) => ({ ...x, devices: prev })),
      run: () => api.post('/audio/device', { id: d.id }),
      errorMessage: `Couldn't switch to ${shortName(d.name)}`,
    });
    setTimeout(() => (outputOpen = false), 220);
  }

  // ---------------------------------------------------------------- lock screen (Media Session API)
  $effect(() => bindHandlers({ toggle: () => void cmd('toggle'), previous: () => void cmd('previous'), next: () => void cmd('next'), seek: (t) => void seekTo(t) }));
  const msKey = $derived(active && m ? [m.title, m.artist, m.album, m.playing, art].join('\u0000') : '');
  $effect(() => {
    void msKey;
    untrack(() => setMetadata(active ? (m ?? null) : null, art));
  });
  const anchor = $derived(m ? `${m.position_s}|${m.position_ts}|${m.playing}|${m.duration_s}` : '');
  $effect(() => {
    void anchor;
    untrack(() => setPosition(dur, pos));
  });

  // ---------------------------------------------------------------- hero under the nav bar
  // The nav bar is a translucent material; instead of letting the cover / volume bar ghost through
  // it, mask the hero off exactly at the bar's bottom edge (soft 28px edge) while scrolling.
  // The control rows ([data-fade]: titles, scrubber, transport, volume, bottom bar, love) never get
  // caught half-way through that soft edge: each fades out as one unit just before reaching it.
  // The lower half (Sound Profiles, Apps, Ask) gets the same mask (`use:clipUnderNav={false}`: no
  // row fades / mini-player tracking), so nothing shows through the bar in either theme.
  let tucked = $state(false);
  let assist = $state<ReturnType<typeof AudioAssist>>();
  const EDGE = 28;
  const FADE = 36;
  function clipUnderNav(node: HTMLElement, hero = true) {
    const sc = node.closest<HTMLElement>('[data-page-scroller]');
    const nav = sc?.closest('.page')?.querySelector<HTMLElement>('header.nav') ?? sc?.querySelector<HTMLElement>('header.nav');
    if (!sc || !nav) return;
    let raf = 0;
    const run = () => {
      raf = 0;
      const r = node.getBoundingClientRect();
      const navBottom = nav.getBoundingClientRect().bottom;
      const cut = Math.max(0, Math.round(navBottom - r.top));
      node.style.setProperty('--cut', `${cut}px`);
      node.classList.toggle('np-hero-clipped', cut > 0);
      if (!hero) return;
      tucked = cut > r.height - 150;
      for (const row of node.querySelectorAll<HTMLElement>('[data-fade]')) {
        const top = row.getBoundingClientRect().top;
        const o = clamp((top - (navBottom + EDGE)) / FADE, 0, 1);
        row.style.opacity = o >= 1 ? '' : o.toFixed(3);
        row.style.visibility = o <= 0 ? 'hidden' : '';
      }
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };
    sc.addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on);
    const ro = new ResizeObserver(on);
    ro.observe(node);
    run();
    return {
      destroy() {
        sc.removeEventListener('scroll', on);
        removeEventListener('resize', on);
        ro.disconnect();
        cancelAnimationFrame(raf);
      },
    };
  }

  async function refresh() {
    const [mm, aa] = await Promise.all([api.get<NowPlaying>('/media'), api.get<Audio>('/audio')]);
    hub.inject('media', mm);
    hub.inject('audio', aa);
  }
</script>

<Page title="Now Playing" bleed onrefresh={refresh}>
  {#snippet actions()}
    {#if m && active}
      <span class="np-mini" class:show={tucked} aria-hidden={!tucked}>
        <Pressable class="np-nav-btn" label={m.playing ? 'Pause' : 'Play'} haptic={false} disabled={!tucked} onclick={() => cmd('toggle')}>
          <Icon name={m.playing ? 'pause' : 'play'} size={18} stroke={2.4} />
        </Pressable>
      </span>
    {/if}
    {#if m}
      <Pressable class="np-nav-btn" label="Browse Library" haptic="tick" onclick={() => (libraryOpen = true)}>
        <Glyph name="library" size={22} stroke={2} />
      </Pressable>
    {/if}
    {#if a}
      <Pressable class="np-nav-btn" label={active ? 'Ask about this song' : 'Ask about your sound'} haptic="tick" onclick={() => assist?.focus()}>
        <Icon name="sparkle" size={20} stroke={2.1} />
      </Pressable>
    {/if}
  {/snippet}
  <div class="stage np-stage" style={washStyle}>
    {#if art}
      {#key art}
        <div class="backdrop" aria-hidden="true">
          <img src={art} alt="" />
          {#if amb}<div class="wash"></div>{/if}
        </div>
      {/key}
    {/if}

    <div class="col">
      {#if !m && failed}
        <div class="empty">
          <EmptyState icon="wifi-off" tone="warn" title="Can't reach media controls" body="Your PC isn't answering. Check that it's awake and the agent is running.">
            {#snippet action()}
              <Button variant="tinted" icon="refresh" loading={probing} onclick={probe}>Try again</Button>
            {/snippet}
          </EmptyState>
        </div>
      {:else if !m}
        <div class="player" aria-busy="true" aria-label="Loading">
          <div class="sk-art"><Skeleton w="100%" h="100%" r="var(--r-card)" /></div>
          <div class="meta"><div class="titles sk-t"><Skeleton w="60%" h={22} /><Skeleton w="40%" h={17} /></div></div>
          <div class="sk-line"><Skeleton w="100%" h={4} /></div>
          <div class="sk-tr" aria-hidden="true"><Skeleton w={34} h={34} r="50%" /><Skeleton w={56} h={56} r="50%" /><Skeleton w={34} h={34} r="50%" /></div>
        </div>
      {:else if !active}
        <div class="empty">
          <EmptyState icon="music" title="Nothing playing" body="Start music or a video on your PC and it'll show up here with controls.">
            {#snippet action()}
              <div class="empty-cta">
                <Button variant="filled" icon="music" onclick={() => (libraryOpen = true)}>Browse Library</Button>
                {#if has('apps')}<Button variant="tinted" icon="external" loading={launching} onclick={openApp}>Open Spotify</Button>{/if}
              </div>
            {/snippet}
          </EmptyState>
        </div>
      {:else}
        <div class="hero" use:clipUnderNav>
        <div class="player" class:stale={mt.stale}>
          <Artwork
            bind:this={artwork}
            src={art}
            alt="{m.album || m.title} artwork"
            track={m.title ?? ''}
            playing={m.playing}
            canNext={m.can_next !== false}
            canPrevious={m.can_previous !== false}
            {menu}
            {onskip}
          />

          <div class="meta" data-fade>
            <div class="titles">
              {#key m.title}
                <h2 class="title">{m.title}</h2>
                <p class="artist">{m.artist}{m.album ? ` — ${m.album}` : ''}</p>
              {/key}
            </div>
            {#if lib}
              <Pressable class="like {m.liked ? 'is-liked' : ''}" label={m.liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'} pressed={!!m.liked} haptic={false} onclick={toggleLike}>
                {#key heartPop}<span class="hg"><Glyph name={m.liked ? 'heart-fill' : 'heart'} size={19} /></span>{/key}
              </Pressable>
            {/if}
            <ContextMenu bind:this={moreMenu} items={menu} title={m.title ?? ''}>
              <Pressable class="more" label="More" haptic="tick" onclick={() => moreMenu?.show()}>
                <Icon name="ellipsis" size={20} stroke={2.4} />
              </Pressable>
            </ContextMenu>
          </div>

          <div class="scrub" class:active={scrubbing} class:disabled={!canSeek} data-fade>
            <Scrubber
              label="Playback position"
              value={frac}
              disabled={!canSeek}
              knob={false}
              step={dur ? 5 / dur : 0.02}
              valuetext="{mmss(shownPos)} of {mmss(dur)}"
              bind:active={scrubbing}
              oninput={(v) => (scrub = v)}
              onchange={seek}
            />
            <div class="times num">
              <span class="el">{mmss(shownPos)}</span>
              {#if sleepLeft != null}
                <span class="slot">
                  <Pressable class="sleep" label="Sleep timer: music stops in {sleepLeft} minutes. Tap to turn off" haptic={false} onclick={() => setSleep(null)}>
                    <Icon name="moon" size={11} stroke={2.4} /><span class="sl-t">{sleepLeft} min</span><span class="x"><Icon name="close" size={8} stroke={3} /></span>
                  </Pressable>
                </span>
              {:else if m.app}
                {@const brand = appBrand(m.app)}
                <span class="src" class:brand={!!brand} style={brand ? `--brand:${brand}` : ''}><Icon name={appLook({ name: m.app }).icon} size={11} stroke={2.4} />{m.app}</span>
              {/if}
              <span class="rem">{dur ? `\u2212${mmss(Math.max(0, dur - (shownPos ?? 0)))}` : 'Live'}</span>
            </div>
          </div>

          <div data-fade>
            <Transport playing={m.playing} canPrevious={m.can_previous !== false} canNext={m.can_next !== false} onprevious={previous} ontoggle={() => cmd('toggle')} onnext={() => artwork?.skip('next')} />
          </div>
        </div>

      {#if a}
        <div class="vol" class:active={volActive} class:muted={a.muted} data-fade>
          <Pressable class="vi" label={a.muted ? 'Unmute' : 'Mute'} pressed={a.muted} haptic={false} feedback="none" onclick={toggleMute}>
            {#if a.muted}<Icon name="volume-mute" size={18} stroke={2} />{:else}<Glyph name="speaker-low" size={18} stroke={2} />{/if}
          </Pressable>
          <Scrubber class="vs" knob={false} label="Volume" value={a.volume} dim={a.muted} valuetext={a.muted ? 'Muted' : `${Math.round(a.volume * 100)}%`} bind:active={volActive} oninput={setVol} />
          <span class="vi end" aria-hidden="true"><Icon name="speaker-wave" size={18} stroke={2} /></span>
        </div>

        <div class="bar" data-fade>
          {#if lib}
            <Pressable class="bb {lyricsOpen ? 'on' : ''}" label="Lyrics" disabled={m.has_lyrics === false} haptic="tick" onclick={() => (lyricsOpen = true)}>
              <Glyph name="lyrics" size={22} />
            </Pressable>
            <Pressable class="bb {m.shuffle ? 'on' : ''}" label="Shuffle" pressed={!!m.shuffle} haptic={false} onclick={toggleShuffle}>
              <Glyph name="shuffle" size={22} />
            </Pressable>
          {/if}
          <Pressable class="out" label="Play on {output ? shortName(output.name) : 'another device'}" haptic="tick" onclick={() => (outputOpen = true)}>
            <span class="oi"><Icon name="airplay" size={22} stroke={1.9} /></span>
            <span class="out-name">{output ? shortName(output.name) : 'Choose output'}</span>
          </Pressable>
          {#if lib}
            <Pressable class="bb {m.repeat && m.repeat !== 'off' ? 'on' : ''}" label={m.repeat === 'one' ? 'Repeat one' : m.repeat === 'all' ? 'Repeat all' : 'Repeat'} pressed={!!m.repeat && m.repeat !== 'off'} haptic={false} onclick={cycleRepeat}>
              <Glyph name={m.repeat === 'one' ? 'repeat-1' : 'repeat'} size={22} />
            </Pressable>
            <Pressable class="bb" label="Up Next" haptic="tick" onclick={() => (queueOpen = true)}>
              <Glyph name="queue" size={22} />
            </Pressable>
          {/if}
        </div>
      {/if}
        </div>
      {/if}

      {#if a || m}
        <div class="lower" use:clipUnderNav={false}>
          <!-- the mixer shows its own skeleton until the audio topic arrives -->
          <Mixer />
          {#if a}
            <AudioAssist
              bind:this={assist}
              m={m ?? null}
              sessions={a.sessions ?? []}
              output={output ? shortName(output.name) : null}
              master={{ volume: a.volume, muted: a.muted }}
              devices={a.devices}
              {sleepLeft}
              onsleep={(min) => setSleep(min)}
            />
          {/if}
        </div>
      {/if}
    </div>
  </div>
</Page>

{#if a}
  <OutputSheet bind:open={outputOpen} {a} onpick={pickOutput} />
{/if}
<!-- always mounted so a cold `?sheet=` deep link opens right away (they show their own skeletons) -->
<QueueSheet bind:open={queueOpen} m={m ?? null} {art} onshuffle={toggleShuffle} onrepeat={cycleRepeat} />
<LyricsSheet bind:open={lyricsOpen} bind:mode={lyricsMode} m={m ?? null} {pos} {art} onseek={(t) => seekTo(t)} />
<LibrarySheet bind:open={libraryOpen} m={m ?? null} />

<style>
  .stage {
    position: relative;
    min-height: 100%;
    isolation: isolate;
  }
  /* the backdrop reaches up behind the large title (it's painted after it): lift the title above
     the wash and pin it to the primary label colour so it never picks up the artwork's tint */
  :global([data-page-scroller]:has(.np-stage) .large) {
    position: relative;
    z-index: 1;
  }
  :global([data-page-scroller]:has(.np-stage) .ltitle) {
    color: var(--label);
  }
  /* the cover itself, blurred and scaled into a soft field of its colours (iOS Now Playing),
     plus one hue sampled from it to deepen the wash; fades into the page background */
  .backdrop {
    position: absolute;
    inset: -160px 0 auto 0;
    height: 980px;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 52%, transparent 100%);
    mask-image: linear-gradient(to bottom, #000 0%, #000 52%, transparent 100%);
    animation: ao-fade-in 800ms var(--ease-out) both;
  }
  .backdrop img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scale(1.5);
    filter: blur(64px) saturate(1.5);
    opacity: 0.62;
  }
  .wash {
    position: absolute;
    inset: 0;
    background: radial-gradient(120% 62% at 50% 34%, hsl(var(--h) var(--s) var(--l) / 0.55), hsl(var(--h) var(--s) var(--l) / 0.18) 62%, hsl(var(--h) var(--s) var(--l) / 0) 100%);
  }
  /* scrim behind the large title: the top of the field is tied to a darkened (dark theme) or
     lightened (light theme) version of the artwork colour, so the title stays ≥ 7:1 on any cover */
  .backdrop::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(to bottom, hsl(var(--h, 220) calc(var(--s, 10%) * 0.6) 6% / 0.82) 0, hsl(var(--h, 220) calc(var(--s, 10%) * 0.6) 6% / 0.55) 17%, hsl(var(--h, 220) var(--s, 10%) 6% / 0) 30%);
  }
  :global([data-theme='light']) .backdrop::after {
    background: linear-gradient(to bottom, hsl(var(--h, 220) calc(var(--s, 10%) * 0.5) 96% / 0.8) 0, hsl(var(--h, 220) calc(var(--s, 10%) * 0.5) 96% / 0.5) 17%, hsl(var(--h, 220) var(--s, 10%) 96% / 0) 30%);
  }
  :global([data-theme='light']) .backdrop img {
    opacity: 0.4;
    filter: blur(64px) saturate(1.3) brightness(1.15);
  }
  :global([data-theme='light']) .wash {
    background: radial-gradient(120% 62% at 50% 34%, hsl(var(--h) var(--s) 74% / 0.5), hsl(var(--h) var(--s) 82% / 0) 80%);
  }

  .col {
    max-width: 460px;
    margin: 0 auto;
    padding: var(--sp-3) var(--margin) var(--sp-8);
    display: flex;
    flex-direction: column;
  }

  /* At rest the hero (cover → AirPlay row) ends above the floating tab bar: everything under the
     cover is ≈ 330px, the large title + nav ≈ 100px + the top safe area, and the tab bar reserves
     --tabbar-space. The cover gives up the difference on short screens (never below 232px). */
  .player {
    display: flex;
    flex-direction: column;
    --np-art-max: max(232px, calc(100svh - 330px - 112px - env(safe-area-inset-top) - var(--tabbar-space)));
  }
  .player.stale {
    opacity: 0.7;
  }
  .sk-art {
    width: min(100%, 360px, var(--np-art-max, 360px));
    aspect-ratio: 1;
    margin: 0 auto;
  }
  .sk-t {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sk-line {
    margin-top: var(--sp-5);
  }
  .sk-tr {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 48px;
    height: 96px;
  }

  /* ---- hero: masked off under the translucent nav bar while scrolling (see clipUnderNav).
     Widened into the side margins so the cover's shadow isn't cut by the mask box. */
  .hero {
    margin: 0 calc(-1 * var(--margin));
    padding: 0 var(--margin);
  }
  :global(.np-hero-clipped) {
    -webkit-mask-image: linear-gradient(to bottom, transparent var(--cut), #000 calc(var(--cut) + 28px));
    mask-image: linear-gradient(to bottom, transparent var(--cut), #000 calc(var(--cut) + 28px));
  }

  /* ---- nav bar: compact play/pause once the transport has scrolled away, + Ask */
  .np-mini {
    display: grid;
    opacity: 0;
    transform: scale(0.6);
    pointer-events: none;
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .np-mini.show {
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }
  .empty-cta {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-3);
  }
  :global(.np-nav-btn) {
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--accent);
  }

  /* ---- meta */
  .meta {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-6);
  }
  .titles {
    min-width: 0;
    flex: 1;
  }
  .title {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    letter-spacing: -0.015em;
    line-height: 1.2;
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    animation: ao-fade-in 360ms var(--ease-out) both;
  }
  .artist {
    margin: 1px 0 0;
    font-size: var(--fs-body);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    animation: ao-fade-in 360ms 40ms var(--ease-out) both;
  }
  .meta :global(.more) {
    position: relative;
    isolation: isolate;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: 0;
    padding-left: 8px;
    border-radius: 50%;
    color: var(--label);
  }
  /* 36pt visual disc inside the 44pt hit area, flush with the right content edge so it lines up
     with the scrubber's end cap (the spare 8pt of hit area sits on the inside) */
  .meta :global(.more)::before {
    content: '';
    position: absolute;
    inset: 4px 0 4px 8px;
    z-index: -1;
    border-radius: 50%;
    background: color-mix(in srgb, var(--label) 12%, transparent);
  }
  .meta :global(.like) {
    position: relative;
    isolation: isolate;
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label);
    transition: color var(--dur-ui) var(--ease-out);
  }
  .meta :global(.like)::before {
    content: '';
    position: absolute;
    inset: 4px;
    z-index: -1;
    border-radius: 50%;
    background: color-mix(in srgb, var(--label) 12%, transparent);
  }
  .meta :global(.like.is-liked) {
    color: var(--bad);
  }
  .meta :global(.like) + :global(.cm-host) {
    margin-left: -10px;
  }
  .meta :global(.cm-host) {
    flex: none;
    border-radius: 50%;
  }

  /* ---- scrubber: track → labels 6pt (the 28px hit area leaves 12px under the idle 4px line) */
  .scrub {
    margin-top: var(--sp-4);
  }
  .scrub.disabled {
    opacity: 0.5;
  }
  .times {
    position: relative;
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: -6px;
    height: 16px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label-3);
  }
  .times .el,
  .times .rem {
    transition:
      transform var(--dur-spring-bouncy) var(--spring-bouncy),
      color var(--dur-fast) var(--ease-out);
  }
  .times .el {
    transform-origin: left center;
  }
  .times .rem {
    transform-origin: right center;
  }
  .scrub.active .el,
  .scrub.active .rem {
    transform: translateY(4px) scale(1.18);
    color: var(--label);
  }
  .src {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 18px;
    padding: 0 7px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--label) 10%, transparent);
    color: var(--label-2);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .scrub.active .src,
  .scrub.active .slot {
    opacity: 0;
  }
  /* running sleep timer in the badge slot: moon · minutes · ✕, tap to cancel. The visible pill is
     18pt; the hit area grows to ≈ 34pt × pill width without reaching the play button below */
  .slot {
    position: absolute;
    left: 50%;
    top: 50%;
    z-index: 1;
    transform: translate(-50%, -50%);
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .slot :global(.sleep) {
    position: relative;
    display: inline-flex !important;
    align-items: center;
    gap: 4px;
    height: 18px;
    padding: 0 3px 0 7px;
    border-radius: 5px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .slot :global(.sleep)::after {
    content: '';
    position: absolute;
    inset: -6px -8px -10px;
  }
  .sl-t {
    color: var(--label);
  }
  .times .x {
    display: grid;
    place-items: center;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--label) 14%, transparent);
    color: var(--label-2);
  }
  /* the source app in its own colour (Spotify green, Apple Music red…): tinted pill, brand glyph,
     label stays in the primary colour for contrast */
  .src.brand {
    background: color-mix(in srgb, var(--brand) 20%, transparent);
    box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--brand) 40%, transparent);
    color: var(--label);
  }
  .src.brand :global(svg) {
    color: var(--brand);
  }
  :global([data-theme='light']) .src.brand :global(svg) {
    color: color-mix(in srgb, var(--brand) 70%, #000);
  }

  /* ---- transport: times → glyph tops ≈ 20pt (play glyph sits 14px inside its 76px circle) */
  .player :global(.transport) {
    margin-top: 6px;
  }

  /* ---- volume: transport glyph bottoms → volume line ≈ 24pt */
  .vol {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: 0;
  }
  .vol :global(.vi) {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 44px;
    color: var(--label-3);
    transition:
      transform var(--dur-spring-bouncy) var(--spring-bouncy),
      color var(--dur-fast) var(--ease-out);
  }
  /* the speaker glyphs sit inside the content margins, their outer edges on the same lines as the
     scrubber's ends above (Music.app); while dragging they grow in place, anchored to those edges */
  .vol :global(.vi:first-child) {
    margin-left: 0;
    justify-content: start;
    transform-origin: left center;
  }
  .vol .end {
    margin-right: 0;
    justify-content: end;
    transform-origin: right center;
  }
  .vol.active :global(.vi:first-child) {
    transform: scale(1.12);
    color: var(--label);
  }
  .vol.active .end {
    transform: scale(1.12);
    color: var(--label);
  }
  .vol.muted :global(.vi:first-child) {
    color: var(--bad);
  }
  .vol :global(.vs) {
    flex: 1;
    min-width: 0;
  }

  /* ---- bottom bar: lyrics · shuffle · AirPlay + device · repeat · queue */
  .bar {
    display: grid;
    grid-template-columns: 1fr 1fr minmax(0, 1.8fr) 1fr 1fr;
    align-items: start;
    justify-items: center;
    margin-top: var(--sp-3);
  }
  .bar :global(.bb) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    color: var(--label-2);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .bar :global(.bb.on) {
    color: var(--label);
    background: color-mix(in srgb, var(--label) 14%, transparent);
  }
  .bar :global(.out) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    min-height: 44px;
    max-width: 100%;
    padding: 9px 10px 4px;
    border-radius: 12px;
    color: var(--label-2);
  }
  .oi {
    display: grid;
    color: var(--accent);
  }
  .out-name {
    max-width: 100%;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .hg {
    display: grid;
    animation: heart-pop 460ms var(--spring-bouncy) both;
  }
  @keyframes heart-pop {
    0% {
      transform: scale(0.6);
    }
    55% {
      transform: scale(1.22);
    }
    100% {
      transform: scale(1);
    }
  }

  /* widened into the side margins like .hero, so the mask box never trims the chip rail's bleed */
  .lower {
    margin: var(--sp-8) calc(-1 * var(--margin)) 0;
    padding: 0 var(--margin);
  }

  .empty {
    padding: var(--sp-8) 0 var(--sp-4);
  }

  :global([data-motion='reduce']) .np-mini {
    transition: opacity var(--dur-ui) linear;
    transform: none;
  }
  :global([data-motion='reduce']) .hg,
  :global([data-motion='reduce']) .backdrop,
  :global([data-motion='reduce']) .title,
  :global([data-motion='reduce']) .artist {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .hg,
    .backdrop,
    .title,
    .artist {
      animation: none;
    }
    .times .el,
    .times .rem {
      transition: color var(--dur-fast) linear;
    }
  }
</style>
