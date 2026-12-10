<!--
  "Optimize for Battery / Games": streams /ai/ask (topic display.optimize) with the current
  monitors + graphics mode; the answer ends in a ```json plan of changes that becomes confirmable
  chips (ProposalChips with a custom runner). Safe changes run on tap or all at once; the MUX
  switch (needs a restart) is dangerous → hold to confirm.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { MUX_LABEL, hzLabel, pctLabel, type DisplayCtl } from './display.svelte.js';
  import { splitPlan, type DisplayChange } from './types';

  interface Props {
    ctl: DisplayCtl;
    disabled?: boolean;
  }
  let { ctl, disabled = false }: Props = $props();

  type Goal = 'battery' | 'performance';
  type St = 'run' | 'ok' | 'err';
  let goal = $state<Goal | null>(null);
  let tw = $state<Typewriter | null>(null);
  let error = $state<string | null>(null);
  let status = $state<Record<string, St>>({});
  let applying = $state(false);
  let ctrl: AbortController | null = null;

  const parsed = $derived(tw ? splitPlan<{ changes?: DisplayChange[] }>(tw.shown) : null);
  const finished = $derived(!!tw?.done);
  const plan = $derived(finished && tw ? (splitPlan<{ changes?: DisplayChange[] }>(tw.target).plan?.changes ?? []) : []);

  const nameOf = (id: string) => {
    const m = ctl.monitor(id);
    if (!m) return id;
    return m.internal ? 'Built-in' : m.name.split(' ').slice(-1)[0];
  };
  function title(c: DisplayChange): string {
    const multi = ctl.monitors.length > 1;
    const who = 'monitor' in c && multi ? `${nameOf(c.monitor)} ` : '';
    switch (c.kind) {
      case 'brightness':
        return `${who}brightness ${pctLabel(c.value)}`.replace(/^./, (s) => s.toUpperCase());
      case 'refresh':
        return `${who}${hzLabel(c.hz)}`.trim();
      case 'hdr':
        return `${who}HDR ${c.on ? 'on' : 'off'}`.trim();
      case 'auto_hz':
        return c.enabled ? '60 Hz on battery' : 'Keep refresh rate on battery';
      case 'mux':
        return `${c.mode === 'ultimate' ? MUX_LABEL.direct : MUX_LABEL.hybrid} after restart`;
    }
  }
  const chips = $derived<ProposedAction[]>(
    plan.map((c, i) => ({ id: `d${i}-${c.kind}`, action: 'display.plan', title: title(c), args: c as unknown as Record<string, unknown>, dangerous: c.kind === 'mux' })),
  );
  const safe = $derived(chips.filter((c) => !c.dangerous && status[c.id] !== 'ok'));

  async function run(a: ProposedAction) {
    const c = a.args as unknown as DisplayChange;
    if (c.kind === 'mux') {
      await ctl.setMux(c.mode === 'ultimate' ? 'direct' : 'hybrid');
      toast.show(`${c.mode === 'ultimate' ? MUX_LABEL.direct : MUX_LABEL.hybrid} turns on at the next restart`, { icon: 'gpu' });
      return;
    }
    const m = ctl.monitor(c.monitor);
    if (!m) throw new Error('That display is no longer connected');
    if (c.kind === 'brightness') await ctl.setBrightness(m, c.value);
    else if (c.kind === 'refresh') await ctl.setRefresh(m, c.hz);
    else if (c.kind === 'hdr') await ctl.setHdr(m, c.on);
    else await ctl.setAutoHz(m, c.enabled);
  }

  async function applyAll() {
    applying = true;
    haptic('medium');
    let n = 0;
    for (const a of safe) {
      status[a.id] = 'run';
      try {
        await run(a);
        status[a.id] = 'ok';
        n++;
      } catch (e) {
        status[a.id] = 'err';
        toast.error(e);
      }
    }
    applying = false;
    if (n) {
      haptic('success');
      toast.success(n === 1 ? 'Applied 1 change' : `Applied ${n} changes`, { icon: 'check' });
    }
  }

  async function start(g: Goal) {
    ctrl?.abort();
    ctrl = new AbortController();
    goal = g;
    error = null;
    status = {};
    const t = new Typewriter();
    tw = t;
    haptic('light');
    const data = {
      goal: g,
      monitors: ctl.monitors.map((m) => ({ id: m.id, name: m.name, internal: m.internal, brightness: m.brightness, hz: m.hz, modes: m.modes, hdr: m.hdr, auto_hz: m.auto_hz })),
      gpu_mode: ctl.gpu,
      gpu_mode_pending: ctl.pending,
    };
    const q = g === 'battery' ? 'Optimize my displays for battery life' : 'Optimize my displays for gaming';
    try {
      for await (const piece of ask(q, { topic: 'display.optimize', title: 'Display', data }, ctrl.signal)) t.push(piece);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') error = (e as Error).message || 'The assistant isn’t available right now';
    } finally {
      t.end();
    }
  }
  function reset() {
    ctrl?.abort();
    tw = null;
    goal = null;
    error = null;
    status = {};
  }
  onDestroy(() => ctrl?.abort());
</script>

<Card title="Optimize" icon="sparkle" tint="accent" stale={disabled}>
  {#if !tw}
    <p class="lead">Let the assistant tune brightness, refresh rate, HDR and graphics for what you’re doing. You confirm every change.</p>
    <div class="goals">
      <Button variant="tinted" icon="leaf" full {disabled} onclick={() => start('battery')}>For Battery</Button>
      <Button variant="tinted" icon="gamepad" full {disabled} onclick={() => start('performance')}>For Games</Button>
    </div>
  {:else}
    <p class="ask t-footnote">{goal === 'battery' ? 'Optimizing for battery life' : 'Optimizing for games'}</p>
    {#if error}
      <p class="err">{error}</p>
      <div class="foot"><Button variant="gray" size="sm" onclick={() => goal && start(goal)}>Try Again</Button><Button variant="plain" size="sm" onclick={reset}>Done</Button></div>
    {:else if !parsed?.prose}
      <div class="sk"><Skeleton lines={3} delay={0} /></div>
    {:else}
      <div class="answer" class:typing={!finished} aria-live="polite">{@html md(parsed.prose)}</div>
      {#if finished}
        {#if chips.length}
          <ProposalChips actions={chips} bind:status runner={run} onerror={(_a, msg) => toast.error(msg)} />
          <div class="foot">
            {#if safe.length > 1}<Button variant="filled" size="sm" loading={applying} disabled={disabled} onclick={applyAll}>Apply {safe.length} Changes</Button>{/if}
            <Button variant="plain" size="sm" onclick={reset}>Done</Button>
          </div>
        {:else}
          <div class="foot"><Button variant="plain" size="sm" onclick={reset}>Done</Button></div>
        {/if}
      {/if}
    {/if}
  {/if}
</Card>

<style>
  .lead {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.4;
  }
  .goals {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
  .ask {
    margin: 0 0 var(--sp-2);
    color: var(--label-3);
  }
  .sk {
    padding: var(--sp-1) 0;
  }
  .answer {
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.45;
  }
  .answer :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .answer :global(ul) {
    margin: 0 0 var(--sp-2);
    padding-left: 1.1em;
  }
  .answer :global(li) {
    margin-bottom: var(--sp-1);
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .err {
    margin: 0;
    color: var(--bad);
    font-size: var(--fs-subhead);
  }
  .foot {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
    justify-content: flex-end;
    margin-top: var(--sp-3);
  }
</style>
