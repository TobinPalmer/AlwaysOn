<!--
  Manage one computer (from the sidebar's info button): rename it on this phone, see where it lives,
  unpair & remove it. Removing revokes this phone's token on that computer when it's reachable.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ComputerGlyph from './ComputerGlyph.svelte';
  import { computers, platformName, type Computer } from '$lib/core/computers.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { presence, hostOf, kindLine } from './status';

  interface Props {
    id: string | null;
    onclose: () => void;
  }
  let { id, onclose }: Props = $props();

  let open = $state(false);
  let c = $state<Computer | undefined>();
  let name = $state('');
  let confirming = $state(false);
  let removing = $state(false);

  $effect(() => {
    const want = id;
    untrack(() => {
      if (want) {
        c = computers.list.find((x) => x.id === want);
        name = c?.name ?? '';
        confirming = false;
        open = !!c;
      } else open = false;
    });
  });
  // closed by a swipe, the close button or after removing: tell the sidebar
  let wasOpen = false;
  $effect(() => {
    if (open) wasOpen = true;
    else if (wasOpen) {
      wasOpen = false;
      untrack(() => {
        commitName();
        onclose();
      });
    }
  });

  const p = $derived(c ? presence(c) : null);
  const s = $derived(c ? computers.status[c.id]?.summary : undefined);
  const isOrigin = $derived(!!c && computers.isOrigin(c));

  function commitName() {
    if (!c) return;
    const n = name.trim();
    if (!n) {
      name = c.name;
      return;
    }
    if (n !== c.name) {
      computers.rename(c.id, n);
      haptic('success');
    }
  }

  async function remove() {
    if (!c || removing) return;
    removing = true;
    haptic('warning');
    const label = c.name;
    try {
      await computers.remove(c.id);
      toast.show(`Removed ${label}`, { icon: 'trash', detail: 'This phone is no longer paired with it.' });
      open = false;
    } finally {
      removing = false;
    }
  }
</script>

<Sheet bind:open title={c?.name ?? 'Computer'} subtitle={c ? kindLine(c) : undefined}>
  {#snippet leading()}
    {#if c}<ComputerGlyph platform={c.platform} form={c.form} size={36} />{/if}
  {/snippet}
  {#if c}
    <div class="body">
      <ListGroup header="Name" footer="Only changes how it’s labelled on this phone.">
        <label class="field">
          <input
            type="text"
            bind:value={name}
            maxlength="40"
            autocomplete="off"
            autocapitalize="words"
            spellcheck="false"
            enterkeyhint="done"
            aria-label="Computer name"
            onblur={commitName}
            onkeydown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
            }}
          />
        </label>
      </ListGroup>

      <ListGroup>
        <ListRow title="Status" value={p?.online ? 'Online' : p?.label === 'Needs pairing' ? 'Needs pairing' : c.lastSeen ? `Seen ${ago(c.lastSeen)}` : (p?.label ?? '')} />
        <ListRow title="Address" value={hostOf(c)} mono />
        <ListRow title="System" value={platformName(c.platform)} />
        {#if s?.version}<ListRow title="AlwaysOn" value={`Version ${s.version}`} />{/if}
        {#if isOrigin}<ListRow title="Serves this app" value="Yes" />{/if}
      </ListGroup>

      {#if confirming}
        <div class="confirm">
          <p>Remove <b>{c.name}</b>? This phone will be unpaired from it{isOrigin ? ', and you’ll need to pair again to use AlwaysOn here' : ''}.</p>
          <div class="row">
            <Button variant="gray" full onclick={() => (confirming = false)}>Cancel</Button>
            <Button variant="destructive" full loading={removing} onclick={remove}>Remove</Button>
          </div>
        </div>
      {:else}
        <ListGroup>
          <ListRow title="Unpair & Remove…" destructive haptic="warning" onclick={() => (confirming = true)} />
        </ListGroup>
      {/if}
    </div>
  {/if}
</Sheet>

<style>
  .body {
    padding-bottom: var(--sp-4);
  }
  .field {
    display: flex;
    align-items: center;
    min-height: var(--row-h);
    padding: 0 var(--sp-4);
  }
  .field input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-body);
    color: var(--label);
    padding: 10px 0;
    outline: none;
  }
  .confirm {
    margin: var(--sp-2) 0 0;
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .confirm p {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .confirm b {
    color: var(--label);
  }
  .row {
    display: flex;
    gap: var(--sp-2);
  }
</style>
