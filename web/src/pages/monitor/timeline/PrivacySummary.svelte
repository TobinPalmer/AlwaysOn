<!--
  Privacy filter header: who used the camera, microphone and screen in the last 24 h, when, and for
  how long — plus the privacy-alert toggle.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import { alerts } from './alerts.svelte.js';
  import { deviceIcon, durationOf, PRIVACY, src, type DeviceKind, type Ev } from './model';

  interface Props {
    /** privacy events in the window (unmuted) */
    events: Ev[];
    window: string;
    /** the window mid-sentence ("the last 24 hours") */
    windowProse?: string;
    now: number;
    canAlert: boolean;
    onopen: (id: string) => void;
    onalerts: () => void;
  }
  let { events, window, windowProse, now, canAlert, onopen, onalerts }: Props = $props();

  const fmtDur = (s: number) => (s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);

  const rows = $derived(
    PRIVACY.map((source) => {
      const list = events.filter((e) => e.source === source).sort((a, b) => b.ts - a.ts);
      const secs = list.reduce((n, e) => n + (durationOf(e) ?? 0), 0);
      const devs = new Map<string, DeviceKind>();
      for (const e of list) if (e.device) devs.set(e.device.name, e.device.kind);
      return {
        source,
        s: src(source),
        list,
        secs,
        devices: [...devs].map(([name, kind]) => ({ name, kind })),
        locked: list.filter((e) => e.data?.locked === true || /locked/i.test(e.rawTitle)).length,
        last: list[0] ?? null,
      };
    }).filter((r) => r.list.length),
  );
  const risky = $derived(rows.reduce((n, r) => n + r.locked, 0) + events.filter((e) => e.device?.kind === 'unknown').length);

  async function toggle(on: boolean) {
    try {
      await alerts.setPrivacy(on);
      haptic(on ? 'success' : 'tick');
    } catch (e) {
      haptic('error');
      toast.error(e);
    }
  }
</script>

<section class="ps surface" aria-label="Privacy summary">
  <header class="ph">
    <span class="pt">{window}</span>
    {#if risky}
      <span class="risk"><Icon name="lock" size={12} stroke={2.4} /> {risky} while locked or unknown</span>
    {:else if rows.length}
      <span class="ok"><Icon name="check-circle" size={12} stroke={2.4} /> Only your devices</span>
    {/if}
  </header>
  {#if !rows.length}
    <p class="none">The camera, microphone and screen weren't used in {windowProse ?? `the ${window.toLowerCase()}`}.</p>
  {:else}
    <ul class="rows">
      {#each rows as r (r.source)}
        <li>
          <button class="row" onclick={() => r.last && (haptic('tick'), onopen(r.last.id))}>
            <span class="ic tint-{r.locked ? 'warn' : 'neutral'}" aria-hidden="true"><Icon name={r.s.icon} size={17} stroke={2} /></span>
            <span class="body">
              <span class="l1">
                <span class="nm">{r.s.label}</span>
                <span class="fig num">{r.list.length}× {#if r.secs}· {fmtDur(r.secs)}{/if}</span>
              </span>
              <span class="l2">
                {#each r.devices as d (d.name)}
                  <span class="dev" class:unknown={d.kind === 'unknown'}><Icon name={deviceIcon(d.kind)} size={11} stroke={2.4} />{d.kind === 'unknown' ? 'Unknown' : d.name}</span>
                {/each}
                {#if r.last}<span class="when">last {ago(Math.min(r.last.ts, now), now)}</span>{/if}
              </span>
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if canAlert && alerts.supported !== false}
    <div class="al">
      <button class="alt" onclick={onalerts}>
        <Icon name={alerts.privacy.on ? 'bell-ring' : 'bell'} size={16} stroke={2.2} />
        <span>Notify me when they're used</span>
      </button>
      <Switch checked={alerts.privacy.on} disabled={alerts.busy || alerts.supported === null} label="Camera and microphone alerts" onchange={toggle} />
    </div>
  {/if}
</section>

<style>
  .ps {
    border-radius: var(--r-card, 14px);
    padding: var(--sp-3) 0 0;
    overflow: hidden;
  }
  .ph {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-2);
  }
  .pt {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .risk,
  .ok {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .risk {
    color: var(--warn);
  }
  .ok {
    color: var(--good);
  }
  .none {
    margin: 0;
    padding: 0 var(--sp-4) var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: 8px var(--sp-4);
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
  }
  .row::after {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--fill);
    opacity: 0;
    pointer-events: none;
    transition: opacity 200ms var(--ease-out);
  }
  .row:active::after {
    opacity: 1;
    transition-duration: 0ms;
  }
  li + li .row::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--sp-4) + 34px + var(--sp-3));
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--dot-bg);
    color: var(--dot-fg);
  }
  .tint-warn {
    --dot-fg: var(--warn);
    --dot-bg: color-mix(in oklch, var(--warn) 18%, transparent);
  }
  .tint-neutral {
    --dot-fg: var(--label-2);
    --dot-bg: var(--fill);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .l1 {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .nm {
    font-weight: var(--w-semibold);
  }
  .fig {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .l2 {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
  }
  .dev {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 20px;
    padding: 0 7px 0 6px;
    border-radius: var(--r-pill);
    background: var(--fill);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .dev :global(svg) {
    color: var(--label-2);
  }
  .dev.unknown {
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .dev.unknown :global(svg) {
    color: var(--warn);
  }
  .when {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .al {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
    border-top: 0.5px solid var(--separator);
  }
  .alt {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 44px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    text-align: left;
    -webkit-tap-highlight-color: transparent;
  }
  .alt :global(svg) {
    color: var(--accent);
  }
</style>
