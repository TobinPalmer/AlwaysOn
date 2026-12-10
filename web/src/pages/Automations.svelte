<!--
  Automations: "when this happens, do that" rules running on the PC.
  List with enable switches + last run · describe-it AI composer · templates · recent activity.
  Deep links: ?new=1 · ?edit=<id> · ?history=<id> · ?ai=<text> · ?template=<id>
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import type { PageProps } from '$lib/router/routes';
  import type { ActionSpec } from '$lib/types/core';
  import type { Automation, AutomationInput, AutomationsTopic } from '$lib/types/extras';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { listActions } from '$lib/core/actions';
  import { topic } from '$lib/core/live.svelte';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { ago } from '$lib/core/format';
  import AiComposer from './automation/AiComposer.svelte';
  import AutomationEditor from './automation/AutomationEditor.svelte';
  import RunDetail from './automation/RunDetail.svelte';
  import { PALETTE } from './automation/catalog';
  import { reasonText, triggerText } from './automation/triggers';
  import { automationLook, mergeTemplates, type TemplateCard } from './automation/templates';

  let { params }: PageProps = $props();

  const live = topic<AutomationsTopic>('automations');
  let fetched = $state<Automation[] | null>(null);
  let fetchedAt = $state(0);
  let loadError = $state(false);
  let serverTemplates = $state<Automation[] | undefined>(undefined);
  let specs = $state<ActionSpec[]>([]);
  /** optimistic enable flips, keyed by id */
  let pending = $state<Record<string, boolean>>({});

  const list = $derived.by<Automation[] | null>(() => {
    const t = live.value;
    if (t && (!fetched || live.ts >= fetchedAt)) return t.automations;
    return fetched;
  });
  const stale = $derived(!!list && live.stale);
  const enabledOf = (a: Automation) => pending[a.id] ?? a.enabled;
  const onCount = $derived(list?.filter(enabledOf).length ?? 0);

  const gated = $derived(caps.known && !caps.has('automations'));
  const aiOn = $derived(!caps.known || caps.has('ai'));

  const templates = $derived.by(() => {
    const used = new Set((list ?? []).map((a) => a.template).filter(Boolean));
    return mergeTemplates(serverTemplates).filter((t) => !used.has(t.id));
  });

  const recent = $derived(
    (list ?? [])
      .filter((a) => a.last_run_ms && a.last_result)
      .sort((a, b) => (b.last_run_ms ?? 0) - (a.last_run_ms ?? 0))
      .slice(0, 5),
  );

  async function load() {
    loadError = false;
    try {
      const r = await api.get<AutomationsTopic>('/automations');
      fetched = r.automations;
      fetchedAt = Date.now();
    } catch {
      if (!list) loadError = true;
    }
    api
      .get<{ templates: Automation[] }>('/automations/templates')
      .then((r) => (serverTemplates = r.templates))
      .catch(() => (serverTemplates = []));
  }

  onMount(() => {
    void load();
    listActions()
      .then((s) => (specs = s))
      .catch(() => {});
  });

  function upsertLocal(a: Automation) {
    const merge = (arr: Automation[]) => (arr.some((x) => x.id === a.id) ? arr.map((x) => (x.id === a.id ? a : x)) : [...arr, a]);
    if (fetched) fetched = merge(fetched);
    live.patch((t) => ({ ...t, automations: merge(t.automations) }));
  }
  function removeLocal(id: string) {
    if (fetched) fetched = fetched.filter((x) => x.id !== id);
    live.patch((t) => ({ ...t, automations: t.automations.filter((x) => x.id !== id) }));
  }

  async function toggle(a: Automation, on: boolean) {
    pending[a.id] = on;
    try {
      const saved = await api.put<Automation>(`/automations/${encodeURIComponent(a.id)}`, { enabled: on });
      upsertLocal(saved);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      delete pending[a.id];
    }
  }

  async function runNow(a: Automation) {
    haptic('medium');
    try {
      await api.post(`/automations/${encodeURIComponent(a.id)}/run`);
      toast.show(`Running “${a.name}”…`, { icon: 'play' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function duplicate(a: Automation) {
    const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...input } = $state.snapshot(a) as Automation;
    try {
      const saved = await api.post<Automation>('/automations', { ...input, name: `${a.name} copy`, enabled: false });
      upsertLocal(saved);
      haptic('success');
      toast.success('Duplicated', { detail: 'The copy is off until you turn it on.' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function remove(a: Automation) {
    try {
      await api.del(`/automations/${encodeURIComponent(a.id)}`);
      removeLocal(a.id);
      haptic('success');
      toast.undo(`Deleted “${a.name}”`, () => {
        const { id: _i, created_ms: _c, updated_ms: _u, last_run_ms: _l, last_result: _r, run_count: _n, ...input } = a;
        api
          .post<Automation>('/automations', input)
          .then(upsertLocal)
          .catch((e) => toast.error(e));
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  // ---------------------------------------------------------------- editor + run detail
  let editorOpen = $state(false);
  let editing = $state<Automation | null>(null);
  let seed = $state<AutomationInput | null>(null);
  let composer = $state<{ clear: () => void }>();
  let fromAi = false;

  function openNew(s: AutomationInput | null = null) {
    editing = null;
    seed = s;
    editorOpen = true;
  }
  function openEdit(a: Automation) {
    editing = a;
    seed = null;
    editorOpen = true;
  }
  function useTemplate(t: TemplateCard) {
    haptic('light');
    fromAi = false;
    openNew(structuredClone($state.snapshot(t.input) as AutomationInput));
  }
  function saved(a: Automation) {
    upsertLocal(a);
    if (fromAi) composer?.clear();
    fromAi = false;
  }

  let runOpen = $state(false);
  let runOf = $state<Automation | null>(null);
  function showRun(a: Automation) {
    if (!a.last_result) {
      toast.show(`“${a.name}” hasn’t run yet`, { icon: 'history' });
      return;
    }
    runOf = a;
    editorOpen = false;
    runOpen = true;
  }

  // deep links (once the data they need is here)
  let linked = false;
  $effect(() => {
    if (linked) return;
    if (params.new) {
      linked = true;
      openNew();
    } else if (params.template) {
      if (serverTemplates === undefined) return;
      linked = true;
      const t = mergeTemplates(serverTemplates).find((x) => x.id === params.template);
      if (t) useTemplate(t);
    } else if (params.edit || params.history) {
      if (!list) return;
      linked = true;
      const a = list.find((x) => x.id === (params.edit ?? params.history));
      if (!a) toast.warning('That automation no longer exists');
      else if (params.edit) openEdit(a);
      else showRun(a);
    } else linked = true;
  });

  // ---------------------------------------------------------------- row bits
  function status(a: Automation): { text: string; tone: 'good' | 'bad' | 'off' | 'idle' } {
    if (!enabledOf(a)) return { text: a.last_run_ms ? `Off · last ran ${ago(a.last_run_ms)}` : 'Off', tone: 'off' };
    if (!a.last_run_ms || !a.last_result) return { text: 'Hasn’t run yet', tone: 'idle' };
    return a.last_result.ok ? { text: `Ran ${ago(a.last_run_ms)}`, tone: 'good' } : { text: `Failed ${ago(a.last_run_ms)}`, tone: 'bad' };
  }
  const swatch = (key: string) => PALETTE.find((p) => p.key === key) ?? PALETTE[0];
  const conds = (a: Automation) => (a.conditions.length ? ` · ${a.conditions.length} ${a.conditions.length === 1 ? 'condition' : 'conditions'}` : '');
</script>

<Page title="Automations" subtitle={list && list.length ? `${onCount} of ${list.length} on` : undefined} onrefresh={load}>
  {#snippet actions()}
    {#if !gated}<Button variant="plain" round icon="plus" label="New Automation" onclick={() => openNew()} />{/if}
  {/snippet}

  {#if gated}
    <EmptyState icon="automation" title="Automations aren’t available" body="This PC’s AlwaysOn agent was built without automations. Update the agent to turn them on." />
  {:else}
    {#if aiOn}
      <section class="ai">
        <AiComposer
          bind:this={composer}
          seedText={params.ai}
          onedit={(input) => {
            fromAi = true;
            openNew(input);
          }}
          oncreated={() => void load()}
        />
      </section>
    {/if}

    <!-- your automations -->
    {#if !list}
      {#if loadError}
        <ListGroup>
          <EmptyState icon="warning" tone="warn" compact title="Couldn’t load automations" body="Check that your PC is awake and connected.">
            {#snippet action()}<Button variant="tinted" size="sm" onclick={load}>Try Again</Button>{/snippet}
          </EmptyState>
        </ListGroup>
      {:else}
        <ListGroup header="Your Automations">
          {#each [0, 1, 2] as i (i)}
            <div class="sk">
              <Skeleton w="30px" h="30px" r="8px" delay={i * 80} />
              <div class="skl"><Skeleton w="{58 - i * 9}%" h="15px" delay={i * 80} /><Skeleton w="{78 - i * 6}%" h="12px" delay={i * 80 + 40} /></div>
              <Skeleton w="51px" h="31px" r="16px" delay={i * 80} />
            </div>
          {/each}
        </ListGroup>
      {/if}
    {:else if list.length === 0}
      <ListGroup>
        <EmptyState icon="automation" title="No automations yet" body="Make your PC react on its own — pause mining when a game starts, quiet the fans at night, or ping you when updates finish.">
          {#snippet action()}<Button variant="filled" size="sm" icon="plus" onclick={() => openNew()}>New Automation</Button>{/snippet}
        </EmptyState>
      </ListGroup>
    {:else}
      <ListGroup header="Your Automations" class={stale ? 'stale' : ''} footer={stale ? 'Showing the last known state — reconnecting to your PC.' : undefined}>
        {#each list as a (a.id)}
          {@const look = automationLook(a.name, a.actions)}
          {@const sw = swatch(look.color)}
          {@const st = status(a)}
          {@const on = enabledOf(a)}
          <div class="arow" class:off={!on}>
            <ContextMenu
              title={a.name}
              items={[
                { label: 'Run Now', icon: 'play', run: () => runNow(a) },
                { label: 'Edit', icon: 'edit', run: () => openEdit(a) },
                { label: 'Last Run', icon: 'history', disabled: !a.last_result, run: () => showRun(a) },
                { label: 'Duplicate', icon: 'copy', run: () => duplicate(a) },
                { label: 'Delete', icon: 'trash', destructive: true, run: () => remove(a) },
              ]}
            >
              <Pressable class="amain" feedback="highlight" label="Edit {a.name}" onclick={() => openEdit(a)}>
                <span class="chip" class:ink={sw.key === 'amber'} style="--sw: {sw.hex}"><Icon name={look.icon} size={17} stroke={2.1} /></span>
                <span class="txt">
                  <span class="nm">{a.name}</span>
                  <span class="when">{triggerText(a.trigger)}{conds(a)}</span>
                  <span class="st tone-{st.tone}"><span class="dot"></span>{st.text}</span>
                </span>
              </Pressable>
            </ContextMenu>
            <div class="sw"><Switch checked={on} label="{a.name} enabled" onchange={(v) => toggle(a, v)} /></div>
          </div>
        {/each}
      </ListGroup>
    {/if}

    <!-- templates -->
    {#if templates.length}
      <section class="tpl">
        <div class="gh"><h3 class="t-eyebrow">Start From a Template</h3></div>
        <div class="rail" role="list">
          {#each templates as t (t.id)}
            {@const sw = swatch(t.color)}
            <div role="listitem">
              <Pressable class="card surface" label="Use template: {t.title}" onclick={() => useTemplate(t)}>
                <span class="chip lg" class:ink={sw.key === 'amber'} style="--sw: {sw.hex}"><Icon name={t.icon} size={19} stroke={2.1} /></span>
                <span class="ct">{t.title}</span>
                <span class="cb">{t.blurb}</span>
                <span class="use"><Icon name="plus" size={14} stroke={2.6} /> Use</span>
              </Pressable>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    <!-- recent activity -->
    {#if recent.length}
      <ListGroup header="Recent Activity">
        {#each recent as a (a.id)}
          {@const ok = a.last_result!.ok}
          <ListRow
            icon={ok ? 'check-circle' : 'warning'}
            iconTint={ok ? 'good' : 'bad'}
            title={a.name}
            subtitle={`${ago(a.last_run_ms)} · ${ok ? reasonText(a.last_result!.reason) : (a.last_result!.steps.find((s) => !s.ok)?.error ?? 'A step failed')}`}
            onclick={() => showRun(a)}
            chevron
          />
        {/each}
      </ListGroup>
    {/if}

    <ListGroup footer="Shortcuts are one-tap action lists you run yourself.">
      <ListRow icon="shortcut" iconTint="accent" title="Shortcuts" to="shortcuts" />
      <ListRow icon="timeline" iconTint="neutral" title="Full History" to="timeline" />
    </ListGroup>
  {/if}
</Page>

<AutomationEditor bind:open={editorOpen} automation={editing} {seed} onsaved={saved} ondeleted={(a) => removeLocal(a.id)} onhistory={showRun} />
<RunDetail bind:open={runOpen} name={runOf?.name ?? ''} result={runOf?.last_result ?? null} steps={runOf?.actions} {specs} onrunagain={() => runOf && runNow(runOf)} />

<style>
  .ai {
    margin-bottom: 22px;
  }

  /* --- automation rows --- */
  .arow {
    position: relative;
    display: flex;
    align-items: center;
  }
  .arow + .arow::before {
    content: '';
    position: absolute;
    top: 0;
    left: 58px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .arow > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }
  .arow :global(.amain) {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    width: 100%;
    padding: 12px 8px 12px 16px;
    text-align: left;
    min-height: 64px;
  }
  .sw {
    flex: none;
    padding-right: 16px;
  }
  .chip {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--sw);
    color: #fff;
    margin-top: 1px;
    transition: opacity 0.2s;
  }
  .chip.ink {
    color: #1d1503;
  }
  .chip.lg {
    width: 36px;
    height: 36px;
    border-radius: 10px;
  }
  .txt {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .nm {
    font-size: 17px;
    font-weight: 500;
    letter-spacing: -0.01em;
    color: var(--label);
    line-height: 1.25;
  }
  .when {
    font-size: 14px;
    color: var(--label-2);
    line-height: 1.3;
  }
  .st {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
    font-size: 13px;
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--label-4);
  }
  .tone-good .dot {
    background: var(--good);
  }
  .tone-bad {
    color: var(--bad);
  }
  .tone-bad .dot {
    background: var(--bad);
  }
  .arow.off .chip {
    opacity: 0.45;
  }
  .arow.off .nm {
    color: var(--label-2);
  }
  :global(.stale) .arow {
    opacity: 0.6;
  }

  /* skeleton rows */
  .sk {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 16px;
  }
  .skl {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  /* --- templates rail --- */
  .tpl {
    margin: 4px 0 26px;
  }
  .gh {
    padding: 0 16px 7px;
  }
  .rail {
    display: flex;
    gap: 12px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    scroll-padding: 0 16px;
    padding: 2px 16px 6px;
    margin: 0 -16px;
    scrollbar-width: none;
  }
  .rail::-webkit-scrollbar {
    display: none;
  }
  .rail > div {
    scroll-snap-align: start;
    flex: none;
  }
  .rail :global(.card) {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 196px;
    height: 100%;
    min-height: 172px;
    padding: 14px;
    text-align: left;
  }
  .ct {
    margin-top: 12px;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.25;
    color: var(--label);
  }
  .cb {
    margin-top: 4px;
    font-size: 13px;
    line-height: 1.35;
    color: var(--label-2);
    flex: 1;
  }
  .use {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-top: 12px;
    padding: 5px 11px 5px 9px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 14px;
    font-weight: 600;
  }
</style>
