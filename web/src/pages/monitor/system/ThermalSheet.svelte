<!--
  "Why is it hot / loud?" (Sensors header). Shows what the assistant sees — temps, fans, miner and
  performance mode — streams Gemini's answer with its proposals (hold to confirm dangerous ones), and
  offers local quick fixes the answer didn't already propose: stop the miner, Silent mode, end the
  busiest non-miner process.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import type { ProposedAction } from '$lib/core/ai';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import AiAnswer from '../AiAnswer.svelte';
  import { AiStream } from '../stream.svelte';
  import { snap } from './snapshot.svelte';
  import { thermalSummary } from './sensors';
  import { LIMITS, tone, toneColor } from './metrics';

  interface Props {
    open?: boolean;
    question: string;
  }
  let { open = $bindable(false), question }: Props = $props();

  const stream = new AiStream();
  const s = $derived(snap.s);
  const minerOn = $derived(snap.miner?.state === 'mining');
  const mode = $derived(snap.perf?.mode ?? null);
  const fanMax = $derived(s?.fans.length ? Math.max(...s.fans.map((f) => f.rpm)) : null);
  const MINER = ['bzminer', 'xmrig', 'lolminer', 't-rex', 'nbminer', 'gminer'];
  const isMiner = (n: string) => MINER.some((m) => n.toLowerCase().includes(m));

  function ask() {
    const v = snap.s;
    if (!v) return;
    haptic('light');
    stream.start('/ai/ask', {
      topic: 'system.thermal',
      question,
      data: {
        ...thermalSummary(v),
        miner: snap.miner ? { state: snap.miner.state, power_w: snap.miner.power_w } : null,
        perf_mode: mode,
        perf_modes: snap.perf?.modes ?? [],
        thresholds: { warm_c: LIMITS.cpu[0], hot_c: LIMITS.cpu[1] },
      },
    });
  }

  let asked = false;
  $effect(() => {
    if (open && !asked && snap.s) {
      asked = true;
      untrack(ask);
    }
    if (!open) {
      asked = false;
      untrack(() => stream.cancel());
    }
  });

  const fixes = $derived.by((): ProposedAction[] => {
    const out: ProposedAction[] = [];
    const proposed = new Set(stream.proposals.map((p) => p.action));
    if (minerOn && !proposed.has('miner.stop') && !proposed.has('miner.pause'))
      out.push({ id: 'fix-miner', action: 'miner.stop', title: 'Stop Miner', reason: 'Frees the GPU; it cools within a couple of minutes.' });
    if (mode && mode !== 'silent' && snap.perf?.modes.includes('silent') && !proposed.has('perf.set_mode'))
      out.push({ id: 'fix-silent', action: 'perf.set_mode', title: 'Switch to Silent', args: { mode: 'silent' }, reason: 'Caps the fans; slightly lower peak performance.' });
    const top = s?.top.cpu.find((p) => !isMiner(p.name) && p.cpu >= 5);
    if (top && !proposed.has('process.kill'))
      out.push({ id: `fix-kill-${top.pid}`, action: 'process.kill', title: `End ${top.name.replace(/\.exe$/i, '')}`, args: { pid: top.pid }, dangerous: true, reason: `${top.cpu.toFixed(0)}% CPU right now.` });
    return out;
  });
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});

  const tiles = $derived(
    s
      ? [
          { k: 'CPU', v: s.cpu.temp_c != null ? `${Math.round(s.cpu.temp_c)}°` : '–', c: toneColor(tone(s.cpu.temp_c)) },
          ...(s.gpu[0] ? [{ k: 'GPU', v: s.gpu[0].temp_c != null ? `${Math.round(s.gpu[0].temp_c)}°` : '–', c: toneColor(tone(s.gpu[0].temp_c)) }] : []),
          ...(fanMax != null ? [{ k: 'Fans', v: fanMax > 0 ? `${(fanMax / 1000).toFixed(1)}k` : 'Off', c: '' }] : []),
          { k: 'Miner', v: snap.miner ? (minerOn ? 'Mining' : snap.miner.state === 'paused' ? 'Paused' : 'Off') : '–', c: minerOn ? 'var(--warn)' : '', word: true },
          ...(mode ? [{ k: 'Mode', v: mode[0].toUpperCase() + mode.slice(1), c: '', word: true }] : []),
        ]
      : [],
  );
</script>

<Sheet bind:open title={question} subtitle="Asks the assistant with live readings" detents={['medium', 'large']} closeButton>
  <div class="sheet">
    <div class="surface tiles" aria-label="What the assistant sees">
      {#each tiles as t (t.k)}
        <div class="tile">
          <span class="tv metric" class:word={'word' in t} style={t.c ? `color:${t.c}` : undefined}>{t.v}</span>
          <span class="tk">{t.k}</span>
        </div>
      {/each}
    </div>

    <section class="surface ai" aria-label="Assistant answer">
      <div class="aihead">
        <span class="aititle"><Icon name="sparkle" size={15} stroke={2.2} /> Assistant</span>
        {#if stream.started && !stream.running}
          <Button variant="plain" size="sm" icon="refresh" onclick={ask}>Ask again</Button>
        {/if}
      </div>
      {#if stream.started}
        <AiAnswer {stream} onretry={ask} lines={5} />
      {:else}
        <p class="hint">Reading temperatures, fans and what's running…</p>
      {/if}
    </section>

    {#if fixes.length}
      <section class="fixes" aria-label="Quick fixes">
        <h3 class="fh">Quick fixes</h3>
        <ProposalChips
          actions={fixes}
          bind:status
          onran={(a) => {
            haptic('success');
            toast.success(a.title.replace(/^End /, 'Ended '));
          }}
          onerror={(_a, m) => {
            haptic('error');
            toast.error(m);
          }}
        />
      </section>
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  /* flex, not equal columns: word tiles (Balanced) take what they need, numbers share the rest */
  .tiles {
    display: flex;
    padding: var(--sp-3) var(--sp-1);
  }
  .tile {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .tile + .tile {
    border-left: 0.5px solid var(--separator);
  }
  .tv {
    font-size: var(--fs-headline);
    line-height: 24px;
    white-space: nowrap;
    max-width: 100%;
    padding: 0 var(--sp-1);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* word states (Mining, Balanced) read as labels, not numbers: smaller so five tiles fit a phone */
  .tv.word {
    font-size: var(--fs-subhead);
  }
  .tk {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .ai {
    padding: var(--card-pad);
  }
  .aihead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
    margin-bottom: var(--sp-2);
  }
  .aititle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .hint {
    margin: 0;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .fh {
    margin: 0 0 var(--sp-2) var(--sp-4);
    font-size: var(--fs-footnote);
    font-weight: 400;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    color: var(--label-2);
  }
</style>
