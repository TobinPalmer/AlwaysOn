<!--
  Saved window layouts ("Work", "Gaming", "Streaming", …). Tapping one opens a confirmation that
  previews the arrangement per display (which workspace each app lands on) and spells out what will
  change: "Will open: OBS Studio, Slack", what moves where, and what closes. Restoring launches the
  missing apps, moves windows back to their workspace/monitor and closes the excluded ones (hold to
  confirm when something closes). "Save Current" snapshots today's arrangement; long-press a layout
  to restore without the preview or delete it.
-->
<script lang="ts" module>
  export interface LayoutWindow {
    app: string;
    workspace: string;
    /** display index the workspace lives on (absent on older agents) */
    monitor?: number;
  }
  export interface Layout {
    id: string;
    name: string;
    icon: string;
    summary: string;
    apps: string[];
    focus: string;
    /** saved placement per app (absent on older agents) */
    windows?: LayoutWindow[];
    /** apps the layout closes */
    close?: string[];
  }
</script>

<script lang="ts">
  import type { App, WindowInfo } from '$lib/types/desktop';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { icons, type IconName } from '$lib/ui/icons';
  import { edgeFade } from './scroller';
  import { iconSrc, plural, shortApp } from './util';

  interface Props {
    /** summary line for the save sheet, e.g. "9 windows on 5 workspaces" */
    current: string;
    /** open windows (what's already in place) */
    windows?: WindowInfo[];
    /** installed apps (icons for apps that aren't running) */
    apps?: App[] | null;
    /** display names by index ("LG ULTRAGEAR") */
    displays?: { index: number; name: string }[];
    /** deep link: open this layout's restore preview once loaded */
    openId?: string | null;
  }
  let { current, windows = [], apps = null, displays = [], openId = null }: Props = $props();

  let layouts = $state<Layout[] | null>(null);
  let missing = $state(false);
  let busy = $state<string | null>(null);
  let saving = $state(false);
  let name = $state('');
  let saveOpen = $state(false);
  let confirm = $state<Layout | null>(null);
  let lastConfirm = $state<Layout | null>(null);
  $effect(() => {
    if (confirm) lastConfirm = confirm;
  });

  async function load() {
    try {
      layouts = (await api.get<{ layouts: Layout[] }>('/layouts')).layouts;
    } catch {
      missing = true;
    }
  }
  $effect(() => {
    if (layouts === null && !missing) load();
  });
  let deepDone = false;
  $effect(() => {
    if (deepDone || !openId || !layouts) return;
    deepDone = true;
    const l = layouts.find((x) => x.id === openId || x.name.toLowerCase() === String(openId).toLowerCase());
    if (l) confirm = l;
  });
  const iconOf = (i: string): IconName => (i in icons ? (i as IconName) : 'sidebar');

  // ------------------------------------------------------------------ what a restore would change
  const lower = (s: string) => s.toLowerCase();
  const runningWin = (app: string) => windows.find((w) => lower(w.app) === lower(app));
  const appIcon = (app: string) => iconSrc(runningWin(app)?.icon_url ?? apps?.find((a) => lower(a.name) === lower(app))?.icon_url, 48);
  const dispName = (i: number) => displays.find((d) => d.index === i)?.name;

  function diff(l: Layout) {
    const placed: LayoutWindow[] = l.windows ?? l.apps.map((app) => ({ app, workspace: l.focus }));
    const open = placed.filter((p) => !runningWin(p.app)).map((p) => p.app);
    const move = placed.filter((p) => {
      const w = runningWin(p.app);
      return w && w.workspace != null && w.workspace !== p.workspace;
    });
    const close = (l.close ?? []).filter((app) => runningWin(app));
    const inPlace = placed.length - open.length - move.length;
    // per display → per workspace
    const mons = new Map<number, Map<string, LayoutWindow[]>>();
    for (const p of placed) {
      const m = p.monitor ?? 0;
      if (!mons.has(m)) mons.set(m, new Map());
      const ws = mons.get(m)!;
      ws.set(p.workspace, [...(ws.get(p.workspace) ?? []), p]);
    }
    const byMon = [...mons.entries()].sort((a, b) => a[0] - b[0]).map(([index, ws]) => ({ index, spaces: [...ws.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })) }));
    return { open, move, close, inPlace, byMon };
  }
  const d = $derived(lastConfirm ? diff(lastConfirm) : null);
  const willOpen = (app: string) => !!d?.open.includes(app);

  async function restore(l: Layout) {
    if (busy) return;
    busy = l.id;
    haptic('medium');
    try {
      const r = await api.post<{ launched: string[]; moved: number; closed: string[] }>(`/layouts/${encodeURIComponent(l.id)}/restore`, {}, { timeoutMs: 30000 });
      const bits = [r.launched.length && `Opening ${r.launched.map(shortApp).join(', ')}`, r.moved && `${r.moved} moved`, r.closed.length && `${r.closed.length} closed`].filter(Boolean);
      haptic('success');
      toast.success(`${l.name} layout applied`, { detail: bits.length ? bits.join(' · ') : 'Everything was already in place', icon: iconOf(l.icon) });
      confirm = null;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  async function remove(l: Layout) {
    const before = layouts;
    layouts = (layouts ?? []).filter((x) => x.id !== l.id);
    try {
      await api.del(`/layouts/${encodeURIComponent(l.id)}`);
      toast.show(`Deleted “${l.name}”`, { icon: 'trash' });
    } catch (e) {
      layouts = before;
      toast.error(e);
    }
  }
  async function save() {
    if (!name.trim() || saving) return;
    saving = true;
    try {
      const l = await api.post<Layout>('/layouts', { name: name.trim() });
      layouts = [...(layouts ?? []), l];
      haptic('success');
      toast.success(`Saved “${l.name}”`, { detail: l.summary, icon: 'check-circle' });
      saveOpen = false;
      name = '';
    } catch (e) {
      toast.error(e);
    } finally {
      saving = false;
    }
  }
</script>

{#if !missing}
  <div class="layouts" role="list" aria-label="Saved layouts" use:edgeFade>
    {#if !layouts}
      {#each Array(3) as _, i (i)}<Skeleton w={104} h={36} r="18px" delay={0} />{/each}
    {:else}
      {#each layouts as l (l.id)}
        <div role="listitem">
          <ContextMenu
            title={l.summary}
            items={[
              { label: `Apply ${l.name} Now`, icon: iconOf(l.icon), run: () => restore(l) },
              { label: 'Preview Layout', icon: 'eye', run: () => (confirm = l) },
              { label: 'Delete Layout', icon: 'trash', destructive: true, run: () => remove(l) },
            ]}
          >
            <Pressable class="pill" label="{l.name} layout: {l.summary}" disabled={!!busy} haptic="tick" onclick={() => (confirm = l)}>
              {#if busy === l.id}<Spinner size={15} />{:else}<Icon name={iconOf(l.icon)} size={16} stroke={2} />{/if}
              <span>{l.name}</span>
            </Pressable>
          </ContextMenu>
        </div>
      {/each}
      <div role="listitem">
        <Pressable class="pill add" label="Save current layout" onclick={() => (saveOpen = true)}>
          <Icon name="plus" size={16} stroke={2.2} /><span>Save Current</span>
        </Pressable>
      </div>
    {/if}
  </div>
{/if}

<!-- restore preview -->
<Sheet open={!!confirm} title={lastConfirm ? `${lastConfirm.name} Layout` : ''} subtitle={lastConfirm?.summary} onclose={() => (confirm = null)}>
  {#if lastConfirm && d}
    {@const l = lastConfirm}
    <div class="rs">
      <div class="mons" class:one={d.byMon.length === 1}>
        {#each d.byMon as m (m.index)}
          <div class="mon">
            <p class="mon-h"><Icon name="screen" size={13} stroke={2.2} /> Display {m.index + 1}{#if dispName(m.index)}<span class="mon-n"> · {dispName(m.index)}</span>{/if}</p>
            <div class="mon-screen">
              {#each m.spaces as [ws, list] (ws)}
                <div class="ws" class:focus={ws === l.focus}>
                  <span class="ws-n num">{ws}</span>
                  <span class="ws-ics">
                    {#each list as p (p.app)}
                      <span class="ws-ic" class:new={willOpen(p.app)} title={p.app}>
                        {#if appIcon(p.app)}<img src={appIcon(p.app)} alt="" />{:else}<Icon name="apps" size={12} />{/if}
                        {#if willOpen(p.app)}<i aria-hidden="true"><Icon name="plus" size={8} stroke={3.4} /></i>{/if}
                      </span>
                    {/each}
                  </span>
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>

      <ul class="chg" aria-label="What changes">
        {#if d.open.length}
          <li><span class="ci add"><Icon name="plus" size={14} stroke={2.6} /></span><span><b>Will open:</b> {d.open.map(shortApp).join(', ')}</span></li>
        {/if}
        {#if d.move.length}
          <li>
            <span class="ci mv"><Icon name="sidebar" size={14} stroke={2.2} /></span>
            <span><b>Will move:</b> {d.move.map((p) => `${shortApp(p.app)} → ${p.workspace}${p.monitor != null && displays.length > 1 ? ` (Display ${p.monitor + 1})` : ''}`).join(', ')}</span>
          </li>
        {/if}
        {#if d.close.length}
          <li><span class="ci cl"><Icon name="close" size={14} stroke={2.6} /></span><span><b>Will close:</b> {d.close.map(shortApp).join(', ')}</span></li>
        {/if}
        {#if d.inPlace > 0}
          <li class="dim"><span class="ci ok"><Icon name="check" size={14} stroke={2.6} /></span><span>{plural(d.inPlace, 'app')} already in place</span></li>
        {/if}
        <li class="dim"><span class="ci ok"><Icon name="window" size={14} stroke={2.2} /></span><span>Ends on workspace {l.focus}</span></li>
      </ul>

      {#if d.close.length}
        <HoldButton label="Hold to Apply Layout" holdingLabel="Keep holding…" icon={iconOf(l.icon)} tone="accent" busy={busy === l.id} onconfirm={() => restore(l)} />
        <p class="fine">{d.close.map(shortApp).join(' and ')} will close. Apps with unsaved work ask first.</p>
      {:else}
        <Button variant="filled" size="lg" full icon={iconOf(l.icon)} loading={busy === l.id} onclick={() => restore(l)}>Apply Layout</Button>
      {/if}
    </div>
  {/if}
</Sheet>

<Sheet open={saveOpen} title="Save Layout" subtitle={current} onclose={() => (saveOpen = false)}>
  <form
    class="save"
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <label class="field surface">
      <span class="sr-only">Layout name</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={name} placeholder="Name, e.g. Deep Work" maxlength="32" autocomplete="off" enterkeyhint="done" autofocus />
    </label>
    <p class="hint t-footnote">Remembers which apps are open, which workspace each one is on and which display shows it. Restoring opens anything that isn’t running.</p>
    <Button variant="filled" size="lg" full loading={saving} disabled={!name.trim()} onclick={save}>Save Layout</Button>
  </form>
</Sheet>

<style>
  .layouts {
    --fade: 28px;
    --l: 0px;
    /* trailing fade always on: at the end it only covers the spacer + padding */
    --r: var(--fade);
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--sp-4));
    padding: 2px var(--sp-4) 6px;
    scroll-snap-type: x proximity;
    scroll-padding-inline: var(--sp-4) calc(var(--sp-4) + var(--fade));
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--l), #000 calc(100% - var(--r)), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 var(--l), #000 calc(100% - var(--r)), transparent 100%);
  }
  .layouts:global(.fade-l) {
    --l: var(--fade);
  }
  .layouts::-webkit-scrollbar {
    display: none;
  }
  .layouts::after {
    content: '';
    flex: none;
    width: calc(var(--fade) - var(--sp-2) + 8px);
  }
  .layouts > div {
    flex: none;
    scroll-snap-align: start;
  }
  .layouts :global(.pill) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px 0 12px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .layouts :global(.pill > svg) {
    color: var(--accent);
  }
  .layouts :global(.pill.add) {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--separator);
    color: var(--label-2);
  }
  .layouts :global(.pill.add > svg) {
    color: var(--label-2);
  }

  /* restore preview */
  .rs {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: var(--sp-1) 0 var(--sp-4);
  }
  .mons {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
  .mons.one {
    grid-template-columns: 1fr;
  }
  .mon-h {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0 2px 6px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
  }
  .mon-n {
    font-weight: var(--w-regular);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mon-screen {
    aspect-ratio: 16 / 10;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 5px;
    border-radius: 10px;
    background: var(--surface);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 1px var(--separator);
  }
  /* each saved workspace is a band that fills its share of the screen; its windows are tiles that
     fill the band (GlazeWM-style), icons scaled to the tile */
  .ws {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    align-items: stretch;
    gap: 5px;
    padding: 4px;
    border-radius: 7px;
    background: var(--fill-3);
  }
  .ws.focus {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .ws-n {
    flex: none;
    align-self: center;
    min-width: 14px;
    text-align: center;
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
    color: var(--label-2);
  }
  .ws.focus .ws-n {
    color: var(--accent);
  }
  .ws-ics {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 3px;
  }
  .ws-ic {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    display: grid;
    place-items: center;
    border-radius: 5px;
    background: var(--surface);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    container-type: size;
  }
  .ws-ic img {
    width: clamp(14px, min(52cqw, 62cqh), 36px);
    height: auto;
    aspect-ratio: 1;
    border-radius: 22%;
  }
  .ws-ic.new img {
    opacity: 0.55;
  }
  .ws-ic.new {
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .ws-ic i {
    position: absolute;
    right: 2px;
    top: 2px;
    width: 12px;
    height: 12px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: 0 0 0 1.5px var(--surface);
  }
  .chg {
    list-style: none;
    margin: 0;
    padding: 4px var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .chg li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 10px 0;
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.35;
  }
  .chg li + li {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .chg b {
    font-weight: var(--w-semibold);
  }
  .chg li.dim {
    color: var(--label-2);
  }
  .ci {
    flex: none;
    width: 22px;
    height: 22px;
    margin-top: -1px;
    display: grid;
    place-items: center;
    border-radius: 50%;
  }
  .ci.add {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--accent);
  }
  .ci.mv {
    background: var(--fill-2);
    color: var(--label-2);
  }
  .ci.cl {
    background: color-mix(in srgb, var(--bad) 16%, transparent);
    color: var(--bad);
  }
  .ci.ok {
    background: color-mix(in srgb, var(--good) 16%, transparent);
    color: var(--good);
  }
  .fine {
    margin: calc(-1 * var(--sp-2)) 0 0;
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .save {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-2) 0 var(--sp-4);
  }
  .field {
    display: flex;
    border-radius: var(--r-control);
    padding: 0 var(--sp-4);
  }
  .field input {
    flex: 1;
    height: 48px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    outline: none;
  }
  .hint {
    margin: 0 var(--sp-1) var(--sp-2);
    color: var(--label-3);
  }
</style>
