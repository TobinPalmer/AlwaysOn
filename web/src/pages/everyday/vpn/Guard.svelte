<!-- Lockout protection. A change that can cut this phone off from the PC (Tailscale off while connected through
     it, an exit node, the kill switch, a new public IP) is confirmed with a hold, then sent with `revert_after_s`
     so the PC undoes it by itself unless the phone comes back and keeps it — the "Keep these display settings?"
     countdown, run on the PC. A Keep tapped while the connection is down is sent the moment it's back. --><script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { api, ApiError } from '$lib/core/api';
  import { hub } from '$lib/core/live.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { REVERT_S, type GuardAsk, type GuardKind, type PendingRevert, type RevertTicket, type Route } from '../vpn';

  interface Props {
    /** "Zephyrus" */
    pc: string;
    /** how this phone reaches the PC right now */
    route: Route;
    /** the address this session talks to, shown as the reason ("zephyrus.tail4c2e.ts.net") */
    host: string;
    /** a pending change was kept or undone — reload what it touched */
    onsettled?: (kind: GuardKind, kept: boolean) => void;
  }
  let { pc, route, host, onsettled }: Props = $props();

  // ------------------------------------------------------------------ confirm (hold)
  let ask = $state<GuardAsk | null>(null);
  let confirmOpen = $state(false);
  let safety = $state(true);
  let running = $state(false);
  let settle: ((ok: boolean) => void) | null = null;

  /** Ask before a risky change; resolves true once it was made, false when cancelled or it failed. */
  export function confirm(a: GuardAsk): Promise<boolean> {
    settle?.(false);
    ask = a;
    safety = true;
    confirmOpen = true;
    haptic('warning');
    return new Promise((res) => (settle = res));
  }
  function resolve(ok: boolean) {
    const s = settle;
    settle = null;
    s?.(ok);
  }
  // dismissing the sheet any other way (swipe, scrim, ✕, Cancel) cancels
  $effect(() => {
    if (!confirmOpen && !running) untrack(() => resolve(false));
  });

  async function go() {
    const a = ask;
    if (!a || running) return;
    running = true;
    try {
      const r = await a.run(safety ? REVERT_S : null);
      if (r === false) {
        resolve(false);
        confirmOpen = false;
        return;
      }
      resolve(true);
      confirmOpen = false;
      const tickets = r.filter((t): t is RevertTicket => !!t.revert_token && !!t.revert_at_ms);
      if (tickets.length) start({ tokens: tickets.map((t) => t.revert_token), kind: a.kind, done: a.done, undo: a.undo, undone: a.undone, from: Date.now(), at: Math.min(...tickets.map((t) => t.revert_at_ms)) });
      else if (safety) toast.show(`${a.done}. This PC can’t undo it automatically — update AlwaysOn on ${pc} for the safety net.`, { icon: 'info' });
    } finally {
      running = false;
    }
  }

  const via = $derived(route === 'tailscale' ? 'Tailscale' : route === 'internet' ? 'the Internet' : route === 'lan' ? 'Wi-Fi' : 'this PC');
  const revertAt = $derived(timeOfDay(Date.now() + REVERT_S * 1000));

  // ------------------------------------------------------------------ keep (countdown)
  interface Pending {
    tokens: string[];
    kind: GuardKind;
    done: string;
    undo: string;
    undone: string;
    from: number;
    at: number;
    /** Keep was tapped while the PC was unreachable — send it on reconnect */
    queued?: boolean;
  }
  const KEY = 'ao.vpn.revert';
  let pend = $state<Pending | null>(null);
  let keepOpen = $state(false);
  let phase = $state<'wait' | 'keeping' | 'reverting' | 'reverted'>('wait');
  let now = $state(Date.now());
  const offline = $derived(hub.status !== 'live');
  const left = $derived(pend ? Math.max(0, Math.ceil((pend.at - now) / 1000)) : 0);
  const clockLeft = $derived(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
  const frac = $derived(pend ? Math.max(0, Math.min(1, (pend.at - now) / Math.max(1, pend.at - pend.from))) : 0);

  function persist() {
    try {
      if (pend) sessionStorage.setItem(KEY, JSON.stringify(pend));
      else sessionStorage.removeItem(KEY);
    } catch {
      /* private mode */
    }
  }
  function start(p: Pending) {
    pend = p;
    phase = 'wait';
    now = Date.now();
    keepOpen = true;
    persist();
  }
  function finish(kept: boolean) {
    const k = pend?.kind;
    keepOpen = false;
    pend = null;
    phase = 'wait';
    persist();
    if (k) onsettled?.(k, kept);
  }

  $effect(() => {
    if (!pend) return;
    const t = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(t);
  });
  // the deadline passed without a keep: the PC undid it by itself
  $effect(() => {
    if (pend && phase === 'wait' && left === 0) untrack(() => {
      phase = 'reverted';
      haptic('warning');
    });
  });
  // show "Undone" for a beat once we can reach the PC again, then hand back to the page
  $effect(() => {
    if (phase !== 'reverted' || offline) return;
    const t = setTimeout(() => finish(false), 1800);
    return () => clearTimeout(t);
  });
  // a Keep tapped while offline goes out as soon as the connection is back (and the PC hasn't undone it yet)
  $effect(() => {
    if (pend?.queued && !offline && phase === 'wait' && left > 0) untrack(keep);
  });

  const gone = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 410);
  const unreachable = (e: unknown) => e instanceof ApiError && (e.code === 'network' || e.code === 'timeout');

  async function keep() {
    const p = pend;
    if (!p || phase !== 'wait') return;
    if (offline) {
      p.queued = true;
      persist();
      haptic('light');
      return;
    }
    phase = 'keeping';
    try {
      await Promise.all(p.tokens.map((t) => api.post(`/vpn/revert/${encodeURIComponent(t)}/keep`, undefined, { timeoutMs: 8000 })));
      haptic('success');
      toast.success(`Kept — ${p.done.charAt(0).toLowerCase()}${p.done.slice(1)}`);
      finish(true);
    } catch (e) {
      if (gone(e)) {
        phase = 'reverted';
      } else if (unreachable(e)) {
        p.queued = true;
        phase = 'wait';
        persist();
      } else {
        phase = 'wait';
        haptic('error');
        toast.error(e);
      }
    }
  }

  async function revertNow() {
    const p = pend;
    if (!p || phase !== 'wait') return;
    phase = 'reverting';
    try {
      await Promise.all(p.tokens.map((t) => api.post(`/vpn/revert/${encodeURIComponent(t)}/undo`, undefined, { timeoutMs: 30000 })));
      haptic('light');
      phase = 'reverted';
    } catch (e) {
      if (gone(e)) phase = 'reverted';
      else {
        phase = 'wait';
        haptic('error');
        toast.error(e);
      }
    }
  }

  onMount(() => {
    // a reload or reconnect mid-countdown picks it back up
    let saved: Pending | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    } catch {
      /* ignore */
    }
    if (saved && saved.at > Date.now() + 1000) start(saved);
    else if (saved) {
      try {
        sessionStorage.removeItem(KEY);
      } catch {
        /* ignore */
      }
      onsettled?.(saved.kind, false);
    }
    // …and so does one started from another device (older agents answer 404/501: no safety net to restore)
    api
      .get<{ pending: PendingRevert[] }>('/vpn/revert', { timeoutMs: 8000, retries: 0 })
      .then(({ pending }) => {
        const live = pending.filter((x) => x.revert_at_ms > Date.now() + 1000);
        if (pend || !live.length) return;
        const label = live.map((x) => x.label).join(' · ');
        start({ tokens: live.map((x) => x.token), kind: live[0].kind, done: label, undo: 'undo it', undone: 'Undone', from: Date.now(), at: Math.min(...live.map((x) => x.revert_at_ms)) });
      })
      .catch(() => {});
  });
</script>

<!-- ============================================================ confirm -->
<Sheet bind:open={confirmOpen} title={ask?.title} closeButton>
  {#if ask}
    <div class="cf">
      <div class="lead-wrap">
        <span class="cf-ic" class:cut={ask.risk === 'cut'} aria-hidden="true">
          <Icon name={ask.icon} size={26} stroke={1.9} />
          <span class="cf-badge"><Icon name="warning" size={12} stroke={2.6} /></span>
        </span>
        <p class="cf-lead">{ask.lead}</p>
        <p class="cf-body">{ask.body}</p>
      </div>

      <!-- why we're asking: the path this session takes, which the change would cut -->
      <div class="path surface" role="img" aria-label={`This phone reaches ${pc} through ${via}${host ? ` (${host})` : ''}`}>
        <span class="node"><span class="ni"><Icon name="phone" size={17} stroke={1.9} /></span><span class="nl">This iPhone</span></span>
        <span class="link" class:cut={ask.risk === 'cut'} aria-hidden="true"><span class="lx"><Icon name="close" size={11} stroke={3} /></span></span>
        <span class="node"><span class="ni via"><Icon name={route === 'tailscale' ? 'tailscale' : 'globe'} size={17} stroke={1.9} /></span><span class="nl">{route === 'tailscale' ? 'Tailscale' : 'Internet'}</span></span>
        <span class="link" aria-hidden="true"></span>
        <span class="node"><span class="ni"><Icon name="laptop" size={17} stroke={1.9} /></span><span class="nl">{pc}</span></span>
      </div>
      {#if host}<p class="host t-footnote">Connected through <span class="mono">{host}</span></p>{/if}

      <div class="net surface">
        <span class="net-ic" aria-hidden="true"><Icon name="history" size={17} stroke={2.1} /></span>
        <span class="net-tx">
          <span class="net-t">Undo If I Lose Access</span>
          <span class="net-s">
            {safety ? `Unless you tap Keep within ${REVERT_S} s, ${pc} will ${ask.undo} at ${revertAt}.` : `The change stays, even if this phone can’t reach ${pc} afterwards.`}
          </span>
        </span>
        <Switch bind:checked={safety} label="Undo automatically if I lose access" />
      </div>

      <div class="cf-act">
        <HoldButton label={ask.hold} holdingLabel="Keep holding…" icon={ask.icon} tone={ask.risk === 'cut' ? 'bad' : 'warn'} busy={running} onconfirm={go} />
        <Button full variant="plain" disabled={running} onclick={() => (confirmOpen = false)}>Cancel</Button>
      </div>
    </div>
  {/if}
</Sheet>

<!-- ============================================================ keep -->
<Sheet bind:open={keepOpen} dismissible={false} closeButton={false}>
  {#if pend}
    <div class="keep" data-phase={phase} aria-live="polite">
      <Ring value={phase === 'reverted' ? 1 : frac} size={92} stroke={6} color={phase === 'reverted' ? 'var(--good)' : left <= 10 ? 'var(--bad)' : 'var(--warn)'} label="Time left before it’s undone">
        {#if phase === 'reverted'}
          <span class="kd done"><Icon name="check" size={30} stroke={2.6} /></span>
        {:else}
          <span class="kd num">{clockLeft}</span>
        {/if}
      </Ring>

      {#if phase === 'reverted'}
        <h2 class="kt">Undone</h2>
        <p class="kb">{pend.undone}.{offline ? ` Reconnecting to ${pc}…` : ''}</p>
      {:else}
        <h2 class="kt">Keep This Change?</h2>
        <p class="kb">{pend.done}. {pc} will {pend.undo} in <span class="num">{clockLeft}</span> unless you keep it.</p>
        {#if offline}
          <p class="lost">
            <span class="lost-ic" aria-hidden="true"><Spinner size={14} /></span>
            <span>
              {pend.queued ? `Will keep it as soon as ${pc} answers.` : `Can’t reach ${pc} — that’s expected. If it doesn’t come back, the PC undoes this by itself and you’ll reconnect.`}
            </span>
          </p>
        {/if}
      {/if}

      <div class="k-act">
        <Button full size="lg" icon="check" loading={phase === 'keeping'} disabled={phase !== 'wait' || !!pend.queued} onclick={keep}>
          {pend.queued ? 'Keeping When Back…' : 'Keep Change'}
        </Button>
        <Button full size="lg" variant="gray" loading={phase === 'reverting'} disabled={phase !== 'wait' || offline} onclick={revertNow}>Revert Now</Button>
      </div>
    </div>
  {/if}
</Sheet>

<style>
  /* ---------------------------------------------------------------- confirm */
  .cf {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .lead-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 6px;
    padding: var(--sp-1) var(--sp-3) var(--sp-2);
  }
  .cf-ic {
    position: relative;
    display: grid;
    place-items: center;
    width: 60px;
    height: 60px;
    margin-bottom: var(--sp-2);
    border-radius: 50%;
    background: var(--warn-bg);
    color: var(--warn);
  }
  .cf-ic.cut {
    background: var(--bad-bg, color-mix(in oklch, var(--bad) 16%, transparent));
    color: var(--bad);
  }
  .cf-badge {
    position: absolute;
    right: -2px;
    bottom: -2px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--warn);
    color: #1c1500;
    box-shadow: 0 0 0 3px var(--sheet-bg, var(--bg));
  }
  .cut .cf-badge {
    background: var(--bad);
    color: #fff;
  }
  .cf-lead {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    text-wrap: balance;
  }
  .cf-body {
    margin: 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }

  .path {
    display: grid;
    grid-template-columns: auto 1fr auto 1fr auto;
    align-items: start;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
  }
  .node {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    min-width: 64px;
  }
  .ni {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .ni.via {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .nl {
    max-width: 88px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .link {
    position: relative;
    height: 2px;
    margin-top: 17px;
    border-radius: 1px;
    background: var(--separator);
  }
  .link.cut {
    background: repeating-linear-gradient(90deg, var(--bad) 0 5px, transparent 5px 9px);
  }
  .lx {
    display: none;
  }
  .link.cut .lx {
    position: absolute;
    left: 50%;
    top: 50%;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--bad);
    color: #fff;
    transform: translate(-50%, -50%);
  }
  .host {
    margin: calc(var(--sp-1) * -1) 0 0;
    text-align: center;
    color: var(--label-3);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: 0.95em;
  }

  .net {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px var(--sp-4);
    border-radius: var(--r-card);
  }
  .net-ic {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: oklch(0.68 0.16 150);
    color: #fff;
  }
  .net-tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .net-t {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .net-s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
  }
  .cf-act {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }

  /* ---------------------------------------------------------------- keep */
  .keep {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--sp-2);
    padding: var(--sp-4) var(--sp-2) var(--sp-2);
  }
  .kd {
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .kd.done {
    color: var(--good);
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .kt {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .kb {
    margin: 0;
    max-width: 32ch;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: balance;
  }
  .lost {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: var(--sp-2) 0 0;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--fill-3, var(--fill));
    color: var(--label-2);
    font-size: var(--fs-footnote);
    text-align: left;
  }
  .lost-ic {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 16px;
    height: 18px;
  }
  .k-act {
    align-self: stretch;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
  }
</style>
