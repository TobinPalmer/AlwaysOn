<!--
  Shortcut editor sheet: live tile preview, name, colour (restricted palette), icon grid and the
  action blocks. New / Edit / seeded from an AI draft.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, Shortcut, ShortcutInput } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { api } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import FormSheet from './FormSheet.svelte';
  import StepList from './StepList.svelte';
  import { PALETTE, TILE_ICONS, isDangerous, swatchFor, tileIcon } from './catalog';

  interface Props {
    open?: boolean;
    shortcut?: Shortcut | null;
    seed?: ShortcutInput | null;
    onsaved?: (s: Shortcut) => void;
    ondeleted?: (s: Shortcut) => void;
  }
  let { open = $bindable(false), shortcut = null, seed = null, onsaved, ondeleted }: Props = $props();

  type Draft = { name: string; icon: string; color: string; actions: ActionStep[] };
  let draft = $state<Draft>({ name: '', icon: 'bolt', color: PALETTE[0].hex, actions: [] });
  let initial = '';
  let saving = $state(false);
  let specs = $state<ActionSpec[]>([]);
  let specsError = $state(false);
  let nameEl = $state<HTMLInputElement>();

  function loadSpecs(force = false) {
    specsError = false;
    listActions(force)
      .then((s) => (specs = s))
      .catch(() => (specsError = true));
  }

  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      const src = shortcut ?? seed;
      draft = {
        name: src?.name ?? '',
        icon: tileIcon(src?.icon ?? 'bolt'),
        color: swatchFor(src?.color ?? PALETTE[0].hex).hex,
        actions: structuredClone($state.snapshot(src?.actions ?? []) as ActionStep[]),
      };
      initial = JSON.stringify(draft);
      loadSpecs();
      if (!src) setTimeout(() => nameEl?.focus(), 450);
    }
    wasOpen = open;
  });

  const sw = $derived(swatchFor(draft.color));
  const dirty = $derived(open && JSON.stringify(draft) !== initial);
  const valid = $derived(!!draft.name.trim() && draft.actions.length > 0);
  const hasDanger = $derived(draft.actions.some((s) => isDangerous(s.action, specs)));

  async function save() {
    if (!valid) {
      haptic('warning');
      toast.warning(!draft.name.trim() ? 'Give it a name first' : 'Add at least one action');
      if (!draft.name.trim()) nameEl?.focus();
      return;
    }
    saving = true;
    const body: ShortcutInput = { ...$state.snapshot(draft), name: draft.name.trim() };
    try {
      const saved = shortcut ? await api.put<Shortcut>(`/shortcuts/${encodeURIComponent(shortcut.id)}`, body) : await api.post<Shortcut>('/shortcuts', body);
      haptic('success');
      toast.success(shortcut ? 'Saved' : `Added “${saved.name}”`, { icon: 'shortcut' });
      initial = JSON.stringify(draft);
      open = false;
      onsaved?.(saved);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  async function remove() {
    if (!shortcut) return;
    const s = shortcut;
    try {
      await api.del(`/shortcuts/${encodeURIComponent(s.id)}`);
      haptic('success');
      open = false;
      ondeleted?.(s);
      toast.undo(`Deleted “${s.name}”`, () => {
        api.post('/shortcuts', { name: s.name, icon: s.icon, color: s.color, actions: s.actions, order: s.order }).catch((e) => toast.error(e));
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
</script>

<FormSheet bind:open title={shortcut ? 'Edit Shortcut' : 'New Shortcut'} doneLabel={shortcut ? 'Save' : 'Add'} busy={saving} {dirty} ondone={save} doneDisabled={!valid}>
  <div class="hero">
    <div class="tile" class:ink={sw.key === 'amber'} style="--sw: {sw.hex}" aria-hidden="true">
      <Icon name={tileIcon(draft.icon)} size={26} stroke={2} />
      <span class="tn">{draft.name.trim() || 'Shortcut'}</span>
    </div>
  </div>

  <ListGroup>
    <label class="name">
      <span class="sr-only">Name</span>
      <input bind:this={nameEl} bind:value={draft.name} type="text" placeholder="Name" maxlength="40" enterkeyhint="done" autocomplete="off" />
    </label>
  </ListGroup>

  <ListGroup header="Color">
    <div class="swatches" role="radiogroup" aria-label="Color">
      {#each PALETTE as p (p.key)}
        <Pressable
          class="swb"
          role="option"
          selected={sw.key === p.key}
          label={p.name}
          haptic="select"
          onclick={() => (draft.color = p.hex)}
        >
          <span class="dot" class:on={sw.key === p.key} style="--sw: {p.hex}"></span>
        </Pressable>
      {/each}
    </div>
  </ListGroup>

  <ListGroup header="Icon">
    <div class="icons" role="listbox" aria-label="Icon">
      {#each TILE_ICONS as ic (ic)}
        {@const on = tileIcon(draft.icon) === ic}
        <Pressable class="icb {on ? 'on' : ''} {on && sw.key === 'amber' ? 'ink' : ''}" style="--sw: {sw.hex}" role="option" selected={on} label={ic} haptic="select" onclick={() => (draft.icon = ic)}>
          <Icon name={ic} size={20} stroke={2} />
        </Pressable>
      {/each}
    </div>
  </ListGroup>

  <section class="do">
    <div class="gh"><h3 class="t-eyebrow">Actions</h3><span class="n">{draft.actions.length ? `Runs top to bottom` : ''}</span></div>
    <StepList bind:steps={draft.actions} {specs} {specsError} exclude={['shortcut.run']} dangerNote="Asks you to confirm before running" onretry={() => loadSpecs(true)} />
    {#if hasDanger}
      <p class="fine"><Icon name="shield" size={14} stroke={2.2} /> This shortcut has protected steps, so you’ll hold to confirm each time you run it.</p>
    {/if}
  </section>

  {#if shortcut}
    <ListGroup>
      <ListRow title="Delete Shortcut" destructive onclick={remove} chevron={false} haptic="warning" />
    </ListGroup>
  {/if}
</FormSheet>

<style>
  .hero {
    display: grid;
    place-items: center;
    padding: 6px 0 22px;
  }
  .tile {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 150px;
    height: 96px;
    padding: 13px 14px 12px;
    border-radius: 20px;
    background: var(--sw);
    color: #fff;
    box-shadow: 0 8px 22px -10px color-mix(in oklab, var(--sw) 80%, transparent);
    transition: background-color 0.25s ease;
  }
  .tile.ink {
    color: #1d1503;
  }
  .tn {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .name {
    display: block;
    padding: 0 16px;
  }
  .name input {
    width: 100%;
    min-height: 48px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: 17px;
    outline: none;
  }
  .name input::placeholder {
    color: var(--label-3);
  }

  .swatches {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    padding: 8px 10px;
  }
  .swatches :global(.swb) {
    display: grid;
    place-items: center;
    height: 44px;
  }
  .dot {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--sw);
    box-shadow:
      0 0 0 0 var(--surface),
      0 0 0 0 var(--sw);
    transition: box-shadow 0.18s ease;
  }
  .dot.on {
    box-shadow:
      0 0 0 3px var(--surface),
      0 0 0 5px var(--sw);
  }

  .icons {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 4px;
    padding: 10px;
  }
  .icons :global(.icb) {
    display: grid;
    place-items: center;
    aspect-ratio: 1;
    min-height: 36px;
    border-radius: 10px;
    color: var(--label-2);
    background: var(--fill-3);
    transition:
      background-color 0.15s,
      color 0.15s;
  }
  .icons :global(.icb.on) {
    background: var(--sw);
    color: #fff;
  }
  .icons :global(.icb.on.ink) {
    color: #1d1503;
  }

  .do {
    margin-bottom: 26px;
  }
  .gh {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 16px 7px;
  }
  .n {
    font-size: 13px;
    color: var(--label-3);
  }
  .fine {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 10px 16px 0;
    font-size: 13px;
    line-height: 1.35;
    color: var(--label-2);
  }
  .fine :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--warn);
  }
</style>
