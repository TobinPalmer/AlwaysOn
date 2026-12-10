<!--
  New / rename a Sound Profile: a name, one of a few glyphs, and (for new ones) a preview of the
  per-app levels that will be saved. Saved on this phone (profiles.svelte.ts).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { PROFILE_ICONS, keyOf, type Level } from './profiles.svelte.js';
  import type { Session } from './types';

  interface Props {
    open: boolean;
    /** rename mode when set */
    editing?: { label: string; icon: IconName } | null;
    sessions: Session[];
    levels: Record<string, Level>;
    onsave: (label: string, icon: IconName) => void;
  }
  let { open = $bindable(false), editing = null, sessions, levels, onsave }: Props = $props();

  let name = $state('');
  let icon = $state<IconName>('sliders');
  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (!open) return;
    name = editing?.label ?? '';
    icon = editing?.icon ?? 'sliders';
    setTimeout(() => input?.focus({ preventScroll: true }), 380);
  });
  const valid = $derived(name.trim().length > 0);
  function save() {
    if (!valid) return;
    haptic('success');
    onsave(name.trim().slice(0, 24), icon);
    open = false;
  }
  const rows = $derived(Object.entries(levels).map(([k, l]) => ({ k, l, name: sessions.find((s) => keyOf(s) === k)?.name ?? k })));
</script>

<Sheet bind:open title={editing ? 'Edit Profile' : 'New Sound Profile'} detents={['auto']}>
  {#snippet trailing()}
    <Pressable class="np-ps-save {valid ? '' : 'off'}" label="Save profile" disabled={!valid} haptic={false} onclick={save}>Save</Pressable>
  {/snippet}
  <form class="ps" onsubmit={(e) => (e.preventDefault(), save())}>
    <label class="name surface">
      <span class="ni"><Icon name={icon} size={18} stroke={2.1} /></span>
      <input bind:this={input} bind:value={name} maxlength="24" placeholder="Profile name, e.g. Late Night" aria-label="Profile name" enterkeyhint="done" autocomplete="off" />
    </label>
    <div class="icons" role="listbox" aria-label="Profile icon">
      {#each PROFILE_ICONS as g (g)}
        <Pressable class="ic {icon === g ? 'on' : ''}" label={g} role="option" selected={icon === g} haptic="select" onclick={() => (icon = g)}>
          <Icon name={g} size={19} stroke={2} />
        </Pressable>
      {/each}
    </div>
  </form>
  {#if !editing}
    <ListGroup header="Saves the current mix" footer="Applying the profile later sets these apps to these levels. Apps that aren't playing then are skipped.">
      {#each rows as r (r.k)}
        <div class="lv">
          <span class="lv-n">{r.name}</span>
          <span class="lv-v num" class:muted={r.l.muted}>{r.l.muted ? 'Muted' : `${Math.round(r.l.volume * 100)}%`}</span>
        </div>
      {/each}
    </ListGroup>
  {/if}
</Sheet>

<style>
  .ps {
    margin: 0 0 var(--sp-5);
  }
  .name {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    padding: 0 var(--sp-4) 0 10px;
    border-radius: var(--r-card);
  }
  .ni {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .name input {
    flex: 1;
    min-width: 0;
    height: 48px;
    border: 0;
    background: none;
    outline: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
  }
  .name input::placeholder {
    color: var(--label-3);
  }
  .icons {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .icons :global(.ic) {
    display: grid !important;
    place-items: center;
    height: 44px;
    border-radius: 12px;
    background: var(--surface);
    color: var(--label-2);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .icons :global(.ic.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .lv {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 44px;
    padding: 0 var(--sp-4);
    font-size: var(--fs-body);
    color: var(--label);
  }
  .lv + .lv {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .lv-v {
    color: var(--label-2);
  }
  .lv-v.muted {
    color: var(--bad);
  }
  :global(.np-ps-save) {
    display: grid !important;
    place-items: center;
    min-width: 44px;
    height: 44px;
    padding: 0 6px;
    color: var(--accent);
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  :global(.np-ps-save.off) {
    color: var(--label-3);
  }
</style>
