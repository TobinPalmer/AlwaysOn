<!--
  Saved window layouts ("Work", "Gaming", "Streaming", …): one tap restores the whole arrangement
  (launches missing apps, moves windows to their workspaces, closes the ones the layout excludes).
  "Save Current" snapshots today's arrangement under a name; long-press a layout to delete it.
-->
<script lang="ts" module>
  export interface Layout {
    id: string;
    name: string;
    icon: string;
    summary: string;
    apps: string[];
    focus: string;
  }
</script>

<script lang="ts">
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { icons, type IconName } from '$lib/ui/icons';

  interface Props {
    /** summary line for the save sheet, e.g. "9 windows on 5 workspaces" */
    current: string;
  }
  let { current }: Props = $props();

  let layouts = $state<Layout[] | null>(null);
  let missing = $state(false);
  let busy = $state<string | null>(null);
  let saving = $state(false);
  let name = $state('');
  let saveOpen = $state(false);

  async function load() {
    try {
      layouts = (await api.get<{ layouts: Layout[] }>('/layouts')).layouts;
    } catch {
      missing = true;
    }
  }
  $effect(() => {
    if (layouts === null && !missing) load();
  });
  const iconOf = (i: string): IconName => (i in icons ? (i as IconName) : 'sidebar');

  async function restore(l: Layout) {
    if (busy) return;
    busy = l.id;
    haptic('medium');
    try {
      const r = await api.post<{ launched: string[]; moved: number; closed: string[] }>(`/layouts/${encodeURIComponent(l.id)}/restore`, {}, { timeoutMs: 30000 });
      const bits = [r.launched.length && `${r.launched.length} opening`, r.moved && `${r.moved} moved`, r.closed.length && `${r.closed.length} closed`].filter(Boolean);
      haptic('success');
      toast.success(`${l.name} layout restored`, { detail: bits.length ? bits.join(' · ') : 'Everything was already in place', icon: iconOf(l.icon) });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }

  async function remove(l: Layout) {
    const before = layouts;
    layouts = (layouts ?? []).filter((x) => x.id !== l.id);
    try {
      await api.del(`/layouts/${encodeURIComponent(l.id)}`);
      toast.show(`Deleted “${l.name}”`, { icon: 'trash' });
    } catch (e) {
      layouts = before;
      toast.error(e);
    }
  }
  async function save() {
    if (!name.trim() || saving) return;
    saving = true;
    try {
      const l = await api.post<Layout>('/layouts', { name: name.trim() });
      layouts = [...(layouts ?? []), l];
      haptic('success');
      toast.success(`Saved “${l.name}”`, { detail: l.summary, icon: 'check-circle' });
      saveOpen = false;
      name = '';
    } catch (e) {
      toast.error(e);
    } finally {
      saving = false;
    }
  }
</script>

{#if !missing}
  <div class="layouts" role="list" aria-label="Saved layouts">
    {#if !layouts}
      {#each Array(3) as _, i (i)}<Skeleton w={104} h={36} r="18px" delay={0} />{/each}
    {:else}
      {#each layouts as l (l.id)}
        <div role="listitem">
          <ContextMenu
            title={l.summary}
            items={[
              { label: `Restore ${l.name}`, icon: iconOf(l.icon), run: () => restore(l) },
              { label: 'Delete Layout', icon: 'trash', destructive: true, run: () => remove(l) },
            ]}
          >
            <Pressable class="pill" label="Restore {l.name} layout: {l.summary}" disabled={!!busy} onclick={() => restore(l)} haptic={false}>
              {#if busy === l.id}<Spinner size={15} />{:else}<Icon name={iconOf(l.icon)} size={16} stroke={2} />{/if}
              <span>{l.name}</span>
            </Pressable>
          </ContextMenu>
        </div>
      {/each}
      <div role="listitem">
        <Pressable class="pill add" label="Save current layout" onclick={() => (saveOpen = true)}>
          <Icon name="plus" size={16} stroke={2.2} /><span>Save Current</span>
        </Pressable>
      </div>
    {/if}
  </div>
{/if}

<Sheet open={saveOpen} title="Save Layout" subtitle={current} onclose={() => (saveOpen = false)}>
  <form
    class="save"
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <label class="field surface">
      <span class="sr-only">Layout name</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={name} placeholder="Name, e.g. Deep Work" maxlength="32" autocomplete="off" enterkeyhint="done" autofocus />
    </label>
    <p class="hint t-footnote">Remembers which apps are open and which workspace each one is on. Restore it later in one tap.</p>
    <Button variant="filled" size="lg" full loading={saving} disabled={!name.trim()} onclick={save}>Save Layout</Button>
  </form>
</Sheet>

<style>
  .layouts {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--sp-4));
    padding: 2px var(--sp-4) 4px;
    scroll-snap-type: x proximity;
    scroll-padding-inline: var(--sp-4);
  }
  .layouts::-webkit-scrollbar {
    display: none;
  }
  .layouts > div {
    flex: none;
    scroll-snap-align: start;
  }
  .layouts :global(.pill) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px 0 12px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .layouts :global(.pill > svg) {
    color: var(--accent);
  }
  .layouts :global(.pill.add) {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--separator);
    color: var(--label-2);
  }
  .layouts :global(.pill.add > svg) {
    color: var(--label-2);
  }
  .save {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-2) 0 var(--sp-4);
  }
  .field {
    display: flex;
    border-radius: var(--r-control);
    padding: 0 var(--sp-4);
  }
  .field input {
    flex: 1;
    height: 48px;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    outline: none;
  }
  .hint {
    margin: 0 var(--sp-1) var(--sp-2);
    color: var(--label-3);
  }
</style>
