<!-- "Am I Protected?": runs the agent's IP / DNS / WebRTC / IPv6 / kill-switch leak test, shows pass/fail rows,
     a one-line AI verdict, and a confirmable fix ("Connect now" + kill switch) when anything fails. -->
<script lang="ts">
  import { api } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { caps } from '$lib/core/session.svelte';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import { md } from '$lib/core/md';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { LeakTest } from '../vpn';

  interface Props {
    nonce: number;
    /** e.g. "Zürich · WireGuard" — what "Connect now" will do */
    target: string;
    connected: boolean;
    killSwitch: boolean;
    onfix: (o: { connect: boolean; kill: boolean }) => Promise<boolean>;
    onclose: () => void;
  }
  let { nonce, target, connected, killSwitch, onfix, onclose }: Props = $props();

  const STEPS = ['IP Address', 'DNS', 'WebRTC', 'IPv6', 'Kill Switch'];
  let res = $state<LeakTest | null>(null);
  let err = $state<string | null>(null);
  let verdict = $state('');
  let fixing = $state(false);
  let wantConnect = $state(true);
  let wantKill = $state(true);
  let ctrl: AbortController | null = null;
  let tick = $state(Date.now());

  async function run() {
    ctrl?.abort();
    const my = (ctrl = new AbortController());
    res = null;
    err = null;
    verdict = '';
    try {
      const r = await api.post<LeakTest>('/vpn/leak-test', undefined, { timeoutMs: 30000, signal: my.signal });
      if (my.signal.aborted) return;
      res = r;
      haptic(r.ok ? 'success' : 'warning');
      wantConnect = !connected;
      wantKill = !killSwitch;
      const failed = r.checks.filter((c) => c.level !== 'pass').map((c) => c.label);
      if (!caps.known || caps.has('ai')) {
        try {
          for await (const piece of ask(
            'In one short sentence, am I protected? Mention what leaks, if anything.',
            { topic: 'vpn.protect', title: 'Am I Protected?', data: { ok: r.ok, failed, connected, ip: r.public.ip, isp: r.public.isp } },
            my.signal,
          ))
            verdict += piece;
        } catch {
          /* the rows already say it */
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
  const needConnect = $derived(!!res && !connected);
  const needKill = $derived(!!res && !killSwitch);
  const showFix = $derived(!!res && (needConnect || needKill) && !res.ok);

  async function fix() {
    if (fixing) return;
    fixing = true;
    try {
      if (await onfix({ connect: needConnect && wantConnect, kill: needKill && wantKill })) await run();
    } finally {
      fixing = false;
    }
  }
</script>

<Card class="protect" padding="normal">
  <div class="head">
    <span class="badge" class:good={res?.ok} class:bad={res && !res.ok}>
      {#if !res}<Spinner size={14} />{:else}<Icon name="shield" size={15} stroke={2.2} />{/if}
    </span>
    <span class="ttl">
      <span class="q">{!res ? 'Checking for leaks…' : res.ok ? 'You’re Protected' : failing ? 'You’re Not Protected' : 'Mostly Protected'}</span>
      {#if res}<span class="meta">{res.ok ? 'All 5 checks passed' : `${failing ? `${failing} failed` : ''}${failing && warnings ? ' · ' : ''}${warnings ? `${warnings} to review` : ''}`} · {ago(res.ran_ms, tick)}</span>{/if}
    </span>
    {#if res}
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

    {#if res && verdict}
      <div class="verdict" aria-live="polite"><Icon name="sparkle" size={14} stroke={2.1} /><span>{@html md(verdict)}</span></div>
    {/if}

    {#if showFix}
      <div class="fix">
        <div class="fh">Fix it</div>
        {#if needConnect}
          <Pressable class="opt" haptic="select" onclick={() => (wantConnect = !wantConnect)} label="Connect IPVanish now">
            <span class="cb" class:on={wantConnect}><Icon name="check" size={13} stroke={3} /></span>
            <span class="ot"><span>Connect IPVanish now</span><small>{target}</small></span>
          </Pressable>
        {/if}
        {#if needKill}
          <Pressable class="opt" haptic="select" onclick={() => (wantKill = !wantKill)} label="Turn on the kill switch">
            <span class="cb" class:on={wantKill}><Icon name="check" size={13} stroke={3} /></span>
            <span class="ot"><span>Turn on the kill switch</span><small>Blocks the internet if the tunnel drops</small></span>
          </Pressable>
        {/if}
        <Button full icon="shield" loading={fixing} disabled={fixing || !((needConnect && wantConnect) || (needKill && wantKill))} onclick={fix}>
          {fixing ? 'Securing…' : needConnect && wantConnect ? 'Connect Now' : 'Turn On'}
        </Button>
      </div>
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
  }
  .head :global(.x) {
    width: 40px;
    height: 40px;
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
    color: #fff;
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
  .verdict :global(p) {
    margin: 0;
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
  .fix :global(.opt) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    text-align: left;
  }
  .fix :global(.opt:last-of-type) {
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
