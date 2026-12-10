<!-- "Am I Protected?": runs the agent's IP / DNS / WebRTC / IPv6 / kill-switch leak test, shows pass/fail rows,
     an AI verdict grounded in the failed checks, and confirmable fixes tailored to what actually failed. --><script lang="ts">
  import { api } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import { md } from '$lib/core/md';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { FixOption, LeakTest } from '../vpn';

  interface Props {
    nonce: number;
    /** fixes for this result (empty = nothing AlwaysOn can change) */
    plan: (r: LeakTest) => FixOption[];
    /** extra grounding for the AI verdict, read once when the test finishes */
    facts: () => Record<string, unknown>;
    onfix: (ids: string[]) => Promise<boolean>;
    onclose: () => void;
  }
  let { nonce, plan, facts, onfix, onclose }: Props = $props();

  const STEPS = ['IP Address', 'DNS', 'WebRTC', 'IPv6', 'Kill Switch'];
  let res = $state<LeakTest | null>(null);
  let err = $state<string | null>(null);
  let verdict = $state('');
  let verdictDone = $state(false);
  let asking = $state(false);
  let fixing = $state(false);
  let options = $state<FixOption[]>([]);
  let want = $state<Record<string, boolean>>({});
  let ctrl: AbortController | null = null;
  let tick = $state(Date.now());

  async function run() {
    ctrl?.abort();
    const my = (ctrl = new AbortController());
    res = null;
    err = null;
    verdict = '';
    verdictDone = false;
    try {
      const r = await api.post<LeakTest>('/vpn/leak-test', undefined, { timeoutMs: 30000, signal: my.signal });
      if (my.signal.aborted) return;
      res = r;
      // plan + facts are read here, once, so live VPN frames can't restart the verdict
      options = plan(r);
      want = Object.fromEntries(options.map((o) => [o.id, true]));
      const failed = r.checks.filter((c) => c.level !== 'pass').map((c) => ({ id: c.id, label: c.label, level: c.level, value: c.value, detail: c.detail }));
      if (!caps.known || caps.has('ai')) {
        asking = true;
        try {
          for await (const piece of ask(
            'Am I protected? Explain each problem in plain words — what it exposes and why it matters for what this PC does (torrents, mining, browsing) — in a short list. If everything passed, give one tip the test can’t check.',
            { topic: 'vpn.protect', title: 'Am I Protected?', data: { ok: r.ok, failed, ip: r.public.ip, isp: r.public.isp, fix: options[0]?.label ?? null, ...facts() } },
            my.signal,
          ))
            verdict += piece;
          verdictDone = true;
        } catch {
          /* the rows already say it */
        } finally {
          asking = false;
        }
      }
    } catch (e) {
      if (!my.signal.aborted) err = (e as Error).message || 'The leak test couldn’t run';
    }
  }

  $effect(() => {
    void nonce;
    run();
    const t = setInterval(() => (tick = Date.now()), 30000);
    return () => {
      ctrl?.abort();
      clearInterval(t);
    };
  });

  const failing = $derived(res?.checks.filter((c) => c.level === 'fail').length ?? 0);
  const warnings = $derived(res?.checks.filter((c) => c.level === 'warn').length ?? 0);
  const chosen = $derived(options.filter((o) => want[o.id]).map((o) => o.id));
  /** plain text of the finished verdict for the one-time screen-reader announcement */
  const spoken = $derived(verdictDone ? verdict.replace(/[*_`#>-]/g, '').replace(/\s+/g, ' ').trim() : '');

  async function fix() {
    if (fixing || !chosen.length) return;
    fixing = true;
    try {
      if (await onfix(chosen)) await run();
    } finally {
      fixing = false;
    }
  }
</script>

<Card class="protect" padding="normal">
  <div class="head">
    <span class="badge" class:good={res?.ok} class:bad={res && failing} class:warn={res && !res.ok && !failing}>
      {#if !res && !err}<Spinner size={14} />{:else}<Icon name="shield" size={15} stroke={2.2} />{/if}
    </span>
    <span class="ttl">
      <span class="q">{err ? 'Leak Test Failed' : !res ? 'Checking for leaks…' : res.ok ? 'You’re Protected' : failing ? 'You’re Not Protected' : 'Mostly Protected'}</span>
      {#if res}
        <span class="meta">
          {res.ok ? `All ${res.checks.length} checks passed` : `${failing ? `${failing} of ${res.checks.length} failed` : ''}${failing && warnings ? ' · ' : ''}${warnings ? `${warnings} to review` : ''}`} · {ago(res.ran_ms, tick)}
        </span>
      {/if}
    </span>
    {#if res || err}
      <Pressable class="x" label="Run again" onclick={run}><Icon name="refresh" size={17} stroke={2.1} /></Pressable>
    {/if}
    <Pressable class="x" label="Dismiss" onclick={() => (ctrl?.abort(), onclose())}><Icon name="close" size={16} stroke={2.2} /></Pressable>
  </div>

  {#if err}
    <p class="err"><Icon name="warning" size={16} stroke={2} /> {err}</p>
    <div class="retry"><Button size="sm" variant="tinted" icon="refresh" onclick={run}>Try Again</Button></div>
  {:else}
    <ul class="rows">
      {#if !res}
        {#each STEPS as s, i (s)}
          <li class="r" style="--i:{i}">
            <span class="st busy"><Spinner size={14} /></span>
            <span class="rt"><span class="rl">{s}</span><Skeleton w={150 - i * 12} h={11} r="5px" /></span>
          </li>
        {/each}
      {:else}
        {#each res.checks as c, i (c.id)}
          <li class="r in" style="--i:{i}">
            <span class="st {c.level}">
              <Icon name={c.level === 'pass' ? 'check' : c.level === 'fail' ? 'close' : 'minus'} size={13} stroke={3} />
            </span>
            <span class="rt">
              <span class="rl">{c.label}<b class="rv {c.level}">{c.value}</b></span>
              <span class="rd">{c.detail}</span>
            </span>
          </li>
        {/each}
      {/if}
    </ul>

    {#if res && (verdict || asking)}
      <!-- streamed text isn't live; the finished verdict is announced once below -->
      <div class="verdict">
        <Icon name="sparkle" size={14} stroke={2.1} />
        {#if verdict}
          <span class="vt">{@html md(verdict)}</span>
        {:else}
          <span class="vt sk"><Skeleton w="92%" h={12} r="5px" /><Skeleton w="64%" h={12} r="5px" /></span>
        {/if}
      </div>
    {/if}
    <p class="sr-only" role="status">{spoken}</p>

    {#if res && options.length}
      <div class="fix">
        <div class="fh" id="fix-h">Fix it</div>
        <div role="group" aria-labelledby="fix-h">
          {#each options as o (o.id)}
            <label class="opt">
              <input type="checkbox" class="sr-only" bind:checked={want[o.id]} onchange={() => haptic('select')} />
              <span class="cb" class:on={want[o.id]} aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>
              <span class="ot"><span>{o.label}</span><small>{o.sub}</small></span>
            </label>
          {/each}
        </div>
        <Button full icon="shield" loading={fixing} disabled={fixing || !chosen.length} onclick={fix}>
          {fixing ? 'Fixing…' : chosen.length > 1 ? `Fix ${chosen.length} Things` : chosen.length ? (options.find((o) => o.id === chosen[0])?.label ?? 'Fix') : 'Choose a Fix'}
        </Button>
      </div>
    {:else if res && !res.ok}
      <p class="none t-footnote">Nothing here can be switched on from your phone — follow the advice above on the PC.</p>
    {/if}
  {/if}
</Card>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: -6px -10px 8px 0;
  }
  .badge {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .badge.good {
    color: var(--good);
    background: var(--good-bg);
  }
  .badge.warn {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .badge.bad {
    color: var(--bad);
    background: var(--bad-bg);
  }
  .ttl {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .q {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .meta {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .head :global(.x) {
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    color: var(--label-3);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .r {
    display: flex;
    gap: 12px;
    padding: 10px 0;
  }
  .r + .r {
    border-top: 0.5px solid var(--separator);
  }
  .r.in {
    animation: rise var(--dur-move) var(--ease-out) both;
    animation-delay: calc(var(--i) * 60ms);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  .st {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    margin-top: 1px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--on-accent);
  }
  .st.busy {
    color: var(--label-3);
  }
  .st.pass {
    background: var(--good);
  }
  .st.fail {
    background: var(--bad);
  }
  .st.warn {
    background: var(--warn);
  }
  .rt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .rl {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .rv {
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .rv.pass {
    color: var(--good);
  }
  .rv.fail {
    color: var(--bad);
  }
  .rv.warn {
    color: var(--warn);
  }
  .rd {
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .verdict {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin-top: var(--sp-2);
    padding: 10px 12px;
    border-radius: var(--r-control);
    background: var(--accent-softer);
    color: var(--label);
    font-size: var(--fs-subhead);
    line-height: 1.4;
  }
  .verdict :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--accent);
  }
  .vt {
    flex: 1;
    min-width: 0;
  }
  .vt.sk {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 2px;
  }
  .verdict :global(p) {
    margin: 0;
  }
  .verdict :global(p + p),
  .verdict :global(p + ul),
  .verdict :global(ul + p) {
    margin-top: 6px;
  }
  .verdict :global(ul) {
    margin: 0;
    padding-left: 18px;
  }
  .verdict :global(li + li) {
    margin-top: 4px;
  }
  .verdict :global(strong) {
    font-weight: var(--w-semibold);
  }
  .fix {
    margin-top: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .fh {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--label-3);
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    text-align: left;
    cursor: pointer;
    border-radius: var(--r-control);
    -webkit-tap-highlight-color: transparent;
  }
  .opt:has(input:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .opt:last-child {
    margin-bottom: var(--sp-2);
  }
  .cb {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    box-shadow: inset 0 0 0 1.5px var(--label-4);
    color: transparent;
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .opt:active .cb {
    transform: scale(0.9);
  }
  .cb.on {
    background: var(--accent);
    box-shadow: none;
    color: var(--on-accent);
  }
  .ot {
    display: flex;
    flex-direction: column;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .ot small {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .none {
    margin: var(--sp-3) 0 0;
    color: var(--label-2);
  }
  .err {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--bad);
    font-size: var(--fs-subhead);
    margin: 0;
  }
  .retry {
    margin-top: var(--sp-3);
  }
  :global([data-motion='reduce']) .r.in {
    animation: none;
  }
</style>
