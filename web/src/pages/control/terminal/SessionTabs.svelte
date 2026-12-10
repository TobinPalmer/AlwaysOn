<script lang="ts">
  // Session tabs: one pill per shell session (name + working folder). Tap to switch, × to close the
  // active one, touch and hold to rename or close, + to open a new session in any shell. Tabs that don't
  // fit collapse into a "+N" pill (the active one always stays visible) that lists them in a sheet.
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { SHELLS, dirLabel, shellMeta } from '../term';
  import { fadeEnd } from './fade';
  import type { Session, Sessions } from './sessions.svelte.js';
  import type { ShellKind } from '$lib/types/extras';

  interface Props {
    sessions: Sessions;
    /** running job count per session id */
    running: Record<string, number>;
  }
  let { sessions, running }: Props = $props();

  let addOpen = $state(false);
  let renaming = $state<Session | null>(null);
  let renameOpen = $state(false);
  let newName = $state('');
  let strip = $state<HTMLElement>();
  let moreOpen = $state(false);

  // ------------------------------------------------------------------ overflow: which tabs fit
  // Every tab is measured in a hidden copy of the strip (in its real state: the active one is wider,
  // it has the ×), then as many as fit are shown in order, the active one always among them.
  const GAP = 6;
  const ADD = 40;
  const MORE = 52;
  let rowW = $state(0);
  let widths = $state<Record<string, number>>({});
  const layout = $derived.by(() => {
    const list = sessions.list;
    const act = sessions.active?.id ?? null;
    if (!rowW || list.some((s) => !widths[s.id])) return { shown: list, hidden: [] as Session[] };
    const w = (s: Session) => widths[s.id] + GAP;
    const avail = rowW - ADD;
    if (list.reduce((a, s) => a + w(s), 0) <= avail) return { shown: list, hidden: [] as Session[] };
    const room = avail - MORE - GAP;
    const keep = new Set<string>();
    let used = 0;
    const a = list.find((s) => s.id === act);
    if (a) {
      keep.add(a.id);
      used += w(a);
    }
    for (const s of list) {
      if (keep.has(s.id)) continue;
      if (used + w(s) > room) break;
      keep.add(s.id);
      used += w(s);
    }
    return { shown: list.filter((s) => keep.has(s.id)), hidden: list.filter((s) => !keep.has(s.id)) };
  });
  const hiddenRunning = $derived(layout.hidden.reduce((n, s) => n + (running[s.id] ?? 0), 0));
  $effect(() => {
    if (!layout.hidden.length) moreOpen = false;
  });
  function pick(s: Session) {
    moreOpen = false;
    haptic('select');
    sessions.select(s.id);
  }

  const fail = (e: unknown, msg: string) => {
    haptic('error');
    toast.error(e instanceof ApiError ? e.message : msg);
  };

  async function add(s: ShellKind) {
    addOpen = false;
    try {
      await sessions.create(s, sessions.active?.shell === s ? sessions.active.cwd : null);
      haptic('success');
      setTimeout(() => strip?.scrollTo({ left: strip.scrollWidth, behavior: 'smooth' }), 60);
    } catch (e) {
      fail(e, 'Couldn’t open a new session');
    }
  }
  async function close(s: Session) {
    if (sessions.list.length < 2) return;
    haptic('light');
    try {
      await sessions.close(s.id);
    } catch (e) {
      fail(e, 'Couldn’t close the session');
    }
  }
  function startRename(s: Session) {
    renaming = s;
    newName = s.name;
    renameOpen = true;
  }
  async function rename() {
    const s = renaming;
    renameOpen = false;
    if (!s || !newName.trim() || newName.trim() === s.name) return;
    try {
      await sessions.rename(s.id, newName);
      haptic('success');
    } catch (e) {
      fail(e, 'Couldn’t rename it');
    }
  }
</script>

{#snippet face(s: Session, on: boolean)}
  {#if running[s.id]}<span class="live" aria-label="{running[s.id]} running"></span>{/if}
  <span class="nm">{s.name}</span>
  <span class="cw mono">{dirLabel(s.cwd)}</span>
  {#if on && sessions.list.length > 1}<span class="x-sp"></span>{/if}
{/snippet}

<div class="tabs" bind:this={strip} use:fadeEnd>
  <div class="row" role="tablist" aria-label="Shell sessions" bind:clientWidth={rowW}>
    {#each layout.shown as s (s.id)}
      {@const on = s.id === sessions.active?.id}
      <ContextMenu
        title={s.name}
        items={[
          { label: 'Rename…', icon: 'edit', run: () => startRename(s) },
          { label: 'Close Session', icon: 'close', destructive: true, disabled: sessions.list.length < 2, run: () => close(s) },
        ]}
      >
        <div class="tab" class:on>
          <Pressable role="tab" selected={on} class="t-main" haptic="select" label="{s.name}, in {dirLabel(s.cwd)}" onclick={() => sessions.select(s.id)}>
            {#if running[s.id]}<span class="live" aria-label="{running[s.id]} running"></span>{/if}
            <span class="nm">{s.name}</span>
            <span class="cw mono">{dirLabel(s.cwd)}</span>
          </Pressable>
          {#if on && sessions.list.length > 1}
            <button type="button" class="x" aria-label="Close {s.name}" onclick={() => close(s)}><Icon name="close" size={10} stroke={3} /></button>
          {/if}
        </div>
      </ContextMenu>
    {/each}
    {#if layout.hidden.length}
      <button type="button" class="more" aria-label="{layout.hidden.length} more session{layout.hidden.length === 1 ? '' : 's'}{hiddenRunning ? `, ${hiddenRunning} running` : ''}" aria-haspopup="dialog" onclick={() => ((moreOpen = true), haptic('select'))}>
        {#if hiddenRunning}<span class="live" aria-hidden="true"></span>{/if}+{layout.hidden.length}
      </button>
    {/if}
    <button type="button" class="add" aria-label="New session" onclick={() => ((addOpen = true), haptic('select'))}><Icon name="plus" size={16} stroke={2.4} /></button>
  </div>
  <!-- hidden copy for measuring each tab at its natural width (zero-size, so it never adds scroll width) -->
  <div class="measure" aria-hidden="true" inert>
    <div class="m-row">
      {#each sessions.list as s (s.id)}
        {@const on = s.id === sessions.active?.id}
        <div class="tab" class:on bind:offsetWidth={widths[s.id]}><span class="t-main m">{@render face(s, on)}</span></div>
      {/each}
    </div>
  </div>
</div>

<Sheet bind:open={moreOpen} title="More Sessions" detents={['auto']}>
  <ListGroup>
    {#each layout.hidden as s (s.id)}
      <ListRow title={s.name} subtitle="{shellMeta(s.shell).name} · {dirLabel(s.cwd)}{running[s.id] ? ` · ${running[s.id]} running` : ''}" icon="terminal" iconTint={s.shell === 'wsl' ? 'good' : s.shell === 'cmd' ? 'neutral' : 'accent'} haptic={false} onclick={() => pick(s)} />
    {/each}
  </ListGroup>
</Sheet>

<Sheet bind:open={addOpen} title="New Session" detents={['auto']}>
  <ListGroup footer={sessions.remote === false ? 'This agent keeps no sessions yet, so tabs live on this phone and each remembers its folder.' : 'Each session keeps its own folder and history on the PC.'}>
    {#each SHELLS as sh (sh.value)}
      <ListRow title={sh.name} icon="terminal" iconTint={sh.value === 'wsl' ? 'good' : sh.value === 'cmd' ? 'neutral' : 'accent'} chevron onclick={() => add(sh.value)} />
    {/each}
  </ListGroup>
</Sheet>

<Sheet bind:open={renameOpen} title="Rename Session" detents={['auto']}>
  <form
    class="rn"
    onsubmit={(e) => {
      e.preventDefault();
      rename();
    }}
  >
    <input bind:value={newName} maxlength="32" aria-label="Session name" autocomplete="off" enterkeyhint="done" />
    <Button variant="filled" size="lg" full disabled={!newName.trim()} onclick={rename}>Rename</Button>
  </form>
</Sheet>

<style>
  .tabs {
    position: relative;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin-r)) 0 calc(-1 * var(--margin));
    padding: 2px var(--margin-r) 2px var(--margin);
    scroll-padding-inline: var(--margin) calc(var(--margin-r) + 28px);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .measure {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    pointer-events: none;
  }
  .m-row {
    display: flex;
    gap: 6px;
    width: max-content;
  }
  .measure .tab {
    width: max-content;
  }
  .t-main.m {
    padding-right: 14px;
  }
  .on .t-main.m {
    padding-right: 4px;
  }
  .x-sp {
    width: 34px;
  }
  /* more tabs off to the right: fade the edge instead of hard-clipping a pill */
  .tabs:global([data-more]) {
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tab {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    height: 40px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    transition: background var(--dur-ui) var(--ease-out);
  }
  .tab.on {
    background: var(--surface);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 1.5px var(--accent);
  }
  .tab :global(.t-main) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    height: 100%;
    padding: 0 14px;
    border-radius: inherit;
    white-space: nowrap;
  }
  .tab.on :global(.t-main) {
    padding-right: 4px;
  }
  .nm {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .on .nm {
    color: var(--label);
  }
  .cw {
    max-width: 9em;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: var(--font-mono);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .on .cw {
    color: var(--accent);
  }
  .live {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
    animation: ao-pulse 1.2s infinite;
  }
  .x {
    position: relative;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin: 0 10px 0 4px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .x::before {
    content: '';
    position: absolute;
    inset: -12px;
  }
  .add {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--accent);
  }
  .add:active,
  .more:active {
    scale: 0.94;
  }
  .more {
    position: relative;
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 52px;
    height: 40px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .rn {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .rn input {
    height: 48px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: max(16px, var(--fs-body));
    outline: none;
  }
  .rn input:focus {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
</style>
