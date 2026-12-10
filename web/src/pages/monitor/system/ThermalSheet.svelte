<!--
  "Why is it hot / loud?" (Sensors header). Shows what the assistant sees (temps, fans, miner and
  performance mode), streams Gemini's answer, and ends it with ONE recommended fix as the primary
  action, picked deterministically from the live state so it works without the assistant too:
    miner mining            → pause the miner for 30 min (miner.pause {minutes})
    a hot non-miner process → Efficiency mode for it (POST /processes/{pid}/efficiency)
    otherwise               → Silent profile (perf.set_mode)
  The other applicable fixes follow as secondary text buttons; ending a process takes a second step
  with hold-to-confirm. Gemini proposals for the same actions are dropped so nothing shows twice,
  and any other proposals render demoted (AiAnswer proposalStyle="secondary").
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { runAction } from '$lib/core/actions';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { fly } from 'svelte/transition';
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
    status = {};
    confirmKill = false;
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

  /** Actions the fixes below already cover; the assistant's copies of them are dropped. */
  const LOCAL = new Set(['perf.set_mode', 'miner.pause', 'miner.stop', 'process.kill', 'process.set_efficiency']);
  $effect(() => {
    const p = stream.proposals;
    if (p.some((x) => LOCAL.has(x.action))) stream.proposals = p.filter((x) => !LOCAL.has(x.action));
  });

  type Fix = { id: string; icon: IconName; tint: string; title: string; cta: string; sub: string; ok: string; hold?: boolean; run: () => Promise<unknown> };
  const top = $derived(s?.top.cpu.find((p) => !isMiner(p.name) && p.cpu >= 3) ?? null);
  /** a process hot enough to be the cause (not just the busiest of an idle PC) */
  const HOT_PROC = 25;
  const fixes = $derived.by((): Fix[] => {
    const out: Fix[] = [];
    if (minerOn)
      out.push({
        id: 'miner',
        icon: 'pause',
        tint: 'var(--warn)',
        title: 'Pause the miner for 30 minutes',
        cta: 'Pause Miner for 30 Min',
        sub: 'The GPU cools about 25° within a few minutes, then mining picks up again.',
        ok: 'Miner paused for 30 minutes',
        run: () => runAction('miner.pause', { minutes: 30 }, { silent: true }),
      });
    const t = top; // captured: the closures must act on this process, not whatever is busiest later
    if (t) {
      const name = friendlyName(t.name, { short: true });
      if (t.cpu >= HOT_PROC)
        out.push({
          id: 'eco',
          icon: 'leaf',
          tint: 'var(--good)',
          title: `Run ${name} in Efficiency mode`,
          cta: 'Turn On Efficiency Mode',
          sub: `${Math.round(t.cpu)}% CPU now. Windows moves it to the efficient cores at low priority; nothing is closed.`,
          ok: `Efficiency mode on for ${name}`,
          run: () => api.post(`/processes/${t.pid}/efficiency`, { on: true }),
        });
      out.push({
        id: 'kill',
        icon: 'close',
        tint: 'var(--bad)',
        title: `End ${name}`,
        cta: `End ${name}…`,
        sub: `${Math.round(t.cpu)}% CPU now · unsaved work is lost`,
        ok: `Ended ${name}`,
        hold: true,
        run: () => runAction('process.kill', { pid: t.pid }, { silent: true }),
      });
    }
    if (mode && mode !== 'silent' && (snap.perf?.modes ?? []).includes('silent'))
      out.push({
        id: 'silent',
        icon: 'leaf',
        tint: 'var(--good)',
        title: 'Switch to Silent',
        cta: 'Switch to Silent',
        sub: 'Caps the fans at the cost of a little peak speed.',
        ok: 'Silent mode on',
        run: () => runAction('perf.set_mode', { mode: 'silent' }, { silent: true }),
      });
    return out;
  });
  /** the recommendation closes the answer: shown once it has finished (or failed) */
  const answered = $derived(!!stream.error || (stream.started && !stream.running && stream.tw.done));
  /** Fixes frozen when the answer lands, so a fix that worked (miner now paused) stays on screen as
   *  done instead of the recommendation jumping to the next one under the user's thumb. */
  let shown = $state.raw<Fix[] | null>(null);
  $effect(() => {
    if (!answered) shown = null;
    else if (!shown) shown = untrack(() => fixes);
  });
  /** The one fix to recommend: miner → hot process → Silent. Never a destructive one. */
  const primary = $derived(shown?.find((f) => f.id === 'miner') ?? shown?.find((f) => f.id === 'eco') ?? shown?.find((f) => f.id === 'silent') ?? null);
  const others = $derived((shown ?? []).filter((f) => f !== primary));

  let status = $state<Record<string, 'run' | 'ok'>>({});
  let confirmKill = $state(false);
  async function fix(f: Fix) {
    if (status[f.id]) return;
    if (!f.hold) haptic('light');
    status[f.id] = 'run';
    try {
      await f.run();
      status[f.id] = 'ok';
      confirmKill = false;
      haptic('success');
      toast.success(f.ok);
    } catch (e) {
      delete status[f.id];
      haptic('error');
      toast.error(e);
    }
  }
  $effect(() => {
    if (!open) {
      untrack(() => {
        status = {};
        confirmKill = false;
      });
    }
  });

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
        <AiAnswer {stream} onretry={ask} lines={5} proposalStyle="secondary" />
      {:else}
        <p class="hint">Reading temperatures, fans and what's running…</p>
      {/if}

      {#if answered && (primary || others.length)}
        <div class="rec" in:fly={{ y: settings.reducedMotion ? 0 : 8, duration: settings.reducedMotion ? 0 : 220 }}>
          {#if primary}
            {@const st = status[primary.id]}
            <span class="reyebrow">Recommended</span>
            <div class="rhead">
              <span class="fchip" style="--c:{primary.tint}"><Icon name={primary.icon} size={16} stroke={2.4} /></span>
              <div class="ftext">
                <span class="ft">{primary.title}</span>
                <span class="fs">{primary.sub}</span>
              </div>
            </div>
            {#if st === 'ok'}
              <p class="fdone" role="status"><Icon name="check-circle" size={17} stroke={2.4} />{primary.ok}</p>
            {:else}
              <Button variant="filled" size="lg" full icon={primary.icon} loading={st === 'run'} haptic={false} onclick={() => fix(primary)}>{primary.cta}</Button>
            {/if}
          {/if}
          {#if others.length}
            {@const k = others.find((f) => f.hold)}
            <div class="alts" class:solo={!primary}>
              {#if primary}<span class="altk">Or</span>{/if}
              {#each others as f (f.id)}
                {@const st = status[f.id]}
                {#if st === 'ok'}
                  <span class="altok"><Icon name="check-circle" size={14} stroke={2.4} />{f.ok}</span>
                {:else if f.hold}
                  {#if !confirmKill}
                    <Button variant="plain" size="sm" haptic="light" onclick={() => (confirmKill = true)}>{f.cta}</Button>
                  {/if}
                {:else}
                  <Button variant="plain" size="sm" loading={st === 'run'} haptic={false} onclick={() => fix(f)}>{f.title}</Button>
                {/if}
              {/each}
            </div>
            {#if k && confirmKill && status[k.id] !== 'ok'}
              <div class="kill" in:fly={{ y: settings.reducedMotion ? 0 : 6, duration: settings.reducedMotion ? 0 : 180 }}>
                <p class="fs">{k.sub}</p>
                <HoldButton label="Hold to {k.title}" holdingLabel="Keep holding…" icon="close" tone="bad" busy={status[k.id] === 'run'} onconfirm={() => fix(k)} />
                <Button variant="plain" size="sm" full onclick={() => (confirmKill = false)}>Cancel</Button>
              </div>
            {/if}
          {/if}
        </div>
      {/if}
    </section>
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
  /* the closing recommendation: one filled action, everything else demoted to text buttons */
  .rec {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    padding-top: var(--sp-4);
    border-top: 0.5px solid var(--separator);
  }
  .reyebrow {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--label-2);
    margin-bottom: calc(-1 * var(--sp-1));
  }
  .rhead {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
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
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fdone {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 50px;
    margin: 0;
    font-weight: var(--w-semibold);
    color: var(--good);
  }
  .alts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--sp-1);
    margin: calc(-1 * var(--sp-1)) 0 calc(-1 * var(--sp-2));
  }
  .altk {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    margin-right: var(--sp-1);
  }
  .altok {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    padding: 0 var(--sp-2);
    font-size: var(--fs-subhead);
    color: var(--good);
  }
  .kill {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
</style>
