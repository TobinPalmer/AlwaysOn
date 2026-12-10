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
  import ProcTile from './ProcTile.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import { fadeIn } from './transitions';
  import type { Display } from './displays.svelte.js';
  import { iconSrc, plural, sameApp, shortApp } from './util';
  import { unsaved } from './WindowRow.svelte';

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
    /** the PC's displays (with the workspace each shows): "Display 2" in the summary / checks */
    displays?: Display[];
  }
  let { question, topic, title, data, nonce, mode = 'chips', windows, spaces = null, apps = null, onhide, onclose, displays = [] }: Props = $props();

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
      for await (const piece of ask(q, { topic: t, data: d }, my.signal, {
        onActions: (a) => {
          if (my.signal.aborted) return;
          actions = a;
          // closing a window with unsaved work is opt-in: start those rows unchecked
          for (const x of a) if (dirtyClose(x) && !(x.id in skip)) skip[x.id] = true;
        },
      }))
        w.push(piece);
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
  type Verb = 'close' | 'minimize' | 'move' | 'open' | 'show' | 'pause' | 'switch' | 'other';
  const verb = (a: ProposedAction): Verb =>
    a.action === 'windows.close'
      ? 'close'
      : a.action === 'windows.minimize'
        ? 'minimize'
        : a.action === 'windows.move'
          ? 'move'
          : a.action === 'apps.launch'
            ? 'open'
            : a.action === 'windows.focus' || a.action === 'windows.restore'
              ? 'show'
              : a.action === 'miner.pause' || a.action === 'miner.stop'
                ? 'pause'
                : a.action === 'glazewm.focus_workspace'
                  ? 'switch'
                  : 'other';
  const VERB: Record<Verb, { label: string; icon: IconName }> = {
    close: { label: 'Close', icon: 'close' },
    minimize: { label: 'Minimize', icon: 'minimize' },
    move: { label: 'Move', icon: 'sidebar' },
    open: { label: 'Open', icon: 'external' },
    show: { label: 'Show', icon: 'window' },
    pause: { label: 'Pause', icon: 'pause' },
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
  /** a close aimed at a window whose title carries an unsaved marker ("*todo.txt - Notepad") */
  function dirtyClose(a: ProposedAction) {
    if (verb(a) !== 'close') return false;
    const w = winOf(a);
    return !!w && unsaved(w.title);
  }
  const dirtyCloses = $derived(closes.filter(dirtyClose));
  // every plan gets a before → after map; a plan that changes no workspace (pause the miner)
  // shows the current desk unchanged
  const showDiff = $derived(!!spaces?.length);
  const diff = $derived.by(() => {
    if (!showDiff || phase !== 'review') return [];
    const rows = planDiff(windows, spaces, selected, apps);
    if (rows.length) return rows;
    const cur = spaces?.find((s) => s.focused)?.name;
    return cur ? planDiff(windows, spaces, [{ id: '_', action: 'glazewm.focus_workspace', title: '', args: { name: cur } } as unknown as ProposedAction], apps) : [];
  });
  const ready = $derived(ended && !error);

  /** row title: the app (Tidy says what happens once, in the subtitle) */
  const named = (a: ProposedAction) => {
    const v = verb(a);
    return v !== 'pause' && v !== 'switch' && v !== 'other';
  };
  function phrase(a: ProposedAction): string {
    const v = verb(a);
    if (v === 'move') return `Move to workspace ${targetWs(a)}`;
    if (v === 'open') return targetWs(a) ? `Open on workspace ${targetWs(a)}` : 'Open';
    if (v === 'show') return 'Restore';
    return VERB[v].label;
  }
  /** the step's reason minus what the title / verb already say */
  function why(a: ProposedAction): string {
    let r = (a.reason ?? '').trim();
    if (dirtyClose(a)) r = r.replace(/^unsaved changes\s*·?\s*/i, '');
    if (verb(a) === 'open' && /^(opens )?on workspace/i.test(r)) r = '';
    if (named(a) && r === winOf(a)?.title) r = '';
    return r;
  }

  // ------------------------------------------------------------------ narrative ↔ steps
  // Gemini's prose and its steps come from the same answer but can still disagree ("Discord on the
  // second monitor" while the step leaves it minimized on workspace 4). The steps are what runs and
  // what the diagram shows, so they win: the prose is checked against them, and when it claims
  // something they don't do (or the user has edited the selection) a summary written from the
  // selected steps replaces it.
  const nameOf = (a: ProposedAction) => {
    const w = winOf(a);
    if (w) return w.app;
    if (verb(a) === 'open') return String(a.args?.name ?? apps?.find((x) => x.id === a.args?.id)?.name ?? a.title.replace(/^Open\s+/, ''));
    if (verb(a) === 'pause') return 'the miner';
    return a.title.replace(/^\S+\s+/, '').replace(/\s+(?:to|on)\s+workspace.*$/i, '');
  };
  const procOf = (a: ProposedAction) => (verb(a) === 'pause' ? String(a.args?.name ?? 'bzminer') : null);
  /** display index a workspace is on (only known for workspaces currently shown) */
  const displayOf = (ws: string) => (displays.length > 1 ? displays.find((d) => d.workspace === ws)?.index : undefined);
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const targetWs = (a: ProposedAction) => String(a.args?.workspace ?? (verb(a) === 'open' ? (spaces?.find((s) => s.focused)?.name ?? '') : ''));

  /** after the selected steps run: is this window minimized? */
  function endsMinimized(id: number, sel: ProposedAction[]): boolean {
    let min = !!windows.find((w) => w.id === id)?.minimized;
    for (const a of sel) {
      if (Number(a.args?.id) !== id) continue;
      if (verb(a) === 'minimize') min = true;
      else if (verb(a) === 'show') min = false;
    }
    return min;
  }

  /** Plain-language summary of exactly what the selected steps do. */
  function summarize(sel: ProposedAction[]): string {
    const of = (v: Verb) => sel.filter((a) => verb(a) === v);
    const on = (ws: string) => {
      const d = displayOf(ws);
      return d != null ? ` (Display ${d + 1})` : '';
    };
    const parts: string[] = [];
    const shows = new Set(of('show').map((a) => Number(a.args?.id)));
    for (const a of of('open')) parts.push(`**${shortApp(nameOf(a))} opens on workspace ${targetWs(a)}**${on(targetWs(a))}`);
    for (const a of of('move')) {
      const id = Number(a.args?.id);
      const ws = targetWs(a);
      const tail = shows.has(id) ? ' and is restored there' : endsMinimized(id, sel) ? ', staying minimized' : '';
      parts.push(`**${shortApp(nameOf(a))} moves to workspace ${ws}**${on(ws)}${tail}`);
      shows.delete(id);
    }
    for (const id of shows) {
      const w = windows.find((x) => x.id === id);
      if (w) parts.push(`**${shortApp(w.app)} ${w.minimized ? 'is restored' : 'comes to the front'}**`);
    }
    const mins = of('minimize').map((a) => shortApp(nameOf(a)));
    if (mins.length) parts.push(`**${list(mins)} ${mins.length === 1 ? 'is' : 'are'} minimized**`);
    const cls = of('close').map((a) => shortApp(nameOf(a)));
    if (cls.length) parts.push(`**${list(cls)} ${cls.length === 1 ? 'closes' : 'close'}**`);
    if (of('pause').length) parts.push(`**the miner pauses** until you undo`);
    const sw = of('switch')[0];
    if (sw) parts.push(`you end up on **workspace ${String(sw.args?.name)}**${on(String(sw.args?.name))}`);
    for (const a of of('other')) parts.push(a.title.replace(/^./, (c) => c.toLowerCase()));
    if (!parts.length) return 'Nothing selected.';
    const s = list(parts);
    return s.replace(/^(\**)(.)/, (_, b: string, c: string) => b + c.toUpperCase()) + '.';
  }

  /** Claims in the prose that the selected steps contradict (empty = consistent). */
  function conflicts(text: string, sel: ProposedAction[]): string[] {
    const out: string[] = [];
    const plain = text.replace(/[*_`]/g, '');
    const sentences = plain.split(/(?<=[.!?])\s+|\n+/);
    const named = [...new Set(sel.map((a) => nameOf(a)).filter((n) => n && n !== 'the miner'))];
    const alias = (n: string) => [n, shortApp(n), n.replace(/ Studio$/, '')].map((x) => x.toLowerCase());
    /** the part of a sentence about `app`: from its name up to the next app named (or the end) */
    const clauseFor = (s: string, app: string): string | null => {
      const low = s.toLowerCase();
      const at = Math.min(...alias(app).map((x) => low.indexOf(x)).filter((i) => i >= 0));
      if (!Number.isFinite(at)) return null;
      const next = named
        .filter((n) => n !== app)
        .flatMap(alias)
        .map((x) => low.indexOf(x, at + 1))
        .filter((i) => i > at);
      return low.slice(at, next.length ? Math.min(...next) : undefined);
    };
    const claimedDisplay = (c: string): number | null => {
      const m = c.match(/\b(?:display|monitor|screen)\s+(\d)\b/);
      if (m) return Number(m[1]) - 1;
      if (/\b(second|2nd|other|secondary|right|left)\s+(?:monitor|display|screen)\b/.test(c)) return 1;
      if (/\b(main|primary|first)\s+(?:monitor|display|screen)\b/.test(c)) return 0;
      return null;
    };
    for (const a of sel) {
      const v = verb(a);
      if (v !== 'move' && v !== 'open') continue;
      const app = nameOf(a);
      const ws = targetWs(a);
      for (const s of sentences) {
        const c = clauseFor(s, app);
        if (!c) continue;
        const wsClaim = c.match(/\bworkspace\s+(\d+)\b/);
        if (wsClaim && ws && wsClaim[1] !== ws) out.push(`${app}: says workspace ${wsClaim[1]}, step uses ${ws}`);
        const dc = claimedDisplay(c);
        const real = ws ? displayOf(ws) : undefined;
        if (dc != null && real != null && dc !== real) out.push(`${app}: says display ${dc + 1}, workspace ${ws} is on display ${real + 1}`);
        const visible = dc != null || /\b(visible|readable|on screen|in view|up front)\b/.test(c);
        if (visible && v === 'move' && endsMinimized(Number(a.args?.id), sel)) out.push(`${app}: described as on screen but stays minimized`);
      }
    }
    // "I'll close X" for a window no selected step closes
    const closing = new Set(sel.filter((a) => verb(a) === 'close').map((a) => nameOf(a).toLowerCase()));
    for (const s of sentences) {
      const low = s.toLowerCase();
      const i = low.search(/\bclos(?:e|es|ing)\b/);
      if (i < 0) continue;
      for (const w of windows) if (alias(w.app).some((x) => low.indexOf(x, i) > i) && !closing.has(w.app.toLowerCase())) out.push(`says ${w.app} closes, no step does`);
    }
    // advice to go do something elsewhere while a step here does it ("pause it from the Miner tab")
    if (/\bfrom the \w+ (?:tab|page)\b/i.test(plain) && sel.some((a) => verb(a) === 'pause')) out.push('points elsewhere for a step the plan already runs');
    // promises a pause the selection doesn't include
    if (/\bpaus(?:e|ing)\b/i.test(plain) && /\bminer\b/i.test(plain) && !sel.some((a) => verb(a) === 'pause') && actions.some((a) => verb(a) === 'pause')) out.push('says the miner pauses, step is off');
    return [...new Set(out)];
  }

  const edited = $derived(actions.some((a) => skip[a.id]));
  const issues = $derived(ready && actions.length ? conflicts(tw.shown, selected) : []);
  /** show the step-derived summary instead of Gemini's prose */
  const useSummary = $derived(ready && actions.length > 0 && tw.done && (edited || issues.length > 0));
  const summary = $derived(useSummary ? summarize(selected) : '');
  $effect(() => {
    if (import.meta.env.DEV && issues.length) console.warn('[apps plan] narrative disagrees with its steps — showing a summary of the steps instead:', issues);
  });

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
      else if (v === 'show' && was(id)?.minimized) jobs.push(api.post(`/windows/${id}/minimize`));
      else if (v === 'pause') jobs.push(api.post('/miner/resume'));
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

<section class="plan surface" class:rm={settings.reducedMotion} aria-label="Gemini">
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
  {:else if useSummary}
    <div class="answer selectable" aria-live="polite" in:fadeIn={{ duration: 220 }}>
      {@html md(summary)}
      <p class="src">
        <Icon name="check-circle" size={12} stroke={2.2} />
        {edited ? 'Summary of the steps you kept' : 'Written from the steps below so it matches the preview'}
      </p>
    </div>
  {:else}
    <div class="answer selectable" class:typing={!tw.done} aria-live="polite">{@html md(tw.shown)}</div>
  {/if}

  {#if !ended && !error}
    <!-- placeholder for the map + steps while Gemini is still writing: no half-built rows -->
    <div class="skel" aria-hidden="true">
      {#if spaces?.length}
        <div class="skel-map"><span></span><i></i><span></span></div>
      {/if}
      {#each [0, 1, 2] as i (i)}
        <div class="skel-row" style="--d:{i * 120}ms"><span class="sq"></span><span class="ln"><b style="width:{44 - i * 6}%"></b><b style="width:{68 - i * 9}%"></b></span><span class="dot"></span></div>
      {/each}
    </div>
  {/if}

  {#if ready && actions.length}
    {#if diff.length}
      <LayoutDiff rows={diff} {spaces} {displays} />
    {/if}
    <ul class="list" aria-label="Proposed steps">
      {#each actions as a, i (a.id)}
        {@const st = status[a.id]}
        {@const v = verb(a)}
        {@const ic = appIcon(a)}
        {@const proc = procOf(a)}
        {@const dirty = dirtyClose(a)}
        {@const r = why(a)}
        <li style="animation-delay:{i * 40}ms">
          <button class="item" class:off={skip[a.id]} role="checkbox" aria-checked={!skip[a.id]} aria-disabled={phase !== 'review'} onclick={() => toggle(a)}>
            <span class="ico">
              {#if proc}<ProcTile name={proc} />{:else if ic}<img src={ic} alt="" />{:else}<span class="ph"><Icon name={VERB[v].icon} size={15} stroke={2} /></span>{/if}
            </span>
            <span class="tx">
              <span class="t">{named(a) ? shortApp(nameOf(a)) : a.title}</span>
              <span class="r">
                {#if named(a)}<b class="vb {v}">{phrase(a)}</b>{/if}{#if dirty}<span class="dirty"><Icon name="warning" size={11} stroke={2.4} />Unsaved changes</span>{/if}{#if r}<span class="why">{r}</span>{/if}
              </span>
            </span>
            <span class="ck" class:on={!skip[a.id]} class:ok={st === 'ok'} class:fail={st === 'err'} class:spin={st === 'run'} aria-hidden="true">
              <Icon name={st === 'err' ? 'warning' : 'check'} size={13} stroke={3} />
            </span>
          </button>
        </li>
      {/each}
    </ul>

    <div class="go">
      {#if phase === 'review' || phase === 'applying'}
        {#if dirtyCloses.length}
          <p class="warnbox" role="alert">
            <Icon name="warning" size={15} stroke={2.2} />
            <span><b>{list(dirtyCloses.map((a) => shortApp(nameOf(a))))}, unsaved changes.</b> Closing asks to save on the PC — if nobody answers, the changes may be lost.</span>
          </p>
        {/if}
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
  .r > * + *::before {
    content: ' · ';
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .vb {
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .vb.close {
    color: var(--bad);
  }
  .vb.open,
  .vb.move,
  .vb.show {
    color: var(--accent);
  }
  .dirty {
    font-weight: var(--w-semibold);
    color: var(--warn);
  }
  :global([data-theme='light']) .dirty {
    color: color-mix(in srgb, var(--warn) 70%, #000);
  }
  .dirty :global(svg) {
    display: inline-block;
    vertical-align: -1px;
    margin-right: 3px;
  }
  /* generating: map + step placeholders */
  .skel {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
  }
  .skel-map {
    display: grid;
    grid-template-columns: 1fr 16px 1fr;
    gap: 6px;
    padding: 10px;
    margin-bottom: 6px;
    border-radius: 14px;
    background: var(--fill-4, var(--fill-3));
  }
  .skel-map span {
    aspect-ratio: 16 / 9;
    border-radius: 6px;
    background: var(--fill-3);
    animation: ao-pulse 1.4s ease-in-out infinite;
  }
  .skel-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    animation: ao-pulse 1.4s ease-in-out var(--d) infinite;
  }
  .skel-row + .skel-row {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .skel-row .sq {
    width: 30px;
    height: 30px;
    border-radius: 7px;
    background: var(--fill-3);
    flex: none;
  }
  .skel-row .ln {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .skel-row b {
    display: block;
    height: 10px;
    border-radius: 5px;
    background: var(--fill-3);
  }
  .skel-row .dot {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1.5px var(--fill-2);
    flex: none;
  }
  .warnbox {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 0 0 10px;
    padding: 10px 12px;
    border-radius: 12px;
    background: color-mix(in srgb, var(--warn) 14%, transparent);
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label);
  }
  .warnbox > :global(svg) {
    flex: none;
    margin-top: 1px;
    color: var(--warn);
  }
  .warnbox b {
    font-weight: var(--w-semibold);
  }
  .src {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 6px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  /* Reduce Motion: the card and its rows fade in instead of rising */
  .plan.rm,
  .plan.rm .list li {
    animation-name: ao-fade-in;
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
  /* action footer pinned above the floating tab bar (which already includes the safe area) */
  .go {
    position: sticky;
    bottom: calc(var(--tabbar-inset) + 8px);
    z-index: 2;
    margin: 0 calc(-1 * var(--sp-4)) calc(-1 * var(--sp-4));
    padding: 12px var(--sp-4) var(--sp-4);
    border-radius: 0 0 var(--r-card) var(--r-card);
    background: var(--material-thick);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    backdrop-filter: blur(20px) saturate(1.6);
    box-shadow: inset 0 0.5px 0 var(--separator);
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
