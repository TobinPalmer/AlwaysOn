<!--
  Background AI budget: the one control for everything the assistant does on its own (Home briefing,
  Anomaly watch). Low / Balanced / Max map onto the real /ai/settings fields `briefing_interval_min`
  and `anomaly_max_per_hour`; "Auto-throttle when quota is low" sets `pause_background_below_pct`
  (backend gap, disabled when the agent doesn't send it) to the level's threshold.
  `focus` (briefing | anomalies) scrolls that row into view and briefly highlights it, for the
  per-feature rows on AI Usage and `usage?sheet=budget&focus=anomalies` links.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import { BUDGETS, BUDGET_KEYS, budgetOf, budgetPerDay, fmtPoolPct, poolPct, type Budget } from '../usage';
  import { usageData as U } from './data.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    open?: boolean;
    /** typical anomaly explanations a day (from the history) */
    anomTypical: number;
    /** requests a day the background model's pool allows at the current cost per request */
    capacity: number | null;
    /** e.g. "Gemini Flash" */
    poolName: string | null;
    /** row to bring into view and highlight when the sheet opens */
    focus?: string | null;
  }
  let { open = $bindable(false), anomTypical, capacity, poolName, focus = null }: Props = $props();

  // focus: once per opening, after the sheet has slid up
  let included = $state<HTMLDivElement>();
  let focusedFor = false;
  $effect(() => {
    if (!open) {
      focusedFor = false;
      return;
    }
    const f = focus;
    const host = included;
    if (focusedFor || !f || !host) return;
    focusedFor = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    tick().then(() => {
      timer = setTimeout(() => {
        const row = host.querySelectorAll('.lrow')[f === 'anomalies' ? 1 : 0];
        if (!row) return;
        row.scrollIntoView({ block: 'center', behavior: settings.reducedMotion ? 'auto' : 'smooth' });
        row.classList.remove('flash');
        void (row as HTMLElement).offsetWidth;
        row.classList.add('flash');
        setTimeout(() => row.classList.remove('flash'), 1800);
      }, 360);
    });
    return () => clearTimeout(timer);
  });

  const cfg = $derived(U.cfg);
  const briefingOn = $derived(!!cfg && cfg.briefing_interval_min > 0);
  const anomOn = $derived(!!cfg?.anomalies_enabled);
  const morning = $derived(!!cfg?.briefing_morning);
  const level = $derived<Budget>(budgetOf(cfg));
  let sel = $state<Budget>('balanced');
  $effect(() => {
    sel = level;
  });

  const est = (k: Budget) => budgetPerDay(k, { briefing: briefingOn, morning, anomalies: anomOn, anomTypical });
  const cur = $derived(est(sel));
  const share = $derived(poolPct(cur.total, capacity));
  const shortPool = $derived(poolName?.replace(/^Gemini /, '') ?? null);

  const throttleSupported = $derived(!!cfg && 'pause_background_below_pct' in cfg);
  const throttleOn = $derived((cfg?.pause_background_below_pct ?? 0) > 0);

  function pick(k: Budget) {
    if (!cfg) return;
    const b = BUDGETS[k];
    void U.saveCfg(
      {
        ...(briefingOn ? { briefing_interval_min: b.briefing_interval_min } : {}),
        anomaly_max_per_hour: b.anomaly_max_per_hour,
        ...(throttleOn ? { pause_background_below_pct: b.pause_below_pct } : {}),
      },
      `Background AI: ${b.label}`,
    );
  }
  const setThrottle = (on: boolean) => U.saveCfg({ pause_background_below_pct: on ? BUDGETS[sel].pause_below_pct : 0 }, on ? `Background AI pauses under ${BUDGETS[sel].pause_below_pct}%` : 'Background AI never pauses');
  const setBriefing = (on: boolean) => U.saveCfg({ briefing_interval_min: on ? BUDGETS[sel].briefing_interval_min : 0 }, on ? 'Home briefing on' : 'Home briefing paused');
  const setAnomalies = (on: boolean) => U.saveCfg({ anomalies_enabled: on, ...(on ? { anomaly_max_per_hour: BUDGETS[sel].anomaly_max_per_hour } : {}) }, on ? 'Anomaly watch on' : 'Anomaly watch off');

  const every = (min: number) => (min >= 120 ? `Every ${min / 60} hours` : min === 60 ? 'Every hour' : `Every ${min} minutes`);
  const fmtN = (n: number) => `${Math.round(n)}`;
</script>

<Sheet bind:open title="Background AI" subtitle="Home briefing and Anomaly watch">
  {#if cfg}
    <div class="body">
      <div class="hero">
        <div class="seg">
          <Segmented options={BUDGET_KEYS.map((k) => ({ value: k, label: BUDGETS[k].label }))} bind:value={sel} onchange={pick} label="Background AI budget" />
          <div class="perlevel num" aria-hidden="true">
            {#each BUDGET_KEYS as k (k)}
              <span class:on={k === sel}>≈{est(k).total}/day</span>
            {/each}
          </div>
        </div>
        <div class="estimate">
          <p class="big metric">
            {#if cur.total}≈<NumberRoll value={cur.total} format={fmtN} />{:else}0{/if}
            <span class="unit">requests a day</span>
          </p>
          <p class="sub num">
            {#if !briefingOn && !anomOn}
              Both are off, so nothing runs in the background.
            {:else}
              {share != null && shortPool ? `${fmtPoolPct(share)} of the daily ${shortPool} quota. ` : ''}{BUDGETS[sel].blurb}
            {/if}
          </p>
        </div>
      </div>

      <ListGroup footer={!throttleSupported ? 'Update AlwaysOn on the PC to use auto-throttle.' : throttleOn ? `Briefings and checks pause when ${poolName ?? 'the quota'} is under ${cfg.pause_background_below_pct}%, so chat keeps working.` : 'Pauses briefings and checks before chat runs out.'}>
        <ListRow title="Auto-throttle when quota is low" icon="gauge" iconTint="good" haptic={false}>
          {#snippet accessory()}
            <Switch checked={throttleOn} disabled={U.savingCfg || !throttleSupported} label="Auto-throttle when quota is low" onchange={setThrottle} />
          {/snippet}
        </ListRow>
      </ListGroup>

      <div class="included" bind:this={included}>
      <ListGroup header="Included" footer="Briefings only run while a device is connected, so most days use less than the estimate.">
        <ListRow title="Home briefing" subtitle={briefingOn ? `${every(cfg.briefing_interval_min)}${morning ? ` · plus ${cfg.briefing_morning} morning` : ''} · ≈${cur.briefing}/day` : 'Paused. Home only updates when you open it.'} icon="sparkle" iconTint="accent" haptic={false}>
          {#snippet accessory()}
            <Switch checked={briefingOn} disabled={U.savingCfg} label="Home briefing" onchange={setBriefing} />
          {/snippet}
        </ListRow>
        <ListRow title="Anomaly watch" subtitle={anomOn ? `Up to ${cfg.anomaly_max_per_hour} ${cfg.anomaly_max_per_hour === 1 ? 'check' : 'checks'} an hour · ≈${Math.round(cur.anomalies)}/day` : 'Off. Unusual temps, fans and processes aren’t explained.'} icon="activity" iconTint="warn" haptic={false}>
          {#snippet accessory()}
            <Switch checked={anomOn} disabled={U.savingCfg} label="Anomaly watch" onchange={setAnomalies} />
          {/snippet}
        </ListRow>
      </ListGroup>
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .body > :global(.group),
  .included > :global(.group) {
    margin: 0;
  }
  /* focus highlight: a tinted wash that pulses twice and fades (opacity only) */
  .included :global(.lrow) {
    position: relative;
  }
  .included :global(.lrow.flash)::after {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--accent);
    pointer-events: none;
    animation: flash 1.8s var(--ease-out, ease) both;
  }
  @keyframes flash {
    0%,
    45% {
      opacity: 0;
    }
    15%,
    60% {
      opacity: 0.16;
    }
    100% {
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .included :global(.lrow.flash)::after {
    animation: none;
    opacity: 0.12;
  }
  .hero {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .perlevel {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin-top: 6px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }
  .perlevel .on {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .estimate p {
    margin: 0;
  }
  .big {
    display: flex;
    align-items: baseline;
    gap: 6px;
    font-size: var(--fs-title1, 1.75rem);
    line-height: 1.1;
  }
  .unit {
    font-size: var(--fs-subhead);
    font-weight: var(--w-regular, 400);
    color: var(--label-2);
    font-family: var(--font, inherit);
  }
  .sub {
    margin-top: 6px !important;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
    text-wrap: pretty;
  }
</style>
