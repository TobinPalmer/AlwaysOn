<!--
  Gemini window plan, inline under the search field ("Set up for streaming", ?ask=…) or the Open
  Windows header (Tidy Up, ?tidy=1). Streams the answer (POST /ai/ask, topic apps.*); as soon as
  the stream ends the proposals become a reviewable list: one row per step with what it does and
  why, each toggleable. A before → after preview (LayoutDiff) shows the workspaces the selected
  steps change. One primary "Do It" applies the selection; it becomes a hold-to-confirm when any
  selected step closes a window. Closes are hidden at once but only sent after a 5 s grace window,
  and "Undo All" reverts the whole plan (moves back, restores minimized windows, closes what it
  opened, reopens what it closed, returns to the previous workspace).
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ask, runProposed, type ProposedAction } from '$lib/core/ai';
  import { api } from '$lib/core/api';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { App, GlazeWorkspace, WindowInfo } from '$lib/types/desktop';
  import type { IconName } from '$lib/ui/icons';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import LayoutDiff, { planDiff } from './LayoutDiff.svelte';
  import { iconSrc, plural, sameApp, shortApp } from './util';

  interface Props {
    question: string;
    topic: string;
    /** card heading (default: the question) */
    title?: string;
    data?: unknown;
    /** change to re-run */
    nonce: number;
    /** 'list' (Tidy Up) always shows the before → after preview; 'chips' only when it moves things */
    mode?: 'chips' | 'list';
    windows: WindowInfo[];
    spaces?: GlazeWorkspace[] | null;
    apps?: App[] | null;
    /** hide / unhide windows whose close is pending (the page owns the hidden set) */
    onhide?: (ids: number[], hidden: boolean) => void;
    onclose: () => void;
  }
  let { question, topic, title, data, nonce, mode = 'chips', windows, spaces = null, apps = null, onhide, onclose }: Props = $props();

  type St = 'run' | 'ok' | 'err';
  type Phase = 'review' | 'applying' | 'applied' | 'undoing' | 'undone';
  let tw = $state(new Typewriter());
  let error = $state<string | null>(null);
  let actions = $state<ProposedAction[]>([]);
  let ended = $state(false);
  let status = $state<Record<string, St>>({});
  let skip = $state<Record<string, boolean>>({});
  let phase = $state<Phase>('review');
  let ctrl: AbortController | null = null;

  async function run(q: string, t: string, d: unknown) {
    ctrl?.abort();
    const my = new AbortController();
    ctrl = my;
    const w = new Typewriter();
    tw = w;
    error = null;
    actions = [];
    ended = false;
    status = {};
    skip = {};
    phase = 'review';
    try {
      for await (const piece of ask(q, { topic: t, data: d }, my.signal, { onActions: (a) => !my.signal.aborted && (actions = a) })) w.push(piece);
      if (!my.signal.aborted) haptic('light');
    } catch (e) {
      if (!my.signal.aborted) error = (e as Error).message || 'Gemini is unavailable right now.';
    } finally {
      w.end();
      if (!my.signal.aborted) ended = true;
    }
  }
  $effect(() => {
    void nonce;
    const q = question;
    const t = topic;
    const d = $state.snapshot(data);
    void run(q, t, d);
    return () => ctrl?.abort();
  });

  // ------------------------------------------------------------------ review
  const winOf = (a: ProposedAction) => windows.find((w) => w.id === Number(a.args?.id)) ?? snap?.wins.find((w) => w.id === Number(a.args?.id));
  type Verb = 'close' | 'minimize' | 'move' | 'open' | 'switch' | 'other';
  const verb = (a: ProposedAction): Verb =>
    a.action === 'windows.close'
      ? 'close'
      : a.action === 'windows.minimize'
        ? 'minimize'
        : a.action === 'windows.move'
          ? 'move'
          : a.action === 'apps.launch'
            ? 'open'
            : a.action === 'glazewm.focus_workspace'
              ? 'switch'
              : 'other';
  const VERB: Record<Verb, { label: string; icon: IconName }> = {
    close: { label: 'Close', icon: 'close' },
    minimize: { label: 'Minimize', icon: 'minimize' },
    move: { label: 'Move', icon: 'sidebar' },
    open: { label: 'Open', icon: 'external' },
    switch: { label: 'Switch', icon: 'screen' },
    other: { label: 'Run', icon: 'sparkle' },
  };
  const appIcon = (a: ProposedAction) => {
    const w = winOf(a);
    if (w) return iconSrc(w.icon_url, 48);
    if (verb(a) === 'open') {
      const n = String(a.args?.name ?? '').toLowerCase();
      const app = apps?.find((x) => x.id === a.args?.id || (n && x.name.toLowerCase() === n));
      if (app) return iconSrc(app.icon_url, 48);
    }
    return '';
  };
  const selected = $derived(actions.filter((a) => !skip[a.id]));
  const closes = $derived(selected.filter((a) => verb(a) === 'close'));
  const showDiff = $derived(!!spaces && (mode === 'list' || actions.some((a) => verb(a) === 'move' || verb(a) === 'open')));
  const diff = $derived(showDiff && phase === 'review' ? planDiff(windows, spaces, selected, apps) : []);
  const ready = $derived(ended && !error);

  function toggle(a: ProposedAction) {
    if (phase !== 'review') return;
    haptic('select');
    skip[a.id] = !skip[a.id];
  }

  // ------------------------------------------------------------------ apply + undo
  interface Snap {
    wins: WindowInfo[];
    focused: string | null;
    ran: ProposedAction[];
    closes: ProposedAction[];
  }
  let snap: Snap | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let closesSent = false;

  async function applyAll() {
    if (phase !== 'review' || !selected.length) return;
    phase = 'applying';
    const sel = [...selected];
    snap = { wins: windows.map((w) => ({ ...w })), focused: spaces?.find((s) => s.focused)?.name ?? null, ran: [], closes: [] };
    let failed = 0;
    for (const a of sel) {
      if (verb(a) === 'close') continue;
      status[a.id] = 'run';
      try {
        await runProposed(a);
        status[a.id] = 'ok';
        snap.ran.push(a);
      } catch {
        status[a.id] = 'err';
        failed++;
      }
    }
    const cl = sel.filter((a) => verb(a) === 'close');
    if (cl.length) {
      snap.closes = cl;
      for (const a of cl) status[a.id] = 'ok';
      onhide?.(
        cl.map((a) => Number(a.args?.id)),
        true,
      );
      closesSent = false;
      closeTimer = setTimeout(() => void sendCloses(), 5000);
    }
    phase = 'applied';
    const n = sel.length - failed;
    if (failed) {
      haptic('warning');
      toast.warning(`${plural(failed, 'step')} didn’t go through`, { detail: `${plural(n, 'change')} applied. Undo All reverts them.` });
    } else {
      haptic('success');
      toast.undo(mode === 'list' ? `Tidied up · ${plural(n, 'change')}` : `Done · ${plural(n, 'change')}`, () => void undoAll(), { icon: 'sparkle' });
    }
  }

  async function sendCloses() {
    if (!snap || closesSent) return;
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = null;
    closesSent = true;
    const back: number[] = [];
    for (const a of snap.closes) {
      try {
        await runProposed(a);
      } catch {
        status[a.id] = 'err';
        back.push(Number(a.args?.id));
      }
    }
    if (back.length) {
      onhide?.(back, false);
      haptic('warning');
      toast.warning(`${plural(back.length, 'window')} didn’t close`);
    }
  }

  async function undoAll() {
    if (!snap || phase !== 'applied') return;
    phase = 'undoing';
    haptic('light');
    const s = snap;
    const was = (id: number) => s.wins.find((w) => w.id === id);
    const jobs: Promise<unknown>[] = [];
    // closes: still in the grace window → just unhide; already sent → reopen the apps
    if (s.closes.length) {
      if (!closesSent) {
        if (closeTimer) clearTimeout(closeTimer);
        closeTimer = null;
        onhide?.(
          s.closes.map((a) => Number(a.args?.id)),
          false,
        );
      } else {
        const names = [...new Set(s.closes.map((a) => was(Number(a.args?.id))?.app).filter((x): x is string => !!x))];
        for (const name of names) {
          const w = s.wins.find((x) => x.app === name);
          jobs.push(api.post('/apps/launch', { name, ...(w?.workspace ? { workspace: w.workspace } : {}) }));
        }
      }
    }
    for (const a of [...s.ran].reverse()) {
      const id = Number(a.args?.id);
      const v = verb(a);
      if (v === 'move' && was(id)?.workspace) jobs.push(api.post(`/windows/${id}/move`, { workspace: was(id)!.workspace }));
      else if (v === 'minimize' && was(id) && !was(id)!.minimized) jobs.push(api.post(`/windows/${id}/restore`));
      else if (v === 'open') {
        const n = String(a.args?.name ?? a.title.replace(/^Open\s+/, ''));
        for (const w of windows) if (sameApp(w, n) && !was(w.id)) jobs.push(api.post(`/windows/${w.id}/close`));
      }
    }
    const res = await Promise.allSettled(jobs);
    if (s.ran.some((a) => verb(a) === 'switch') && s.focused) await api.post('/glazewm/workspace', { name: s.focused }).catch(() => null);
    phase = 'undone';
    const bad = res.filter((r) => r.status === 'rejected').length;
    if (bad) {
      haptic('warning');
      toast.warning(`Undid most of it`, { detail: `${plural(bad, 'step')} couldn’t be reverted.` });
    } else {
      haptic('success');
      toast.show('Undid all changes', { icon: 'history' });
    }
  }

  onDestroy(() => {
    if (closeTimer) void sendCloses();
  });

  const doLabel = $derived(closes.length ? `Hold to Do It · ${plural(selected.length, 'step')}` : `Do It · ${plural(selected.length, 'step')}`);
  const closeNote = $derived(closes.length ? `Closes ${closes.map((a) => shortApp(winOf(a)?.app ?? a.title.replace(/^Close\s+/, ''))).join(', ')}. You can undo for 5 seconds after.` : '');
</script>

<section class="plan surface" aria-label="Gemini">
  <header class="head">
    <span class="spark" aria-hidden="true"><Icon name="sparkle" size={15} stroke={2.1} /></span>
    <span class="q">{title ?? question}</span>
    <Pressable class="x" label="Dismiss" onclick={() => (ctrl?.abort(), onclose())}>
      <Icon name="close" size={15} stroke={2.4} />
    </Pressable>
  </header>

  {#if error}
    <p class="err"><Icon name="warning" size={16} stroke={2} /> {error}</p>
  {:else if !tw.shown}
    <div class="shimmer" aria-label="Thinking">
      <span style="width:92%"></span><span style="width:76%"></span><span style="width:54%"></span>
    </div>
  {:else}
    <div class="answer selectable" class:typing={!tw.done} aria-live="polite">{@html md(tw.shown)}</div>
  {/if}

  {#if ready && actions.length}
    {#if diff.length}
      <LayoutDiff rows={diff} {spaces} />
    {/if}
    <ul class="list" aria-label="Proposed steps">
      {#each actions as a, i (a.id)}
        {@const st = status[a.id]}
        {@const v = verb(a)}
        {@const ic = appIcon(a)}
        <li style="animation-delay:{i * 40}ms">
          <button class="item" class:off={skip[a.id]} role="checkbox" aria-checked={!skip[a.id]} aria-disabled={phase !== 'review'} onclick={() => toggle(a)}>
            <span class="ico">
              {#if ic}<img src={ic} alt="" />{:else}<span class="ph"><Icon name={VERB[v].icon} size={15} stroke={2} /></span>{/if}
            </span>
            <span class="tx">
              <span class="t">{a.title}</span>
              {#if a.reason}<span class="r">{a.reason}</span>{/if}
            </span>
            <span class="tag {v}">{VERB[v].label}</span>
            <span class="ck" class:on={!skip[a.id]} class:ok={st === 'ok'} class:fail={st === 'err'} class:spin={st === 'run'} aria-hidden="true">
              <Icon name={st === 'err' ? 'warning' : 'check'} size={13} stroke={3} />
            </span>
          </button>
        </li>
      {/each}
    </ul>

    <div class="go">
      {#if phase === 'review' || phase === 'applying'}
        {#if closes.length}
          <HoldButton label={doLabel} holdingLabel="Keep holding…" icon="sparkle" tone="accent" full busy={phase === 'applying'} disabled={!selected.length} onconfirm={applyAll} />
          <p class="note">{closeNote}</p>
        {:else}
          <Button variant="filled" icon="sparkle" full loading={phase === 'applying'} disabled={!selected.length} onclick={applyAll}>{doLabel}</Button>
        {/if}
      {:else if phase === 'applied' || phase === 'undoing'}
        <div class="after">
          <p class="done"><Icon name="check-circle" size={16} stroke={2.2} /> {mode === 'list' ? 'Tidied up' : 'All set'}</p>
          <Button variant="tinted" size="sm" icon="history" loading={phase === 'undoing'} onclick={undoAll}>Undo All</Button>
        </div>
      {:else}
        <p class="done muted"><Icon name="history" size={16} stroke={2.2} /> Changes undone</p>
      {/if}
    </div>
  {:else if ready && tw.done}
    <p class="none">Nothing to change.</p>
  {/if}
</section>

<style>
  .plan {
    border-radius: var(--r-card);
    padding: 12px var(--sp-4) var(--sp-4);
    animation: ao-rise-in 320ms var(--ease-out) both;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 -10px 6px 0;
  }
  .spark {
    width: 26px;
    height: 26px;
    flex: none;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .q {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .head :global(.x) {
    width: 44px;
    height: 36px;
    display: grid !important;
    place-items: center;
    color: var(--label-3);
    flex: none;
  }
  .answer {
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
  }
  .answer :global(p) {
    margin: 0 0 0.6em;
  }
  .answer :global(p:last-child) {
    margin-bottom: 0;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 4px 0 2px;
  }
  .shimmer span {
    height: 12px;
    border-radius: 6px;
    background: var(--fill-3);
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--bad);
    font-size: var(--fs-subhead);
  }
  .list {
    list-style: none;
    margin: 12px calc(-1 * var(--sp-4)) 0;
    padding: 0;
    border-top: 0.5px solid var(--separator);
  }
  .list li {
    animation: ao-rise-in 300ms var(--ease-out) both;
  }
  .list li + li .item {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 8px var(--sp-4);
    text-align: left;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .item[aria-disabled='true'] {
    cursor: default;
  }
  .item.off {
    opacity: 0.45;
  }
  .ico {
    flex: none;
    width: 30px;
    height: 30px;
  }
  .ico img,
  .ph {
    width: 30px;
    height: 30px;
    border-radius: 7px;
    display: block;
  }
  .ph {
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    color: var(--label);
  }
  .r {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .tag {
    flex: none;
    padding: 2px 7px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tag.close {
    background: color-mix(in srgb, var(--bad) 14%, transparent);
    color: var(--bad);
  }
  .tag.open,
  .tag.move {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ck {
    width: 22px;
    height: 22px;
    flex: none;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: transparent;
    box-shadow: inset 0 0 0 1.5px var(--label-4, var(--separator));
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .ck.on {
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: none;
  }
  .ck.ok {
    background: var(--good);
  }
  .ck.fail {
    background: var(--warn);
    color: #000;
  }
  .ck.spin {
    animation: ao-pulse 1s ease-in-out infinite;
  }
  .go {
    margin-top: var(--sp-4);
  }
  .note {
    margin: 8px 0 0;
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .after {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .done {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--good);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .done.muted {
    color: var(--label-2);
  }
  .none {
    margin: 8px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
