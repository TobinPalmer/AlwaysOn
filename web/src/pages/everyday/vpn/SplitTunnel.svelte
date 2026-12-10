<!-- Per-app split tunnelling (IPVanish on Windows): either everything goes through IPVanish except the listed apps
     ("Bypass"), or only the listed apps do ("Only these"). Toggling an app, switching mode, adding or removing one is
     saved straight to the PC (PUT /vpn/split-tunnel, whole list) and rolled back if it says no. IPVanish re-reads the
     list on reconnect, so a connected tunnel blips for a second; the footer says so. Add-app candidates come from
     GET /vpn/split-tunnel/candidates (running apps first, then installed games). Backend gap: both endpoints. --><script lang="ts">
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import type { IconName } from '$lib/ui/icons';
  import type { SplitApp, SplitCandidate, SplitKind, SplitMode, SplitTunnel } from '../vpn';

  interface Props {
    open?: boolean;
    split: SplitTunnel;
    /** the VPN is up right now (saving reconnects it) */
    connected?: boolean;
    onsaved: (next: SplitTunnel) => void;
  }
  let { open = $bindable(false), split, connected = false, onsaved }: Props = $props();

  const KIND_ICON: Record<SplitKind, IconName> = { miner: 'pickaxe', game: 'gamepad', browser: 'globe', app: 'apps' };
  const KIND_LABEL: Record<SplitKind, string> = { miner: 'Miner', game: 'Game', browser: 'Browser', app: 'App' };

  /** optimistic copy while a save is in flight */
  let local = $state<SplitTunnel | null>(null);
  let saving = $state(false);
  const cur = $derived(local ?? split);
  const enabledN = $derived(cur.apps.filter((a) => a.enabled).length);

  async function save(next: SplitTunnel, done?: string) {
    if (saving) return;
    local = next;
    saving = true;
    try {
      const r = await api.put<SplitTunnel>('/vpn/split-tunnel', { mode: next.mode, apps: next.apps }, { timeoutMs: 20000 });
      onsaved(r);
      if (done) toast.success(done, { icon: 'vpn' });
    } catch (e) {
      haptic('error');
      toast.error(e instanceof Error ? `Couldn’t save split tunnelling: ${e.message}` : e);
    } finally {
      local = null;
      saving = false;
    }
  }
  const setMode = (m: SplitMode) => save({ ...cur, mode: m });
  const setApp = (a: SplitApp, enabled: boolean) => save({ ...cur, apps: cur.apps.map((x) => (x.id === a.id ? { ...x, enabled } : x)) });
  function remove(a: SplitApp) {
    haptic('medium');
    save({ ...cur, apps: cur.apps.filter((x) => x.id !== a.id) }, `Removed ${a.name}`);
  }
  const appMenu = (a: SplitApp): MenuItem[] => [
    { label: a.enabled ? 'Turn Off' : 'Turn On', icon: a.enabled ? 'pause' : 'play', run: () => setApp(a, !a.enabled) },
    { label: 'Remove from List', icon: 'trash', destructive: true, run: () => remove(a) },
  ];

  // ---------------------------------------------------------------- add an app
  let adding = $state(false);
  let q = $state('');
  let cands = $state<SplitCandidate[] | null | undefined>(undefined);
  async function loadCands() {
    cands = undefined;
    try {
      cands = (await api.get<{ apps: SplitCandidate[] }>('/vpn/split-tunnel/candidates', { timeoutMs: 12000 })).apps;
    } catch {
      cands = null;
    }
  }
  function startAdd() {
    haptic('light');
    q = '';
    adding = true;
    loadCands();
  }
  const listed = $derived(new Set(cur.apps.map((a) => a.id)));
  const shownCands = $derived(
    (cands ?? [])
      .filter((c) => !listed.has(c.id) && (!q.trim() || `${c.name} ${c.path}`.toLowerCase().includes(q.trim().toLowerCase())))
      .sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name)),
  );
  function add(c: SplitCandidate) {
    haptic('success');
    adding = false;
    save({ ...cur, apps: [...cur.apps, { id: c.id, name: c.name, path: c.path, icon: c.icon ?? null, kind: c.kind, enabled: true }] }, `${c.name} ${cur.mode === 'exclude' ? 'now bypasses IPVanish' : 'now uses IPVanish'}`);
  }
  $effect(() => {
    if (!open) adding = false;
  });

  const appSub = (a: SplitApp) => {
    const kind = KIND_LABEL[a.kind ?? 'app'];
    if (!a.enabled) return `${kind} · off, uses the same route as everything else`;
    return cur.mode === 'exclude' ? `${kind} · goes straight to the internet` : `${kind} · goes through IPVanish`;
  };
  const header = $derived(cur.mode === 'exclude' ? 'Apps That Bypass IPVanish' : 'Apps That Use IPVanish');
  const footer = $derived(
    (cur.mode === 'exclude'
      ? enabledN
        ? `Everything else on the PC stays inside IPVanish. ${enabledN === 1 ? 'This app sees' : 'These apps see'} your home IP — handy for game ping or pools that block VPNs.`
        : 'Everything on the PC goes through IPVanish.'
      : enabledN
        ? 'Only these apps use IPVanish. Everything else uses your normal connection.'
        : 'Nothing uses IPVanish until you turn an app on.') + (connected ? ' Saving reconnects IPVanish for a second.' : ''),
  );
  const exe = (p: string) => p.split(/[\\/]/).pop() ?? p;
</script>

{#snippet appIcon(icon: string | null | undefined, kind: SplitKind | undefined, on = true)}
  <span class="aic" class:off={!on} aria-hidden="true">
    {#if icon}<img src={icon} alt="" draggable="false" />{:else}<Icon name={KIND_ICON[kind ?? 'app']} size={18} stroke={2} />{/if}
  </span>
{/snippet}

<Sheet bind:open title={adding ? 'Add an App' : 'Split Tunnelling'} subtitle={adding ? 'Running apps first, then installed games' : 'Choose which apps use IPVanish'} detents={['large']}>
  {#snippet leading()}
    {#if adding}
      <button class="back" type="button" onclick={() => (adding = false)}><Icon name="chevron-left" size={18} stroke={2.4} />Back</button>
    {/if}
  {/snippet}

  {#if adding}
    <div class="search"><SearchField bind:value={q} placeholder="Search apps" cancel={false} /></div>
    {#if cands === undefined}
      <ListGroup>
        {#each [0, 1, 2, 3] as i (i)}
          <div class="sk"><Skeleton w={30} h={30} r="8px" /><Skeleton w={150 - i * 18} h={15} r="6px" /></div>
        {/each}
      </ListGroup>
    {:else if cands === null}
      <p class="note">Couldn’t list the PC’s apps. Make sure the app is running and try again.</p>
    {:else if !shownCands.length}
      <p class="note">{q.trim() ? `No apps match “${q.trim()}”.` : 'Every app the PC knows about is already in the list.'}</p>
    {:else}
      <ListGroup footer="IPVanish routes by program, so pick the app itself, not its launcher, when they differ.">
        {#each shownCands as c (c.id)}
          <ListRow title={c.name} subtitle={`${c.running ? 'Running · ' : ''}${exe(c.path)}`} chevron={false} onclick={() => add(c)}>
            {#snippet leading()}{@render appIcon(c.icon, c.kind)}{/snippet}
            {#snippet accessory()}<span class="plus" aria-hidden="true"><Icon name="plus" size={18} stroke={2.4} /></span>{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}
  {:else}
    <div class="seg">
      <Segmented
        label="Split tunnelling mode"
        value={cur.mode}
        options={[
          { value: 'exclude', label: 'Bypass IPVanish' },
          { value: 'include', label: 'Only These Use It' },
        ]}
        onchange={(m) => setMode(m as SplitMode)}
      />
    </div>

    <ListGroup {header} {footer}>
      {#each cur.apps as a (a.id)}
        <ContextMenu title={a.name} items={appMenu(a)}>
          <ListRow title={a.name} subtitle={appSub(a)} chevron={false}>
            {#snippet leading()}{@render appIcon(a.icon, a.kind, a.enabled)}{/snippet}
            {#snippet accessory()}<Switch checked={a.enabled} disabled={saving} label={`${a.name} ${cur.mode === 'exclude' ? 'bypasses IPVanish' : 'uses IPVanish'}`} onchange={(c) => setApp(a, c)} />{/snippet}
          </ListRow>
        </ContextMenu>
      {/each}
      <ListRow title="Add an App…" icon="plus" iconTint="accent" chevron={false} disabled={saving} onclick={startAdd}>
        {#snippet accessory()}{#if saving}<Spinner size={18} />{/if}{/snippet}
      </ListRow>
    </ListGroup>
    {#if cur.apps.length}<p class="note">Touch and hold an app to remove it.</p>{/if}
  {/if}
</Sheet>

<style>
  .seg {
    margin-bottom: var(--sp-5);
  }
  .search {
    margin-bottom: var(--sp-4);
  }
  .aic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--fill);
    color: var(--label-2);
    overflow: hidden;
    flex: none;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .aic img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .aic.off {
    opacity: 0.5;
  }
  .plus {
    display: grid;
    color: var(--accent);
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: var(--row-h);
    padding: 0 var(--card-pad);
  }
  .note {
    margin: var(--sp-3) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 44px;
    padding: 0 6px 0 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-body);
    cursor: pointer;
  }
</style>
