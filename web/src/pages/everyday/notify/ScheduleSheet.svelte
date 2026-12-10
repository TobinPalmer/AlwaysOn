<!--
  "Send later" sheet: quick times (In 15 Minutes, In 1 Hour, Tonight 9 PM, Tomorrow 8 AM) or a
  custom day + time, with a summary of what will arrive. The agent holds the job (`/notify/schedule`)
  so it fires even when this phone is off.
-->
<script lang="ts">
  import { haptic } from '$lib/core/haptics';
  import { pressable } from '$lib/core/motion';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open: boolean;
    /** what will be sent, e.g. "Notification · Dinner’s ready" */
    summary: string;
    tone: string;
    pcName: string;
    onconfirm: (at: number) => Promise<void> | void;
  }
  let { open = $bindable(false), summary, tone, pcName, onconfirm }: Props = $props();

  const at = (base: Date, h: number, m = 0, addDays = 0) => {
    const d = new Date(base);
    d.setDate(d.getDate() + addDays);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  };
  const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const fmtWhen = (t: number) => {
    const d = new Date(t);
    const today = new Date();
    const tm = new Date(today);
    tm.setDate(tm.getDate() + 1);
    const day = d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === tm.toDateString() ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'long' });
    return `${day} at ${fmtTime(t)}`;
  };

  interface Preset {
    id: string;
    label: string;
    icon: IconName;
    at: number;
  }
  let now = $state(Date.now());
  $effect(() => {
    if (open) now = Date.now();
  });
  const presets = $derived.by<Preset[]>(() => {
    const n = new Date(now);
    const tonight = at(n, 21);
    const out: Preset[] = [
      { id: '15m', label: 'In 15 Minutes', icon: 'clock', at: Math.ceil((now + 15 * 60_000) / 60_000) * 60_000 },
      { id: '1h', label: 'In 1 Hour', icon: 'clock', at: Math.ceil((now + 60 * 60_000) / 60_000) * 60_000 },
    ];
    if (tonight - now > 30 * 60_000) out.push({ id: 'tonight', label: 'Tonight', icon: 'moon' as IconName, at: tonight });
    out.push({ id: 'morning', label: 'Tomorrow Morning', icon: 'sun', at: at(n, 8, 0, 1) });
    return out;
  });

  let pick = $state<string>('tonight');
  let day = $state<'today' | 'tomorrow'>('today');
  let time = $state('21:00');
  let busy = $state(false);

  const custom = $derived.by(() => {
    const [h, m] = time.split(':').map(Number);
    if (!Number.isFinite(h)) return null;
    return at(new Date(now), h, m || 0, day === 'tomorrow' ? 1 : 0);
  });
  const chosen = $derived(pick === 'custom' ? custom : (presets.find((p) => p.id === pick) ?? presets[0])?.at ?? null);
  const past = $derived(chosen !== null && chosen <= now + 30_000);

  $effect(() => {
    if (open && pick !== 'custom' && !presets.some((p) => p.id === pick)) pick = presets[presets.length - 1].id;
  });

  async function confirm() {
    if (chosen === null || past || busy) return;
    busy = true;
    try {
      await onconfirm(chosen);
      open = false;
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title="Send Later" subtitle={`Your PC sends it — this phone can be off`} detents={['auto']}>
  <div class="sch">
    <div class="what surface" style="--tone:{tone}">
      <span class="wic" aria-hidden="true"><Icon name="clock" size={16} stroke={2.2} /></span>
      <span class="wtx">{summary}</span>
    </div>

    <div class="opts surface" role="radiogroup" aria-label="When">
      {#each presets as p (p.id)}
        <button type="button" class="opt" role="radio" aria-checked={pick === p.id} use:pressable onclick={() => ((pick = p.id), haptic('select'))}>
          <span class="oic" aria-hidden="true"><Icon name={p.icon} size={18} stroke={2} /></span>
          <span class="olb">{p.label}</span>
          <span class="otm">{fmtTime(p.at)}</span>
          <span class="ock" aria-hidden="true">{#if pick === p.id}<Icon name="check" size={17} stroke={2.6} />{/if}</span>
        </button>
      {/each}
      <button type="button" class="opt" role="radio" aria-checked={pick === 'custom'} use:pressable onclick={() => ((pick = 'custom'), haptic('select'))}>
        <span class="oic" aria-hidden="true"><Icon name="calendar" size={18} stroke={2} /></span>
        <span class="olb">Pick a Time</span>
        <span class="otm"></span>
        <span class="ock" aria-hidden="true">{#if pick === 'custom'}<Icon name="check" size={17} stroke={2.6} />{/if}</span>
      </button>
      {#if pick === 'custom'}
        <div class="cust">
          <div class="cseg">
            <Segmented
              size="sm"
              label="Day"
              value={day}
              options={[
                { value: 'today', label: 'Today' },
                { value: 'tomorrow', label: 'Tomorrow' },
              ]}
              onchange={(v) => (day = v as 'today' | 'tomorrow')}
            />
          </div>
          <input class="ctime" type="time" bind:value={time} aria-label="Time" />
        </div>
      {/if}
    </div>

    {#if past}
      <p class="warn t-footnote">That time has already passed — pick a later one.</p>
    {/if}

    <Button full size="lg" icon="clock" loading={busy} disabled={chosen === null || past} onclick={confirm}>
      {chosen !== null ? `Send ${fmtWhen(chosen).replace(/^Today at/, 'at')}` : 'Schedule'}
    </Button>
    <p class="foot t-footnote">Arrives on {pcName} even if this phone is off. Cancel any time from Scheduled.</p>
  </div>
</Sheet>

<style>
  .sch {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-bottom: var(--sp-2);
  }
  .what {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px var(--card-pad);
    border-radius: var(--r-card);
  }
  .wic {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: color-mix(in oklch, var(--tone) 16%, transparent);
    color: var(--tone);
  }
  .wtx {
    min-width: 0;
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .opts {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .opt {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 50px;
    padding: 0 var(--card-pad);
    border: 0;
    background: transparent;
    color: var(--label);
    font: inherit;
    text-align: left;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color var(--dur-ui) var(--ease-out);
  }
  .opt:global([data-pressed]) {
    background: var(--fill-3);
  }
  .opt + .opt::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--card-pad) + 30px);
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .oic {
    width: 18px;
    color: var(--label-2);
    display: grid;
    place-items: center;
  }
  .olb {
    white-space: nowrap;
    flex: 1;
  }
  .otm {
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .ock {
    width: 18px;
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  .cust {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 4px var(--card-pad) 12px calc(var(--card-pad) + 30px);
  }
  .cseg {
    flex: 1;
    min-width: 0;
  }
  .ctime {
    min-height: 36px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-sm);
    background: var(--fill);
    color: var(--label);
    font: inherit;
    font-variant-numeric: tabular-nums;
    color-scheme: light dark;
  }
  .warn {
    margin: 0 var(--sp-2);
    color: var(--bad);
  }
  .foot {
    margin: 0 var(--sp-2);
    color: var(--label-3);
    text-align: center;
  }
</style>
