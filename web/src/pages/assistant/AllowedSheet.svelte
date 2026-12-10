<!--
  Allowed actions: the actions you chose to "Always allow" from a proposal's ⋯ menu. They run as soon
  as the assistant proposes them (with Undo when reversible). Risky actions (restart, shut down,
  installs…) always ask with a hold, even if listed. Remove one with a swipe, or tap Edit.

    <AllowedSheet bind:open={allowedOpen} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { chat } from './store.svelte.js';
  import { iconFor, actionLabel } from './ProposalCard.svelte';
  import SwipeRow from './SwipeRow.svelte';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let editing = $state(false);
  const items = $derived(chat.trusted.map((id) => ({ id, title: chat.trustedTitles[id] ?? actionLabel(id) })));

  function remove(id: string, title: string) {
    chat.setTrusted(id, false);
    haptic('warning');
    toast.undo(`“${title}” will ask first`, () => {
      chat.setTrusted(id, true, title);
      haptic('success');
    });
    if (!chat.trusted.length) editing = false;
  }

  function toggleEdit() {
    haptic('tick');
    editing = !editing;
  }
</script>

<Sheet bind:open title="Allowed Actions" detents={['medium', 'large']} onclose={() => (editing = false)}>
  {#snippet trailing()}
    {#if items.length}
      <button class="edit" onclick={toggleEdit} aria-pressed={editing}>{editing ? 'Done' : 'Edit'}</button>
    {/if}
  {/snippet}

  {#if items.length}
    <div class="list surface" role="list">
      {#each items as it (it.id)}
        <div role="listitem">
          <SwipeRow
            label="{it.title}, runs without asking"
            menu={[{ label: 'Stop allowing', icon: 'trash', destructive: true, run: () => remove(it.id, it.title) }]}
            menuTitle={it.title}
            trailing={{ label: 'Remove', icon: 'trash', tone: 'bad', full: true, removes: true, run: () => remove(it.id, it.title) }}
          >
            <div class="row">
              {#if editing}
                <button class="minus" onclick={(e) => { e.stopPropagation(); remove(it.id, it.title); }} aria-label="Stop allowing {it.title}">
                  <span class="mg"><Icon name="minus" size={14} stroke={3} /></span>
                </button>
              {/if}
              <span class="ico" aria-hidden="true"><Icon name={iconFor(it.id)} size={17} stroke={2} /></span>
              <span class="txt">
                <span class="title">{it.title}</span>
                <span class="sub">Runs without asking</span>
              </span>
            </div>
          </SwipeRow>
        </div>
      {/each}
    </div>
    <p class="note">These run without asking. Risky actions like Restart always ask. Swipe left on one to make it ask again.</p>
  {:else}
    <EmptyState
      icon="shield"
      title="Everything asks first"
      body="When the assistant suggests an action, tap ⋯ and choose Always allow to let it run without asking next time. Risky actions like Restart always ask."
      compact
    />
  {/if}
</Sheet>

<style>
  .edit {
    min-width: 44px;
    height: 44px;
    padding: 0 var(--sp-2);
    color: var(--accent);
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    border-radius: 10px;
  }
  .edit:active {
    opacity: 0.5;
  }
  .edit:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 8px var(--sp-4);
  }
  /* hairline inset to the text (icon 30 + gap 12 + padding 16) */
  :global([role='listitem'] + [role='listitem']) .row::before {
    content: '';
    position: absolute;
    left: 58px;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .minus {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -8px -12px -8px -12px;
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .mg {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--bad);
    color: #fff;
  }
  .ico {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .title {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .note {
    margin: 8px var(--sp-4) var(--sp-5);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    line-height: 1.38;
  }
  :global([data-motion='reduce']) .minus {
    animation: none;
  }
</style>
