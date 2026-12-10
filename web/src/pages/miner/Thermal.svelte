<!--
  Thermal Guard — pushed from Miner Settings ("Customize…"). Every thermal limit (GPU + CPU ease-off
  and pause marks, timing) and the manual GPU tuning overrides (power limit, core clock lock, memory
  offset). Optimize sets the GPU values from a benchmark; here they're hand overrides with a Default
  reset. Shares the config store with Miner Settings (debounced, optimistic saves).
  Deep link: #/miner/config/thermal?section=gpu|cpu|timing
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { duration, num } from '$lib/core/format';
  import type { PageProps } from '$lib/router/routes';
  import type { MinerStatus } from '$lib/types/miner';
  import NumStep from './NumStep.svelte';
  import ThermalBar from './ThermalBar.svelte';
  import { minerCfg, setPowerLimit, GPU_PL, type GpuOc, type MinerConfigX } from './configStore.svelte.js';

  let { params }: PageProps = $props();

  const st = topic<MinerStatus>('miner');
  const cfg = $derived(minerCfg.cfg);
  const g = $derived(st.value?.gpu);
  const save = (mut: (c: MinerConfigX) => void, delay = 0) => minerCfg.save(mut, delay);
  $effect(() => {
    minerCfg.load();
  });
  const unsupported = $derived(caps.known && !caps.has('miner'));

  const deg = (v: number) => `${v}°`;
  const secs = (v: number) => (v >= 120 ? duration(v, 2) : `${v}s`);

  // ----- GPU tuning (gpu_oc is a proposed agent field — the section hides when the agent omits it)
  const CORE = { min: 1000, max: 2700, step: 15 } as const;
  const MEM = { min: -1000, max: 2000, step: 50 } as const;
  const oc = $derived(cfg?.gpu_oc);
  const ocOn = $derived(cfg?.gpu_oc !== undefined);
  const anySet = $derived(oc?.power_limit_w != null || oc?.core_lock_mhz != null || oc?.mem_offset_mhz != null);
  /** Stepping from Default starts at the clock the GPU runs now (rounded to a detent). */
  const coreBase = $derived(Math.min(CORE.max, Math.max(CORE.min, Math.round((g?.core_mhz ?? 2100) / CORE.step) * CORE.step)));
  const plain = (v: number) => num(v);
  const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${plain(Math.abs(v))} MHz`;

  function setOc(mut: (o: GpuOc) => void, delay = 600) {
    save((c) => {
      c.gpu_oc = { power_limit_w: null, core_lock_mhz: null, mem_offset_mhz: null, ...c.gpu_oc };
      mut(c.gpu_oc);
    }, delay);
  }
  function resetOne(key: keyof GpuOc) {
    haptic('light');
    setOc((o) => (o[key] = null), 0);
  }
  function resetAll() {
    const before = { power_limit_w: null, core_lock_mhz: null, mem_offset_mhz: null, ...oc };
    haptic('medium');
    setOc((o) => {
      o.power_limit_w = null;
      o.core_lock_mhz = null;
      o.mem_offset_mhz = null;
    }, 0);
    toast.undo('GPU tuning back to defaults', () => setOc((o) => Object.assign(o, before), 0));
  }

  // ----- deep link: ?section=gpu|cpu|timing
  let didLink = false;
  $effect(() => {
    const sec = params.section;
    if (!cfg || didLink || !sec) return;
    didLink = true;
    tick().then(() => {
      const el = document.getElementById(`sec-${sec}`);
      el?.scrollIntoView({ block: 'start', behavior: 'auto' });
      if (!el) return;
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 2000);
    });
  });
</script>

<Page title="Thermal Guard" large={false}>
  {#snippet actions()}
    <span class="saving" aria-live="polite">
      {#if minerCfg.saving}<Spinner size={16} />{:else if minerCfg.justSaved}<span class="ok"><Icon name="check" size={16} stroke={2.6} /> Saved</span>{/if}
    </span>
  {/snippet}

  {#if unsupported}
    <EmptyState icon="miner" title="No Miner on This PC" body="The agent on this PC doesn't include the miner module." />
  {:else if minerCfg.err && !cfg}
    <EmptyState icon="warning" tone="bad" title="Couldn't Load Settings" body={minerCfg.err}>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => minerCfg.load()}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if !cfg}
    <div class="stack">
      <Skeleton h="180px" r="var(--r-card)" />
      <Skeleton h="180px" r="var(--r-card)" delay={80} />
      <Skeleton h="160px" r="var(--r-card)" delay={160} />
    </div>
  {:else}
    {@const th = cfg.thermal}
    <div class="stack">
      <ListGroup footer={th.enabled ? undefined : 'Off — mining runs flat out however hot the PC gets. Turn on to set limits.'}>
        <ListRow title="Thermal Guard" icon="shield" iconTint="good" chevron={false}>
          {#snippet accessory()}<Switch checked={th.enabled} label="Thermal guard" onchange={(v) => save((c) => (c.thermal.enabled = v))} />{/snippet}
        </ListRow>
      </ListGroup>

      {#if th.enabled}
        <!-- ============================================================ GPU -->
        <section id="sec-gpu-limits">
          <ListGroup header="GPU" footer={`Resumes once the GPU is back under ${deg(th.gpu_reduce_c - th.resume_margin_c)}.`}>
            <div class="preview">
              <ThermalBar
                label="GPU now"
                icon="gpu"
                value={g?.temp_c}
                warnAt={th.gpu_reduce_c}
                badAt={th.gpu_stop_c}
                max={100}
                detail={g?.hotspot_c != null ? `Hotspot ${Math.round(g.hotspot_c)}°` : undefined}
                onlimits={(w, b) =>
                  save((c) => {
                    c.thermal.gpu_reduce_c = w;
                    c.thermal.gpu_stop_c = b;
                  })}
              />
            </div>
            <ListRow title="Ease Off At" icon="thermometer" iconTint="warn" chevron={false}>
              {#snippet accessory()}<NumStep label="GPU ease off temperature" value={th.gpu_reduce_c} min={60} max={th.gpu_stop_c - 1} format={deg} onchange={(v) => save((c) => (c.thermal.gpu_reduce_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Pause At" icon="pause" iconTint="bad" chevron={false}>
              {#snippet accessory()}<NumStep label="GPU pause temperature" value={th.gpu_stop_c} min={th.gpu_reduce_c + 1} max={95} format={deg} onchange={(v) => save((c) => (c.thermal.gpu_stop_c = v), 700)} />{/snippet}
            </ListRow>
          </ListGroup>
        </section>

        <!-- ============================================================ CPU -->
        <section id="sec-cpu">
          <ListGroup header="CPU" footer={`Resumes once the CPU is back under ${deg(th.cpu_reduce_c - th.resume_margin_c)}.`}>
            <div class="preview">
              <ThermalBar
                label="CPU now"
                icon="cpu"
                value={st.value?.cpu.temp_c}
                warnAt={th.cpu_reduce_c}
                badAt={th.cpu_stop_c}
                max={105}
                onlimits={(w, b) =>
                  save((c) => {
                    c.thermal.cpu_reduce_c = w;
                    c.thermal.cpu_stop_c = b;
                  })}
              />
            </div>
            <ListRow title="Ease Off At" icon="thermometer" iconTint="warn" chevron={false}>
              {#snippet accessory()}<NumStep label="CPU ease off temperature" value={th.cpu_reduce_c} min={60} max={th.cpu_stop_c - 1} format={deg} onchange={(v) => save((c) => (c.thermal.cpu_reduce_c = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Pause At" icon="pause" iconTint="bad" chevron={false}>
              {#snippet accessory()}<NumStep label="CPU pause temperature" value={th.cpu_stop_c} min={th.cpu_reduce_c + 1} max={100} format={deg} onchange={(v) => save((c) => (c.thermal.cpu_stop_c = v), 700)} />{/snippet}
            </ListRow>
          </ListGroup>
        </section>

        <!-- ============================================================ timing -->
        <section id="sec-timing">
          <ListGroup
            header="Timing"
            footer={`Eases off after ${secs(th.sustain_seconds)} above the mark. A pause lasts at least ${secs(th.cooldown_seconds)}, then mining resumes ${th.resume_margin_c}° under the ease-off mark.`}
          >
            <ListRow title="Sustained For" icon="clock" iconTint="neutral" chevron={false}>
              {#snippet accessory()}<NumStep label="Sustain seconds" value={th.sustain_seconds} min={5} max={120} step={5} format={secs} onchange={(v) => save((c) => (c.thermal.sustain_seconds = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Cool-Down" icon="fan" iconTint="cool" chevron={false}>
              {#snippet accessory()}<NumStep label="Cooldown seconds" value={th.cooldown_seconds} min={15} max={900} step={15} format={secs} onchange={(v) => save((c) => (c.thermal.cooldown_seconds = v), 700)} />{/snippet}
            </ListRow>
            <ListRow title="Resume Margin" icon="play" iconTint="good" chevron={false}>
              {#snippet accessory()}<NumStep label="Resume margin" value={th.resume_margin_c} min={2} max={20} format={deg} onchange={(v) => save((c) => (c.thermal.resume_margin_c = v), 700)} />{/snippet}
            </ListRow>
          </ListGroup>
        </section>
      {/if}

      <!-- ============================================================ GPU tuning -->
      {#if ocOn}
        <section id="sec-gpu">
          <ListGroup header="GPU Tuning" footer="Manual overrides — Optimize sets these from a benchmark. Default leaves the driver in charge. Applied live, no restart.">
            <ContextMenu title="Power Limit" items={[{ label: 'Reset to Default', icon: 'refresh', disabled: oc?.power_limit_w == null, run: () => resetOne('power_limit_w') }]}>
              <ListRow title="Power Limit" subtitle={g?.power_w != null ? `Drawing ${Math.round(g.power_w)} W` : undefined} icon="bolt" iconTint="warn" chevron={false}>
                {#snippet accessory()}
                  <NumStep
                    label="GPU power limit"
                    value={oc?.power_limit_w ?? GPU_PL.max}
                    min={GPU_PL.min}
                    max={GPU_PL.max}
                    step={GPU_PL.step}
                    format={(v) => (v >= GPU_PL.max ? 'Default' : `${v} W`)}
                    onchange={(v) => setPowerLimit(v, 700)}
                  />
                {/snippet}
              </ListRow>
            </ContextMenu>
            <ContextMenu title="Core Clock Lock" items={[{ label: 'Reset to Default', icon: 'refresh', disabled: oc?.core_lock_mhz == null, run: () => resetOne('core_lock_mhz') }]}>
              <ListRow title="Core Clock Lock" subtitle={g?.core_mhz != null ? `Running ${plain(g.core_mhz)} MHz` : undefined} icon="gauge" iconTint="accent" chevron={false}>
                {#snippet accessory()}
                  <NumStep
                    label="Core clock lock"
                    value={oc?.core_lock_mhz ?? coreBase}
                    min={CORE.min}
                    max={CORE.max}
                    step={CORE.step}
                    format={(v) => (oc?.core_lock_mhz == null ? 'Default' : `${plain(v)} MHz`)}
                    onchange={(v) => setOc((o) => (o.core_lock_mhz = v))}
                  />
                {/snippet}
              </ListRow>
            </ContextMenu>
            <ContextMenu title="Memory Offset" items={[{ label: 'Reset to Default', icon: 'refresh', disabled: oc?.mem_offset_mhz == null, run: () => resetOne('mem_offset_mhz') }]}>
              <ListRow title="Memory Offset" subtitle={g?.mem_mhz != null ? `Running ${plain(g.mem_mhz)} MHz` : undefined} icon="memory" iconTint="cool" chevron={false}>
                {#snippet accessory()}
                  <NumStep
                    label="Memory clock offset"
                    value={oc?.mem_offset_mhz ?? 0}
                    min={MEM.min}
                    max={MEM.max}
                    step={MEM.step}
                    format={(v) => (v === 0 ? 'Default' : signed(v))}
                    onchange={(v) => setOc((o) => (o.mem_offset_mhz = v === 0 ? null : v))}
                  />
                {/snippet}
              </ListRow>
            </ContextMenu>
            {#if anySet}
              <ListRow title="Reset to Defaults" icon="refresh" iconTint="neutral" chevron={false} onclick={resetAll} />
            {/if}
          </ListGroup>
        </section>
      {/if}
    </div>
  {/if}
</Page>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-bottom: var(--sp-6);
  }
  section {
    position: relative;
    scroll-margin-top: calc(var(--safe-top) + var(--nav-h) + 8px);
  }
  /* deep-link highlight (same as Miner Settings): a ring around the section, opacity only */
  section::after {
    content: '';
    position: absolute;
    inset: -4px;
    border-radius: calc(var(--r-card) + 4px);
    box-shadow: 0 0 0 3px var(--accent-soft);
    opacity: 0;
    pointer-events: none;
  }
  section:global(.flash)::after {
    animation: ring 1.8s var(--ease-out);
  }
  @keyframes ring {
    0% {
      opacity: 0;
    }
    15%,
    55% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    section:global(.flash)::after {
      animation-duration: 2.4s;
      animation-timing-function: steps(1, end);
    }
  }
  .saving {
    display: inline-flex;
    align-items: center;
    min-width: 64px;
    justify-content: flex-end;
    padding-right: 8px;
    color: var(--label-3);
  }
  .ok {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--good);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    animation: ao-fade-in 0.2s var(--ease-out);
  }
  .preview {
    padding: var(--sp-3) var(--card-pad) var(--sp-2);
    border-bottom: 0.5px solid var(--separator);
  }
</style>
