<!--
  Shortcuts: one-tap action lists you run yourself (iOS Shortcuts-style grid).
  Tap a tile to run it (haptic + progress) · ⋯ / long-press for more · Edit to jiggle, drag to
  reorder and delete · "make a shortcut for…" AI composer.
  Deep links: ?new=1 · ?edit=<id> · ?run=<id> · ?ai=<text>
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { flip } from 'svelte/animate';
  import { scale } from 'svelte/transition';
  import type { PageProps } from '$lib/router/routes';
  import type { ActionSpec } from '$lib/types/core';
  import type { RunResult, Shortcut, ShortcutInput, ShortcutsTopic } from '$lib/types/extras';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { topic } from '$lib/core/live.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import AiComposer from './automation/AiComposer.svelte';
  import ShortcutEditor from './automation/ShortcutEditor.svelte';
  import RunDetail from './automation/RunDetail.svelte';
  import { isDangerous, metaFor, stepTitle, swatchFor, tileIcon } from './automation/catalog';
  import { Reorder } from './automation/reorder.svelte';

  let { params }: PageProps = $props();

  const live = topic<ShortcutsTopic>('shortcuts');
  let fetched = $state<Shortcut[] | null>(null);
  let fetchedAt = $state(0);
  let loadError = $state(false);
  let specs = $state<ActionSpec[]>([]);
  /** optimistic order while a PUT /shortcuts/order is in flight */
  let localOrder = $state<string[] | null>(null);

  const raw = $derived.by<Shortcut[] | null>(() => {
    const t = live.value;
    if (t && (!fetched || live.ts >= fetchedAt)) return t.shortcuts;
    return fetched;
  });
  const list = $derived.by(() => {
    if (!raw) return null;
    const sorted = [...raw].sort((a, b) => a.order - b.order || a.created_ms - b.created_ms);
    if (!localOrder) return sorted;
    const idx = (id: string) => (localOrder!.indexOf(id) < 0 ? 999 : localOrder!.indexOf(id));
    return sorted.sort((a, b) => idx(a.id) - idx(b.id));
  });
  const byId = $derived(new Map((list ?? []).map((s) => [s.id, s])));
  const ids = $derived((list ?? []).map((s) => s.id));
  const stale = $derived(!!list && live.stale);

  const gated = $derived(caps.known && !caps.has('shortcuts'));
  const aiOn = $derived(!caps.known || caps.has('ai'));

  async function load() {
    loadError = false;
    try {
      const r = await api.get<ShortcutsTopic>('/shortcuts');
      fetched = r.shortcuts;
      fetchedAt = Date.now();
    } catch {
      if (!list) loadError = true;
    }
  }

  onMount(() => {
    void load();
    listActions()
      .then((s) => (specs = s))
      .catch(() => {});
  });

  function upsertLocal(s: Shortcut) {
    const merge = (arr: Shortcut[]) => (arr.some((x) => x.id === s.id) ? arr.map((x) => (x.id === s.id ? s : x)) : [...arr, s]);
    if (fetched) fetched = merge(fetched);
    live.patch((t) => ({ ...t, shortcuts: merge(t.shortcuts) }));
  }
  function removeLocal(id: string) {
    if (fetched) fetched = fetched.filter((x) => x.id !== id);
    live.patch((t) => ({ ...t, shortcuts: t.shortcuts.filter((x) => x.id !== id) }));
  }

  // ---------------------------------------------------------------- running
  type RunState = { phase: 'run' | 'ok' | 'fail'; p: number; ms: number; token: number };
  let runs = $state<Record<string, RunState>>({});
  let runToken = 0;

  function estimate(s: Shortcut) {
    return s.actions.reduce((t, a) => t + 480 + (a.delay_s ?? 0) * 1000, 250);
  }

  function tap(s: Shortcut) {
    if (editing) return;
    if (s.dangerous) return askConfirm(s);
    void run(s);
  }

  async function run(s: Shortcut, confirm = false) {
    if (runs[s.id]?.phase === 'run') return;
    haptic('medium');
    const token = ++runToken;
    const ms = estimate(s);
    runs[s.id] = { phase: 'run', p: 0, ms, token };
    // two frames so the 0 → 0.9 transition actually animates
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (runs[s.id]?.token === token) runs[s.id].p = 0.9;
      }),
    );
    try {
      const res = await api.post<RunResult>(`/shortcuts/${encodeURIComponent(s.id)}/run`, confirm ? { confirm: true } : {});
      runs[s.id] = { phase: res.ok ? 'ok' : 'fail', p: 1, ms: 220, token };
      upsertLocal({ ...s, last_run_ms: res.ts, last_result: res });
      if (res.ok) haptic('success');
      else {
        haptic('error');
        const bad = res.steps.find((x) => !x.ok);
        toast.show(`“${s.name}” didn’t finish`, {
          kind: 'error',
          icon: 'warning',
          detail: bad ? `${metaFor(bad.action, specs).title}: ${bad.error ?? 'failed'}` : undefined,
          duration: 5200,
          action: { label: 'Details', run: () => showRun(s, res) },
        });
      }
    } catch (e) {
      runs[s.id] = { phase: 'fail', p: 0, ms: 150, token };
      haptic('error');
      if (e instanceof ApiError && String(e.code) === 'confirm_required') askConfirm(s);
      else toast.error(e, { detail: `“${s.name}” couldn’t start.` });
    }
    setTimeout(() => {
      if (runs[s.id]?.token === token) delete runs[s.id];
    }, 1500);
  }

  // protected shortcuts: hold to confirm
  let confirmOpen = $state(false);
  let confirmOf = $state<Shortcut | null>(null);
  const protectedSteps = $derived(confirmOf ? confirmOf.actions.filter((a) => isDangerous(a.action, specs)) : []);
  function askConfirm(s: Shortcut) {
    haptic('warning');
    confirmOf = s;
    confirmOpen = true;
  }

  // run detail
  let runOpen = $state(false);
  let runOf = $state<{ s: Shortcut; res: RunResult } | null>(null);
  function showRun(s: Shortcut, res: RunResult | null = s.last_result) {
    if (!res) return;
    runOf = { s, res };
    runOpen = true;
  }

  // ---------------------------------------------------------------- edit mode + reorder
  let editing = $state(false);
  function setEditing(on: boolean) {
    editing = on;
    haptic(on ? 'medium' : 'light');
  }
  const r = new Reorder({
    commit: async (next) => {
      localOrder = next;
      try {
        const t = await api.put<ShortcutsTopic>('/shortcuts/order', { ids: next });
        fetched = t.shortcuts;
        fetchedAt = Date.now();
        live.patch(() => t);
      } catch (e) {
        haptic('error');
        toast.error(e, { detail: 'The order wasn’t saved.' });
      } finally {
        localOrder = null;
      }
    },
  });
  const view = $derived(r.view(ids));

  function editUp(e: PointerEvent, s: Shortcut) {
    const dragged = !!r.drag;
    r.up(e);
    if (!dragged && e.type === 'pointerup') openEdit(s);
  }

  // ---------------------------------------------------------------- editor / CRUD
  let editorOpen = $state(false);
  let editingShortcut = $state<Shortcut | null>(null);
  let seed = $state<ShortcutInput | null>(null);
  let composer = $state<{ clear: () => void }>();
  let fromAi = false;
  let menus = $state<Record<string, { show: () => void }>>({});

  function openNew(s: ShortcutInput | null = null) {
    editingShortcut = null;
    seed = s;
    editorOpen = true;
  }
  function openEdit(s: Shortcut) {
    editingShortcut = s;
    seed = null;
    editorOpen = true;
  }
  function saved(s: Shortcut) {
    upsertLocal(s);
    if (fromAi) composer?.clear();
    fromAi = false;
  }

  async function duplicate(s: Shortcut) {
    try {
      const copy = await api.post<Shortcut>('/shortcuts', { name: `${s.name} copy`, icon: s.icon, color: s.color, actions: $state.snapshot(s.actions) });
      upsertLocal(copy);
      haptic('success');
      toast.success('Duplicated', { icon: 'copy' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function remove(s: Shortcut) {
    try {
      await api.del(`/shortcuts/${encodeURIComponent(s.id)}`);
      removeLocal(s.id);
      haptic('success');
      toast.undo(`Deleted “${s.name}”`, () => {
        api
          .post<Shortcut>('/shortcuts', { name: s.name, icon: s.icon, color: s.color, actions: s.actions, order: s.order })
          .then(upsertLocal)
          .catch((e) => toast.error(e));
      });
      if (list && list.length <= 1) editing = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // deep links
  let linked = false;
  $effect(() => {
    if (linked) return;
    if (params.new) {
      linked = true;
      openNew();
    } else if (params.edit || params.run) {
      if (!list) return;
      linked = true;
      const s = list.find((x) => x.id === (params.edit ?? params.run));
      if (!s) toast.warning('That shortcut no longer exists');
      else if (params.edit) openEdit(s);
      else tap(s);
    } else linked = true;
  });

  const count = (n: number) => `${n} ${n === 1 ? 'action' : 'actions'}`;
</script>

<Page title="Shortcuts" subtitle={list && list.length ? (editing ? 'Drag to rearrange' : 'Tap to run') : undefined} onrefresh={load}>
  {#snippet actions()}
    {#if !gated && list && list.length}
      <Button variant="plain" onclick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit'}</Button>
    {/if}
    {#if !gated && !editing}<Button variant="plain" round icon="plus" label="New Shortcut" onclick={() => openNew()} />{/if}
  {/snippet}

  {#if gated}
    <EmptyState icon="shortcut" title="Shortcuts aren’t available" body="This PC’s AlwaysOn agent was built without shortcuts. Update the agent to turn them on." />
  {:else}
    {#if aiOn && !editing}
      <section class="ai">
        <AiComposer
          bind:this={composer}
          mode="shortcut"
          seedText={params.ai}
          onedit={(input, look) => {
            fromAi = true;
            openNew({ name: input.name, actions: input.actions, icon: look.icon, color: look.color });
          }}
          oncreated={() => void load()}
        />
      </section>
    {/if}

    {#if !list}
      {#if loadError}
        <ListGroup>
          <EmptyState icon="warning" tone="warn" compact title="Couldn’t load shortcuts" body="Check that your PC is awake and connected.">
            {#snippet action()}<Button variant="tinted" size="sm" onclick={load}>Try Again</Button>{/snippet}
          </EmptyState>
        </ListGroup>
      {:else}
        <div class="grid" aria-busy="true">
          {#each [0, 1, 2, 3] as i (i)}<Skeleton h="112px" r="20px" delay={i * 70} />{/each}
        </div>
      {/if}
    {:else if list.length === 0}
      <ListGroup>
        <EmptyState icon="shortcut" title="No shortcuts yet" body="Bundle a few actions into one tap — dim the screen, set the volume and quiet the fans for movie night.">
          {#snippet action()}<Button variant="filled" size="sm" icon="plus" onclick={() => openNew()}>New Shortcut</Button>{/snippet}
        </EmptyState>
      </ListGroup>
    {:else}
      <div class="grid" class:stale class:editing class:dragging={!!r.drag} role="list" aria-label="Shortcuts">
        {#each view as id, i (id)}
          {@const s = byId.get(id)!}
          {@const sw = swatchFor(s.color)}
          {@const st = runs[id]}
          <div class="cell" role="listitem" bind:this={r.els[id]} style={r.style(id)} animate:flip={{ duration: r.drag?.id === id ? 0 : 300 }} in:scale={{ start: 0.9, duration: 220 }}>
            <ContextMenu
              bind:this={menus[id]}
              disabled={editing}
              title={s.name}
              items={[
                { label: 'Run', icon: 'play', run: () => tap(s) },
                { label: 'Edit', icon: 'edit', run: () => openEdit(s) },
                { label: 'Last Run', icon: 'history', disabled: !s.last_result, run: () => showRun(s) },
                { label: 'Duplicate', icon: 'copy', run: () => duplicate(s) },
                { label: 'Rearrange', icon: 'grip', run: () => setEditing(true) },
                { label: 'Delete', icon: 'trash', destructive: true, run: () => remove(s) },
              ]}
            >
              <div
                class="tile"
                class:ink={sw.key === 'amber'}
                class:jiggle={editing && r.drag?.id !== id}
                class:lifted={r.drag?.id === id}
                class:running={st?.phase === 'run'}
                style="--sw: {sw.hex}; --i: {i % 3}"
                onpointerdown={editing ? (e) => r.down(e, id, ids) : undefined}
                onpointermove={editing ? r.move : undefined}
                onpointerup={editing ? (e) => editUp(e, s) : undefined}
                onpointercancel={editing ? r.up : undefined}
                role="presentation"
              >
                <Pressable class="tap" label={editing ? `Edit ${s.name}` : `Run ${s.name}`} haptic={false} onclick={() => (editing ? openEdit(s) : tap(s))}>
                  <span class="top">
                    <span class="ic">
                      {#if st?.phase === 'ok'}
                        <span in:scale={{ start: 0.5, duration: 220 }}><Icon name="check-circle" size={26} stroke={2.2} /></span>
                      {:else if st?.phase === 'fail'}
                        <span in:scale={{ start: 0.5, duration: 220 }}><Icon name="warning" size={26} stroke={2.2} /></span>
                      {:else}
                        <Icon name={tileIcon(s.icon)} size={26} stroke={2} />
                      {/if}
                    </span>
                  </span>
                  <span class="bot">
                    <span class="nm">{s.name}</span>
                    <span class="meta">
                      {#if st?.phase === 'run'}Running…{:else if st?.phase === 'ok'}Done{:else if st?.phase === 'fail'}Didn’t finish{:else}
                        {#if s.dangerous}<Icon name="shield" size={11} stroke={2.4} />{/if}{count(s.actions.length)}{#if s.last_result && !s.last_result.ok}<span class="fdot" title="Last run failed"></span>{/if}
                      {/if}
                    </span>
                  </span>
                </Pressable>

                {#if editing}
                  <span class="del-wrap" in:scale={{ start: 0.4, duration: 180 }}>
                    <Pressable class="del" label="Delete {s.name}" haptic="warning" onclick={() => remove(s)}><Icon name="minus" size={14} stroke={3} /></Pressable>
                  </span>
                {:else}
                  <Pressable class="more" label="More for {s.name}" haptic="light" onclick={() => menus[id]?.show()}><Icon name="ellipsis" size={18} stroke={2.4} /></Pressable>
                {/if}

                {#if st}
                  <span class="bar" class:done={st.phase !== 'run'} aria-hidden="true">
                    <span class="fill" style="transform: scaleX({st.p}); transition-duration: {st.ms}ms"></span>
                  </span>
                {/if}
              </div>
            </ContextMenu>
          </div>
        {/each}
        {#if !editing}
          <Pressable class="add" label="New Shortcut" onclick={() => openNew()}>
            <Icon name="plus" size={22} stroke={2.2} />
            <span>New Shortcut</span>
          </Pressable>
        {/if}
      </div>
      {#if stale}<p class="note">Showing your saved shortcuts — reconnecting to your PC.</p>{/if}
      {#if editing}<p class="note">Drag a tile to move it, tap it to edit, or tap − to delete.</p>{/if}
    {/if}

    {#if !editing}
      <ListGroup class="links" footer="Automations run actions for you when something happens — at a time, when a game starts, when the GPU gets hot.">
        <ListRow icon="automation" iconTint="accent" title="Automations" to="automations" />
      </ListGroup>
    {/if}
  {/if}
</Page>

<ShortcutEditor bind:open={editorOpen} shortcut={editingShortcut} {seed} onsaved={saved} ondeleted={(s) => removeLocal(s.id)} />

<RunDetail bind:open={runOpen} name={runOf?.s.name ?? ''} result={runOf?.res ?? null} steps={runOf?.s.actions} {specs} onrunagain={() => runOf && tap(runOf.s)} />

<Sheet bind:open={confirmOpen} title="Run “{confirmOf?.name ?? ''}”?" detents={['medium']} closeButton class="ao-form-sheet">
  {#if confirmOf}
    <div class="confirm">
      <p class="cl">This shortcut includes protected steps that can’t be undone:</p>
      <ul class="plist surface">
        {#each protectedSteps as a, i (i)}
          <li><Icon name={metaFor(a.action, specs).icon} size={17} stroke={2} /> {stepTitle(a, specs)}</li>
        {/each}
      </ul>
      <HoldButton
        label="Hold to Run"
        holdingLabel="Keep holding…"
        icon="play"
        tone="bad"
        full
        onconfirm={() => {
          const s = confirmOf!;
          confirmOpen = false;
          void run(s, true);
        }}
      />
      <p class="fine">Save your work first — anything open may close.</p>
    </div>
  {/if}
</Sheet>

<style>
  .ai {
    margin-bottom: 22px;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 14px;
    transition: opacity 0.25s;
  }
  @media (min-width: 560px) {
    .grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @media (min-width: 900px) {
    .grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  .grid.stale {
    opacity: 0.62;
  }
  .cell {
    min-width: 0;
  }
  .cell > :global(*) {
    height: 100%;
  }

  .tile {
    position: relative;
    height: 112px;
    border-radius: 20px;
    background: var(--sw);
    color: #fff;
    overflow: hidden;
    box-shadow:
      inset 0 1px 0 rgb(255 255 255 / 0.14),
      0 6px 16px -10px color-mix(in oklab, var(--sw) 90%, black);
    transition:
      transform 0.2s var(--ease-out),
      box-shadow 0.2s;
  }
  .tile.ink {
    color: #1d1503;
  }
  .grid.editing .tile {
    touch-action: none;
    cursor: grab;
  }
  .tile.lifted {
    cursor: grabbing;
    box-shadow: 0 18px 34px -12px rgb(0 0 0 / 0.45);
  }
  .tile :global(.tap) {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 100%;
    height: 100%;
    padding: 13px 14px 12px;
    text-align: left;
    color: inherit;
  }
  .grid.editing .tile :global(.tap) {
    pointer-events: none;
  }
  .top {
    display: flex;
  }
  .ic {
    display: grid;
    height: 26px;
  }
  .bot {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .nm {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    font-weight: 500;
    opacity: 0.78;
    font-variant-numeric: tabular-nums;
    min-height: 17px;
  }
  .fdot {
    width: 6px;
    height: 6px;
    margin-left: 3px;
    border-radius: 50%;
    background: currentColor;
    box-shadow: 0 0 0 1.5px rgb(255 255 255 / 0.35);
  }

  .tile :global(.more) {
    position: absolute;
    top: 4px;
    right: 4px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: inherit;
  }
  .tile :global(.more)::before {
    content: '';
    position: absolute;
    inset: 9px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.2);
  }
  .tile.ink :global(.more)::before {
    background: rgb(0 0 0 / 0.1);
  }
  .tile :global(.more svg) {
    position: relative;
  }

  .del-wrap {
    position: absolute;
    top: 4px;
    right: 4px;
  }
  .del-wrap :global(.del) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
  }
  .del-wrap :global(.del)::before {
    content: '';
    position: absolute;
    inset: 10px;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.55);
    backdrop-filter: blur(6px);
  }
  .del-wrap :global(.del svg) {
    position: relative;
    color: #fff;
  }

  /* progress */
  .bar {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: 7px;
    height: 3px;
    border-radius: 2px;
    background: rgb(255 255 255 / 0.25);
    overflow: hidden;
    transition: opacity 0.4s 0.6s;
  }
  .tile.ink .bar {
    background: rgb(0 0 0 / 0.14);
  }
  .bar.done {
    opacity: 0;
  }
  .fill {
    display: block;
    height: 100%;
    background: currentColor;
    transform-origin: left center;
    transition-property: transform;
    transition-timing-function: cubic-bezier(0.2, 0.7, 0.3, 1);
  }
  .tile.running {
    transform: scale(0.98);
  }

  /* jiggle */
  .tile.jiggle {
    animation: jiggle 0.3s ease-in-out infinite alternate;
    animation-delay: calc(var(--i) * -0.11s);
  }
  @keyframes jiggle {
    from {
      transform: rotate(-1.1deg);
    }
    to {
      transform: rotate(1.1deg);
    }
  }
  :global([data-motion='reduce']) .tile.jiggle {
    animation: none;
  }

  /* add tile */
  .grid :global(.add) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 112px;
    border-radius: 20px;
    border: 1.5px dashed var(--separator);
    color: var(--label-2);
    font-size: 14px;
    font-weight: 500;
  }

  .note {
    margin: 0 16px 20px;
    font-size: 13px;
    color: var(--label-3);
    text-align: center;
  }
  .grid + :global(.links) {
    margin-top: 12px;
  }

  /* confirm sheet */
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 4px 0 8px;
  }
  .cl {
    margin: 0 4px;
    font-size: 15px;
    color: var(--label-2);
    line-height: 1.4;
  }
  .plist {
    list-style: none;
    margin: 0;
    padding: 4px 0;
  }
  .plist li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    font-size: 16px;
    color: var(--label);
  }
  .plist li + li {
    border-top: 0.5px solid var(--separator);
  }
  .plist :global(svg) {
    color: var(--bad);
  }
  .fine {
    margin: 0;
    text-align: center;
    font-size: 13px;
    color: var(--label-3);
  }
</style>
