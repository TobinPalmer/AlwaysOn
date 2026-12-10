<!--
  CPU boost + power limits (G-Helper parity): CPU boost mode and the AMD/Intel package limits
  (SPL sustained, sPPT slow boost, fPPT fast boost) plus NVIDIA Dynamic Boost, per performance mode.
  Edits are staged; values at or below the BIOS default apply with a tap, anything above it needs a
  hold (more heat, more fan noise). Limits stay ordered SPL ≤ sPPT ≤ fPPT while dragging.
  GET /perf/limits?mode, POST /perf/limits, POST /perf/cpu-boost (mocked; backend gap).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import type { PerfMode } from '$lib/types/system';
  import type { CpuBoost, PerfLimits, PowerLimit } from './types';

  interface Props {
    mode: PerfMode | null;
    modeLabel?: string;
  }
  let { mode, modeLabel = '' }: Props = $props();

  const BOOST: Record<CpuBoost, string> = { disabled: 'Disabled', efficient: 'Efficient', aggressive: 'Aggressive' };
  const RANK: Record<CpuBoost, number> = { disabled: 0, efficient: 1, aggressive: 2 };
  const ORDER: PowerLimit['id'][] = ['spl', 'sppt', 'fppt'];

  let data = $state<PerfLimits | null>(null);
  let unsupported = $state(false);
  let err = $state<string | null>(null);
  let draft = $state<Partial<Record<PowerLimit['id'], number>>>({});
  let boost = $state<CpuBoost | null>(null);
  let busy = $state(false);
  let loadedFor: PerfMode | null = null;

  async function load(m: PerfMode) {
    err = null;
    try {
      data = await api.get<PerfLimits>('/perf/limits', { query: { mode: m } });
      draft = {};
      boost = null;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) unsupported = true;
      else err = e instanceof Error ? e.message : 'Couldn’t read the power limits';
    }
  }
  $effect(() => {
    if (!mode || mode === loadedFor) return;
    loadedFor = mode;
    data = null;
    load(mode);
  });

  const val = (l: PowerLimit) => draft[l.id] ?? l.value;
  const frac = (l: PowerLimit) => (val(l) - l.min) / (l.max - l.min);
  const curBoost = $derived(boost ?? data?.cpu_boost ?? 'efficient');

  function setVal(l: PowerLimit, f: number) {
    if (!data) return;
    const v = Math.round(l.min + Math.max(0, Math.min(1, f)) * (l.max - l.min));
    if (v === val(l)) return;
    const next = { ...draft, [l.id]: v };
    // keep SPL ≤ sPPT ≤ fPPT: push neighbours instead of refusing the drag
    const i = ORDER.indexOf(l.id);
    if (i >= 0) {
      const get = (id: PowerLimit['id']) => next[id] ?? data!.limits.find((x) => x.id === id)!.value;
      for (let j = i + 1; j < ORDER.length; j++) if (get(ORDER[j]) < get(ORDER[j - 1])) next[ORDER[j]] = get(ORDER[j - 1]);
      for (let j = i - 1; j >= 0; j--) if (get(ORDER[j]) > get(ORDER[j + 1])) next[ORDER[j]] = get(ORDER[j + 1]);
    }
    if (v === l.default) haptic('tick');
    draft = next;
  }

  const changed = $derived(
    !!data && (data.limits.some((l) => draft[l.id] != null && draft[l.id] !== l.value) || (boost != null && boost !== data.cpu_boost)),
  );
  const above = $derived(
    !!data && (data.limits.some((l) => val(l) > l.default && val(l) !== l.value) || (boost != null && boost !== data.cpu_boost && RANK[boost] > RANK[data.cpu_boost_default])),
  );
  const offDefault = $derived(!!data && (data.limits.some((l) => val(l) !== l.default) || curBoost !== data.cpu_boost_default));

  async function apply(vals?: Partial<Record<PowerLimit['id'], number>>, b?: CpuBoost) {
    if (!data || !mode) return;
    const lim = vals ?? Object.fromEntries(data.limits.filter((l) => draft[l.id] != null && draft[l.id] !== l.value).map((l) => [l.id, draft[l.id]]));
    const nb = b ?? (boost != null && boost !== data.cpu_boost ? boost : null);
    busy = true;
    try {
      let r: PerfLimits | null = null;
      if (Object.keys(lim).length) r = await api.post<PerfLimits>('/perf/limits', { ...lim, mode });
      if (nb) r = await api.post<PerfLimits>('/perf/cpu-boost', { mode: nb, mode_for: mode });
      if (r) data = r;
      draft = {};
      boost = null;
      haptic('success');
      toast.success(`Power limits applied${modeLabel ? ` to ${modeLabel}` : ''}`, { icon: 'bolt' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
  function revert() {
    haptic('light');
    draft = {};
    boost = null;
  }
  function resetDefaults() {
    if (!data) return;
    haptic('medium');
    apply(Object.fromEntries(data.limits.map((l) => [l.id, l.default])), data.cpu_boost_default);
  }
</script>

{#if !unsupported}
  <Card title="CPU & Power Limits" icon="bolt" tint="warn">
    {#snippet accessory()}
      {#if data && offDefault && !changed}
        <Button size="sm" variant="plain" icon="restart" onclick={resetDefaults} disabled={busy}>Defaults</Button>
      {/if}
    {/snippet}
    {#if data}
      <div class="lim">
        <div class="boost">
          <div class="b-head">
            <span>CPU Boost</span>
            <small>BIOS default: {BOOST[data.cpu_boost_default]}</small>
          </div>
          <Segmented
            value={curBoost}
            size="sm"
            label="CPU boost"
            options={data.cpu_boost_modes.map((m) => ({ value: m, label: BOOST[m] }))}
            onchange={(v) => (boost = v)}
          />
        </div>
        {#each data.limits as l (l.id)}
          {@const v = val(l)}
          <div class="row">
            <div class="track" style="--d:{(l.default - l.min) / (l.max - l.min)}">
              <Slider
                value={frac(l)}
                tone="accent"
                showLabel
                showValue
                label={l.label.includes(l.short) ? l.label : `${l.label} · ${l.short}`}
                format={() => `${v} ${l.unit}`}
                step={1 / (l.max - l.min)}
                disabled={busy}
                oninput={(f) => setVal(l, f)}
                onchange={(f) => setVal(l, f)}
              />
              <i class="tick" aria-hidden="true"></i>
            </div>
            <p class="hint" class:hot={v > l.default}>
              {#if v > l.default}<Icon name="thermometer" size={12} stroke={2.3} />{`${v - l.default} ${l.unit} above default · `}{/if}{l.hint}
            </p>
          </div>
        {/each}

        {#if changed}
          <div class="acts">
            <Button variant="gray" full onclick={revert} disabled={busy}>Revert</Button>
            {#if above}
              <HoldButton label="Hold to Apply" holdingLabel="Keep holding…" icon="bolt" tone="warn" full {busy} onconfirm={() => apply()} />
            {:else}
              <Button variant="filled" full loading={busy} onclick={() => apply()}>Apply</Button>
            {/if}
          </div>
          {#if above}<p class="warnline"><Icon name="warning" size={13} stroke={2.2} />Above the BIOS default — more heat and fan noise.</p>{/if}
        {/if}
      </div>
    {:else if err}
      <div class="err">
        <p>{err}</p>
        <Button size="sm" variant="tinted" icon="refresh" onclick={() => mode && load(mode)}>Try Again</Button>
      </div>
    {:else}
      <div class="lim">
        <Skeleton h={32} r="9px" />
        {#each [0, 1, 2, 3] as i (i)}<Skeleton h={52} r="14px" />{/each}
      </div>
    {/if}
  </Card>
{/if}

<style>
  .lim {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .boost {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: var(--sp-1);
  }
  .b-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .b-head small {
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular);
    color: var(--label-3);
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .track {
    position: relative;
  }
  .tick {
    position: absolute;
    top: 8px;
    bottom: 8px;
    left: calc(var(--d) * 100%);
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--label-3);
    opacity: 0.55;
    pointer-events: none;
  }
  .hint {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 4px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .hint.hot {
    color: var(--warn);
  }
  .acts {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-1);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .warnline {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: -4px 4px 0;
    font-size: var(--fs-footnote);
    color: var(--warn);
  }
  .err {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
  }
  .err p {
    margin: 0;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
</style>
