<!-- Confirmable "PC & weather" proposal: the steps are built deterministically from the forecast (pcplan.ts),
     the AI streams *why* above them, and nothing changes until Confirm. Every applied step can be undone. -->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import AiAnswer from '../AiAnswer.svelte';
  import { applyStep, type PcState, type Plan, type Undo } from './pcplan';

  interface Props {
    open?: boolean;
    plan: Plan | null;
    pc: PcState;
    /** extra numbers for the AI (outside/CPU/GPU now) */
    data?: Record<string, unknown>;
  }
  let { open = $bindable(false), plan, pc, data = {} }: Props = $props();

  type Status = 'idle' | 'running' | 'done' | 'failed';
  let off = $state<Record<string, boolean>>({});
  let status = $state<Record<string, Status>>({});
  let busy = $state(false);
  let finished = $state(false);
  let nonce = $state(0);

  // reset each time the sheet opens on a plan
  let lastKey = '';
  $effect(() => {
    const key = open && plan ? `${plan.id}:${plan.steps.map((s) => s.id).join(',')}` : '';
    if (key && key !== lastKey) {
      off = {};
      status = {};
      finished = false;
      nonce = Date.now();
    }
    lastKey = key;
  });

  const chosen = $derived(plan ? plan.steps.filter((s) => !off[s.id]) : []);
  const name = $derived(plan?.id === 'heatwave' ? 'Heat-wave plan' : 'Keep your PC cool');
  const aiOn = $derived(!caps.known || caps.has('ai'));
  type Facts = {
    units?: string;
    days?: { day: string; max: number; min: number }[];
    expected?: Record<string, number | null>;
    mining_hours_before?: number;
    mining_hours_after?: number;
    current_window?: string;
    outside_peak?: string;
    outside_now?: string;
  };
  /** The question pins the AI to the exact days/hours/temps the plan was computed from (pcplan.ts facts),
   *  so the rationale can't drift to its own reading of the forecast. */
  const why = $derived.by(() => {
    if (!plan) return '';
    const f = plan.facts as Facts;
    const u = String(f.units ?? '°');
    const steps = plan.steps.map((s) => s.title.replace(/\u2060/g, '')).join('; ');
    const e = f.expected ?? {};
    const rule = 'Use only these days, hours and numbers; do not name any other day.';
    if (plan.id === 'heatwave') {
      const days = (f.days ?? []).map((x) => `${x.day} (high ${x.max}${u}, night low ${x.min}${u})`).join(' and ');
      const est = [
        e.gpu_afternoon_c != null && e.gpu_night_c != null ? `GPU about ${e.gpu_afternoon_c} °C mining in the afternoon vs ${e.gpu_night_c} °C at 1–7 AM` : '',
        `mining ${f.mining_hours_before} h → ${f.mining_hours_after} h on those days`,
        e.usd_lost_per_day != null ? `about $${e.usd_lost_per_day.toFixed(2)} less per hot day` : '',
      ].filter(Boolean).join('; ');
      return `Heat wave on ${days}. Explain briefly why I should mine only 1–7 AM on exactly those days, in terms of my laptop's GPU/CPU temperatures, fan noise and mining output. Expected effect: ${est}. Other days: ${f.current_window}. Steps proposed: ${steps}. ${rule}`;
    }
    const est = [
      e.gpu_peak_c != null && e.gpu_after_c != null ? `GPU peak about ${e.gpu_peak_c} °C → ${e.gpu_after_c} °C` : '',
      e.usd_lost_today != null ? `about $${e.usd_lost_today.toFixed(2)} less mining today` : '',
    ].filter(Boolean).join('; ');
    return `Hot afternoon today: ${f.outside_peak}, ${f.outside_now} now. Explain briefly why I should ${plan.question.toLowerCase().replace(/\?$/, '')}, in terms of my laptop's temperatures, fan noise and mining output.${est ? ` Expected effect: ${est}.` : ''} Steps proposed: ${steps}. ${rule}`;
  });

  function toggle(id: string) {
    if (busy || finished) return;
    haptic('select');
    off = { ...off, [id]: !off[id] };
  }

  async function confirm() {
    if (!plan || !chosen.length) return;
    busy = true;
    haptic('medium');
    const undos: Undo[] = [];
    let failed = 0;
    for (const s of chosen) {
      status = { ...status, [s.id]: 'running' };
      try {
        undos.push(await applyStep(s, plan, pc));
        status = { ...status, [s.id]: 'done' };
      } catch (e) {
        failed++;
        status = { ...status, [s.id]: 'failed' };
        toast.error(e, { detail: s.title });
      }
    }
    busy = false;
    if (!undos.length) {
      haptic('error');
      return;
    }
    finished = true;
    haptic(failed ? 'warning' : 'success');
    toast.undo(`${undos.length} ${undos.length === 1 ? 'change' : 'changes'} applied`, async () => {
      try {
        for (const u of [...undos].reverse()) await u();
        haptic('success');
        toast.success('Changes undone');
      } catch (e) {
        toast.error(e);
      }
    });
  }
</script>

<Sheet bind:open title={name} subtitle={plan?.title} detents={['large']}>
  {#if plan}
    <div class="q" data-tone={plan.tone}>
      <span class="qi" aria-hidden="true"><Icon name={plan.icon} size={20} stroke={2.1} /></span>
      <p>{plan.question}</p>
    </div>

    {#if plan.effect.length}
      <div class="fx" role="group" aria-label="Expected effect">
        {#each plan.effect as x (x.id)}
          <div class="fxi" data-tone={x.tone}>
            <span class="fxl">{x.label}</span>
            <span class="fxv num">{x.value}</span>
            <span class="fxs">{x.sub}</span>
          </div>
        {/each}
      </div>
      <p class="fxn">Estimated from the forecast and your miner’s live temperature and earnings.</p>
    {/if}

    {#if aiOn}
      <div class="ai">
        <AiAnswer context={{ topic: 'weather', title: name, data: { ...plan.facts, ...data } }} question={why} title="Why" {nonce} onactions={() => {}} />
      </div>
    {/if}

    <p class="gh">{finished ? 'Applied' : 'Changes'}</p>
    <div class="steps" role="group" aria-label="Changes">
      {#each plan.steps as s (s.id)}
        {@const st = status[s.id] ?? 'idle'}
        <Pressable class="step" onclick={() => toggle(s.id)} label="{s.title}. {s.detail}" pressed={!off[s.id]} haptic={false} feedback={busy || finished ? 'none' : 'highlight'}>
          <span class="si" aria-hidden="true"><Icon name={s.icon} size={18} stroke={2} /></span>
          <span class="st">
            <span class="stt">{s.title}</span>
            <span class="std">{s.detail}</span>
          </span>
          <span class="sx" aria-hidden="true">
            {#if st === 'running'}
              <Spinner size={18} />
            {:else if st === 'done'}
              <span class="ok"><Icon name="check-circle" size={22} stroke={2} /></span>
            {:else if st === 'failed'}
              <span class="bad"><Icon name="error" size={22} stroke={2} /></span>
            {:else}
              <span class="box" class:on={!off[s.id]}>{#if !off[s.id]}<Icon name="check" size={14} stroke={3} />{/if}</span>
            {/if}
          </span>
        </Pressable>
      {/each}
    </div>
    <p class="fine">{finished ? 'Undo from the notification, or change these any time in Control and Miner.' : 'Nothing changes until you confirm. Each change can be undone.'}</p>
  {/if}

  {#snippet footer()}
    {#if finished}
      <Button variant="tinted" full onclick={() => (open = false)}>Done</Button>
    {:else}
      <div class="fb">
        <Button variant="filled" full loading={busy} disabled={!chosen.length} onclick={confirm}>
          {chosen.length ? `Confirm ${chosen.length} ${chosen.length === 1 ? 'change' : 'changes'}` : 'Nothing selected'}
        </Button>
        <Button variant="plain" full disabled={busy} onclick={() => (open = false)}>Not now</Button>
      </div>
    {/if}
  {/snippet}
</Sheet>

<style>
  .q {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: var(--sp-4);
  }
  [data-tone='warn'] {
    --tone: var(--warn);
  }
  [data-tone='bad'] {
    --tone: var(--bad);
  }
  .qi {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    color: var(--tone);
    background: color-mix(in oklch, var(--tone) 15%, transparent);
  }
  .q p {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    line-height: 1.25;
    text-wrap: balance;
  }
  .ai {
    margin-bottom: var(--sp-5);
  }
  .fx {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
    gap: 8px;
  }
  .fxi {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    padding: 10px 12px 11px;
    border-radius: 14px;
    background: var(--surface);
  }
  .fxl {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .fxv {
    font-size: var(--fs-headline);
    font-weight: var(--w-bold);
    letter-spacing: -0.01em;
    color: var(--label);
    white-space: nowrap;
  }
  .fxs {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-wrap: balance;
  }
  .fxi[data-tone='good'] .fxs {
    color: var(--good);
  }
  .fxi[data-tone='cost'] .fxv {
    color: var(--warn);
  }
  .fxn {
    margin: 6px 4px var(--sp-4);
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .gh {
    padding: 0 var(--sp-4) 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .steps {
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .steps :global(.step) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 64px;
    padding: 10px var(--sp-4);
    text-align: left;
    position: relative;
  }
  .steps :global(.step + .step)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 58px;
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .si {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--accent);
  }
  .st {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .stt {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .std {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .sx {
    flex: none;
    width: 24px;
    display: grid;
    place-items: center;
  }
  .box {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    border: 1.5px solid var(--label-4);
    color: #fff;
    transition: background-color 160ms, border-color 160ms;
  }
  .box.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .ok {
    color: var(--good);
    display: grid;
  }
  .bad {
    color: var(--bad);
    display: grid;
  }
  .fine {
    padding: 8px var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .fb {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
</style>
