<!--
  Apps & Windows: everything about what's open on the PC.
    · search field (also asks Gemini: "set up for streaming", "close everything except Discord");
      the plan card ends in a reviewable step list, a before → after preview, one Do It (hold when
      it closes anything) and Undo All
    · GlazeWM workspace chips, a to-scale display mini-map (tap = Live View, drop a window = move it
      to that display) and saved layouts (restore preview: "Will open / move / close")
    · Open Windows: live 16:10 thumbnails (Active flag on the thumbnail, two-line titles, a speaker
      glyph when the app has a mixer session), swipe for Minimize / Close, long-press for more,
      Tidy Up (Gemini picks idle heavy windows), closes are undoable; one-time gesture tip
    · Preview sheet: Live View of the window's display, the app's volume, move to workspace/display
    · Using the Most: busiest processes; swipe or long-press for End Task with an undo window
    · Suggested (frequency × recency on this device, never what's already open) and All Apps, with
      launch progress until the app's window actually appears in the `windows` topic
  Deep links: ?ask=<question> · ?tidy=1 · ?layout=<id> · ?preview=<app> · ?live=<app | display index>
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { flip } from 'svelte/animate';
  import { settings } from '$lib/core/settings.svelte.js';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { App, AppsResponse, AudioState, WindowAction, WindowInfo, WindowsState } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';
  import WindowRow, { cleanTitle, unsaved } from './control/apps/WindowRow.svelte';
  import AppTile, { type LaunchState } from './control/apps/AppTile.svelte';
  import SpaceChips from './control/apps/SpaceChips.svelte';
  import Layouts from './control/apps/Layouts.svelte';
  import Thumb from './control/apps/Thumb.svelte';
  import Plan from './control/apps/Plan.svelte';
  import TopUsage from './control/apps/TopUsage.svelte';
  import PreviewSheet from './control/apps/PreviewSheet.svelte';
  import LaunchSheet, { type LaunchOpts } from './control/apps/LaunchSheet.svelte';
  import SaveSheet from './control/apps/SaveSheet.svelte';
  import MonitorMap from './control/apps/MonitorMap.svelte';
  import LiveView from './control/apps/LiveView.svelte';
  import Tip from './control/apps/Tip.svelte';
  import { sessionFor } from './control/apps/AppVolume.svelte';
  import { markCoach } from '$lib/ui/CoachMark.svelte';
  import { WinDrag } from './control/apps/drag.svelte.js';
  import { history } from './control/apps/history.svelte.js';
  import { displaysFor, loadDisplays } from './control/apps/displays.svelte.js';
  import { edgeFade } from './control/apps/scroller';
  import { fadeIn, flipMs, rowOut } from './control/apps/transitions';
  import { iconSrc, plural, sameApp, shortApp } from './control/apps/util';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const win = topic<WindowsState>('windows');
  const audio = topic<AudioState>('audio');
  const TIP = 'apps-swipe-drag';

  // ------------------------------------------------------------------ data
  let fetchedWin = $state<WindowsState | null>(null);
  const ws = $derived(win.value ?? fetchedWin);
  let apps = $state<App[] | null>(null);
  let appsErr = $state<string | null>(null);
  let winErr = $state<string | null>(null);
  let q = $state('');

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
    winErr = null;
    try {
      fetchedWin = await api.get<WindowsState>('/windows');
    } catch (e) {
      if (!win.value) winErr = e instanceof Error ? e.message : 'Couldn’t reach the PC';
    }
  }
  // first paint never waits on caps: has() is true until /info says otherwise
  let started = false;
  $effect(() => {
    if (started) return;
    started = true;
    if (has('apps')) loadApps();
    if (has('windows') && !win.value) loadWindows();
    if (has('windows')) loadDisplays();
  });
  async function refresh() {
    await Promise.all([has('apps') ? loadApps(true) : null, has('windows') ? loadWindows() : null]);
  }

  // ------------------------------------------------------------------ derived
  /** windows with a pending (undoable) close are hidden right away */
  let hidden = $state<Record<number, true>>({});
  const allWins = $derived((ws?.windows ?? []).filter((w) => !hidden[w.id]));
  const needle = $derived(q.trim().toLowerCase());
  const shownWins = $derived(allWins.filter((w) => !needle || `${w.title} ${w.app} ${w.exe}`.toLowerCase().includes(needle)));
  const shownApps = $derived((apps ?? []).filter((a) => !needle || a.name.toLowerCase().includes(needle)));
  const running = $derived(new Set(allWins.map((w) => w.app.toLowerCase())));
  const spaces = $derived(ws?.glazewm && ws.workspaces?.length ? ws.workspaces : null);
  const displays = $derived(displaysFor(spaces));
  const monOf = (w: WindowInfo) => displays.find((d) => d.workspace && d.workspace === w.workspace)?.index;
  const suggested = $derived(apps ? history.suggested(apps, running, 4) : []);
  const subtitle = $derived.by(() => {
    if (!ws) return undefined;
    const n = allWins.length;
    if (!n) return 'No windows open';
    return spaces ? `${plural(n, 'window')} on ${plural(new Set(allWins.map((w) => w.workspace).filter(Boolean)).size, 'workspace')}` : `${plural(n, 'window')} open`;
  });
  const sub = (w: WindowInfo) => [shortApp(w.app), w.workspace && spaces ? `Workspace ${w.workspace}` : null].filter(Boolean).join(' · ');

  // ------------------------------------------------------------------ window actions
  function patchWin(fn: (w: WindowInfo[]) => WindowInfo[]) {
    win.patch((v) => ({ ...v, windows: fn(v.windows) }));
    if (fetchedWin) fetchedWin = { ...fetchedWin, windows: fn(fetchedWin.windows) };
  }
  async function act(w: WindowInfo, a: WindowAction) {
    const before = ws?.windows ?? [];
    haptic(a === 'minimize' ? 'light' : 'tick');
    patchWin((list) =>
      list.map((x) => {
        if (a === 'focus' || a === 'restore') return x.id === w.id ? { ...x, focused: true, minimized: false, maximized: a === 'restore' ? false : x.maximized } : { ...x, focused: false };
        if (x.id !== w.id) return x;
        if (a === 'minimize') return { ...x, minimized: true, focused: false };
        if (a === 'maximize') return { ...x, maximized: true, minimized: false };
        return x;
      }),
    );
    try {
      await api.post(`/windows/${w.id}/${a}`);
    } catch (e) {
      patchWin(() => before);
      haptic('error');
      toast.error(e);
    }
  }

  // close: hidden at once, sent after the 5 s undo window (or when leaving the page)
  const pendingClose = new Map<number, ReturnType<typeof setTimeout>>();
  async function commitClose(w: WindowInfo, body?: Record<string, unknown>) {
    clearTimeout(pendingClose.get(w.id));
    pendingClose.delete(w.id);
    try {
      await api.post(`/windows/${w.id}/close`, body);
    } catch (e) {
      const { [w.id]: _, ...rest } = hidden;
      hidden = rest;
      haptic('error');
      toast.error(e);
    }
  }
  function closeMany(list: WindowInfo[], label?: string) {
    const dirty = list.find((w) => unsaved(w.title));
    if (dirty) {
      saveFor = dirty;
      list = list.filter((w) => w !== dirty);
      if (!list.length) return;
    }
    haptic('medium');
    hidden = { ...hidden, ...Object.fromEntries(list.map((w) => [w.id, true as const])) };
    for (const w of list) pendingClose.set(w.id, setTimeout(() => commitClose(w), 5000));
    const one = list.length === 1 ? list[0] : null;
    toast.undo(label ?? (one ? `Closed ${shortApp(one.app)}` : `Closed ${plural(list.length, 'window')}`), () => {
      for (const w of list) {
        clearTimeout(pendingClose.get(w.id));
        pendingClose.delete(w.id);
      }
      const next = { ...hidden };
      for (const w of list) delete next[w.id];
      hidden = next;
      haptic('light');
    }, { icon: 'window', detail: one ? cleanTitle(one.title) || undefined : undefined });
  }
  const requestClose = (w: WindowInfo) => closeMany([w]);
  onDestroy(() => {
    for (const w of ws?.windows ?? []) if (pendingClose.has(w.id)) void commitClose(w);
  });

  // unsaved changes
  let saveFor = $state<WindowInfo | null>(null);
  async function saveAndClose(w: WindowInfo) {
    try {
      await api.post(`/windows/${w.id}/close`, { save: true }, { timeoutMs: 20000 });
      haptic('success');
      toast.success(`Saved and closed ${shortApp(w.app)}`);
      saveFor = null;
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
  async function discardAndClose(w: WindowInfo) {
    hidden = { ...hidden, [w.id]: true };
    saveFor = null;
    await commitClose(w, { discard: true });
    toast.show(`Closed ${shortApp(w.app)} without saving`, { icon: 'trash' });
  }

  // move
  async function move(w: WindowInfo, to: { workspace?: string; monitor?: number }, undoable = true) {
    const target = to.workspace ?? displays.find((m) => m.index === to.monitor)?.workspace ?? undefined;
    if (!target || target === w.workspace) return;
    const from = w.workspace ?? null;
    haptic('success');
    patchWin((list) => list.map((x) => (x.id === w.id ? { ...x, workspace: target } : x)));
    try {
      await api.post(`/windows/${w.id}/move`, to.workspace ? { workspace: target } : { monitor: to.monitor });
      const where = to.monitor != null ? `Display ${to.monitor + 1}` : `Workspace ${target}`;
      if (undoable && from) toast.undo(`Moved ${shortApp(w.app)} to ${where}`, () => move({ ...w, workspace: target }, { workspace: from }, false), { icon: 'sidebar' });
    } catch (e) {
      patchWin((list) => list.map((x) => (x.id === w.id ? { ...x, workspace: from } : x)));
      haptic('error');
      toast.error(e);
    }
  }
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

  // swipe rows (one open at a time), preview sheet, drag to a workspace
  let openRow = $state<number | null>(null);
  let preview = $state<{ w: WindowInfo; section: 'preview' | 'move' } | null>(null);
  const drag = new WinDrag(
    (w, to) => move(w, { workspace: to }),
    (w, m) => move(w, { monitor: m }),
  );
  let live = $state<{ monitor: number; w?: WindowInfo | null } | null>(null);
  const openLive = (w: WindowInfo) => {
    preview = null;
    haptic('tick');
    live = { monitor: monOf(w) ?? 0, w };
  };
  /** windows a Gemini plan is closing (grace window) are hidden like swipe closes */
  function hideWins(ids: number[], h: boolean) {
    const next = { ...hidden };
    for (const id of ids) {
      if (h) next[id] = true;
      else delete next[id];
    }
    hidden = next;
  }
  const askGpu = (w: WindowInfo) => {
    preview = null;
    nav.push('assistant', { ask: `What’s using my GPU? I’m looking at ${w.app} (“${cleanTitle(w.title)}”).` });
  };

  const winMenu = (w: WindowInfo): MenuItem[] => {
    const others = displays.length > 1 ? displays.filter((m) => m.workspace && m.workspace !== w.workspace) : [];
    return [
      { label: w.minimized ? 'Restore' : w.focused ? 'In Front' : 'Bring to Front', icon: 'window', disabled: w.focused && !w.minimized, run: () => act(w, w.minimized ? 'restore' : 'focus') },
      { label: 'Preview', icon: 'eye', run: () => (preview = { w, section: 'preview' }) },
      { label: 'Live View', icon: 'video', run: () => openLive(w) },
      { label: w.minimized ? 'Restore' : 'Minimize', icon: w.minimized ? 'maximize' : 'minimize', run: () => act(w, w.minimized ? 'restore' : 'minimize') },
      ...(spaces ? [{ label: 'Move to Workspace…', icon: 'sidebar', run: () => (preview = { w, section: 'move' }) } satisfies MenuItem] : []),
      ...others.map((m) => ({ label: `Move to Display ${m.index + 1}`, icon: 'screen', run: () => move(w, { monitor: m.index }) }) satisfies MenuItem),
      { label: 'What’s Using My GPU?', icon: 'sparkle', run: () => askGpu(w) },
      { label: 'Close Window', icon: 'close', destructive: true, run: () => requestClose(w) },
    ];
  };

  // ------------------------------------------------------------------ launch (progress until the window shows up)
  let launchSt = $state<Record<string, LaunchState>>({});
  const watching = new Map<string, { app: App; before: Set<number>; timer: ReturnType<typeof setTimeout> }>();
  function settle(id: string, st: LaunchState) {
    const w = watching.get(id);
    if (w) clearTimeout(w.timer);
    watching.delete(id);
    launchSt = { ...launchSt, [id]: st };
    if (st === 'done') {
      haptic('success');
      setTimeout(() => {
        if (launchSt[id] === 'done') {
          const { [id]: _, ...rest } = launchSt;
          launchSt = rest;
        }
      }, 700);
    }
  }
  $effect(() => {
    const list = ws?.windows ?? [];
    for (const [id, p] of watching) if (list.some((w) => sameApp(w, p.app.name) && !p.before.has(w.id))) settle(id, 'done');
  });
  async function launch(a: App, o: LaunchOpts = {}) {
    if (launchSt[a.id] === 'launching') return;
    launchOpen = null;
    haptic('medium');
    history.record(a.id);
    const before = new Set((ws?.windows ?? []).map((w) => w.id));
    launchSt = { ...launchSt, [a.id]: 'launching' };
    try {
      const r = await api.post<{ ok: boolean; existing?: boolean }>('/apps/launch', { id: a.id, ...o });
      if (r?.existing) {
        settle(a.id, 'done');
        toast.show(`Switched to ${a.name}`, { icon: 'window' });
        return;
      }
      if (o.admin) toast.show(`Approve ${a.name} on the PC`, { icon: 'shield', detail: 'Windows is asking for administrator permission.' });
      if (watching.has(a.id) || launchSt[a.id] !== 'launching') return;
      watching.set(a.id, {
        app: a,
        before,
        timer: setTimeout(() => {
          settle(a.id, 'timeout');
          haptic('warning');
          toast.warning(`${a.name} hasn’t opened a window`, { detail: 'It may be starting in the tray or waiting on the PC.', action: { label: 'Retry', run: () => launch(a, o) } });
        }, 15000),
      });
    } catch (e) {
      const { [a.id]: _, ...rest } = launchSt;
      launchSt = rest;
      haptic('error');
      toast.error(e);
    }
  }
  let launchOpen = $state<{ app: App; preset?: LaunchOpts } | null>(null);

  const appMenu = (a: App): MenuItem[] => {
    const open = allWins.filter((w) => sameApp(w, a.name));
    const pinned = history.pinned(a.id);
    const m2 = displays[1];
    return [
      { label: open.length ? 'Switch To' : 'Open', icon: open.length ? 'window' : 'external', run: () => launch(a) },
      { label: 'Open with Arguments…', icon: 'terminal', run: () => (launchOpen = { app: a }) },
      {
        label: pinned ? 'Unpin from Suggested' : 'Pin to Suggested',
        icon: pinned ? 'pin-off' : 'pin',
        run: () => {
          const on = history.togglePin(a.id);
          haptic('success');
          toast.show(on ? `Pinned ${a.name}` : `Unpinned ${a.name}`, { icon: on ? 'pin' : 'pin-off', detail: on ? 'It stays first in Suggested.' : undefined });
        },
      },
      ...(m2 ? [{ label: `Open on Display 2`, icon: 'screen', run: () => launch(a, { monitor: 1 }) } satisfies MenuItem] : []),
      { label: 'Run as Administrator', icon: 'shield', run: () => launch(a, { admin: true }) },
      ...(open.length ? [{ label: open.length > 1 ? `Quit (${open.length} windows)` : 'Quit', icon: 'close', destructive: true, run: () => closeMany(open, `Quit ${a.name}`) } satisfies MenuItem] : []),
    ];
  };
  const tileNote = (why: string, a: App) => {
    if (why === 'Pinned') return 'Pinned';
    const t = history.last(a.id);
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60_000);
    return m < 1 ? 'Just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
  };

  // ------------------------------------------------------------------ Gemini
  let plan = $state<{ question: string; topic: string; title?: string; mode: 'chips' | 'list'; nonce: number } | null>(null);
  const aiData = () => ({
    windows: allWins.map((w) => ({ id: w.id, app: w.app, title: w.title, workspace: w.workspace ?? null, minimized: w.minimized, focused: w.focused })),
    workspaces: spaces?.map((s) => ({ name: s.name, display_name: s.display_name, displayed: s.displayed })) ?? null,
  });
  function askPlan(question: string) {
    haptic('tick');
    plan = { question, topic: 'apps.plan', mode: 'chips', nonce: Date.now() };
    q = '';
  }
  function tidy() {
    haptic('tick');
    plan = { question: 'Tidy up idle windows', title: 'Tidy Up', topic: 'apps.tidy', mode: 'list', nonce: Date.now() };
  }
  const IDEAS = ['Set up for streaming', 'Close everything except Discord', 'Minimize everything'];

  // deep links: #/apps?ask=…  / ?tidy=1
  $effect(() => {
    if (params?.ask) askPlan(String(params.ask));
    else if (params?.tidy) tidy();
  });
  // ?preview=<app> / ?live=<app | display index>, once the windows are in
  let linked = false;
  $effect(() => {
    if (linked || !ws?.windows.length) return;
    linked = true;
    untrack(() => {
      const find = (v: string) => allWins.find((w) => String(w.id) === v || w.app.toLowerCase().includes(v.toLowerCase()) || w.exe.toLowerCase().startsWith(v.toLowerCase()));
      if (params?.preview) {
        const w = find(String(params.preview));
        if (w) preview = { w, section: 'preview' };
      } else if (params?.live != null) {
        const v = String(params.live);
        if (/^\d$/.test(v)) live = { monitor: Number(v) };
        else {
          const w = find(v);
          if (w) live = { monitor: monOf(w) ?? 0, w };
        }
      }
    });
  });
</script>

<Page title="Apps &amp; Windows" {subtitle} onrefresh={refresh}>
  {#snippet header()}
    <div class="search">
      <SearchField bind:value={q} placeholder="Search apps or ask Gemini" onsubmit={(v) => v.trim() && !shownWins.length && !shownApps.length && askPlan(v.trim())} />
    </div>
    {#if !needle && !plan && has('windows')}
      <div class="ideas" role="list" aria-label="Ask Gemini" use:edgeFade in:fadeIn={{ duration: 200 }}>
        {#each IDEAS as idea (idea)}
          <div role="listitem">
            <Pressable class="idea" label="Ask Gemini: {idea}" onclick={() => askPlan(idea)}>
              <Icon name="sparkle" size={13} stroke={2.2} />{idea}
            </Pressable>
          </div>
        {/each}
      </div>
    {/if}
  {/snippet}

  {#if caps.known && !has('apps') && !has('windows')}
    <EmptyState icon="apps" title="App control unavailable" body="The agent on this PC can’t list or launch apps." />
  {:else}
    <div class="stack">
      <!-- Gemini: always the first row while searching -->
      {#if needle}
        <ListGroup>
          <ListRow title="Ask Gemini" subtitle="“{q.trim()}”" icon="sparkle" iconTint="accent" chevron onclick={() => askPlan(q.trim())} />
        </ListGroup>
      {/if}
      {#if plan}
        {#key plan.nonce}
          <Plan question={plan.question} topic={plan.topic} title={plan.title} mode={plan.mode} nonce={plan.nonce} data={aiData()} windows={allWins} {spaces} {apps} {displays} onhide={hideWins} onclose={() => (plan = null)} />
        {/key}
      {/if}

      <!-- GlazeWM workspaces + saved layouts -->
      {#if spaces && !needle}
        <ListGroup header="Workspaces" class="bare">
          <SpaceChips {spaces} windows={allWins} over={drag.over} dragging={!!drag.w} onfocus={focusSpace} onmovehere={(w, name) => move(w, { workspace: name })} />
          {#if displays.length > 1}
            <MonitorMap {displays} windows={allWins} over={drag.overMon} dragging={!!drag.w} from={drag.w?.workspace ?? null} onlive={(d) => (live = { monitor: d.index })} />
          {/if}
          <Layouts
            current="{plural(allWins.length, 'window')} on {plural(new Set(allWins.map((w) => w.workspace).filter(Boolean)).size, 'workspace')}"
            windows={allWins}
            {apps}
            {displays}
            openId={params?.layout ? String(params.layout) : null}
          />
        </ListGroup>
      {/if}

      <!-- open windows -->
      {#if has('windows')}
        {#if !ws}
          {#if winErr}
            <EmptyState compact tone="bad" icon="warning" title="Couldn’t load windows" body={winErr} action={{ label: 'Try Again', onclick: () => loadWindows() }} />
          {:else}
            <ListGroup header="Open Windows">
              {#each Array(4) as _, i (i)}
                <div class="sk-row"><Skeleton w={76} h={48} r="7px" delay={0} /><span class="sk-t"><Skeleton w="70%" h={14} delay={0} /><Skeleton w="38%" h={11} delay={0} /></span></div>
              {/each}
            </ListGroup>
          {/if}
        {:else if shownWins.length}
          <ListGroup header={needle ? 'Windows' : 'Open Windows'}>
            {#snippet action()}
              {#if !needle && allWins.length > 2}
                <Pressable class="hdr-btn" label="Tidy up with Gemini" onclick={tidy}><Icon name="sparkle" size={14} stroke={2.2} /> Tidy Up</Pressable>
              {/if}
            {/snippet}
            <!-- closed / hidden rows collapse out and the rest FLIP up; with Reduce Motion the row
                 just fades and the list reflows instantly -->
            {#each shownWins as w (w.id)}
              <div class="wrow" animate:flip={{ duration: flipMs(320) }} out:rowOut>
                <WindowRow
                  {w}
                  sub={sub(w)}
                  open={openRow === w.id}
                  menu={winMenu(w)}
                  lifted={drag.w?.id === w.id}
                  audio={sessionFor(audio.value, w)}
                  onopenchange={(o) => {
                    openRow = o ? w.id : openRow === w.id ? null : openRow;
                    if (o) markCoach(TIP);
                  }}
                  onfocus={() => act(w, w.minimized ? 'restore' : 'focus')}
                  onpreview={() => (preview = { w, section: 'preview' })}
                  onminimize={() => act(w, w.minimized ? 'restore' : 'minimize')}
                  onclose={() => requestClose(w)}
                  ondrag={spaces ? (e, from) => ((openRow = null), markCoach(TIP), drag.start(w, e, from)) : undefined}
                />
              </div>
            {/each}
          </ListGroup>
          {#if !needle}
            <Tip id={TIP} icon="hand" title="Swipe and drag windows" body={spaces ? 'Swipe a window left to minimize or close it. Hold its thumbnail, then drag it onto a workspace or display.' : 'Swipe a window left to minimize or close it. Touch and hold for more.'} />
          {/if}
        {:else if !needle}
          <EmptyState compact icon="window" title="No open windows" body="Open an app below and it’ll show up here." />
        {/if}
      {/if}

      {#if !needle && has('processes')}
        <TopUsage windows={allWins} onfocus={(w) => act(w, w.minimized ? 'restore' : 'focus')} />
      {/if}

      <!-- launcher -->
      {#if has('apps')}
        {#if !needle && (apps ? suggested.length : true)}
          <ListGroup header="Suggested">
            <div class="grid">
              {#if !apps}
                {#each Array(4) as _, i (i)}<div class="lt"><Skeleton w={58} h={58} r="13px" delay={0} /><Skeleton w={46} h={10} delay={0} /></div>{/each}
              {:else}
                {#each suggested as s (s.app.id)}
                  <AppTile app={s.app} running={running.has(s.app.name.toLowerCase())} pinned={history.pinned(s.app.id)} launch={launchSt[s.app.id]} note={tileNote(s.why, s.app)} menu={appMenu(s.app)} onlaunch={() => launch(s.app)} />
                {/each}
              {/if}
            </div>
          </ListGroup>
        {/if}
        <ListGroup header={needle ? 'Apps' : 'All Apps'}>
          {#snippet action()}{#if apps}<span class="count num">{shownApps.length}</span>{/if}{/snippet}
          {#if appsErr && !apps}
            <EmptyState compact tone="bad" icon="warning" title="Couldn’t load apps" body={appsErr} action={{ label: 'Try Again', onclick: () => loadApps() }} />
          {:else if !apps}
            <div class="grid">
              {#each Array(12) as _, i (i)}<div class="lt"><Skeleton w={58} h={58} r="13px" /><Skeleton w={48} h={10} /></div>{/each}
            </div>
          {:else if shownApps.length}
            <div class="grid">
              {#each shownApps as a (a.id)}
                <AppTile app={a} running={running.has(a.name.toLowerCase())} pinned={history.pinned(a.id)} launch={launchSt[a.id]} menu={appMenu(a)} onlaunch={() => launch(a)} />
              {/each}
            </div>
          {:else}
            <div class="none">
              <p>No apps match “{q.trim()}”.</p>
              <Button variant="tinted" size="sm" icon="sparkle" onclick={() => askPlan(q.trim())}>Ask Gemini</Button>
            </div>
          {/if}
        </ListGroup>
      {/if}
    </div>
  {/if}
</Page>

<!-- drag a window onto a workspace: ghost + a drop tray that's always reachable -->
{#if drag.w}
  {@const d = drag.w}
  <div class="ghost" class:rm={settings.reducedMotion} style="width:{drag.gw}px;transform:translate3d({drag.x - drag.ox}px,{drag.y - drag.oy}px,0)" aria-hidden="true">
    <Thumb id={d.id} icon={iconSrc(d.icon_url, 96)} w={200} r="9px" />
  </div>
  {#if spaces}
    <div class="tray material" class:rm={settings.reducedMotion} role="listbox" aria-label="Drop on a workspace">
      <p class="tray-l">Move {shortApp(d.app)} to</p>
      <div class="tray-row">
        {#each spaces as s (s.name)}
          <div class="drop" data-drop-ws={s.name} class:over={drag.over === s.name} class:cur={d.workspace === s.name} role="option" aria-selected={drag.over === s.name}>
            <span class="num">{s.name}</span>
          </div>
        {/each}
      </div>
      {#if displays.length > 1}
        <div class="tray-row mons">
          {#each displays as m (m.index)}
            <div class="drop mon" data-drop-mon={m.index} class:over={drag.overMon === m.index} class:cur={!!m.workspace && d.workspace === m.workspace} role="option" aria-selected={drag.overMon === m.index}>
              <Icon name="screen" size={15} stroke={2.2} /><span>Display {m.index + 1}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{/if}

<PreviewSheet
  w={preview?.w ?? null}
  section={preview?.section}
  {spaces}
  windows={allWins}
  onclose={() => (preview = null)}
  onfocus={(w) => (act(w, w.minimized ? 'restore' : 'focus'), (preview = null))}
  onminimize={(w) => act(w, w.minimized ? 'restore' : 'minimize')}
  onmaximize={(w) => act(w, w.maximized ? 'restore' : 'maximize')}
  onclosewin={(w) => ((preview = null), requestClose(w))}
  onmove={(w, to) => ((preview = null), move(w, to))}
  onask={askGpu}
  {displays}
  onlive={openLive}
/>
<LiveView target={live} {displays} onclose={() => (live = null)} onbring={(w) => act(w, w.minimized ? 'restore' : 'focus')} />
<LaunchSheet app={launchOpen?.app ?? null} preset={launchOpen?.preset} {spaces} onclose={() => (launchOpen = null)} onlaunch={(a, o) => launch(a, o)} />
<SaveSheet w={saveFor} onclose={() => (saveFor = null)} onsave={saveAndClose} ondiscard={discardAndClose} />

<style>
  .search {
    padding: 0 0 var(--sp-2);
  }
  .ideas {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--sp-4));
    padding: 2px var(--sp-4) var(--sp-2);
    scroll-snap-type: x proximity;
    /* the last chip can scroll fully clear of the trailing fade */
    scroll-padding-inline: var(--sp-4) calc(var(--sp-4) + 28px);
    padding-inline-end: var(--sp-4);
    --l: 0px;
    /* trailing 28px fade always on (it only covers the spacer once scrolled to the end); the
       leading fade appears once the row is scrolled */
    -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--l), #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, transparent, #000 var(--l), #000 calc(100% - 28px), transparent);
  }
  .ideas:global(.fade-l) {
    --l: 24px;
  }
  .ideas::after {
    content: '';
    flex: none;
    width: 20px;
  }
  .ideas::-webkit-scrollbar {
    display: none;
  }
  .ideas > div {
    flex: none;
    scroll-snap-align: start;
  }
  .ideas :global(.idea) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px 0 10px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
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
  /* section header, no card: the chips are cards themselves */
  .stack :global(.group.bare > .rows) {
    background: none;
    box-shadow: none;
    border-radius: 0;
    overflow: visible;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .stack :global(.hdr-btn) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    margin: -6px 0;
    padding: 0 8px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .count {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    padding: 0 8px;
  }
  .sk-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 70px;
    padding: 0 var(--sp-4);
  }
  .sk-t {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--sp-3) var(--sp-1);
    padding: var(--sp-3) var(--sp-2) var(--sp-3);
  }
  .lt {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    padding: 6px 0 9px;
  }
  .none {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-5) var(--sp-4);
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  .none p {
    margin: 0;
  }

  /* drag */
  .ghost {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 60;
    pointer-events: none;
    border-radius: 9px;
    box-shadow:
      0 18px 40px rgb(0 0 0 / 0.35),
      0 2px 6px rgb(0 0 0 / 0.2);
    animation: ao-pop-in 220ms var(--spring-snappy) both;
  }
  .tray {
    position: fixed;
    left: var(--sp-4);
    right: var(--sp-4);
    bottom: calc(var(--tabbar-space) - 8px);
    z-index: 59;
    padding: 10px 12px 12px;
    border-radius: 22px;
    animation: ao-rise-in 260ms var(--ease-out) both;
  }
  .tray-l {
    margin: 0 4px 8px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tray-row {
    display: flex;
    gap: 8px;
  }
  .drop {
    flex: 1;
    height: 52px;
    display: grid;
    place-items: center;
    border-radius: 14px;
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-title3);
    font-weight: var(--w-bold);
    transition:
      transform 220ms var(--spring-snappy),
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .drop.cur {
    opacity: 0.4;
  }
  .tray-row.mons {
    margin-top: 8px;
  }
  .drop.mon {
    height: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .drop.over:not(.cur) {
    background: var(--accent);
    color: var(--on-accent);
    transform: scale(1.08);
  }
  /* Reduce Motion: the drag ghost and drop tray fade in, drop targets light up without growing */
  .ghost.rm,
  .tray.rm {
    animation: ao-fade-in 160ms var(--ease-out) both;
  }
  .tray.rm .drop {
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .tray.rm .drop.over:not(.cur) {
    transform: none;
  }
</style>
