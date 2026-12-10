<!--
  Per-app volume mixer under Sound Profiles (Gaming / Call / Movie + your own). A profile sets
  several sessions at once, optimistically, with a 5 s Undo toast; the active one is a filled pill and
  the footnote spells out what it does. Hold a profile to save the current mix as it, "+" to make a
  new one (stored on this phone — profiles.svelte.ts). The game in Gaming is the foreground fullscreen
  window's process (windows topic, matched by pid/exe), not a name guess.
  Row: the process's real icon (tap = mute, AppIcon), name, then the slider with its % at the
  trailing end of the same line, and a trailing output glyph (speaker / headphones / AirPods) for
  where that app plays — tap it to send the app to another output (POST /audio/session/output,
  cap audio_app_output). A muted app's track is drawn empty (plain fill) and the level is kept, so
  unmuting restores exactly where it was; dragging a muted slider unmutes it.
  Loading: three skeleton rows. No sessions: an inset "No apps are playing sound" row.
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { topic } from '$lib/core/live.svelte.js';
  import type { WindowsState } from '$lib/types/desktop';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { optimistic, coalesce } from '$lib/core/actions';
  import { caps } from '$lib/core/session.svelte.js';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { shortName } from '../audio';
  import { devIcon } from './look';
  import Scrubber from './Scrubber.svelte';
  import AppIcon from './AppIcon.svelte';
  import ProfileSheet from './ProfileSheet.svelte';
  import { profiles, foregroundGame, target, isActive, describe, levelsOf, type Profile, type Level } from './profiles.svelte.js';
  import type { Audio, Session } from './types';

  const at = topic<Audio>('audio');
  const loaded = $derived(!!at.value);
  const sessions = $derived((at.value?.sessions ?? []) as Session[]);
  const devices = $derived(at.value?.devices ?? []);
  const canRoute = $derived(!caps.known || caps.has('audio_app_output') || sessions.some((s) => 'output' in s));
  const defDev = $derived(devices.find((d) => d.default) ?? null);
  // real process icons come from the windows topic (icon_url per exe / pid)
  const wt = topic<WindowsState>('windows');
  const windows = $derived(wt.value?.windows ?? []);

  // ---------------------------------------------------------------- per-app output (extension)
  const routedTo = (s: Session) => (s.output ? (devices.find((d) => d.id === s.output) ?? null) : null);
  function route(s: Session, deviceId: string | null) {
    if ((s.output ?? null) === deviceId) return;
    const prev = s.output ?? null;
    haptic('select');
    const dev = deviceId ? devices.find((d) => d.id === deviceId) : null;
    void optimistic({
      apply: () => patchSession(s.id, { output: deviceId }),
      rollback: () => patchSession(s.id, { output: prev }),
      run: () => api.post('/audio/session/output', { id: s.id, device_id: deviceId }),
      errorMessage: `Couldn't move ${s.name}`,
    }).then((ok) => ok && toast.show(dev ? `${s.name} now plays through ${shortName(dev.name)}` : `${s.name} follows the default output`, { icon: 'airplay' }));
  }
  function menuFor(s: Session): MenuItem[] {
    const def = defDev;
    return [
      { label: def ? `Same as System · ${shortName(def.name)}` : 'Same as System', icon: def ? devIcon(def.name) : 'speaker', checked: !s.output, run: () => route(s, null) },
      ...devices.filter((d) => !d.default).map((d) => ({ label: shortName(d.name), icon: devIcon(d.name), checked: s.output === d.id, run: () => route(s, d.id) })),
    ];
  }
  /** where the app actually plays: its own route, else the system default */
  const playsOn = (s: Session) => routedTo(s) ?? defDev;
  const menus: Record<string, ReturnType<typeof ContextMenu> | undefined> = $state({});

  // ---------------------------------------------------------------- rows
  const sendSession = coalesce((id: string, body: Record<string, unknown>) => api.post('/audio/session', { id, ...body }), 120);
  const patchSession = (id: string, p: Partial<Session>) => at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => (y.id === id ? { ...y, ...p } : y)) }));


  function setVol(s: Session, v: number) {
    const unmute = s.muted;
    patchSession(s.id, { volume: v, muted: false });
    void sendSession(s.id, { volume: Math.round(v * 100) / 100, ...(unmute ? { muted: false } : {}) });
  }
  function toggle(s: Session) {
    const to = !s.muted;
    haptic('select');
    void optimistic({
      apply: () => patchSession(s.id, { muted: to }),
      rollback: () => patchSession(s.id, { muted: !to }),
      run: () => api.post('/audio/session', { id: s.id, muted: to }),
      errorMessage: `Couldn't ${to ? 'mute' : 'unmute'} ${s.name}`,
    });
  }

  // ---------------------------------------------------------------- sound profiles
  // Gaming / Call / Movie + your own (profiles.svelte.ts). The game is the foreground fullscreen
  // window's process, matched by pid/exe — never guessed from its name.
  const game = $derived(foregroundGame(windows, sessions));
  const gameId = $derived(game?.session.id ?? null);
  const list = $derived(profiles.all);
  const activeP = $derived(list.find((p) => isActive(p, sessions, gameId)) ?? null);

  const sessionsPatch = (fn: (y: Session) => Session) => at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => fn(y as Session)) }));

  async function apply(p: Profile) {
    const before = sessions.map((s) => ({ ...s }));
    const changes = sessions.map((s) => ({ s, t: target(p, s, gameId) })).filter((c): c is { s: Session; t: Session } => !!c.t && (Math.abs(c.t.volume - c.s.volume) > 0.005 || c.t.muted !== c.s.muted));
    if (!changes.length) {
      haptic('light');
      toast.show(`${p.label} is already set`, { icon: p.icon });
      return;
    }
    haptic('select');
    const restoreLocal = () => sessionsPatch((y) => before.find((b) => b.id === y.id) ?? y);
    const undo = async () => {
      restoreLocal();
      haptic('light');
      try {
        await Promise.all(changes.map(({ s }) => {
          const b = before.find((x) => x.id === s.id)!;
          return api.post('/audio/session', { id: b.id, volume: b.volume, muted: b.muted });
        }));
      } catch (e) {
        toast.error(e);
      }
    };
    const ok = await optimistic({
      apply: () => sessionsPatch((y) => changes.find((c) => c.s.id === y.id)?.t ?? y),
      rollback: restoreLocal,
      run: () => Promise.all(changes.map(({ t }) => api.post('/audio/session', { id: t.id, volume: Math.round(t.volume * 100) / 100, muted: t.muted }))),
      errorMessage: `Couldn't apply ${p.label}`,
    });
    if (ok !== undefined) toast.undo(`${p.label} on · ${changes.length} app${changes.length === 1 ? '' : 's'} adjusted`, () => void undo(), { icon: p.icon });
  }

  function saveCurrent(p: Profile) {
    const prev = profiles.snapshot();
    profiles.saveLevels(p.id, levelsOf(sessions));
    haptic('success');
    toast.undo(`Saved this mix as ${p.label}`, () => profiles.restore(prev), { icon: 'check' });
  }
  function profileMenu(p: Profile): MenuItem[] {
    const items: MenuItem[] = [
      { label: `Save Current Mix as “${p.label}”`, icon: 'download', run: () => saveCurrent(p) },
      { label: `Apply ${p.label}`, icon: p.icon, run: () => void apply(p) },
    ];
    if (!p.builtin) items.push({ label: 'Rename…', icon: 'edit', run: () => openSheet(p) });
    if (p.builtin && p.levels)
      items.push({
        label: 'Reset to Default',
        icon: 'refresh',
        run: () => {
          const prev = profiles.snapshot();
          profiles.reset(p.id);
          toast.undo(`${p.label} reset to its default mix`, () => profiles.restore(prev), { icon: 'refresh' });
        },
      });
    if (!p.builtin)
      items.push({
        label: 'Delete Profile',
        icon: 'trash',
        destructive: true,
        run: () => {
          const prev = profiles.snapshot();
          haptic('warning');
          profiles.remove(p.id);
          toast.undo(`Deleted ${p.label}`, () => profiles.restore(prev), { icon: 'trash' });
        },
      });
    return items;
  }

  // new / rename sheet
  let sheetOpen = $state(false);
  let editingId = $state<string | null>(null);
  const editing = $derived(editingId ? (list.find((p) => p.id === editingId) ?? null) : null);
  let pending = $state<Record<string, Level>>({});
  function openSheet(p: Profile | null) {
    editingId = p?.id ?? null;
    pending = levelsOf(sessions);
    sheetOpen = true;
  }
  function onsave(label: string, icon: IconName) {
    if (editingId) profiles.rename(editingId, label, icon);
    else {
      const p = profiles.create(label, icon, pending);
      toast.success(`${p.label} saved · hold it to update`, { icon });
    }
  }
</script>

{#if !loaded}
  <div class="profiles" aria-hidden="true">
    <div class="sk-hd"><Skeleton w={110} h={12} /></div>
    <div class="presets"><Skeleton w="30%" h={44} r="var(--r-pill)" /><Skeleton w="30%" h={44} r="var(--r-pill)" /><Skeleton w="30%" h={44} r="var(--r-pill)" /></div>
  </div>
  <div aria-busy="true" aria-label="Loading apps">
    <ListGroup header="Apps">
      {#each [0, 1, 2] as i (i)}
        <div class="mix sk-row">
          <Skeleton w={30} h={30} r="8px" delay={200 + i * 80} />
          <div class="mix-main sk-main">
            <Skeleton w="{[46, 62, 38][i]}%" h={13} delay={200 + i * 80} />
            <Skeleton w="100%" h={4} r="2px" delay={200 + i * 80} />
          </div>
          <span class="sk-out"><Skeleton w={22} h={22} r="50%" delay={200 + i * 80} /></span>
        </div>
      {/each}
    </ListGroup>
  </div>
{:else if !sessions.length}
  <ListGroup header="Apps" footer="Apps show up here with their own volume as soon as they make a sound.">
    <div class="mix-empty" role="status">
      <span class="me-i" aria-hidden="true"><Icon name="speaker" size={18} stroke={2} /></span>
      <span>No apps are playing sound</span>
    </div>
  </ListGroup>
{:else}
  <section class="profiles" aria-labelledby="np-prof-hd">
    <h3 class="np-sec-hd t-eyebrow" id="np-prof-hd">Sound Profiles</h3>
    <div class="presets" role="group" aria-label="Sound profiles">
      {#each list as p (p.id)}
        {@const on = activeP?.id === p.id}
        <ContextMenu items={profileMenu(p)} title={p.label}>
          <Pressable class="preset {on ? 'on' : ''}" label="{p.label} profile{on ? ', active' : ''}" pressed={on} haptic={false} onclick={() => apply(p)}>
            <Icon name={on ? 'check' : p.icon} size={15} stroke={2.3} />
            <span>{p.label}</span>
          </Pressable>
        </ContextMenu>
      {/each}
      <Pressable class="preset add" label="New sound profile from the current mix" haptic="tick" onclick={() => openSheet(null)}>
        <Icon name="plus" size={17} stroke={2.4} />
      </Pressable>
    </div>
    <p class="np-sec-ft t-footnote" aria-live="polite">
      {#if activeP}
        {describe(activeP, sessions, game)}
      {:else}
        Tap a profile to set several apps at once. Touch and hold one to save the current mix as it.
      {/if}
    </p>
  </section>
  <ProfileSheet bind:open={sheetOpen} editing={editing ? { label: editing.label, icon: editing.icon } : null} {sessions} levels={pending} {onsave} />

  <ListGroup header="Apps" footer={canRoute ? "Relative to the master volume. Tap an app's icon to mute it, or the glyph on the right to play it somewhere else." : "Relative to the master volume. Tap an app's icon to mute it."}>
    {#each sessions as s (s.id)}
      {@const dev = routedTo(s)}
      {@const on = playsOn(s)}
      {@const pct = Math.round(s.volume * 100)}
      <div class="mix" class:muted={s.muted} class:noroute={!canRoute}>
        <Pressable class="mix-icon" label={s.muted ? `Unmute ${s.name}` : `Mute ${s.name}`} pressed={s.muted} haptic={false} onclick={() => toggle(s)}>
          <AppIcon app={s.app} pid={s.pid} {windows} muted={s.muted} />
        </Pressable>
        <div class="mix-main">
          <span class="mix-name">{s.name}</span>
          <div class="mix-line">
            <Scrubber label="{s.name} volume" value={s.volume} dim={s.muted} valuetext={s.muted ? `Muted, ${pct}%` : `${pct}%`} oninput={(v) => setVol(s, v)} />
            <span class="mix-val num" aria-hidden="true">{#if s.muted}<Icon name="volume-mute" size={14} stroke={2.2} />{:else}{pct}%{/if}</span>
          </div>
        </div>
        {#if canRoute}
          <ContextMenu bind:this={menus[s.id]} items={menuFor(s)} title="Play {s.name} on">
            <Pressable class="mix-out {dev ? 'routed' : ''}" label="{s.name} plays on {on ? shortName(on.name) : 'the default output'}{dev ? '' : ' (same as system)'}. Change output" haptic="tick" onclick={() => menus[s.id]?.show()}>
              <Icon name={on ? devIcon(on.name) : 'speaker'} size={19} stroke={2} />
            </Pressable>
          </ContextMenu>
        {/if}
      </div>
    {/each}
  </ListGroup>
{/if}

<style>
  /* section header / footnote: same type as ListGroup's header + footer (shared with AudioAssist) */
  .profiles {
    margin: 0 0 var(--sp-6);
  }
  .np-sec-hd {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .np-sec-ft {
    margin: 0;
    padding: 7px var(--sp-4) 0;
    color: var(--label-3);
    text-wrap: pretty;
  }
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .presets :global(.cm-host) {
    flex: 1 1 auto;
    min-width: 0;
    border-radius: var(--r-pill);
  }
  .presets :global(.preset) {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .presets :global(.preset) :global(svg) {
    color: var(--accent);
  }
  /* the active profile: filled accent pill with a check */
  .presets :global(.preset.on) {
    background: var(--accent);
    box-shadow: none;
    color: var(--on-accent);
  }
  .presets :global(.preset.on) :global(svg) {
    color: inherit;
  }
  .presets :global(.preset.add) {
    flex: none;
    width: 44px;
    padding: 0;
    color: var(--accent);
  }

  .sk-hd {
    padding: 0 var(--sp-4) 7px;
  }
  .presets :global(.sk-wrap) {
    flex: 1 1 0;
  }

  .mix {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 8px var(--sp-1) 4px var(--sp-4);
    position: relative;
  }
  .mix.noroute {
    padding-right: var(--sp-4);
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
  .mix :global(.cm-host) {
    flex: none;
    border-radius: 50%;
  }
  /* 44pt target around the 30pt icon */
  .mix :global(.mix-icon) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -7px;
    border-radius: 10px;
  }
  .mix-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .mix-name {
    font-size: var(--fs-subhead);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  /* slider + its value on one line: the % sits at the trailing end of the track */
  .mix-line {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: -2px;
  }
  .mix-line :global(.scrubber) {
    flex: 1;
    min-width: 0;
  }
  .mix-val {
    flex: none;
    width: 36px;
    display: flex;
    justify-content: flex-end;
    font-size: var(--fs-footnote);
    font-variant-numeric: tabular-nums;
    color: var(--label-3);
  }
  .mix.muted .mix-name {
    opacity: 0.4;
  }
  .mix.muted .mix-val {
    color: var(--bad);
  }
  /* where the app plays: speaker / headphones / AirPods; accent when it's routed away from the default */
  .mix :global(.mix-out) {
    flex: none;
    position: relative;
    isolation: isolate;
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-3);
    transition: color var(--dur-ui) var(--ease-out);
  }
  .mix :global(.mix-out.routed) {
    color: var(--accent);
  }
  .mix :global(.mix-out.routed)::before {
    content: '';
    position: absolute;
    inset: 6px;
    z-index: -1;
    border-radius: 50%;
    background: var(--accent-soft);
  }

  .sk-row {
    pointer-events: none;
  }
  .sk-main {
    gap: 10px;
    padding: 3px 0 9px;
  }
  .sk-out {
    display: grid;
    place-items: center;
    width: 44px;
  }
  .mix-empty {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
    font-size: var(--fs-body);
    color: var(--label-2);
  }
  .me-i {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill-3);
    color: var(--label-3);
  }
</style>
