<!--
  CPU boost + power limits (G-Helper parity), per performance mode, as a grouped list:
    · CPU Boost: a row with a menu; applies at once with Undo.
    · Power Limits: a disclosure row (summary "50 W sustained · 54/65 W boost" in the subtitle, so the
      title never truncates). When the applied limits are above stock, a one-line note under it
      estimates the heat and battery cost, with a one-tap "Back to Stock" (Undo in the toast). Open it for Quiet / Stock / Max
      presets, the four limits (each with a trailing "+N W" badge when above the BIOS default), CPU
      undervolt and GPU clock offsets, and the Stability Guard (auto-revert to Stock after a crash,
      driver reset or WHEA error).
  Edits are staged. Values at or below stock apply with a tap; anything above stock or past a knob's
  risky threshold needs a hold. Limits stay ordered SPL ≤ sPPT ≤ fPPT while dragging.
  GET /perf/limits?mode, POST /perf/limits, POST /perf/cpu-boost, POST /perf/guard (mocked; backend gaps).
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Badge from '$lib/ui/Badge.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PerfMode } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import type { CpuBoost, LimitPreset, LimitPresetId, PerfLimits, PowerLimit, TuneKnob } from './types';

  interface Props {
    mode: PerfMode | null;
    modeLabel?: string;
  }
  let { mode, modeLabel = '' }: Props = $props();

  type LimitId = PowerLimit['id'];
  type KnobId = TuneKnob['id'];
  const BOOST: Record<CpuBoost, string> = { disabled: 'Disabled', efficient: 'Efficient', aggressive: 'Aggressive' };
  const ORDER: LimitId[] = ['spl', 'sppt', 'fppt'];
  const PRESET_ICON: Record<LimitPresetId, IconName> = { quiet: 'moon', stock: 'check-circle', max: 'arrow-up-circle' };

  let data = $state<PerfLimits | null>(null);
  let unsupported = $state(false);
  let err = $state<string | null>(null);
  let draft = $state<Partial<Record<LimitId, number>>>({});
  let tdraft = $state<Partial<Record<KnobId, number>>>({});
  let busy = $state(false);
  let open = $state(false);
  let boostMenu = $state<ReturnType<typeof ContextMenu>>();
  let loadedFor: PerfMode | null = null;

  async function load(m: PerfMode) {
    err = null;
    try {
      data = await api.get<PerfLimits>('/perf/limits', { query: { mode: m } });
      draft = {};
      tdraft = {};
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
  const kval = (k: TuneKnob) => tdraft[k.id] ?? k.value;
  const frac = (l: PowerLimit) => (val(l) - l.min) / (l.max - l.min);
  const knobs = $derived(data?.tuning ?? []);
  const presets = $derived(data?.presets ?? []);

  function setVal(l: PowerLimit, f: number) {
    if (!data) return;
    const v = Math.round(l.min + Math.max(0, Math.min(1, f)) * (l.max - l.min));
    if (v === val(l)) return;
    const next = { ...draft, [l.id]: v };
    // keep SPL ≤ sPPT ≤ fPPT: push neighbours instead of refusing the drag
    const i = ORDER.indexOf(l.id);
    if (i >= 0) {
      const get = (id: LimitId) => next[id] ?? data!.limits.find((x) => x.id === id)!.value;
      for (let j = i + 1; j < ORDER.length; j++) if (get(ORDER[j]) < get(ORDER[j - 1])) next[ORDER[j]] = get(ORDER[j - 1]);
      for (let j = i - 1; j >= 0; j--) if (get(ORDER[j]) > get(ORDER[j + 1])) next[ORDER[j]] = get(ORDER[j + 1]);
    }
    if (v === l.default) haptic('tick');
    draft = next;
  }
  function setKnob(k: TuneKnob, v: number) {
    tdraft = { ...tdraft, [k.id]: v };
  }

  /** a knob value is risky when it goes past `risky` toward its far end (deeper undervolt, higher clocks) */
  const riskyKnob = (k: TuneKnob, v: number) => (k.risky < 0 ? v < k.risky : v > k.risky);
  const changedLimits = $derived(data ? data.limits.filter((l) => draft[l.id] != null && draft[l.id] !== l.value) : []);
  const changedKnobs = $derived(knobs.filter((k) => tdraft[k.id] != null && tdraft[k.id] !== k.value));
  const changed = $derived(changedLimits.length > 0 || changedKnobs.length > 0);
  const aggressive = $derived(changedLimits.some((l) => val(l) > l.default) || changedKnobs.some((k) => riskyKnob(k, kval(k))));
  const matches = (pr: LimitPreset) =>
    !!data && Object.entries(pr.limits).every(([id, v]) => data!.limits.find((l) => l.id === id) && val(data!.limits.find((l) => l.id === id)!) === v) && Object.entries(pr.tuning).every(([id, v]) => { const k = knobs.find((x) => x.id === id); return !k || kval(k) === v; });
  const activePreset = $derived(presets.find(matches)?.id ?? null);
  const shownPreset = $derived(presets.find((x) => x.id === activePreset) ?? null);

  // summary for the collapsed row (applied values, not the draft). Lives in the subtitle so the
  // title never has to share its line with the numbers and the badge.
  const summary = $derived.by(() => {
    if (!data) return '';
    const at = (id: LimitId) => data!.limits.find((l) => l.id === id)?.value;
    const [spl, sppt, fppt] = ORDER.map(at);
    if (spl == null) return '';
    const boost = [sppt, fppt].filter((v) => v != null && v !== spl);
    return boost.length ? `${spl}\u00a0W sustained · ${boost.join('/')}\u00a0W boost` : `${spl}\u00a0W sustained`;
  });
  const aboveLimits = $derived(data ? data.limits.filter((l) => l.value > l.default) : []);
  const appliedAbove = $derived(aboveLimits.length > 0);
  /** rough cost of running above stock: extra watts → °C under load and battery life lost */
  const cost = $derived.by(() => {
    if (!data || !aboveLimits.length) return null;
    const extra = (id: LimitId) => {
      const l = aboveLimits.find((x) => x.id === id);
      return l ? l.value - l.default : 0;
    };
    const eS = extra('spl');
    const eB = Math.max(extra('sppt'), extra('fppt'));
    const eG = extra('gpu_boost');
    const base = data.limits.find((l) => l.id === 'spl')?.default ?? 45;
    const watts = Math.max(eS, eB, eG);
    const deg = Math.max(1, Math.round(eS * 0.55 + eB * 0.2 + eG * 0.3));
    const pct = Math.max(2, Math.round((100 * (eS + eB * 0.25 + eG * 0.5)) / (base + 15)));
    return { watts, deg, pct };
  });
  let stocking = $state(false);
  async function backToStock() {
    if (!data || !mode || !aboveLimits.length || stocking) return;
    const m = mode;
    const body: Record<string, unknown> = { mode: m };
    const prev: Record<string, unknown> = { mode: m };
    for (const l of aboveLimits) {
      body[l.id] = l.default;
      prev[l.id] = l.value;
    }
    stocking = true;
    try {
      const r = await api.post<PerfLimits>('/perf/limits', body);
      if (r && mode === m) data = r;
      draft = {};
      haptic('success');
      toast.undo(`${modeLabel || 'This mode'} is back to stock power limits`, () =>
        void api.post<PerfLimits>('/perf/limits', prev).then((x) => x && mode === m && (data = x)),
      );
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      stocking = false;
    }
  }
  const tunedApplied = $derived(knobs.some((k) => k.value !== k.default));

  function usePreset(pr: LimitPreset) {
    if (!data) return;
    haptic('select');
    const d: Partial<Record<LimitId, number>> = {};
    for (const l of data.limits) d[l.id] = pr.limits[l.id] ?? l.default;
    const t: Partial<Record<KnobId, number>> = {};
    for (const k of knobs) t[k.id] = pr.tuning[k.id] ?? k.default;
    draft = d;
    tdraft = t;
  }

  async function apply() {
    if (!data || !mode) return;
    const body: Record<string, unknown> = { mode };
    for (const l of changedLimits) body[l.id] = draft[l.id];
    for (const k of changedKnobs) body[k.id] = tdraft[k.id];
    busy = true;
    try {
      const r = await api.post<PerfLimits>('/perf/limits', body);
      if (r) data = r;
      draft = {};
      tdraft = {};
      haptic('success');
      toast.success(`Power limits applied${modeLabel ? ` to ${modeLabel}` : ''}`, {
        icon: 'gauge',
        detail: data?.guard?.enabled && aggressiveApplied() ? 'Stability Guard goes back to Stock if Windows crashes' : undefined,
      });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
  const aggressiveApplied = () => !!data && (data.limits.some((l) => l.value > l.default) || knobs.some((k) => k.value !== k.default));

  function revert() {
    haptic('light');
    draft = {};
    tdraft = {};
  }

  async function setBoost(b: CpuBoost) {
    if (!data || !mode || b === data.cpu_boost) return;
    const prev = data.cpu_boost;
    const m = mode;
    try {
      const r = await api.post<PerfLimits>('/perf/cpu-boost', { mode: b, mode_for: m });
      if (r) data = r;
      haptic('success');
      toast.undo(`CPU Boost set to ${BOOST[b]}`, () => void api.post<PerfLimits>('/perf/cpu-boost', { mode: prev, mode_for: m }).then((x) => x && mode === m && (data = x)));
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }

  async function setGuard(on: boolean) {
    if (!data?.guard) return;
    const prev = data.guard;
    data = { ...data, guard: { ...prev, enabled: on } };
    try {
      await api.post('/perf/guard', { enabled: on });
    } catch (e) {
      data = { ...data, guard: prev };
      haptic('error');
      toast.error(e);
    }
  }

  function toggle() {
    haptic('light');
    open = !open;
  }

  const signed = (v: number, unit: string) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)} ${unit}`;
  const when = (ts: number) => new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
</script>

{#if !unsupported}
  <ListGroup
    header="CPU & Power Limits"
    class="limits"
    footer={open ? undefined : `Saved separately for each mode${modeLabel ? ` · showing ${modeLabel}` : ''}. Higher limits run hotter and louder.`}
  >
    {#if data}
      <ContextMenu bind:this={boostMenu} title="CPU Boost" items={data.cpu_boost_modes.map((b) => ({ label: b === data!.cpu_boost_default ? `${BOOST[b]} (Default)` : BOOST[b], checked: b === data!.cpu_boost, run: () => void setBoost(b) }))}>
        <ListRow title="CPU Boost" icon="cpu" iconTint="accent" value={BOOST[data.cpu_boost]} chevron haptic="light" onclick={() => boostMenu?.show()} />
      </ContextMenu>
      <ListRow title="Power Limits" subtitle={summary} icon="gauge" iconTint="warn" haptic={false} onclick={toggle}>
        {#snippet accessory()}
          {#if appliedAbove}<Badge tone="warn">Above Stock</Badge>{:else if tunedApplied}<Badge tone="accent">Tuned</Badge>{/if}
          <span class="disc" class:open aria-hidden="true"><Icon name="chevron-down" size={15} stroke={2.4} /></span>
        {/snippet}
      </ListRow>
      {#if cost && !changed}
        <div class="cost" role="note">
          <span class="c-ic" aria-hidden="true"><Icon name="thermometer" size={14} stroke={2.2} /></span>
          <p>+{cost.watts}&nbsp;W over stock: about {cost.deg}°&nbsp;hotter and {cost.pct}%&nbsp;less battery under load.</p>
          <Button size="sm" variant="tinted" loading={stocking} onclick={backToStock}>Back to Stock</Button>
        </div>
      {/if}
      {#if open}
        <div class="panel">
          {#if presets.length}
            <div class="presets" role="group" aria-label="Presets">
              {#each presets as pr (pr.id)}
                <Pressable class="preset {activePreset === pr.id ? 'on' : ''}" label="{pr.label}: {pr.hint}" selected={activePreset === pr.id} disabled={busy} onclick={() => usePreset(pr)}>
                  <Icon name={PRESET_ICON[pr.id]} size={18} stroke={2} />{pr.label}
                </Pressable>
              {/each}
            </div>
            <p class="ph">{shownPreset ? shownPreset.hint : 'Custom values'}</p>
          {/if}

          {#each data.limits as l (l.id)}
            {@const v = val(l)}
            <div class="lim">
              <div class="lh">
                <span class="ll">{l.label}{#if !l.label.includes(l.short)} <small>{l.short}</small>{/if}</span>
                {#if v > l.default}<Badge tone="warn">+{v - l.default} {l.unit}</Badge>{/if}
                <span class="lv num">{v} {l.unit}</span>
              </div>
              <div class="track" style="--d:{(l.default - l.min) / (l.max - l.min)}">
                <Slider value={frac(l)} variant="line" tone="accent" label="{l.label} ({l.short})" format={() => `${v} ${l.unit}`} step={1 / (l.max - l.min)} disabled={busy} oninput={(f) => setVal(l, f)} onchange={(f) => setVal(l, f)} />
                <i class="tick" aria-hidden="true"></i>
              </div>
              <p class="hint">{l.hint}</p>
            </div>
          {/each}

          {#if knobs.length}
            <h4 class="sub-h">Undervolt &amp; Clocks</h4>
            {#each knobs as k (k.id)}
              {@const v = kval(k)}
              <div class="knob">
                <div class="kt">
                  <span class="ll">{k.label}{#if riskyKnob(k, v)} <Badge tone="warn" dot>Aggressive</Badge>{/if}</span>
                  <p class="hint">{k.hint}</p>
                </div>
                <Stepper value={v} min={k.min} max={k.max} step={k.step} size="sm" label={k.label} format={(n) => signed(n, k.unit)} disabled={busy} onchange={(n) => setKnob(k, n)} />
              </div>
            {/each}
          {/if}

          {#if data.guard}
            <div class="guard">
              <span class="g-ic" aria-hidden="true"><Icon name="shield" size={17} stroke={2.1} /></span>
              <div class="kt">
                <span class="ll">Stability Guard</span>
                <p class="hint">Goes back to Stock automatically after a crash, a graphics driver reset or a WHEA hardware error.</p>
                {#if data.guard.last_revert}
                  <p class="hint warn"><Icon name="warning" size={12} stroke={2.3} />Reverted {when(data.guard.last_revert.ts)} · {data.guard.last_revert.reason}</p>
                {/if}
              </div>
              <Switch checked={data.guard.enabled} label="Stability Guard" onchange={setGuard} />
            </div>
          {/if}

          {#if changed}
            <div class="acts">
              <Button variant="gray" full onclick={revert} disabled={busy}>Revert</Button>
              {#if aggressive}
                <HoldButton label="Hold to Apply" holdingLabel="Keep holding…" icon="gauge" tone="warn" full {busy} onconfirm={() => apply()} />
              {:else}
                <Button variant="filled" full loading={busy} onclick={() => apply()}>Apply</Button>
              {/if}
            </div>
            {#if aggressive}
              <p class="hint warn"><Icon name="warning" size={12} stroke={2.3} />Above stock: more heat and fan noise{data.guard?.enabled ? '. Stability Guard is on.' : ', and Stability Guard is off.'}</p>
            {/if}
          {/if}
        </div>
      {/if}
    {:else if err}
      <div class="panel err">
        <p>{err}</p>
        <Button size="sm" variant="tinted" icon="refresh" onclick={() => mode && load(mode)}>Try Again</Button>
      </div>
    {:else}
      <div class="panel sk">
        <Skeleton h={22} r="6px" />
        <Skeleton h={22} r="6px" />
      </div>
    {/if}
  </ListGroup>
{/if}

<style>
  .disc {
    display: grid;
    place-items: center;
    width: 20px;
    margin-left: 4px;
    margin-right: -4px;
    color: var(--label-4);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .disc.open {
    transform: rotate(180deg);
  }
  .cost {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-3) calc(var(--sp-4) + 41px);
    margin-top: -2px;
  }
  .c-ic {
    flex: none;
    align-self: flex-start;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 14%, transparent);
  }
  .cost p {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .cost :global(button) {
    flex: none;
  }
  .panel {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    animation: ao-rise-in 280ms var(--ease-out) both;
  }
  .panel::before {
    content: '';
    position: absolute;
    left: var(--sp-4);
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .panel.sk {
    animation: none;
  }
  .presets {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .presets :global(.preset) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 54px;
    padding: 8px 4px;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .presets :global(.preset.on) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ph {
    margin: -4px 2px 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .lim {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .lh {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 24px;
  }
  .ll {
    flex: 1;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    color: var(--label);
  }
  .ll small {
    font-size: var(--fs-caption1);
    font-weight: var(--w-regular);
    color: var(--label-3);
  }
  .lv {
    min-width: 46px;
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .track {
    position: relative;
  }
  .tick {
    position: absolute;
    top: 7px;
    bottom: 7px;
    left: calc(var(--d) * 100%);
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--label-3);
    opacity: 0.6;
    pointer-events: none;
  }
  .hint {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    margin: 0;
    font-size: var(--fs-caption1);
    line-height: 1.35;
    color: var(--label-3);
  }
  .hint.warn {
    color: var(--warn);
    align-items: center;
  }
  .sub-h {
    margin: var(--sp-2) 0 -2px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .knob,
  .guard {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .kt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .guard {
    margin-top: var(--sp-1);
    padding-top: var(--sp-3);
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .g-ic {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--good-bg, var(--fill-2));
    color: var(--good);
    align-self: flex-start;
  }
  .acts {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-1);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .err {
    align-items: flex-start;
    gap: var(--sp-2);
  }
  .err p {
    margin: 0;
    color: var(--label-2);
    font-size: var(--fs-subhead);
  }
  :global([data-motion='reduce']) .panel,
  :global([data-motion='reduce']) .acts {
    animation: none;
  }
</style>
