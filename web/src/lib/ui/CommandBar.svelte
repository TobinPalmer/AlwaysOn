<!--
  Spotlight-style command bar (mounted once in App; open with overlays.openCommand()).
  Type to jump to pages / run quick actions locally; press return to ask the assistant, which can
  propose actions shown as chips. Dangerous actions need a hold to confirm.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { overlays } from '$lib/core/overlays.svelte';
  import { command, runProposed, type ProposedAction } from '$lib/core/ai';
  import { listActions, runAction } from '$lib/core/actions';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { portal } from '$lib/core/motion';
  import { md } from '$lib/core/md';
  import { ROUTES } from '$lib/router/routes';
  import { nav } from '$lib/router/router.svelte';
  import type { ActionSpec } from '$lib/types/core';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import HoldButton from './HoldButton.svelte';

  const RECENTS_KEY = 'ao.cmd-recents';
  const SUGGESTIONS = ["What's using my CPU?", 'Lock my PC', 'Pause the miner', 'Turn the volume down', 'Any updates pending?'];

  let q = $state('');
  let input = $state<HTMLInputElement>();
  let specs = $state<ActionSpec[]>([]);
  let busy = $state(false);
  let reply = $state<string | null>(null);
  let proposed = $state<ProposedAction[]>([]);
  let confirming = $state<ProposedAction | null>(null);
  let doneIds = $state<Record<string, 'ok' | 'err' | 'run'>>({});
  let error = $state<string | null>(null);
  let recents = $state<string[]>(load());
  let ctrl: AbortController | null = null;
  let closing = $state(false);

  function load(): string[] {
    try {
      return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
    } catch {
      return [];
    }
  }

  const isOpen = $derived(overlays.command.open);
  $effect(() => {
    if (isOpen) {
      closing = false;
      q = overlays.command.query;
      reply = null;
      proposed = [];
      error = null;
      doneIds = {};
      confirming = null;
      tick().then(() => input?.focus());
      listActions()
        .then((a) => (specs = a))
        .catch(() => {});
    }
  });

  function close() {
    ctrl?.abort();
    closing = true;
    input?.blur();
    setTimeout(() => {
      overlays.closeCommand();
      closing = false;
    }, 180);
  }

  const norm = (s: string) => s.toLowerCase().normalize('NFKD');
  const pages = $derived.by(() => {
    const n = norm(q.trim());
    if (!n) return [];
    return ROUTES.filter((r) => !r.public && (!r.cap || !caps.known || caps.has(r.cap)))
      .filter((r) => norm(r.title).includes(n) || norm(r.summary ?? '').includes(n))
      .slice(0, 4);
  });
  const actions = $derived.by(() => {
    const n = norm(q.trim());
    if (!n) return [];
    return specs.filter((a) => (!a.args || Object.keys(a.args).length === 0) && norm(a.title).includes(n)).slice(0, 4);
  });

  async function submit(text = q) {
    const t = text.trim();
    if (!t || busy) return;
    q = t;
    haptic('tick');
    recents = [t, ...recents.filter((r) => r !== t)].slice(0, 5);
    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
    } catch {
      /* ignore */
    }
    busy = true;
    reply = null;
    proposed = [];
    error = null;
    ctrl?.abort();
    ctrl = new AbortController();
    try {
      const r = await command(t, ctrl.signal);
      reply = r.reply ?? null;
      // already-executed safe actions show as completed chips ahead of the ones needing a tap
      proposed = [...r.ran.map((x) => ({ id: x.id, action: '', title: x.title ?? 'Done', proposal_id: x.id })), ...r.actions];
      for (const ran of r.ran) doneIds[ran.id] = ran.ok ? 'ok' : 'err';
      haptic(proposed.length ? 'light' : 'success');
    } catch (e) {
      if (!ctrl.signal.aborted) error = (e as Error).message || 'The assistant is unavailable.';
    } finally {
      busy = false;
    }
  }

  async function run(a: ProposedAction | ActionSpec) {
    if ((a as ProposedAction).dangerous && confirming?.id !== a.id) {
      confirming = a as ProposedAction;
      haptic('warning');
      return;
    }
    doneIds[a.id] = 'run';
    try {
      if ('action' in a) await runProposed(a);
      else await runAction(a.id, {}, { silent: true });
      doneIds[a.id] = 'ok';
      haptic('success');
      confirming = null;
    } catch (e) {
      doneIds[a.id] = 'err';
      haptic('error');
      error = (e as Error).message;
    }
  }

  function go(path: string) {
    close();
    setTimeout(() => nav.push(path), 120);
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') close();
  }
</script>

{#if isOpen}
  <div class="cmd" class:closing use:portal role="dialog" aria-modal="true" aria-label="Command" tabindex="-1" onkeydown={key}>
    <button class="scrim" aria-label="Close" onclick={close}></button>
    <div class="panel">
      <form
        class="bar material"
        onsubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <span class="lead">
          {#if busy}<Spinner size={18} />{:else}<Icon name="sparkle" size={20} stroke={2} />{/if}
        </span>
        <input
          bind:this={input}
          bind:value={q}
          placeholder="Ask or search your PC"
          enterkeyhint="go"
          autocomplete="off"
          autocapitalize="sentences"
          spellcheck="false"
          aria-label="Command"
        />
        {#if q}
          <button type="button" class="clr" aria-label="Clear" onclick={() => { q = ''; reply = null; proposed = []; input?.focus(); }}>
            <Icon name="close" size={11} stroke={3} />
          </button>
        {/if}
      </form>
      <button class="cancel" onclick={close}>Cancel</button>

      <div class="results">
        {#if reply || proposed.length || error || busy}
          <section class="card material ai">
            {#if busy && !reply}
              <div class="think"><span></span><span></span><span></span></div>
            {/if}
            {#if reply}<div class="reply">{@html md(reply)}</div>{/if}
            {#if error}<p class="err"><Icon name="warning" size={15} stroke={2.2} />{error}</p>{/if}
            {#if proposed.length}
              <div class="chips">
                {#each proposed as a (a.id + JSON.stringify(a.args ?? {}))}
                  {@const st = doneIds[a.id]}
                  <button class="chip" class:danger={a.dangerous} class:ok={st === 'ok'} disabled={st === 'run' || st === 'ok'} onclick={() => run(a)}>
                    {#if st === 'run'}<Spinner size={14} />{:else if st === 'ok'}<Icon name="check" size={15} stroke={2.6} />{:else if a.dangerous}<Icon
                        name="warning"
                        size={15}
                        stroke={2.2}
                      />{:else}<Icon name="bolt" size={15} stroke={2.2} />{/if}
                    <span>{a.title}</span>
                  </button>
                {/each}
              </div>
              {#if confirming}
                <div class="confirm">
                  <HoldButton label="Hold to {confirming.title}" icon="warning" onconfirm={() => run(confirming!)} />
                </div>
              {/if}
            {/if}
          </section>
        {/if}

        {#if q.trim() && !reply && !busy}
          <section class="card material list">
            <button class="row" onclick={() => submit()}>
              <span class="ric accent"><Icon name="sparkle" size={17} stroke={2} /></span>
              <span class="rt">Ask “{q.trim()}”</span>
              <Icon name="arrow-up-circle" size={20} stroke={1.8} />
            </button>
            {#each actions as a (a.id)}
              <button class="row" onclick={() => run(a)}>
                <span class="ric"><Icon name="bolt" size={17} stroke={2} /></span>
                <span class="rt">{a.title}</span>
                <span class="rk">{doneIds[a.id] === 'ok' ? 'Done' : 'Action'}</span>
              </button>
            {/each}
            {#each pages as p (p.path)}
              <button class="row" onclick={() => go(p.path)}>
                <span class="ric"><Icon name={p.icon} size={17} stroke={2} /></span>
                <span class="rt">{p.title}</span>
                <span class="rk">Page</span>
              </button>
            {/each}
          </section>
        {:else if !q.trim()}
          <section class="sugg">
            <h3 class="t-eyebrow">{recents.length ? 'Recent' : 'Try'}</h3>
            <div class="chips">
              {#each recents.length ? recents : SUGGESTIONS as s (s)}
                <button class="chip ghost" onclick={() => submit(s)}>{s}</button>
              {/each}
            </div>
          </section>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .cmd {
    position: fixed;
    inset: 0;
    z-index: var(--z-command);
  }
  .scrim {
    position: absolute;
    inset: 0;
    width: 100%;
    background: var(--scrim);
    -webkit-backdrop-filter: blur(18px) saturate(1.4);
    backdrop-filter: blur(18px) saturate(1.4);
    animation: ao-fade-in var(--dur-ui) var(--ease-out);
  }
  .panel {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 12px;
    padding: calc(var(--safe-top) + 10px) var(--margin-r) 0 var(--margin);
    max-width: 640px;
    margin: 0 auto;
    animation: drop var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  .closing .panel {
    animation: lift-out 180ms var(--ease-exit) both;
  }
  .closing .scrim {
    animation: fade-out 180ms var(--ease-exit) both;
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(calc(-24px * var(--dur-move))) scale(calc(1 - 0.03 * var(--dur-move)));
    }
  }
  @keyframes lift-out {
    to {
      opacity: 0;
      transform: translateY(calc(-12px * var(--dur-move)));
    }
  }
  @keyframes fade-out {
    to {
      opacity: 0;
    }
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 50px;
    padding: 0 10px 0 14px;
    border-radius: 16px;
    box-shadow: var(--shadow-float);
  }
  .lead {
    display: grid;
    place-items: center;
    color: var(--accent);
    width: 22px;
  }
  .bar input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: 0;
    background: none;
    color: var(--label);
    font-size: 18px;
  }
  .bar input::placeholder {
    color: var(--label-3);
  }
  .clr {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--label-3);
    color: var(--bg);
  }
  .cancel {
    color: var(--accent);
    font-size: var(--fs-body);
    height: 44px;
  }
  .results {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: calc(100dvh - var(--safe-top) - 90px);
    overflow-y: auto;
    padding-bottom: 24px;
  }
  .card {
    border-radius: 18px;
    box-shadow: var(--shadow-float);
    overflow: hidden;
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .ai {
    padding: 14px 16px;
  }
  .reply {
    font-size: var(--fs-body);
    line-height: 1.45;
  }
  .reply :global(p + p) {
    margin-top: 0.6em;
  }
  .reply :global(strong) {
    font-weight: var(--w-semibold);
  }
  .think {
    display: flex;
    gap: 5px;
    padding: 6px 0;
  }
  .think span {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--label-3);
    animation: ao-pulse 1.1s var(--ease-in-out) infinite;
  }
  .think span:nth-child(2) { animation-delay: 0.15s; }
  .think span:nth-child(3) { animation-delay: 0.3s; }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--warn);
    font-size: var(--fs-subhead);
    margin-top: 6px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .sugg .chips {
    margin-top: 8px;
  }
  .sugg {
    padding: 10px 2px;
    animation: ao-fade-in 300ms var(--ease-out) 80ms both;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-spring-press) var(--spring-press), background-color var(--dur-ui) var(--ease-out);
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip.danger {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .chip.ok {
    background: var(--good-bg);
    color: var(--good);
  }
  .chip.ghost {
    background: var(--material-solid);
    color: var(--label);
    font-weight: var(--w-regular);
    box-shadow: inset 0 0 0 0.5px var(--hairline);
  }
  .confirm {
    margin-top: 12px;
    animation: ao-rise-in 300ms var(--ease-out) both;
  }
  .row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 50px;
    padding: 0 16px;
    text-align: left;
    color: var(--label-3);
  }
  .row + .row {
    border-top: 0.5px solid var(--separator);
  }
  .row:active {
    background: var(--fill);
  }
  .ric {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label-2);
    flex-shrink: 0;
  }
  .ric.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .rt {
    flex: 1;
    min-width: 0;
    color: var(--label);
    font-size: var(--fs-body);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rk {
    font-size: var(--fs-footnote);
  }
</style>
