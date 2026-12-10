<!--
  Per-app volume mixer with one-tap presets (Gaming / Call / Movie). Presets set several sessions at
  once, optimistically, with an Undo toast. A muted app keeps its slider at the remembered level,
  greyed out, so unmuting restores exactly where it was; dragging a muted slider unmutes it.
  Each row shows the process's real icon (AppIcon). Tap or hold the icon to send that app to a
  different output (POST /audio/session/output — agent extension; mocked).
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { topic } from '$lib/core/live.svelte';
  import type { WindowsState } from '$lib/types/desktop';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { optimistic, coalesce } from '$lib/core/actions';
  import { shortName } from '../audio';
  import Scrubber from './Scrubber.svelte';
  import AppIcon from './AppIcon.svelte';
  import type { Audio, Session } from './types';

  const at = topic<Audio>('audio');
  const sessions = $derived((at.value?.sessions ?? []) as Session[]);
  const devices = $derived(at.value?.devices ?? []);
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
    const def = devices.find((d) => d.default);
    return [
      { label: def ? `Default · ${shortName(def.name)}` : 'Default output', icon: 'speaker', checked: !s.output, run: () => route(s, null) },
      ...devices.filter((d) => !d.default).map((d) => ({ label: shortName(d.name), icon: 'airplay' as IconName, checked: s.output === d.id, run: () => route(s, d.id) })),
      { label: s.muted ? `Unmute ${s.name}` : `Mute ${s.name}`, icon: (s.muted ? 'volume' : 'volume-mute') as IconName, run: () => toggle(s) },
    ];
  }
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

  // ---------------------------------------------------------------- presets
  type Rule = { re: RegExp; volume: number; muted?: boolean };
  interface Preset {
    id: string;
    label: string;
    icon: IconName;
    rules: Rule[];
  }
  const VOICE = /discord|teams|zoom|slack|meet/;
  const MUSIC = /spotify|music/;
  const BROWSER = /chrome|edge|firefox|brave|browser/;
  const SYSTEM = /system/;
  const GAME = /game|steam|\.exe.*game/;
  const PRESETS: Preset[] = [
    { id: 'gaming', label: 'Gaming', icon: 'gamepad', rules: [{ re: VOICE, volume: 0.9, muted: false }, { re: GAME, volume: 1, muted: false }, { re: MUSIC, volume: 0.35 }, { re: BROWSER, volume: 0.2 }, { re: SYSTEM, volume: 0.3 }] },
    { id: 'call', label: 'Call', icon: 'phone', rules: [{ re: VOICE, volume: 1, muted: false }, { re: MUSIC, volume: 0.15 }, { re: BROWSER, volume: 0.3 }, { re: SYSTEM, volume: 0.2 }] },
    { id: 'movie', label: 'Movie', icon: 'film', rules: [{ re: BROWSER, volume: 1, muted: false }, { re: MUSIC, volume: 0, muted: true }, { re: VOICE, volume: 0.4, muted: true }, { re: SYSTEM, volume: 0.1 }] },
  ];
  const ruleFor = (p: Preset, s: Session) => p.rules.find((r) => r.re.test(`${s.name} ${s.app ?? ''} ${s.id}`.toLowerCase()));
  /** target state for a session under a preset (Movie mutes music but keeps its level) */
  function target(p: Preset, s: Session): Session | null {
    const r = ruleFor(p, s);
    if (!r) return null;
    const muted = r.muted ?? s.muted;
    return { ...s, volume: muted && r.volume === 0 ? s.volume : r.volume, muted };
  }
  const isActive = (p: Preset) => {
    let n = 0;
    for (const s of sessions) {
      const t = target(p, s);
      if (!t) continue;
      n++;
      if (t.muted !== s.muted || (!t.muted && Math.abs(t.volume - s.volume) > 0.02)) return false;
    }
    return n > 0;
  };
  const activeId = $derived(PRESETS.find(isActive)?.id ?? null);

  async function apply(p: Preset) {
    const before = sessions.map((s) => ({ ...s }));
    const changes = sessions.map((s) => ({ s, t: target(p, s) })).filter((c): c is { s: Session; t: Session } => !!c.t && (c.t.volume !== c.s.volume || c.t.muted !== c.s.muted));
    if (!changes.length) return;
    haptic('select');
    const restore = async () => {
      at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => before.find((b) => b.id === y.id) ?? y) }));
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
      apply: () => at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => changes.find((c) => c.s.id === y.id)?.t ?? y) })),
      rollback: () => at.patch((x) => ({ ...x, sessions: x.sessions?.map((y) => before.find((b) => b.id === y.id) ?? y) })),
      run: () => Promise.all(changes.map(({ t }) => api.post('/audio/session', { id: t.id, volume: Math.round(t.volume * 100) / 100, muted: t.muted }))),
      errorMessage: `Couldn't apply ${p.label}`,
    });
    if (ok) toast.undo(`${p.label} mix · ${changes.length} app${changes.length === 1 ? '' : 's'} adjusted`, () => void restore(), { icon: p.icon });
  }
</script>

{#if sessions.length}
  <div class="presets" role="group" aria-label="Mixer presets">
    {#each PRESETS as p (p.id)}
      {@const on = activeId === p.id}
      <Pressable class="preset {on ? 'on' : ''}" label="{p.label} preset" pressed={on} haptic={false} onclick={() => apply(p)}>
        <Icon name={on ? 'check' : p.icon} size={15} stroke={2.2} />
        <span>{p.label}</span>
      </Pressable>
    {/each}
  </div>

  <ListGroup header="Apps" footer="Per-app volume is relative to the master volume. Tap an app's icon to play it through a different output.">
    {#each sessions as s (s.id)}
      {@const dev = routedTo(s)}
      <div class="mix" class:muted={s.muted}>
        <ContextMenu bind:this={menus[s.id]} items={menuFor(s)} title="Play {s.name} through">
          <Pressable class="mix-icon" label="{s.name} output" haptic="tick" onclick={() => menus[s.id]?.show()}>
            <AppIcon app={s.app} pid={s.pid} {windows} muted={s.muted} />
          </Pressable>
        </ContextMenu>
        <div class="mix-main">
          <div class="mix-top">
            <span class="mix-name">{s.name}</span>
            {#if dev}<span class="mix-route"><Icon name="airplay" size={11} stroke={2.4} />{shortName(dev.name)}</span>{/if}
            <span class="mix-val num">{s.muted ? 'Muted' : `${Math.round(s.volume * 100)}%`}</span>
          </div>
          <Scrubber label="{s.name} volume" value={s.volume} dim={s.muted} valuetext={s.muted ? `Muted, ${Math.round(s.volume * 100)}%` : `${Math.round(s.volume * 100)}%`} oninput={(v) => setVol(s, v)} />
        </div>
        <Pressable class="mix-mute" label={s.muted ? `Unmute ${s.name}` : `Mute ${s.name}`} pressed={s.muted} haptic={false} onclick={() => toggle(s)}>
          <Icon name={s.muted ? 'volume-mute' : 'volume'} size={19} />
        </Pressable>
      </div>
    {/each}
  </ListGroup>
{/if}

<style>
  .presets {
    display: flex;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-5);
    padding: 0 var(--sp-1);
  }
  .presets :global(.preset) {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .presets :global(.preset.on) {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .mix {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px var(--sp-1) 6px var(--sp-4);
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
  .mix :global(.cm-host) {
    flex: none;
    border-radius: 10px;
  }
  /* 44pt target around the 30pt icon */
  .mix :global(.mix-icon) {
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
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .mix-route {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    margin-right: auto;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mix-val {
    margin-left: auto;
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .mix.muted .mix-name {
    opacity: 0.4;
  }
  .mix.muted .mix-val {
    color: var(--bad);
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
</style>
