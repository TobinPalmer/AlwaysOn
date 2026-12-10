<!--
  Large live preview of one window (16:10, refreshing every 2 s while open) with the things you'd
  do to it: bring to front, minimise, maximise, close, move to another workspace / monitor, and
  "What's using my GPU?" (opens the Assistant). `section="move"` opens straight on the move list.
-->
<script lang="ts">
  import type { GlazeWorkspace, WindowInfo } from '$lib/types/desktop';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import Thumb from './Thumb.svelte';
  import { cleanTitle, unsaved } from './WindowRow.svelte';
  import { iconSrc, monitors, plural } from './util';

  interface Props {
    w: WindowInfo | null;
    spaces: GlazeWorkspace[] | null;
    windows: WindowInfo[];
    /** jump straight to the move list */
    section?: 'preview' | 'move';
    onclose: () => void;
    onfocus: (w: WindowInfo) => void;
    onminimize: (w: WindowInfo) => void;
    onmaximize: (w: WindowInfo) => void;
    onclosewin: (w: WindowInfo) => void;
    onmove: (w: WindowInfo, to: { workspace?: string; monitor?: number }) => void;
    onask: (w: WindowInfo) => void;
  }
  let { w, spaces, windows, section = 'preview', onclose, onfocus, onminimize, onmaximize, onclosewin, onmove, onask }: Props = $props();

  // keep the last window around while the sheet animates out
  let last = $state<WindowInfo | null>(null);
  $effect(() => {
    if (w) last = w;
  });
  const cur = $derived(w ? (windows.find((x) => x.id === w.id) ?? w) : last);
  const mons = $derived(monitors(spaces));
  const onMon = $derived(cur?.workspace ? mons.find((m) => m.workspace === cur.workspace)?.index : undefined);
  const appsOn = (name: string) => [...new Set(windows.filter((x) => x.workspace === name).map((x) => x.app))];

  type Act = { icon: IconName; label: string; run: () => void; tone?: 'bad' };
  const acts = $derived.by((): Act[] => {
    const c = cur;
    if (!c) return [];
    return [
      { icon: 'window', label: c.focused ? 'In Front' : 'Bring to Front', run: () => onfocus(c) },
      { icon: c.minimized ? 'maximize' : 'minimize', label: c.minimized ? 'Restore' : 'Minimize', run: () => onminimize(c) },
      { icon: 'maximize', label: c.maximized ? 'Restore Size' : 'Maximize', run: () => onmaximize(c) },
      { icon: 'close', label: 'Close', run: () => onclosewin(c), tone: 'bad' },
    ];
  });
</script>

<Sheet open={!!w} title={cur ? cur.app : ''} subtitle={cur?.workspace ? `Workspace ${cur.workspace}` : undefined} {onclose} detents={['large']}>
  {#if cur}
    <div class="pv">
      {#if section === 'preview'}
        <div class="shot">
          <Thumb id={cur.id} icon={iconSrc(cur.icon_url, 128)} minimized={cur.minimized} w={720} every={2000} r="12px" />
          {#if cur.minimized}<span class="minbadge"><Icon name="minimize" size={13} stroke={2.4} /> Minimized</span>{/if}
        </div>
        <p class="ttl">
          {#if unsaved(cur.title)}<span class="ed">Edited</span>{/if}
          {cleanTitle(cur.title) || cur.app}
        </p>
        <div class="acts">
          {#each acts as a (a.label)}
            <Pressable class="act {a.tone ?? ''}" label={a.label} haptic="light" onclick={a.run}>
              <span class="disc"><Icon name={a.icon} size={20} stroke={2.1} /></span>
              <span class="al">{a.label}</span>
            </Pressable>
          {/each}
        </div>
      {/if}

      {#if spaces?.length}
        <ListGroup header="Move to Workspace">
          {#each spaces as s (s.name)}
            {@const apps = appsOn(s.name)}
            <ListRow
              title="Workspace {s.name}{s.display_name ? ` · ${s.display_name}` : ''}"
              subtitle={apps.length ? apps.slice(0, 3).join(', ') + (apps.length > 3 ? ` +${apps.length - 3}` : '') : 'Empty'}
              checked={cur.workspace === s.name}
              disabled={cur.workspace === s.name}
              haptic="select"
              onclick={() => onmove(cur, { workspace: s.name })}
            />
          {/each}
        </ListGroup>
      {/if}
      {#if mons.length > 1}
        <ListGroup header="Move to Monitor" footer="Moves it onto the workspace that monitor is showing.">
          {#each mons as m (m.index)}
            <ListRow
              title="Monitor {m.index + 1}"
              subtitle="Showing workspace {m.workspace} · {plural(windows.filter((x) => x.workspace === m.workspace).length, 'window')}"
              icon="screen"
              iconTint="neutral"
              checked={onMon === m.index}
              disabled={onMon === m.index}
              haptic="select"
              onclick={() => onmove(cur, { monitor: m.index })}
            />
          {/each}
        </ListGroup>
      {/if}
      {#if section === 'preview'}
        <ListGroup>
          <ListRow title="What’s using my GPU?" icon="sparkle" iconTint="accent" chevron onclick={() => onask(cur)} />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .pv {
    padding-top: var(--sp-1);
  }
  .shot {
    position: relative;
    border-radius: 12px;
    box-shadow:
      0 10px 30px rgb(0 0 0 / 0.22),
      0 1px 3px rgb(0 0 0 / 0.18);
  }
  .minbadge {
    position: absolute;
    left: 10px;
    bottom: 10px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
  }
  .ttl {
    margin: var(--sp-3) var(--sp-1) 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ed {
    color: var(--warn);
    font-weight: var(--w-semibold);
    margin-right: 4px;
  }
  .acts {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--sp-2);
    margin: var(--sp-4) 0 var(--sp-6);
  }
  .acts :global(.act) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .disc {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--surface);
    color: var(--accent);
    box-shadow: var(--shadow-card);
  }
  .acts :global(.act.bad .disc) {
    color: var(--bad);
  }
  .al {
    font-size: var(--fs-caption1);
    color: var(--label-2);
    text-align: center;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
