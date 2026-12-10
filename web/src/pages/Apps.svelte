<!--
  Apps: GlazeWM workspaces (when running), the PC's open windows (tap to focus, long-press for
  minimize / maximize / close) and a searchable launcher grid of installed apps.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api, authedUrl } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import type { App, AppsResponse, WindowAction, WindowInfo, WindowsState } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const win = topic<WindowsState>('windows');

  let fetchedWin = $state<WindowsState | null>(null);
  const ws = $derived(win.value ?? fetchedWin);
  let apps = $state<App[] | null>(null);
  let appsErr = $state<string | null>(null);
  let q = $state('');

  const src = (u: string) => (u.startsWith('data:') || u.startsWith('blob:') ? u : authedUrl(u, { size: 96 }));
  let broken = $state<Record<string, true>>({});

  async function loadApps(refresh = false) {
    appsErr = null;
    try {
      const r = await api.get<AppsResponse>('/apps', { query: refresh ? { refresh: 1 } : undefined, timeoutMs: 30000 });
      apps = [...r.apps].sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      appsErr = e instanceof Error ? e.message : 'Couldn’t load apps';
    }
  }
  async function loadWindows() {
    try {
      fetchedWin = await api.get<WindowsState>('/windows');
    } catch {
      /* the topic will catch up */
    }
  }
  $effect(() => {
    if (has('apps') && apps === null) loadApps();
    if (!win.value && !fetchedWin && has('windows')) loadWindows();
  });
  async function refresh() {
    await Promise.all([has('apps') ? loadApps(true) : null, has('windows') ? loadWindows() : null]);
  }

  // ------------------------------------------------------------------ filtering
  const needle = $derived(q.trim().toLowerCase());
  const windows = $derived((ws?.windows ?? []).filter((w) => !needle || `${w.title} ${w.app} ${w.exe}`.toLowerCase().includes(needle)));
  const shownApps = $derived((apps ?? []).filter((a) => !needle || a.name.toLowerCase().includes(needle)));
  const running = $derived(new Set((ws?.windows ?? []).map((w) => w.app.toLowerCase())));
  const spaces = $derived(ws?.glazewm && ws.workspaces?.length && !needle ? ws.workspaces : null);

  // ------------------------------------------------------------------ windows
  function patchWin(fn: (w: WindowInfo[]) => WindowInfo[]) {
    win.patch((v) => ({ ...v, windows: fn(v.windows) }));
    if (fetchedWin) fetchedWin = { ...fetchedWin, windows: fn(fetchedWin.windows) };
  }
  async function act(w: WindowInfo, a: WindowAction) {
    const before = ws?.windows ?? [];
    haptic(a === 'close' ? 'medium' : 'light');
    patchWin((list) => {
      if (a === 'close') return list.filter((x) => x.id !== w.id);
      return list.map((x) => {
        if (a === 'focus' || a === 'restore') return { ...x, focused: x.id === w.id, minimized: x.id === w.id ? false : x.minimized };
        if (x.id !== w.id) return x;
        if (a === 'minimize') return { ...x, minimized: true, focused: false };
        if (a === 'maximize') return { ...x, maximized: true, minimized: false };
        return x;
      });
    });
    try {
      await api.post(`/windows/${w.id}/${a}`);
      if (a === 'close') toast.show(`Closed ${w.app}`, { icon: 'window' });
    } catch (e) {
      patchWin(() => before);
      haptic('error');
      toast.error(e);
    }
  }
  const menu = (w: WindowInfo): MenuItem[] => [
    { label: w.minimized ? 'Restore' : 'Bring to Front', icon: 'window', run: () => act(w, w.minimized ? 'restore' : 'focus') },
    { label: 'Minimize', icon: 'minus', disabled: w.minimized, run: () => act(w, 'minimize') },
    { label: w.maximized ? 'Restore Size' : 'Maximize', icon: 'screen', run: () => act(w, w.maximized ? 'restore' : 'maximize') },
    { label: 'Close Window', icon: 'close', destructive: true, run: () => act(w, 'close') },
  ];

  // ------------------------------------------------------------------ workspaces
  async function focusSpace(name: string) {
    if (!ws?.workspaces) return;
    const before = ws.workspaces;
    const next = before.map((s) => ({ ...s, focused: s.name === name, displayed: s.name === name || (s.displayed && !s.focused) }));
    win.patch((v) => ({ ...v, workspaces: next }));
    if (fetchedWin) fetchedWin = { ...fetchedWin, workspaces: next };
    try {
      await api.post('/glazewm/workspace', { name });
    } catch (e) {
      win.patch((v) => ({ ...v, workspaces: before }));
      toast.error(e);
    }
  }

  // ------------------------------------------------------------------ launch
  let launching = $state<string | null>(null);
  async function launch(a: App) {
    if (launching) return;
    launching = a.id;
    haptic('medium');
    try {
      await api.post('/apps/launch', { id: a.id });
      toast.success(running.has(a.name.toLowerCase()) ? `Switched to ${a.name}` : `Opening ${a.name}`, { icon: 'apps' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      setTimeout(() => (launching = null), 500);
    }
  }
  const appMenu = (a: App): MenuItem[] => {
    const open = (ws?.windows ?? []).filter((w) => w.app.toLowerCase() === a.name.toLowerCase());
    return [
      { label: open.length ? 'Switch To' : 'Open', icon: open.length ? 'window' : 'external', run: () => launch(a) },
      ...open.slice(0, 1).flatMap((w): MenuItem[] => [
        { label: 'Minimize', icon: 'minus', run: () => act(w, 'minimize') },
        { label: open.length > 1 ? `Close ${open.length} Windows` : 'Close Window', icon: 'close', destructive: true, run: () => open.forEach((x) => act(x, 'close')) },
      ]),
    ];
  };
  const nWin = $derived(ws?.windows.length ?? 0);
</script>

{#snippet appIcon(url: string, key: string, name: string, size: number)}
  {#if url && !broken[key]}
    <img class="ico" src={src(url)} alt="" width={size} height={size} style="--s:{size}px" loading="lazy" onerror={() => (broken = { ...broken, [key]: true })} />
  {:else}
    <span class="ico ph" style="--s:{size}px">{name.slice(0, 1).toUpperCase()}</span>
  {/if}
{/snippet}

<Page title="Apps" subtitle={ws ? (nWin ? `${nWin} window${nWin === 1 ? '' : 's'} open` : 'No windows open') : undefined} onrefresh={refresh}>
  {#snippet header()}
    <div class="search"><SearchField bind:value={q} placeholder="Search apps and windows" /></div>
  {/snippet}

  {#if !has('apps') && !has('windows')}
    <EmptyState icon="apps" title="App control unavailable" body="The agent on this PC can’t list or launch apps." />
  {:else}
    <div class="stack">
      <!-- GlazeWM -->
      {#if spaces}
        <section class="sec">
          <h2 class="hd">Workspaces <span class="tag">GlazeWM</span></h2>
          <div class="spaces" role="listbox" aria-label="Workspaces">
            {#each spaces as s (s.name)}
              <Pressable class="space surface {s.focused ? 'on' : ''} {s.displayed && !s.focused ? 'shown' : ''}" role="option" selected={s.focused} haptic="select" label="Workspace {s.display_name ?? s.name}" onclick={() => focusSpace(s.name)}>
                <span class="sp-n num">{s.name}</span>
                <span class="sp-l">{s.display_name ?? 'Empty'}</span>
                <span class="dots" aria-hidden="true">
                  {#each Array(Math.min(4, s.window_count)) as _, i (i)}<i></i>{/each}
                  {#if s.window_count === 0}<i class="none"></i>{/if}
                </span>
              </Pressable>
            {/each}
          </div>
        </section>
      {/if}

      <!-- windows -->
      {#if has('windows')}
        {#if !ws}
          <ListGroup header="Open Windows">
            {#each Array(4) as _, i (i)}
              <div class="sk-row"><Skeleton w={30} h={30} r="8px" /><Skeleton w="62%" h={14} /></div>
            {/each}
          </ListGroup>
        {:else if windows.length}
          <ListGroup header="Open Windows" footer={needle ? undefined : 'Tap to bring a window to the front. Touch and hold for more.'}>
            {#each windows as w (w.id)}
              <ContextMenu items={menu(w)} title={w.app}>
                <ListRow title={w.title || w.app} subtitle={w.app} onclick={() => act(w, w.minimized ? 'restore' : 'focus')} haptic={false}>
                  {#snippet leading()}
                    <span class="lead" class:dim={w.minimized}>{@render appIcon(w.icon_url, 'w' + w.pid, w.app, 30)}</span>
                  {/snippet}
                  {#snippet accessory()}
                    {#if w.focused}
                      <span class="state on">Active</span>
                    {:else if w.minimized}
                      <span class="state">Minimized</span>
                    {/if}
                  {/snippet}
                </ListRow>
              </ContextMenu>
            {/each}
          </ListGroup>
        {:else if !needle}
          <EmptyState compact icon="window" title="No open windows" body="Launch an app below and it’ll show up here." />
        {/if}
      {/if}

      <!-- launcher -->
      {#if has('apps')}
        <section class="sec">
          <h2 class="hd">{needle ? 'Apps' : 'All Apps'}{#if apps}<span class="count num">{shownApps.length}</span>{/if}</h2>
          {#if appsErr && !apps}
            <EmptyState compact tone="bad" icon="warning" title="Couldn’t load apps" body={appsErr}>
              {#snippet action()}<Button variant="tinted" size="sm" icon="refresh" onclick={() => loadApps()}>Try Again</Button>{/snippet}
            </EmptyState>
          {:else if !apps}
            <div class="grid">
              {#each Array(12) as _, i (i)}
                <div class="lt"><Skeleton w={58} h={58} r="14px" /><Skeleton w={48} h={10} /></div>
              {/each}
            </div>
          {:else if shownApps.length}
            <div class="grid stagger">
              {#each shownApps as a (a.id)}
                <ContextMenu items={appMenu(a)} title={a.name}>
                  <Pressable class="lt" label="Open {a.name}" haptic={false} onclick={() => launch(a)}>
                    <span class="t-ic" class:busy={launching === a.id}>
                      {@render appIcon(a.icon_url, a.id, a.name, 58)}
                      {#if launching === a.id}<span class="t-spin"><Spinner size={22} /></span>{/if}
                    </span>
                    <span class="t-l">{a.name}</span>
                    <i class="run" class:on={running.has(a.name.toLowerCase())} aria-hidden="true"></i>
                  </Pressable>
                </ContextMenu>
              {/each}
            </div>
          {:else}
            <EmptyState compact icon="search" title="No results" body="No apps or windows match “{q.trim()}”." />
          {/if}
        </section>
      {/if}
    </div>
  {/if}
</Page>

<style>
  .search {
    padding: 0 0 var(--sp-2);
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin-bottom: 0;
  }
  .sec {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .hd {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 var(--sp-4);
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    color: var(--label);
  }
  .tag {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    background: var(--fill-3);
    padding: 2px 7px;
    border-radius: var(--r-pill);
    letter-spacing: 0.02em;
  }
  .count {
    font-size: var(--fs-subhead);
    font-weight: var(--w-regular);
    color: var(--label-3);
  }

  /* workspaces */
  .spaces {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--sp-4));
    padding: 2px var(--sp-4) 6px;
    scroll-snap-type: x proximity;
    scroll-padding-inline: var(--sp-4);
  }
  .spaces::-webkit-scrollbar {
    display: none;
  }
  .spaces :global(.space) {
    flex: none;
    width: 76px;
    height: 84px;
    display: flex !important;
    flex-direction: column;
    align-items: flex-start;
    padding: 10px 11px;
    border-radius: var(--r-control);
    box-shadow: var(--shadow-card);
    scroll-snap-align: start;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      box-shadow var(--dur-ui) var(--ease-out);
  }
  .spaces :global(.space.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .spaces :global(.space.shown) {
    box-shadow: var(--shadow-card), inset 0 0 0 1.5px var(--accent);
  }
  .sp-n {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    line-height: 1.1;
  }
  .sp-l {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    opacity: 0.75;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dots {
    display: flex;
    gap: 3px;
    margin-top: auto;
  }
  .dots i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.6;
  }
  .dots i.none {
    background: transparent;
    box-shadow: inset 0 0 0 1px currentColor;
    opacity: 0.35;
  }

  /* windows */
  .sk-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 12px var(--sp-4);
  }
  .sk-row :global(.sk-wrap:last-child) {
    flex: 1;
  }
  .lead {
    display: inline-grid;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .lead.dim {
    opacity: 0.45;
  }
  .state {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
  }
  .state.on {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }

  /* icons */
  .ico {
    width: var(--s);
    height: var(--s);
    border-radius: calc(var(--s) * 0.225);
    object-fit: contain;
    display: block;
    flex: none;
  }
  .ico.ph {
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
    font-weight: var(--w-bold);
    font-size: calc(var(--s) * 0.42);
  }

  /* launcher */
  .grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--sp-4) var(--sp-2);
  }
  .grid :global(.lt) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 4px 0;
    position: relative;
  }
  .t-ic {
    position: relative;
    display: grid;
    border-radius: 14px;
    box-shadow: var(--shadow-card);
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .t-ic.busy {
    transform: scale(0.9);
  }
  .t-spin {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: inherit;
    background: color-mix(in srgb, var(--surface) 55%, transparent);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .t-l {
    max-width: 100%;
    font-size: var(--fs-caption1);
    color: var(--label);
    text-align: center;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .run {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: transparent;
    margin-top: -3px;
  }
  .run.on {
    background: var(--label-3);
  }
</style>
