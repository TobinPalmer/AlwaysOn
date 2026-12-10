<!--
  Pick apps the miner should pause for: running apps (GET /windows + GET /processes?group=true, icons via
  /windows/icon?pid=), installed games (GET /apps/installed?kind=game — hidden when the agent lacks it)
  and a manual-entry fallback. Multi-select: tapping toggles; the list stays open.
    <AppPicker bind:open selected={cfg.rules.pause_processes} ontoggle={(exe, on) => …} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { api, authedUrl } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte';
  import type { WindowsState } from '$lib/types/desktop';
  import type { ProcGroup } from '$lib/types/system';
  import AppTile from './AppTile.svelte';

  interface Props {
    open?: boolean;
    /** exe names already on the list (case-insensitive) */
    selected: string[];
    ontoggle: (exe: string, on: boolean) => void;
  }
  let { open = $bindable(false), selected, ontoggle }: Props = $props();

  interface Item {
    exe: string;
    name: string;
    sub: string;
    icon: string | null;
    kind: 'running' | 'game';
    /** windowed apps first */
    rank: number;
  }
  interface InstalledApp {
    id: string;
    name: string;
    exe: string;
    source: 'steam' | 'xbox' | 'epic' | string;
    icon_url: string | null;
    last_played_ms: number | null;
  }

  let q = $state('');
  let running = $state<Item[] | null>(null);
  let games = $state<Item[] | null>(null);
  let runErr = $state<string | null>(null);
  let gamesOk = $state(true);

  const lc = (s: string) => s.toLowerCase();
  const isOn = (exe: string) => selected.some((s) => lc(s) === lc(exe));
  const SRC: Record<string, string> = { steam: 'Steam', xbox: 'Xbox', epic: 'Epic Games' };
  // shell / helper processes nobody wants to pause for
  const NOISE = /(helper|webview|broker|host|conhost|crash|update|agent|bzminer|service|svc|daemon|ipn|container|analyzer|^node\.exe$|^pwsh\.exe$|^openconsole)/i;
  const prettyExe = (exe: string) => exe.replace(/\.exe$/i, '').replace(/^./, (c) => c.toUpperCase());

  async function loadRunning() {
    runErr = null;
    const out = new Map<string, Item>();
    const [w, p] = await Promise.allSettled([
      caps.has('windows') || !caps.known ? api.get<WindowsState>('/windows') : Promise.reject(new Error('no windows cap')),
      api.get<{ groups?: ProcGroup[] }>('/processes', { query: { group: true, sort: 'cpu', limit: 80 } }),
    ]);
    if (w.status === 'fulfilled') {
      for (const win of w.value.windows) {
        if (!win.exe || out.has(lc(win.exe)) || NOISE.test(win.exe)) continue;
        out.set(lc(win.exe), { exe: win.exe, name: win.app || prettyExe(win.exe), sub: win.exe, icon: win.icon_url, kind: 'running', rank: 0 });
      }
    }
    if (p.status === 'fulfilled') {
      for (const g of p.value.groups ?? []) {
        if (!g.exe || !/\.exe$/i.test(g.name) || /^c:\\windows\\/i.test(g.exe) || /^(system|local service|network service)$/i.test(g.user ?? 'system') || NOISE.test(g.name)) continue;
        if (out.has(lc(g.name))) continue;
        out.set(lc(g.name), { exe: g.name, name: prettyExe(g.name), sub: g.name, icon: g.pids[0] ? `/windows/icon?pid=${g.pids[0]}` : null, kind: 'running', rank: 1 });
      }
    }
    if (w.status === 'rejected' && p.status === 'rejected') runErr = (p.reason as Error)?.message ?? 'Couldn’t list running apps';
    running = [...out.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  }
  async function loadGames() {
    try {
      const r = await api.get<{ apps: InstalledApp[] }>('/apps/installed', { query: { kind: 'game' }, retries: 0 });
      games = r.apps
        .sort((a, b) => (b.last_played_ms ?? 0) - (a.last_played_ms ?? 0))
        .map((a) => ({ exe: a.exe, name: a.name, sub: `${SRC[a.source] ?? a.source} · ${a.exe}`, icon: a.icon_url, kind: 'game', rank: 0 }));
      gamesOk = true;
    } catch {
      gamesOk = false; // older agents: no installed-games endpoint → hide the section
      games = [];
    }
  }
  $effect(() => {
    if (!open) return;
    q = '';
    loadRunning();
    loadGames();
  });

  const match = (i: Item) => !q.trim() || lc(i.name).includes(lc(q.trim())) || lc(i.exe).includes(lc(q.trim()));
  const runList = $derived((running ?? []).filter(match));
  // games already shown as running are listed once, under Games
  const gameList = $derived((games ?? []).filter(match));
  const runShown = $derived(runList.filter((r) => !gameList.some((g) => lc(g.exe) === lc(r.exe))));
  const manual = $derived.by(() => {
    const v = q.trim().replace(/^"|"$/g, '');
    if (!v || /[\\/:*?"<>|\s]/.test(v)) return null;
    const exe = /\.\w{2,4}$/.test(v) ? v : `${v}.exe`;
    const known = [...(running ?? []), ...(games ?? [])].some((i) => lc(i.exe) === lc(exe));
    return known ? null : exe;
  });
  const badManual = $derived(!!q.trim() && /[\\/:*?"<>|]/.test(q.trim()));
  const src = (u: string) => (u.startsWith('data:') || u.startsWith('blob:') ? u : authedUrl(u, { size: 64 }));
</script>

{#snippet row(i: Item)}
  {@const on = isOn(i.exe)}
  <Pressable class="pick" feedback="highlight" haptic="select" label="{on ? 'Remove' : 'Add'} {i.name}" onclick={() => ontoggle(i.exe, !on)}>
    <AppTile name={i.name} src={i.icon ? src(i.icon) : null} size={36} />
    <span class="txt">
      <span class="t">{i.name}</span>
      <span class="s mono">{i.sub}</span>
    </span>
    <span class="mark" class:on aria-hidden="true"><Icon name={on ? 'check' : 'plus'} size={15} stroke={2.6} /></span>
  </Pressable>
{/snippet}

<Sheet bind:open title="Pause for Apps" subtitle="Mining stops while any of these run" detents={['large']}>
  <div class="body">
    <div class="search">
      <SearchField bind:value={q} placeholder="Search apps or type an .exe" cancel={false} onsubmit={() => manual && ontoggle(manual, true)} />
    </div>

    {#if manual}
      <ListGroup>
        <Pressable class="pick" feedback="highlight" haptic="light" label="Add {manual}" onclick={() => (ontoggle(manual!, true), (q = ''))}>
          <span class="mtile"><Icon name="plus" size={18} stroke={2.4} /></span>
          <span class="txt">
            <span class="t">Add “{manual}”</span>
            <span class="s">Not running right now — added by name</span>
          </span>
        </Pressable>
      </ListGroup>
    {:else if badManual}
      <p class="hint">App names can’t contain \ / : * ? " &lt; &gt; |</p>
    {/if}

    {#if gamesOk && (games === null || gameList.length)}
      <ListGroup header="Games">
        {#if games === null}
          {#each [0, 1, 2] as k (k)}<div class="skrow"><Skeleton w={36} h={36} r="9px" /><span class="sktxt"><Skeleton w="46%" h={13} /><Skeleton w="64%" h={11} /></span></div>{/each}
        {:else}
          {#each gameList as g (g.exe)}{@render row(g)}{/each}
        {/if}
      </ListGroup>
    {/if}

    <ListGroup header="Running Now" footer={runErr ?? (running && !q ? 'Apps with a window come first. Icons come from the PC.' : undefined)}>
      {#if running === null}
        {#each [0, 1, 2, 3] as k (k)}<div class="skrow"><Skeleton w={36} h={36} r="9px" /><span class="sktxt"><Skeleton w="40%" h={13} /><Skeleton w="30%" h={11} /></span></div>{/each}
      {:else if runShown.length}
        {#each runShown as r (r.exe)}{@render row(r)}{/each}
      {:else}
        <p class="none">{q ? `Nothing running matches “${q}”.` : 'No apps running right now.'}</p>
      {/if}
    </ListGroup>
  </div>
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
  }
  .search {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 2px 0 var(--sp-1);
    background: var(--bg-sheet);
  }
  :global(.pick) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: 8px var(--card-pad);
    text-align: left;
  }
  :global(.pick + .pick) .txt::before {
    content: '';
    position: absolute;
    left: 0;
    right: calc(-1 * var(--card-pad) - 40px);
    top: -8px;
    height: 0.5px;
    background: var(--separator);
  }
  .txt {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    color: var(--label);
    font-size: var(--fs-body);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s {
    color: var(--label-3);
    font-size: var(--fs-footnote);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s.mono {
    font-family: var(--font-mono);
    font-size: var(--fs-caption1);
  }
  .mark {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--accent);
    transition:
      transform 180ms var(--ease-spring, var(--ease-out)),
      background-color 180ms var(--ease-out);
  }
  .mark.on {
    background: var(--accent);
    color: var(--on-accent);
    transform: scale(1.04);
  }
  .mtile {
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: 9px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .skrow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 8px var(--card-pad);
  }
  .sktxt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .none,
  .hint {
    margin: 0;
    padding: var(--sp-4) var(--card-pad);
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .hint {
    padding: 0 4px;
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  @media (prefers-reduced-motion: reduce) {
    .mark {
      transition: none;
    }
  }
</style>
