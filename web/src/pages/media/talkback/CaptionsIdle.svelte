<!--
  Live captions while nobody is listening: a collapsed placeholder ("Captions appear here while
  you listen" — the Listen button lives on the status card above), the sounds the PC's always-on
  recogniser logged today, and
  "What did I miss?" — the assistant summarises that background sound-alert log (GET /mic/alerts
  `recent`, ask() topic `talkback.summary` with `source: 'alerts'`), then offers follow-ups:
  open the moment on the camera, or turn on alerts for a sound it heard that you don't get yet.
--><script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { ago, timeOfDay } from '$lib/core/format';
  import type { SoundAlerts } from './stores.svelte.js';
  import { soundMeta } from './types';
  import SoundGlyph from './SoundGlyph.svelte';
  import CatchUp from './CatchUp.svelte';
  import { openMoment } from './moment';

  interface Props {
    alerts: SoundAlerts;
    /** the alert log is available (cap + endpoint) */
    alertsOn: boolean;
    /** run "What did I miss?" once the log has loaded (deep link `summary=1`) */
    autoSummary?: boolean;
  }
  let { alerts, alertsOn, autoSummary = false }: Props = $props();

  const aiOn = $derived(!caps.known || caps.has('ai'));
  const canCam = $derived(!caps.known || caps.has('camera'));
  const DAY = 24 * 3600_000;

  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000);
    return () => clearInterval(t);
  });
  const today = $derived(alertsOn && alerts.status === 'ok' ? alerts.recent.filter((r) => now - r.ts < DAY) : []);

  // ---------------------------------------------------------------- what did I miss? (from the background log)
  let sum = $state<{ text: string; done: boolean } | null>(null);
  let followups = $state<ProposedAction[]>([]);
  let ctl: AbortController | null = null;

  async function summarise() {
    const sounds = today.map((r) => ({ kind: r.kind, ts: r.ts, confidence: r.confidence, alerted: alerts.on(r.kind) }));
    if (!sounds.length) {
      toast.show('Nothing was heard at your PC today', { icon: 'waveform' });
      return;
    }
    ctl?.abort();
    const c = (ctl = new AbortController());
    haptic('light');
    sum = { text: '', done: false };
    followups = [];
    const log = sounds.map((s) => `${timeOfDay(s.ts)} — ${soundMeta(s.kind).label} (${Math.round(s.confidence * 100)}%)${s.alerted ? '' : ' [alerts off]'}`).join('\n');
    try {
      for await (const piece of ask(
        `Nobody was listening, but my PC's on-device sound recognition logged these events today. In 2–4 short bullets, tell me what I missed, oldest first, and flag anything that needs attention. Be brief. Start each bullet with its time in bold, like **4:12 PM** · …. Use *single asterisks* for emphasis, never underscores. For an event marked [alerts off], end its bullet with exactly *(alerts off)* and nothing after it.\n\n${log}`,
        { topic: 'talkback.summary', data: { source: 'alerts', lines: [], sounds, since: sounds[sounds.length - 1].ts } },
        c.signal,
      )) {
        if (c.signal.aborted || !sum) return;
        sum.text += piece;
      }
      if (!sum || c.signal.aborted) return;
      sum.done = true;
      followups = suggest(sounds);
    } catch (e) {
      if (c.signal.aborted) return;
      sum = null;
      toast.error((e as Error).message || "Couldn't summarise that");
    }
  }
  function closeSummary() {
    ctl?.abort();
    sum = null;
    followups = [];
  }

  /** client-built follow-ups: the newest event on the camera, and alerts for sounds you missed */
  function suggest(sounds: { kind: (typeof today)[number]['kind']; ts: number; alerted: boolean }[]): ProposedAction[] {
    const out: ProposedAction[] = [];
    const top = sounds[0];
    if (top && canCam) out.push({ id: `cam-${top.ts}`, action: 'talkback.moment', title: `See ${timeOfDay(top.ts)} on camera`, args: { ts: top.ts } });
    const off = [...new Set(sounds.filter((s) => !s.alerted).map((s) => s.kind))].slice(0, 2);
    for (const k of off) out.push({ id: `on-${k}`, action: 'talkback.alert', title: `Alert me for ${soundMeta(k).label.toLowerCase()}`, args: { kind: k } });
    return out;
  }
  async function runFollowup(a: ProposedAction) {
    if (a.action === 'talkback.moment') await openMoment(Number(a.args?.ts));
    else if (a.action === 'talkback.alert') {
      const k = a.args?.kind as (typeof today)[number]['kind'];
      alerts.toggle(k, true);
      toast.success(`You'll be alerted for ${soundMeta(k).label.toLowerCase()}`, { icon: 'bell-ring' });
    }
  }

  let autoRan = false;
  $effect(() => {
    if (!autoSummary || autoRan || !aiOn || alerts.status !== 'ok') return;
    autoRan = true;
    untrack(() => void summarise());
  });
  onDestroy(() => ctl?.abort());
</script>

<Card title="Live captions" icon="waveform" tint="warn">
  {#snippet accessory()}
    {#if aiOn && today.length}
      <Pressable class="tb-miss" label="What did I miss? Summarise today's sounds with AI" onclick={summarise} disabled={!!sum && !sum.done}>
        <Icon name="sparkle" size={14} stroke={2.2} />What did I miss?
      </Pressable>
    {/if}
  {/snippet}

  {#if sum}
    <CatchUp label="While nobody was listening · today" text={sum.text} done={sum.done} onclose={closeSummary} moments={canCam ? today.map((r) => r.ts) : []} onmoment={openMoment}>
      {#if followups.length}
        <ProposalChips class="tb-fu" actions={followups} runner={runFollowup} />
      {/if}
    </CatchUp>
  {/if}

  <div class="idle">
    <span class="wave" aria-hidden="true">{#each [6, 12, 18, 10, 15, 7] as h, i (i)}<i style="height:{h}px"></i>{/each}</span>
    <p class="it">Captions appear here while you listen</p>
  </div>

  {#if today.length}
    <div class="heard" role="list" aria-label="Sounds heard today">
      <span class="hl">Heard today</span>
      {#each today.slice(0, 6) as r (r.kind + r.ts)}
        <span class="pill" role="listitem"><SoundGlyph kind={r.kind} size={14} stroke={2.2} />{soundMeta(r.kind).label}<span class="when">{ago(r.ts, now)}</span></span>
      {/each}
    </div>
  {/if}
</Card>

<style>
  :global(.card .tb-miss) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 32px;
    margin: -6px 5px -6px 0;
    padding: 0 12px 0 10px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  :global(.card .tb-miss)::after {
    content: '';
    position: absolute;
    inset: -6px 0;
  }
  .idle {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
  }
  .idle:first-child {
    margin-top: 0;
  }
  .wave {
    display: flex;
    align-items: center;
    flex: none;
    gap: 3px;
    height: 20px;
  }
  .wave i {
    width: 3px;
    border-radius: 2px;
    background: var(--label-4);
  }
  .it {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label-2);
    text-wrap: pretty;
  }
  /* one horizontally scrolling line of today's sounds, bleeding to the card edge */
  .heard {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-3) calc(-1 * var(--card-pad)) 0;
    padding: 0 var(--card-pad);
    overflow-x: auto;
    scrollbar-width: none;
    pointer-events: auto;
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .heard::-webkit-scrollbar {
    display: none;
  }
  .heard::after {
    content: '';
    flex: none;
    width: 12px;
  }
  .hl {
    flex: none;
    margin-right: 2px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .pill {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .when {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  :global(.tb-fu) {
    margin-top: var(--sp-3);
  }
</style>
