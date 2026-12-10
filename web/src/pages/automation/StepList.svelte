<!--
  Action blocks for the builders (Shortcuts-app style): each step is a card with its own inline
  editors (no subtitle while the inline editor shows the same value). ⋯ holds per-step options (wait
  first, keep going if it fails, duplicate, move, remove with Undo). Long-press a step header — or
  ⋯ → Reorder Steps — to enter reorder mode (iOS Shortcuts style): steps collapse to one line with a
  grip, and Done leaves. "Add Action" opens the searchable picker; parents can call `openPicker()`.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { flip } from 'svelte/animate';
  import { fade, scale } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, ShortcutsTopic } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import EditorActionSheet from './EditorActionSheet.svelte';
  import { dur } from './editor-motion';
  import { GROUPS, askableFields, defaultArgs, isDangerous, metaFor, rememberShortcutNames, runsProtected, stepIssue, stepTitle, type ActionMeta, type AskStep, type ShortcutOption, type ShortcutRef } from './catalog';
  import ActionPicker from './ActionPicker.svelte';
  import ArgInput from './ArgInput.svelte';
  import { Reorder } from './reorder.svelte.js';

  interface Props {
    steps: ActionStep[];
    specs: ActionSpec[];
    specsError?: boolean;
    exclude?: string[];
    /** dangerous steps are allowed (automations need allow_dangerous; shortcuts confirm on run) */
    dangerNote?: string;
    onretry?: () => void;
    /** one-tap starter chips shown inside the Add Action card, above the button */
    starters?: Snippet;
    /** hidden-by-default actions this builder offers in the picker (shortcuts: ['shortcut.run']) */
    include?: string[];
    /** "Ask Each Time" in each step's ⋯ menu (shortcuts): stored on the step as `ask: string[]` (arg names) */
    ask?: boolean;
    /** shortcuts a Run Shortcut step can pick; leave undefined to read the live `shortcuts` topic */
    shortcuts?: ShortcutRef[] | null;
    /** the shortcut being edited (Run Shortcut steps can't loop back to it) */
    selfId?: string;
  }
  let { steps = $bindable(), specs, specsError = false, exclude = [], dangerNote, onretry, starters, include = [], ask = false, shortcuts, selfId }: Props = $props();

  let seq = 0;
  let keys = $state<string[]>([]);
  let expanded = $state<Record<string, boolean>>({});
  let picker = $state(false);
  let reordering = $state(false);

  /** lets the parent jump straight to the picker (e.g. from "Add an action to save…") */
  export function openPicker() {
    picker = true;
  }

  $effect(() => {
    if (steps.length < 2) reordering = false;
  });

  // long-press a step header → reorder mode
  let lpTimer: ReturnType<typeof setTimeout> | undefined;
  let lpAt = { x: 0, y: 0 };
  function lpDown(e: PointerEvent) {
    if (reordering || steps.length < 2 || (e.target as HTMLElement).closest('button,[role="button"]')) return;
    lpAt = { x: e.clientX, y: e.clientY };
    clearTimeout(lpTimer);
    lpTimer = setTimeout(startReorder, 480);
  }
  function lpMove(e: PointerEvent) {
    if (lpTimer && Math.hypot(e.clientX - lpAt.x, e.clientY - lpAt.y) > 8) lpCancel();
  }
  function lpCancel() {
    clearTimeout(lpTimer);
    lpTimer = undefined;
  }
  function startReorder() {
    lpTimer = undefined;
    haptic('medium');
    reordering = true;
  }
  function endReorder() {
    haptic('light');
    reordering = false;
  }

  // keep one stable key per step (steps may be replaced wholesale by the parent)
  $effect.pre(() => {
    const n = steps.length;
    if (keys.length !== n) keys = n > keys.length ? [...keys, ...Array.from({ length: n - keys.length }, () => `k${seq++}`)] : keys.slice(0, n);
  });

  const r = new Reorder({
    commit: (ids) => {
      const byKey = new Map(keys.map((k, i) => [k, steps[i]]));
      steps = ids.map((k) => byKey.get(k)!);
      keys = ids;
    },
  });

  const tintOf = (id: string) => GROUPS.find((g) => g.id === metaFor(id, specs).group)?.tint ?? 'neutral';

  // ---- Run Shortcut steps: the shortcut list (from the parent, else the live topic, read only when needed)
  const scTopic = topic<ShortcutsTopic>('shortcuts');
  const runsShortcut = $derived(steps.some((s) => s.action === 'shortcut.run'));
  const scAll = $derived<ShortcutRef[] | null>(shortcuts !== undefined ? shortcuts : runsShortcut ? (scTopic.value?.shortcuts ?? null) : null);
  $effect.pre(() => rememberShortcutNames(scAll));
  const scOptions = $derived<ShortcutOption[] | null>(
    scAll
      ? scAll
          .filter((s) => s.id !== selfId)
          .map((s) => ({ id: s.id, name: s.name, icon: s.icon, color: s.color, blocked: stepIssue({ action: 'shortcut.run', args: { id: s.id } }, { selfId, shortcuts: scAll }) }))
      : null,
  );
  /** the step's inline problem (a Run Shortcut that's gone or would loop); an unchosen one just shows "Choose Shortcut" */
  const issueOf = (s: ActionStep) => (s.action === 'shortcut.run' && s.args?.id ? stepIssue(s, { selfId, shortcuts: scAll }) : null);
  function titleOf(s: ActionStep, meta: ActionMeta) {
    if (s.action !== 'shortcut.run') return meta.title;
    const n = scAll?.find((x) => x.id === s.args?.id)?.name;
    return n ? `Run “${n}”` : 'Run Shortcut';
  }

  // ---- Ask Each Time (shortcuts)
  const canAsk = (s: ActionStep) => ask && askableFields(s, specs).length > 0;
  const asks = (s: ActionStep) => ask && !!(s as AskStep).ask?.length;
  function setAsk(i: number, on: boolean) {
    haptic('select');
    steps = steps.map((x, j) => {
      if (j !== i) return x;
      const n: AskStep = { ...x };
      if (on) n.ask = askableFields(x, specs).map((f) => f.key);
      else delete n.ask;
      return n;
    });
  }

  function add(id: string) {
    const meta = metaFor(id, specs);
    const args = defaultArgs(meta);
    steps = [...steps, args ? { action: id, args } : { action: id }];
    keys = [...keys, `k${seq++}`];
    haptic('select');
  }

  function remove(i: number) {
    haptic('light');
    const step = steps[i];
    const key = keys[i];
    steps = steps.filter((_, j) => j !== i);
    keys = keys.filter((_, j) => j !== i);
    if (!step) return;
    toast.undo(`Removed “${metaFor(step.action, specs).title}”`, () => {
      const at = Math.min(i, steps.length);
      const ns = [...steps];
      const nk = [...keys];
      ns.splice(at, 0, step);
      nk.splice(at, 0, key ?? `k${seq++}`);
      keys = nk;
      steps = ns;
      haptic('light');
    }, { icon: 'trash' });
  }

  function duplicate(i: number) {
    const step = steps[i];
    if (!step) return;
    haptic('select');
    const ns = [...steps];
    const nk = [...keys];
    ns.splice(i + 1, 0, structuredClone($state.snapshot(step)) as ActionStep);
    nk.splice(i + 1, 0, `k${seq++}`);
    keys = nk;
    steps = ns;
  }

  // ---- per-step ⋯ menu
  let menuKey = $state<string | null>(null);
  let menuOpen = $state(false);
  const menuIndex = $derived(menuKey ? keys.indexOf(menuKey) : -1);
  const menuStep = $derived(menuIndex >= 0 ? steps[menuIndex] : undefined);
  function openMenu(key: string) {
    haptic('light');
    menuKey = key;
    menuOpen = true;
  }
  const menuActions = $derived.by(() => {
    const i = menuIndex;
    const st = menuStep;
    if (i < 0 || !st) return [];
    const k = menuKey!;
    return [
      ...(canAsk(st)
        ? [asks(st) ? { label: 'Don’t Ask Each Time', onclick: () => setAsk(i, false) } : { label: 'Ask Each Time', onclick: () => setAsk(i, true) }]
        : []),
      { label: st.delay_s ? 'Change Wait…' : 'Wait Before Running…', onclick: () => (expanded[k] = true) },
      st.continue_on_error
        ? { label: 'Stop If It Fails', onclick: () => setOpt(i, { continue_on_error: false }) }
        : { label: 'Keep Going If It Fails', onclick: () => setOpt(i, { continue_on_error: true }) },
      { label: 'Duplicate Step', onclick: () => duplicate(i) },
      ...(i > 0 ? [{ label: 'Move Up', onclick: () => (haptic('select'), r.nudge(keys, k, -1)) }] : []),
      ...(i < steps.length - 1 ? [{ label: 'Move Down', onclick: () => (haptic('select'), r.nudge(keys, k, 1)) }] : []),
      ...(steps.length > 1 ? [{ label: 'Reorder Steps', onclick: startReorder }] : []),
      { label: 'Remove Step', destructive: true, onclick: () => remove(i) },
    ];
  });

  function setArg(i: number, key: string, value: unknown) {
    const s = steps[i];
    const args = { ...(s.args ?? {}) };
    if (value === undefined) delete args[key];
    else args[key] = value;
    steps = steps.map((x, j) => (j === i ? { ...x, args } : x));
  }

  function setOpt(i: number, patch: Partial<ActionStep>) {
    steps = steps.map((x, j) => {
      if (j !== i) return x;
      const n = { ...x, ...patch };
      if (!n.delay_s) delete n.delay_s;
      if (!n.continue_on_error) delete n.continue_on_error;
      return n;
    });
  }

  const DELAYS = [
    { value: '0', label: 'None' },
    { value: '2', label: '2s' },
    { value: '5', label: '5s' },
    { value: '30', label: '30s' },
    { value: '60', label: '1m' },
  ];

  /** only the non-default options: "Waits 5s · Keeps going if it fails" ('' when both are default) */
  function optText(s: ActionStep) {
    const out: string[] = [];
    if (s.delay_s) out.push(`Waits ${s.delay_s >= 60 ? `${Math.round(s.delay_s / 60)} min` : `${s.delay_s}s`} first`);
    if (s.continue_on_error) out.push('Keeps going if it fails');
    return out.join(' · ');
  }

  const view = $derived(r.view(keys));
</script>

<div class="steps" class:dragging={!!r.drag} class:reordering role="list" aria-label="Actions">
  {#each view as key, vi (key)}
    {@const i = keys.indexOf(key)}
    {@const s = steps[i] ?? { action: '' }}
      {@const meta = metaFor(s.action, specs)}
      {@const danger = isDangerous(s.action, specs) || runsProtected(s, scAll, specs)}
      {@const unknown = specs.length > 0 && !specs.some((x) => x.id === s.action)}
      {@const err = unknown ? null : issueOf(s)}
      {@const title = titleOf(s, meta)}
      <div class="block-wrap" role="listitem" bind:this={r.els[key]} style={r.style(key)} animate:flip={{ duration: r.drag?.id === key ? 0 : dur(280) }}>
        {#if vi > 0}<span class="connector" aria-hidden="true"></span>{/if}
        <div class="block surface" class:lifted={r.drag?.id === key} class:invalid={unknown || !!err} in:scale={{ start: 0.94, duration: dur(220) }}>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="bh" onpointerdown={lpDown} onpointermove={lpMove} onpointerup={lpCancel} onpointercancel={lpCancel} onpointerleave={lpCancel}>
            <span class="chip" data-tint={tintOf(s.action)}><Icon name={meta.icon} size={16} stroke={2.1} /></span>
            <span class="bt">
              <span class="tl">
                <span class="title">{title}</span>
                {#if asks(s)}
                  <span class="asks" title="Asks each time it runs" transition:scale={{ start: 0.8, duration: dur(160) }}>
                    <Icon name="edit" size={11} stroke={2.4} /><span>Asks</span><span class="sr-only"> each time it runs</span>
                  </span>
                {/if}
              </span>
              {#if unknown}
                <span class="sub bad">Not available on this PC</span>
              {:else if err}
                <span class="sub bad wrap" role="alert"><Icon name="warning" size={12} stroke={2.2} /> {err}</span>
              {:else if danger}
                <span class="sub warn"><Icon name="shield" size={12} stroke={2.2} /> {s.action === 'shortcut.run' ? 'Runs protected steps' : 'Protected action'}</span>
              {:else if reordering && meta.fields?.length}
                <span class="sub">{stepTitle(s, specs)}</span>
              {/if}
            </span>
            {#if reordering}
            <span
              class="grip"
              transition:fade={{ duration: dur(140) }}
              role="button"
              tabindex="0"
              aria-label="Reorder {title}. Use arrow keys to move."
              onpointerdown={(e) => r.down(e, key, keys)}
              onpointermove={r.move}
              onpointerup={r.up}
              onpointercancel={r.up}
              onkeydown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  r.nudge(keys, key, e.key === 'ArrowUp' ? -1 : 1);
                }
              }}
            >
              <Icon name="grip" size={18} />
            </span>
            {:else}
            <button type="button" class="more" aria-label="Options for {title}" onclick={() => openMenu(key)}><Icon name="ellipsis" size={18} stroke={2.2} /></button>
            {/if}
          </div>
          {#if reordering}
            <span class="pad" aria-hidden="true"></span>
          {:else if meta.fields?.length}
            <div class="bf">
              {#each meta.fields as f (f.key)}
                <ArgInput field={f} args={s.args ?? {}} onchange={(k, v) => setArg(i, k, v)} shortcuts={f.kind === 'shortcut' ? scOptions : undefined} />
              {/each}
            </div>
          {/if}
          {#if reordering}
            <!-- collapsed while reordering -->
          {:else if optText(s)}
            <Pressable class="opts" feedback="highlight" haptic="tick" onclick={() => (expanded[key] = !expanded[key])} label="Step options for {meta.title}: {optText(s)}">
              <Icon name={s.delay_s ? 'clock' : 'refresh'} size={13} stroke={2} />
              <span>{optText(s)}</span>
              <span class="chev" class:open={expanded[key]}><Icon name="chevron-down" size={13} stroke={2.4} /></span>
            </Pressable>
          {:else if !meta.fields?.length}
            <span class="pad" aria-hidden="true"></span>
          {/if}
          {#if expanded[key] && !reordering}
            <div class="bo" transition:fade={{ duration: dur(140) }}>
              <span class="bo-label">Wait before running</span>
              <Segmented size="sm" label="Wait before running" options={DELAYS} value={String(s.delay_s ?? 0)} onchange={(v) => setOpt(i, { delay_s: Number(v) })} />
              <div class="bo-row">
                <span>Continue if this fails</span>
                <Switch checked={!!s.continue_on_error} label="Continue if this fails" tint="accent" onchange={(v) => setOpt(i, { continue_on_error: v })} />
              </div>
            </div>
          {/if}
        </div>
      </div>
  {/each}

  <div class="add-wrap">
    {#if steps.length}<span class="connector dashed" aria-hidden="true"></span>{/if}
    <div class="add-card surface">
      {#if starters && !reordering}
        <div class="starters">{@render starters()}</div>
      {/if}
      {#if reordering}
        <Pressable class="sl-add done" onclick={endReorder} haptic={false}>
          <span class="plus"><Icon name="check" size={16} stroke={2.6} /></span>
          <span>Done Reordering</span>
        </Pressable>
      {:else}
        <Pressable class="sl-add" onclick={() => (picker = true)} haptic="light">
          <span class="plus"><Icon name="plus" size={16} stroke={2.6} /></span>
          <span>Add Action</span>
        </Pressable>
      {/if}
    </div>
    {#if !reordering && steps.length > 1}<p class="hint">Touch and hold a step to reorder.</p>{/if}
  </div>
  {#if dangerNote && steps.some((s) => isDangerous(s.action, specs))}
    <p class="note" transition:fade={{ duration: dur(150) }}><Icon name="shield" size={13} stroke={2.2} /> {dangerNote}</p>
  {/if}
</div>

<ActionPicker bind:open={picker} {specs} error={specsError} {exclude} {include} onpick={add} {onretry} />
<EditorActionSheet bind:open={menuOpen} title={menuStep ? titleOf(menuStep, metaFor(menuStep.action, specs)) : undefined} actions={menuActions} />

<style>
  .steps {
    display: flex;
    flex-direction: column;
  }
  .block-wrap {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .connector {
    align-self: center;
    width: 2px;
    height: 14px;
    background: var(--fill);
    border-radius: 1px;
  }
  .connector.dashed {
    background: none;
    border-left: 2px dashed var(--fill);
    width: 0;
  }
  .block {
    padding: var(--sp-3) var(--sp-2) var(--sp-1) var(--sp-4);
    transition:
      box-shadow 0.2s var(--ease-out),
      opacity 0.2s;
  }
  .block.lifted {
    box-shadow: var(--shadow-float);
  }
  .block.invalid {
    box-shadow: inset 0 0 0 1.5px var(--bad);
  }
  .dragging .block:not(.lifted) {
    opacity: 0.86;
  }
  .bh {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 40px;
  }
  .chip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: #fff;
    background: var(--accent);
  }
  .chip[data-tint='good'] {
    background: var(--good);
  }
  .chip[data-tint='warn'] {
    background: var(--warn);
  }
  .chip[data-tint='bad'] {
    background: var(--bad);
  }
  .chip[data-tint='cool'] {
    background: var(--cool);
  }
  .chip[data-tint='neutral'] {
    background: oklch(0.55 0.01 260);
  }
  :global([data-theme='dark']) .chip {
    color: oklch(0.16 0.01 260);
  }
  :global([data-theme='dark']) .chip[data-tint='neutral'],
  :global([data-theme='dark']) .chip[data-tint='accent'] {
    color: #fff;
  }
  :global([data-theme='dark'][data-accent='graphite']) .chip[data-tint='accent'] {
    color: oklch(0.18 0.01 260);
  }
  .bt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .title {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    line-height: 1.25;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub.warn {
    color: var(--warn);
  }
  .sub.bad {
    color: var(--bad);
  }
  .sub.wrap {
    white-space: normal;
    align-items: flex-start;
    text-wrap: pretty;
  }
  .sub.wrap :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .tl {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .tl .title {
    min-width: 0;
  }
  /* "Asks": this step's value is asked for each time the shortcut runs */
  .asks {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 20px;
    padding: 0 7px 0 6px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .grip,
  .more {
    width: 40px;
    height: 44px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--label-3);
    background: none;
    border: 0;
    padding: 0;
    cursor: grab;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
  }
  .grip:focus-visible,
  .more:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: 10px;
  }
  .more {
    cursor: pointer;
    touch-action: manipulation;
  }
  .grip {
    width: 40px;
    margin-right: -4px;
  }
  .reordering .bh {
    user-select: none;
    -webkit-user-select: none;
  }
  .bh {
    -webkit-touch-callout: none;
  }
  .more {
    width: 34px;
    margin-right: -4px;
    transition: opacity var(--dur-press) var(--ease-out);
  }
  .more:active {
    opacity: 0.5;
  }
  .pad {
    display: block;
    height: var(--sp-2);
  }
  .bf {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-2) var(--sp-1) 0;
  }
  :global(.opts) {
    display: flex !important;
    align-items: center;
    gap: 6px;
    min-height: 40px;
    margin: var(--sp-1) 0 0 -6px;
    padding: 0 6px;
    border-radius: var(--r-sm);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    width: fit-content;
  }
  .chev {
    display: inline-grid;
    transition: transform 0.2s var(--ease-out);
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .bo {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-1) var(--sp-2) var(--sp-3) 0;
  }
  .bo-label {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bo-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .add-wrap {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .add-card {
    overflow: hidden;
  }
  .starters {
    padding: var(--sp-2) var(--sp-4);
    border-bottom: 0.5px solid var(--separator);
  }
  .starters:empty {
    display: none;
  }
  .add-card :global(.sl-add) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 52px;
    padding: 0 var(--sp-4);
    color: var(--accent);
    font-size: var(--fs-body);
  }
  .plus {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
  }
  .hint {
    margin: var(--sp-2) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-align: center;
  }
  .note {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: var(--sp-3) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
  }
  .note :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--warn);
  }
  :global([data-motion='reduce']) .chev,
  :global([data-motion='reduce']) .more,
  :global([data-motion='reduce']) .block {
    transition: none;
  }
</style>
