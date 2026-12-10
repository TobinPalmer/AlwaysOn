<!--
  Now Playing: large artwork over a soft single-hue wash sampled from the cover, scrubber,
  transport, master volume, output picker and a per-app volume mixer.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { topic, hub } from '$lib/core/live.svelte';
  import { api, authedUrl } from '$lib/core/api';
  import { clock, clamp } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { optimistic, coalesce } from '$lib/core/actions';
  import { overlays } from '$lib/core/overlays.svelte';
  import { caps } from '$lib/core/session.svelte';
  import type { AudioDevice, AudioState, MediaCommand, MediaState } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';
  import { nav } from '$lib/router/router.svelte';
  import { ambientOf, type Hsl } from './media/ambient';

  let { params }: PageProps = $props();

  /** Per-app audio session (optional backend extension of the `audio` topic). */
  interface Session {
    id: string;
    name: string;
    app?: string;
    pid?: number;
    volume: number;
    muted: boolean;
  }
  type Audio = AudioState & { sessions?: Session[] };

  const has = (c: string) => !caps.known || caps.has(c);

  const mt = topic<MediaState>('media');
  const at = topic<Audio>('audio');
  const m = $derived(mt.value);
  const a = $derived(at.value);
  const active = $derived(!!m?.active && !!m.title);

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
  const frac = $derived(scrub ?? (pos != null && dur ? pos / dur : 0));
  const shownPos = $derived(scrub != null && dur ? scrub * dur : pos);
  const canSeek = $derived(!!dur && m?.can_seek !== false);

  async function seek(v: number) {
    if (!dur || !m) return;
    const position_s = Math.round(v * dur * 10) / 10;
    const prev = m;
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

  // ---------------------------------------------------------------- artwork + ambient wash
  const art = $derived.by(() => {
    const u = m?.artwork_url;
    if (!u || !active) return null;
    if (u.startsWith('data:') || u.startsWith('http') || u.startsWith('blob:')) return u;
    return authedUrl(u.replace(/^\/api\/v1/, ''));
  });
  let amb = $state<Hsl | null>(null);
  let artLoaded = $state(false);
  $effect(() => {
    const src = art;
    artLoaded = false;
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

  // ---------------------------------------------------------------- transport
  async function cmd(c: MediaCommand) {
    if (!m) return;
    const prev = m;
    haptic(c === 'toggle' ? 'medium' : 'light');
    if (c === 'toggle') mt.patch((v) => ({ ...v, playing: !v.playing, position_s: pos, position_ts: Date.now() }));
    if (c === 'previous' && (pos ?? 0) > 3) mt.patch((v) => ({ ...v, position_s: 0, position_ts: Date.now() }));
    try {
      await api.post(`/media/${c}`);
    } catch (e) {
      mt.patch(() => prev);
      toast.error(e);
    }
  }

  let launching = $state(false);
  async function openSpotify() {
    launching = true;
    try {
      await api.post('/apps/launch', { name: 'Spotify' });
      toast.success('Opening Spotify on your PC', { icon: 'music' });
    } catch (e) {
      toast.error(e);
    } finally {
      launching = false;
    }
  }

  function explain() {
    if (!m) return;
    overlays.openExplain(
      { topic: 'media', title: 'Now Playing', data: { title: m.title, artist: m.artist, album: m.album, app: m.app } },
      active ? `Tell me about “${m.title}” by ${m.artist}` : 'What was I listening to?',
    );
  }

  // ---------------------------------------------------------------- volume
  const sendVol = coalesce((v: number) => api.post('/audio/volume', { value: Math.round(v * 100) / 100 }), 120);
  function setVol(v: number) {
    at.patch((x) => ({ ...x, volume: v, muted: v === 0 ? x.muted : false }));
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
  const volIcon = (v: number): IconName => (a?.muted || v === 0 ? 'volume-mute' : 'volume');

  // ---------------------------------------------------------------- output device
  let outputOpen = $state(false);
  $effect(() => {
    if (params.sheet === 'output') outputOpen = true;
  });
  const output = $derived(a?.devices.find((d) => d.default) ?? null);
  const devIcon = (name: string): IconName => {
    const n = name.toLowerCase();
    if (n.includes('airpods')) return 'airpods';
    if (/head(phone|set)|wh-|buds|xm\d/.test(n)) return 'headphones';
    if (/hdmi|display|monitor|nvidia|ultragear|tv/.test(n)) return 'screen';
    return 'volume';
  };
  const shortName = (name: string) => name.replace(/\s*\((?:[^()]|\([^)]*\))*\)\s*$/, '').trim() || name;
  const detail = (name: string) => name.match(/\(((?:[^()]|\([^)]*\))*)\)\s*$/)?.[1]?.replace(/\(R\)/g, '') ?? undefined;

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

  // ---------------------------------------------------------------- per-app mixer
  const sessions = $derived(a?.sessions ?? []);
  const sendSession = coalesce((id: string, body: Record<string, unknown>) => api.post('/audio/session', { id, ...body }), 120);
  function setSessionVol(s: Session, v: number) {
    at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => (y.id === s.id ? { ...y, volume: v, muted: false } : y)) }));
    void sendSession(s.id, { volume: Math.round(v * 100) / 100, ...(s.muted ? { muted: false } : {}) });
  }
  function toggleSession(s: Session) {
    const to = !s.muted;
    haptic('select');
    const flip = (val: boolean) => () => at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => (y.id === s.id ? { ...y, muted: val } : y)) }));
    void optimistic({ apply: flip(to), rollback: flip(!to), run: () => api.post('/audio/session', { id: s.id, muted: to }) });
  }
  const appLook = (s: Session): { icon: IconName; tint: string } => {
    const n = `${s.name} ${s.app ?? ''}`.toLowerCase();
    if (n.includes('spotify') || n.includes('music')) return { icon: 'music', tint: 'good' };
    if (/chrome|edge|firefox|brave|browser/.test(n)) return { icon: 'network', tint: 'cool' };
    if (/discord|teams|zoom|slack/.test(n)) return { icon: 'headphones', tint: 'accent' };
    if (s.id === 'system' || n.includes('system')) return { icon: 'bell', tint: 'warn' };
    if (/game|steam/.test(n)) return { icon: 'gpu', tint: 'bad' };
    return { icon: 'volume', tint: 'neutral' };
  };

  async function refresh() {
    const [mm, aa] = await Promise.all([api.get<MediaState>('/media'), api.get<Audio>('/audio')]);
    hub.inject('media', mm);
    hub.inject('audio', aa);
  }
</script>

<Page title="Now Playing" large={false} bleed onrefresh={refresh}>
  {#snippet actions()}
    {#if active}<Button round variant="plain" icon="sparkle" label="About this song" onclick={explain} />{/if}
  {/snippet}

  <div class="stage">
    {#if amb}
      {#key washStyle}<div class="wash" style={washStyle} aria-hidden="true"></div>{/key}
    {/if}

    <div class="col">
      {#if !m}
        <div class="player" aria-busy="true">
          <div class="art-wrap"><Skeleton w="100%" h="100%" r="var(--r-card)" /></div>
          <div class="meta"><Skeleton w="60%" h={24} /><Skeleton w="40%" h={18} /></div>
          <Skeleton w="100%" h={6} />
        </div>
      {:else if !active}
        <div class="empty">
          <EmptyState icon="music" title="Nothing playing" body="Start music or a video on your PC and it'll show up here with controls.">
            {#snippet action()}
              {#if has('apps')}<Button variant="tinted" icon="play" loading={launching} onclick={openSpotify}>Open Spotify</Button>{/if}
            {/snippet}
          </EmptyState>
        </div>
      {:else}
        <div class="player" class:stale={mt.stale}>
          <div class="art-wrap">
            <div class="art" class:paused={!m.playing} class:loaded={artLoaded || !art}>
              {#if art}
                <img src={art} alt="Album artwork for {m.album || m.title}" onload={() => (artLoaded = true)} draggable="false" />
              {:else}
                <span class="noart"><Icon name="music" size={72} stroke={1.25} /></span>
              {/if}
            </div>
          </div>

          <div class="meta">
            <div class="titles">
              <h2 class="title">{m.title}</h2>
              <p class="artist">{m.artist}{m.album ? ` — ${m.album}` : ''}</p>
            </div>
            {#if m.app}
              <span class="app"><Icon name={appLook({ id: '', name: m.app, volume: 0, muted: false }).icon} size={13} stroke={2.2} />{m.app}</span>
            {/if}
          </div>

          <div class="scrub" class:disabled={!canSeek}>
            <Slider
              variant="line"
              label="Playback position"
              value={frac}
              disabled={!canSeek}
              oninput={(v) => (scrub = v)}
              onchange={(v) => seek(v)}
            />
            <div class="times num">
              <span>{clock(shownPos ?? 0)}</span>
              <span>{dur ? `-${clock(Math.max(0, dur - (shownPos ?? 0)))}` : 'Live'}</span>
            </div>
          </div>

          <div class="transport">
            <Pressable class="tb" label="Previous track" disabled={m.can_previous === false} haptic={false} onclick={() => cmd('previous')}>
              <Icon name="previous" size={34} />
            </Pressable>
            <Pressable class="tb play" label={m.playing ? 'Pause' : 'Play'} haptic={false} onclick={() => cmd('toggle')}>
              {#key m.playing}<span class="pp"><Icon name={m.playing ? 'pause' : 'play'} size={46} /></span>{/key}
            </Pressable>
            <Pressable class="tb" label="Next track" disabled={m.can_next === false} haptic={false} onclick={() => cmd('next')}>
              <Icon name="next" size={34} />
            </Pressable>
          </div>
        </div>
      {/if}

      {#if a}
        <div class="vol" class:muted={a.muted}>
          <Pressable class="mute" label={a.muted ? 'Unmute' : 'Mute'} pressed={a.muted} haptic={false} onclick={toggleMute}>
            <Icon name={volIcon(a.volume)} size={20} />
          </Pressable>
          <div class="vs">
            <Slider variant="line" label="Volume" value={a.muted ? 0 : a.volume} oninput={setVol} onchange={setVol} />
          </div>
          <span class="vp num">{a.muted ? 'Muted' : `${Math.round(a.volume * 100)}%`}</span>
        </div>

        {#if a.devices.length}
          <div class="out-row">
            <Pressable class="out" label="Choose output device" onclick={() => (outputOpen = true)}>
              <Icon name={devIcon(output?.name ?? '')} size={17} />
              <span class="on">{output ? shortName(output.name) : 'Choose output'}</span>
              <Icon name="chevron-down" size={14} stroke={2.4} />
            </Pressable>
          </div>
        {/if}

        {#if sessions.length}
          <ListGroup header="Apps" footer="Per-app volume is relative to the master volume.">
            {#each sessions as s (s.id)}
              {@const look = appLook(s)}
              <div class="mix" class:muted={s.muted}>
                <span class="chip tint-{look.tint}"><Icon name={look.icon} size={17} stroke={2} /></span>
                <div class="mix-main">
                  <div class="mix-top">
                    <span class="mix-name">{s.name}</span>
                    <span class="mix-val num">{s.muted ? 'Muted' : `${Math.round(s.volume * 100)}%`}</span>
                  </div>
                  <Slider variant="line" label="{s.name} volume" value={s.muted ? 0 : s.volume} oninput={(v) => setSessionVol(s, v)} />
                </div>
                <Pressable class="mix-mute" label={s.muted ? `Unmute ${s.name}` : `Mute ${s.name}`} pressed={s.muted} haptic={false} onclick={() => toggleSession(s)}>
                  <Icon name={s.muted ? 'volume-mute' : 'volume'} size={19} />
                </Pressable>
              </div>
            {/each}
          </ListGroup>
        {/if}
      {:else}
        <div class="vol"><Skeleton w="100%" h={20} /></div>
      {/if}
    </div>
  </div>
</Page>

<Sheet bind:open={outputOpen} title="Play on" subtitle={a?.can_switch === false ? "This PC can't switch outputs remotely" : 'Sound from your PC plays here'}>
  {#if a}
    <ListGroup>
      {#each a.devices as d (d.id)}
        <ListRow
          title={shortName(d.name)}
          subtitle={detail(d.name)}
          icon={devIcon(d.name)}
          iconTint={d.default ? 'accent' : 'neutral'}
          checked={d.default}
          disabled={a.can_switch === false && !d.default}
          haptic={false}
          onclick={() => pickOutput(d)}
        />
      {/each}
    </ListGroup>
    {#if has('airpods') && !a.devices.some((d) => d.name.toLowerCase().includes('airpods'))}
      <p class="hint">AirPods not listed? Connect them on the <button class="link" onclick={() => ((outputOpen = false), nav.push('airpods'))}>AirPods</button> page.</p>
    {/if}
  {/if}
</Sheet>

<style>
  .stage {
    position: relative;
    min-height: 100%;
    isolation: isolate;
  }
  /* one muted hue from the cover, fading into the page background (never a multi-colour gradient) */
  .wash {
    position: absolute;
    inset: -120px 0 auto 0;
    height: 760px;
    z-index: -1;
    pointer-events: none;
    background:
      radial-gradient(120% 70% at 50% 28%, hsl(var(--h) var(--s) var(--l) / 0.42), hsl(var(--h) var(--s) var(--l) / 0) 72%);
    animation: ao-fade-in 700ms var(--ease-out) both;
  }
  :global([data-theme='light']) .wash {
    background: radial-gradient(120% 70% at 50% 28%, hsl(var(--h) var(--s) 72% / 0.5), hsl(var(--h) var(--s) 80% / 0) 72%);
  }

  .col {
    max-width: 460px;
    margin: 0 auto;
    padding: var(--sp-3) var(--margin) var(--sp-8);
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
  }

  .player {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
  }
  .player.stale {
    opacity: 0.7;
  }
  .art-wrap {
    width: min(100%, 360px);
    aspect-ratio: 1;
    margin: var(--sp-2) auto 0;
  }
  .art {
    width: 100%;
    height: 100%;
    border-radius: var(--r-card);
    overflow: hidden;
    background: var(--fill-2);
    box-shadow: var(--shadow-float);
    transform: scale(1);
    transition: transform 520ms var(--spring-bouncy), box-shadow 520ms var(--ease-out), opacity 300ms var(--ease-out);
    opacity: 0;
  }
  .art.loaded {
    opacity: 1;
  }
  .art.paused {
    transform: scale(0.84);
    box-shadow: var(--shadow-card);
  }
  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    user-select: none;
  }
  .noart {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    color: var(--label-3);
  }

  .meta {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .titles {
    min-width: 0;
    flex: 1;
  }
  .title {
    margin: 0;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .artist {
    margin: 2px 0 0;
    font-size: var(--fs-body);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .app {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    margin-bottom: 3px;
  }

  .scrub {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .scrub.disabled {
    opacity: 0.5;
  }
  .times {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }

  .transport {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: clamp(20px, 9vw, 48px);
    margin-top: calc(-1 * var(--sp-2));
  }
  .transport :global(.tb) {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    color: var(--label);
  }
  .transport :global(.tb.play) {
    width: 84px;
    height: 84px;
  }
  .transport :global(.tb[aria-disabled='true']),
  .transport :global(.tb:disabled) {
    color: var(--label-4);
  }
  .pp {
    display: grid;
    animation: pop 260ms var(--spring-bouncy) both;
  }
  @keyframes pop {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }

  .vol {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
  }
  .vol :global(.mute) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-left: -10px;
    border-radius: 50%;
    color: var(--label-2);
  }
  .vol.muted :global(.mute) {
    color: var(--bad);
  }
  .vs {
    flex: 1;
    min-width: 0;
  }
  .vp {
    width: 48px;
    text-align: right;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }

  .out-row {
    display: flex;
    justify-content: center;
    margin-top: calc(-1 * var(--sp-3));
  }
  .out-row :global(.out) {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    max-width: 100%;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .on {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .mix {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px var(--sp-2) 8px var(--sp-4);
    position: relative;
  }
  .mix + .mix::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 30px + var(--sp-3));
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .chip {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--c);
  }
  .tint-good {
    --c: var(--good);
  }
  .tint-cool {
    --c: var(--cool);
  }
  .tint-accent {
    --c: var(--accent);
  }
  .tint-warn {
    --c: var(--warn);
  }
  .tint-bad {
    --c: var(--bad);
  }
  .tint-neutral {
    --c: var(--label-3);
  }
  .mix-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .mix-top {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .mix-name {
    font-size: var(--fs-subhead);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mix-val {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .mix.muted .mix-name,
  .mix.muted .chip {
    opacity: 0.55;
  }
  .mix :global(.mix-mute) {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-2);
  }
  .mix.muted :global(.mix-mute) {
    color: var(--bad);
  }

  .empty {
    padding: var(--sp-8) 0 var(--sp-4);
  }
  .hint {
    margin: var(--sp-3) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .link {
    color: var(--accent);
    font: inherit;
    padding: 0;
    background: none;
    border: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .art,
    .pp,
    .wash {
      transition: none;
      animation: none;
    }
  }
</style>
