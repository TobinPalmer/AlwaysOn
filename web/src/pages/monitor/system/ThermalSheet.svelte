<!--
  "Why is it hot / loud?" (Sensors header). Shows what the assistant sees — temps, fans, miner and
  performance mode — streams Gemini's answer with its proposals (hold to confirm dangerous ones), and
  always ends with deterministic one-tap fixes that don't need the assistant: Silent mode
  (perf.set_mode), pause the miner (miner.pause; there's no power-limit API yet, see the report) and
  end the busiest non-miner process (process.kill, hold to confirm). Gemini proposals for the same
  actions are dropped so nothing shows twice.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { runAction } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import AiAnswer from '../AiAnswer.svelte';
  import { AiStream } from '../stream.svelte.js';
  import { friendlyName } from '../processes/signatures';
  import { snap } from './snapshot.svelte.js';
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

  /** Actions the quick fixes below already cover; the assistant's copies of them are dropped. */
  const LOCAL = new Set(['perf.set_mode', 'miner.pause', 'miner.stop', 'process.kill']);
  $effect(() => {
    const p = stream.proposals;
    if (p.some((x) => LOCAL.has(x.action))) stream.proposals = p.filter((x) => !LOCAL.has(x.action));
  });

  type Fix = { id: string; icon: IconName; tint: string; title: string; sub: string; done?: string; hold?: boolean; run: () => Promise<unknown> };
  const top = $derived(s?.top.cpu.find((p) => !isMiner(p.name) && p.cpu >= 3) ?? null);
  const fixes = $derived.by((): Fix[] => {
    const out: Fix[] = [];
    const modes = snap.perf?.modes ?? [];
    if (mode && modes.includes('silent'))
      out.push({
        id: 'silent',
        icon: 'leaf',
        tint: 'var(--good)',
        title: mode === 'silent' ? 'Silent mode is on' : 'Switch to Silent',
        sub: mode === 'silent' ? 'Fans are already capped' : 'Caps the fans · slightly lower peak speed',
        done: mode === 'silent' ? 'On' : undefined,
        run: () => runAction('perf.set_mode', { mode: 'silent' }, { silent: true }),
      });
    const ms = snap.miner?.state;
    if (ms === 'mining' || ms === 'paused')
      out.push({
        id: 'miner',
        icon: 'pause',
        tint: 'var(--warn)',
        title: ms === 'paused' ? 'Miner is paused' : 'Pause the miner',
        sub: ms === 'paused' ? 'The GPU is free to cool down' : 'The GPU cools about 25° in a few minutes',
        done: ms === 'paused' ? 'Paused' : undefined,
        run: () => runAction('miner.pause', {}, { silent: true }),
      });
    if (top) {
      const name = friendlyName(top.name, { short: true });
      out.push({
        id: `kill-${top.pid}`,
        icon: 'close',
        tint: 'var(--bad)',
        title: `End ${name}`,
        sub: `${Math.round(top.cpu)}% CPU now · unsaved work is lost`,
        hold: true,
        run: () => runAction('process.kill', { pid: top.pid }, { silent: true }),
      });
    }
    return out;
  });
  let status = $state<Record<string, 'run' | 'ok'>>({});
  async function fix(f: Fix) {
    if (status[f.id] === 'run') return;
    if (!f.hold) haptic('light');
    status[f.id] = 'run';
    try {
      await f.run();
      status[f.id] = 'ok';
      haptic('success');
      toast.success(f.id === 'silent' ? 'Silent mode on' : f.id === 'miner' ? 'Miner paused' : f.title.replace(/^End /, 'Ended '));
    } catch (e) {
      delete status[f.id];
      haptic('error');
      toast.error(e);
    }
  }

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
      <section class="fixes" aria-labelledby="thermal-fixes">
        <h3 class="fh" id="thermal-fixes">Quick fixes</h3>
        <div class="surface flist">
          {#each fixes as f (f.id)}
            {@const st = status[f.id]}
            <div class="fix" class:hold={f.hold}>
              <span class="fchip" style="--c:{f.tint}"><Icon name={f.icon} size={16} stroke={2.4} /></span>
              <div class="ftext">
                <span class="ft">{f.title}</span>
                <span class="fs">{f.sub}</span>
              </div>
              {#if f.done}
                <span class="fdone"><Icon name="check-circle" size={15} stroke={2.4} />{f.done}</span>
              {:else if f.hold}
                <div class="fhold">
                  <HoldButton label="Hold to end" holdingLabel="Keep holding…" icon="close" tone="bad" full={false} busy={st === 'run'} disabled={st === 'ok'} onconfirm={() => fix(f)} />
                </div>
              {:else}
                <Button variant="tinted" loading={st === 'run'} disabled={st === 'ok'} onclick={() => fix(f)}>{f.id === 'silent' ? 'Switch' : 'Pause'}</Button>
              {/if}
            </div>
          {/each}
        </div>
        <p class="ff">These work without the assistant.</p>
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
  .flist {
    padding: 0;
    overflow: hidden;
  }
  .fix {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: var(--sp-2) var(--card-pad);
  }
  .fix + .fix {
    border-top: 0.5px solid var(--separator);
  }
  .fchip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 16%, transparent);
  }
  .ftext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ft {
    font-weight: var(--w-semibold);
  }
  .fs {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fdone {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    font-size: var(--fs-subhead);
    color: var(--good);
  }
  .fhold {
    flex-shrink: 0;
  }
  .ff {
    margin: var(--sp-2) var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
