<!--
  Gemini window plan, inline under the search field or the Open Windows header.
  Streams the answer (POST /ai/ask, topic apps.*), then shows what it proposes:
    mode "chips": ProposalChips (tap a safe step to run just that one; dangerous ones ask for a hold)
    mode "list":  a preview list of windows with a checkbox each (Tidy Up), so you can leave one out
  and a single HoldButton to apply everything that's still pending. Nothing runs without a confirm.
-->
<script lang="ts">
  import { ask, runProposed, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import type { WindowInfo } from '$lib/types/desktop';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { iconSrc, plural } from './util';

  interface Props {
    question: string;
    topic: string;
    /** card heading (default: the question) */
    title?: string;
    data?: unknown;
    /** change to re-run */
    nonce: number;
    mode?: 'chips' | 'list';
    windows: WindowInfo[];
    onclose: () => void;
  }
  let { question, topic, title, data, nonce, mode = 'chips', windows, onclose }: Props = $props();

  type St = 'run' | 'ok' | 'err';
  let tw = $state(new Typewriter());
  let error = $state<string | null>(null);
  let actions = $state<ProposedAction[]>([]);
  let status = $state<Record<string, St>>({});
  let skip = $state<Record<string, boolean>>({});
  let applying = $state(false);
  let ctrl: AbortController | null = null;

  async function run(q: string, t: string, d: unknown) {
    ctrl?.abort();
    const my = new AbortController();
    ctrl = my;
    const w = new Typewriter();
    tw = w;
    error = null;
    actions = [];
    status = {};
    skip = {};
    try {
      for await (const piece of ask(q, { topic: t, data: d }, my.signal, { onActions: (a) => !my.signal.aborted && (actions = a) })) w.push(piece);
      if (!my.signal.aborted) haptic('light');
    } catch (e) {
      if (!my.signal.aborted) error = (e as Error).message || 'Gemini is unavailable right now.';
    } finally {
      w.end();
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

  const pending = $derived(actions.filter((a) => status[a.id] !== 'ok' && !skip[a.id]));
  const allDone = $derived(actions.length > 0 && actions.every((a) => status[a.id] === 'ok' || skip[a.id]));
  const winOf = (a: ProposedAction) => windows.find((w) => w.id === Number(a.args?.id));
  const verb = (a: ProposedAction) => (a.action === 'windows.close' ? 'close' : a.action === 'windows.minimize' ? 'minimize' : 'other');
  const holdLabel = $derived.by(() => {
    if (mode === 'list') {
      const c = pending.filter((a) => verb(a) === 'close').length;
      const m = pending.filter((a) => verb(a) === 'minimize').length;
      return `Hold to ${[c && `Close ${c}`, m && `Minimize ${m}`].filter(Boolean).join(' · ') || 'Apply'}`;
    }
    return `Hold to Apply ${plural(pending.length, 'Step')}`;
  });

  async function applyAll() {
    if (applying) return;
    applying = true;
    let failed = 0;
    for (const a of pending) {
      status[a.id] = 'run';
      try {
        await runProposed(a);
        status[a.id] = 'ok';
      } catch {
        status[a.id] = 'err';
        failed++;
      }
    }
    applying = false;
    if (failed) {
      haptic('warning');
      toast.warning(`${plural(failed, 'step')} didn’t go through`, { detail: 'Tap a step to retry it.' });
    } else {
      haptic('success');
      toast.success(mode === 'list' ? 'Tidied up' : 'Done', { icon: 'sparkle' });
    }
  }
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
    {#if tw.done && actions.length}
      {#if mode === 'list'}
        <ul class="list" aria-label="Proposed changes">
          {#each actions as a, i (a.id)}
            {@const w = winOf(a)}
            {@const st = status[a.id]}
            <li style="animation-delay:{i * 45}ms">
              <button
                class="item"
                class:off={skip[a.id]}
                role="checkbox"
                aria-checked={!skip[a.id]}
                disabled={st === 'ok' || st === 'run' || applying}
                onclick={() => {
                  haptic('select');
                  skip[a.id] = !skip[a.id];
                }}
              >
                {#if w}<img src={iconSrc(w.icon_url, 48)} alt="" />{:else}<span class="ph"><Icon name="window" size={16} /></span>{/if}
                <span class="tx">
                  <span class="t">{a.title}</span>
                  {#if a.reason}<span class="r">{a.reason}</span>{/if}
                </span>
                <span class="tag" class:bad={verb(a) === 'close'}>{verb(a) === 'close' ? 'Close' : verb(a) === 'minimize' ? 'Minimize' : ''}</span>
                <span class="ck" class:on={!skip[a.id]} class:ok={st === 'ok'} class:fail={st === 'err'} aria-hidden="true">
                  <Icon name={st === 'err' ? 'refresh' : 'check'} size={13} stroke={3} />
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <ProposalChips {actions} bind:status class="chips" />
      {/if}
      {#if !allDone && (mode === 'list' || pending.length > 1)}
        <div class="go">
          <HoldButton label={holdLabel} holdingLabel="Keep holding…" icon={pending.some((a) => a.dangerous) ? 'warning' : 'sparkle'} tone={pending.some((a) => a.dangerous) ? 'bad' : 'accent'} busy={applying} disabled={!pending.length} onconfirm={applyAll} />
        </div>
      {:else if allDone}
        <p class="done"><Icon name="check-circle" size={16} stroke={2.2} /> All set</p>
      {/if}
    {/if}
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
  .item.off {
    opacity: 0.45;
  }
  .item img,
  .ph {
    width: 30px;
    height: 30px;
    border-radius: 7px;
    flex: none;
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
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .tag.bad {
    color: var(--bad);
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
  .plan :global(.chips) {
    margin-top: 12px;
  }
  .go {
    margin-top: var(--sp-4);
  }
  .done {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 12px 0 0;
    color: var(--good);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
</style>
