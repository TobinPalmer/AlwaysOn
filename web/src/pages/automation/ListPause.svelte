<!--
  Global "Pause all automations for…": the paused banner (rendered where this component sits) and the
  options sheet (portaled). The host owns the nav-bar button and binds `open`; `paused` is bindable
  so the host can swap that button to Resume.
  API (backend gap, mocked): GET/PUT/DELETE /automations/pause → {paused, until_ms, while, since_ms}
    PUT body: {until_ms} | {while: 'gaming'} | {indefinite: true}
-->
<script lang="ts" module>
  export interface PauseState {
    paused: boolean;
    until_ms: number | null;
    while: 'gaming' | null;
    since_ms: number | null;
    /** paused until the user resumes (no end time) */
    indefinite?: boolean;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { duration, timeOfDay } from '$lib/core/format';

  interface Props {
    open?: boolean;
    paused?: boolean;
    /** the first GET finished (or failed): the host keeps its Pause All button disabled until then */
    ready?: boolean;
  }
  let { open = $bindable(false), paused = $bindable(false), ready = $bindable(false) }: Props = $props();

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  let st = $state<PauseState | null>(null);
  let busy = $state(false);
  let now = $state(Date.now());

  $effect(() => {
    paused = !!st?.paused;
  });

  onMount(() => {
    api
      .get<PauseState>('/automations/pause')
      .then((s) => (st = s))
      .catch(() => {})
      .finally(() => (ready = true));
    // a few seconds per tick keeps the countdown and its bar honest without re-rendering every second
    const t = setInterval(() => {
      now = Date.now();
      if (st?.until_ms && st.until_ms <= now) {
        st = { paused: false, until_ms: null, while: null, since_ms: null };
        haptic('light');
        toast.show('Automations resumed', { icon: 'play', detail: 'The pause ended.' });
      }
    }, 5_000);
    return () => clearInterval(t);
  });

  /** next 8:00 AM: today if it's still early, otherwise tomorrow */
  function morning(from = now) {
    const d = new Date(from);
    d.setHours(8, 0, 0, 0);
    if (d.getTime() - from < 2 * 3600_000) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const inHour = $derived(now + 3600_000);
  const tomorrow = $derived(morning());
  const tomorrowLabel = $derived(new Date(tomorrow).toDateString() === new Date(now).toDateString() ? `Until ${timeOfDay(tomorrow)}` : `Until ${timeOfDay(tomorrow)} tomorrow`);

  async function pause(body: { until_ms: number } | { while: 'gaming' } | { indefinite: true }, label: string) {
    if (busy) return;
    busy = true;
    try {
      st = await api.put<PauseState>('/automations/pause', body);
      now = Date.now();
      haptic('success');
      open = false;
      toast.show('Automations paused', { icon: 'pause', detail: label });
    } catch (e) {
      haptic('error');
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) toast.warning('Update the agent to pause automations', { detail: 'This PC’s AlwaysOn agent doesn’t support pausing yet.' });
      else toast.error(e);
    } finally {
      busy = false;
    }
  }

  export async function resume() {
    if (busy) return;
    busy = true;
    const prev = st;
    st = { paused: false, until_ms: null, while: null, since_ms: null };
    try {
      st = await api.del<PauseState>('/automations/pause');
      haptic('success');
      toast.success('Automations resumed');
    } catch (e) {
      st = prev;
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }

  const detail = $derived.by(() => {
    if (!st?.paused) return '';
    if (st.while === 'gaming') return 'While you’re gaming · resumes when the game closes';
    if (st.indefinite) return st.since_ms ? `Since ${timeOfDay(st.since_ms)} · until you resume them` : 'Until you resume them';
    if (st.until_ms && st.until_ms - now < 60_000) return 'Resuming in less than a minute';
    if (st.until_ms) {
      const left = Math.max(60, Math.round((st.until_ms - now) / 1000));
      const sameDay = new Date(st.until_ms).toDateString() === new Date(now).toDateString();
      const mins = Math.ceil(left / 60);
      const span = mins < 60 ? `${mins} min` : duration(mins * 60, 2);
      return `${sameDay ? '' : 'Tomorrow · '}Resumes in ${span}`;
    }
    return '';
  });
  /** share of a timed pause still left (1 → 0), drawn as the banner's countdown bar like an iOS Focus timer */
  const left = $derived.by(() => {
    if (!st?.paused || !st.until_ms) return null;
    const start = st.since_ms ?? now;
    const total = st.until_ms - start;
    return total > 0 ? Math.min(1, Math.max(0, (st.until_ms - now) / total)) : null;
  });
  const title = $derived(st?.while === 'gaming' ? 'Paused While Gaming' : st?.until_ms ? `Paused Until ${timeOfDay(st.until_ms)}` : 'Automations Paused');
</script>

{#if st?.paused}
  <div class="banner surface" role="status" in:fly={{ y: -8, duration: dur(260) }} out:fly={{ y: -8, duration: dur(180) }}>
    <span class="bi"><Icon name={st.while === 'gaming' ? 'gamepad' : st.until_ms ? 'clock' : 'pause'} size={18} stroke={2.4} /></span>
    <span class="bt">
      <span class="bh">{title}</span>
      <span class="bd num">{detail}</span>
    </span>
    <Button variant="tinted" size="sm" icon="play" loading={busy} onclick={resume}>Resume</Button>
    {#if left !== null}
      <span class="bar" aria-hidden="true"><span class="fill" style:transform="scaleX({left})"></span></span>
    {/if}
  </div>
{/if}

<Sheet bind:open title="Pause All Automations" subtitle="Nothing runs on its own until they resume." detents={['auto']} closeButton class="ao-form-sheet">
  <ListGroup footer="You can still run any automation by hand while they’re paused.">
    <ListRow icon="clock" iconTint="accent" title="For 1 Hour" subtitle="Until {timeOfDay(inHour)}" disabled={busy} onclick={() => pause({ until_ms: inHour }, `Until ${timeOfDay(inHour)}`)} />
    <ListRow icon="moon" iconTint="cool" title="Until Tomorrow Morning" subtitle={tomorrowLabel} disabled={busy} onclick={() => pause({ until_ms: tomorrow }, tomorrowLabel)} />
    <ListRow icon="gamepad" iconTint="good" title="While I’m Gaming" subtitle="Resumes when your game closes" disabled={busy} onclick={() => pause({ while: 'gaming' }, 'Resumes when your game closes')} />
    <ListRow icon="pause" iconTint="neutral" title="Until I Resume" subtitle="No end time" disabled={busy} onclick={() => pause({ indefinite: true }, 'Until you resume them')} />
  </ListGroup>
</Sheet>

<style>
  .banner {
    position: relative;
    overflow: hidden;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px 12px 16px;
    margin-bottom: 22px;
  }
  .bi {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: color-mix(in oklch, var(--warn), transparent 80%);
    color: var(--warn);
  }
  .bt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .bh {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .bd {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  /* countdown: a hairline along the bottom that shrinks toward the resume time (transform only) */
  .bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    background: color-mix(in oklch, var(--warn), transparent 85%);
  }
  .fill {
    display: block;
    height: 100%;
    background: var(--warn);
    transform-origin: left center;
    transition: transform 5s linear;
  }
  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
  }
</style>
