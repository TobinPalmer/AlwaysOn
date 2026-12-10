<script lang="ts">
  // Session tabs: one pill per shell session (name + working folder). Tap to switch, × to close the
  // active one, touch and hold to rename or close, + to open a new session in any shell.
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
  import { SHELLS, dirLabel } from '../term';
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

<div class="tabs" role="tablist" aria-label="Shell sessions" bind:this={strip} use:fadeEnd>
  {#each sessions.list as s (s.id)}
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
  <button type="button" class="add" aria-label="New session" onclick={() => ((addOpen = true), haptic('select'))}><Icon name="plus" size={16} stroke={2.4} /></button>
</div>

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
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--margin-r)) 0 calc(-1 * var(--margin));
    padding: 2px var(--margin-r) 2px var(--margin);
    scroll-padding-inline: var(--margin) calc(var(--margin-r) + 28px);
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
  .add:active {
    scale: 0.94;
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
