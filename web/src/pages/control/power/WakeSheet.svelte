<!--
  Wake sheet: when to wake the PC, how often, and what to do once it's up.
    Once + "Just wake" + wake timer   → POST /power/wake-timer {at_ms}
    anything else                      → POST /automations with a schedule trigger carrying
                                         `wake: 'timer' | 'wol'`, then the steps — e.g. wake at
                                         3:00, install updates, then sleep (see `wakeAutomation`).
  The wheel opens on the next likely time (the current timer, else the usual wake time rounded to
  5 min, else 7:00 AM) and spins endlessly. The summary + primary button are a sticky sheet footer
  (never scrolled away, never under the tab bar / home indicator).
-->
<script lang="ts" module>
  import type { WakeTask as Task } from '../power';
  export type Repeat = 'once' | 'weekdays' | 'daily' | 'weekends';
  export interface WakePreset {
    task?: Task;
    repeat?: Repeat;
    at?: number;
  }
</script>

<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import TimeWheel from './TimeWheel.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import { nextAt, nextFire, minOfDay, hm, dayWord, daysLabel, whenAt, hhmm, wakeAutomation, fmtDur, type WakeInfo, type WakeTask, type WakeMethod } from '../power';
  import type { Automation, ShortcutsTopic, Shortcut, Weekday } from '$lib/types/extras';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open: boolean;
    wake: WakeInfo;
    preset?: WakePreset | null;
    onstate: (s: unknown) => void;
    oncreated: (a: Automation) => void;
  }
  let { open = $bindable(false), wake, preset = null, onstate, oncreated }: Props = $props();

  const hasAuto = $derived(!caps.known || caps.has('automations'));
  const shortcutsT = topic<ShortcutsTopic>('shortcuts');
  let shortcutsFetched = $state<Shortcut[] | null>(null);
  const shortcuts = $derived(shortcutsT.value?.shortcuts ?? shortcutsFetched ?? []);

  let at = $state(7 * 60);
  let repeat = $state<Repeat>('once');
  let task = $state<WakeTask>('none');
  let mineHours = $state(3);
  let shortcutId = $state<string | null>(null);
  let sleepAfter = $state(true);
  let method = $state<WakeMethod>('timer');
  let busy = $state<'set' | 'clear' | null>(null);

  /** the next likely wake time: the current timer, else the usual wake time (rounded to 5 min), else 7:00 AM */
  function likely(): number {
    if (wake.timer) return minOfDay(wake.timer.at_ms);
    const lw = wake.last_wake?.ts;
    if (lw) {
      const m = Math.round(minOfDay(lw) / 5) * 5;
      if (m >= 4 * 60 && m <= 11 * 60) return m % 1440;
    }
    return 7 * 60;
  }
  // reset to sensible defaults every time the sheet opens (also when opened by a deep link)
  let wasOpen = false;
  $effect(() => {
    const o = open;
    if (o && !wasOpen) {
      at = preset?.at ?? likely();
      repeat = preset?.repeat ?? 'once';
      task = preset?.task ?? 'none';
      sleepAfter = true;
      method = 'timer';
      if (!shortcutsT.value && !shortcutsFetched) api.get<ShortcutsTopic>('/shortcuts').then((r) => (shortcutsFetched = r.shortcuts ?? []), () => (shortcutsFetched = []));
    }
    wasOpen = o;
  });

  const DAYS: Record<Repeat, Weekday[]> = { once: [], daily: [], weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'], weekends: ['sat', 'sun'] };
  const REPEATS: { value: Repeat; label: string }[] = [
    { value: 'once', label: 'Once' },
    { value: 'weekdays', label: 'Weekdays' },
    { value: 'daily', label: 'Every Day' },
    { value: 'weekends', label: 'Weekends' },
  ];
  const TASKS = $derived<{ id: WakeTask; icon: IconName; title: string; sub: string; off?: boolean }[]>([
    { id: 'none', icon: 'sunrise', title: 'Just wake', sub: 'Stays on 30 min, then follows the power plan' },
    { id: 'updates', icon: 'package', title: 'Install updates', sub: 'Windows Update, winget and the rest' },
    { id: 'mine', icon: 'pickaxe', title: `Mine for ${fmtDur(mineHours * 3600)}`, sub: 'Cheap off-peak hours' },
    { id: 'shortcut', icon: 'shortcut', title: 'Run a shortcut', sub: shortcuts.length ? (shortcuts.find((s) => s.id === shortcutId)?.name ?? shortcuts[0].name) : 'No shortcuts yet', off: !shortcuts.length },
  ]);
  const shortcut = $derived(task === 'shortcut' ? (shortcuts.find((s) => s.id === shortcutId) ?? shortcuts[0] ?? null) : null);
  function pickTask(id: WakeTask) {
    task = id;
    if (id === 'shortcut' && !shortcutId) shortcutId = shortcuts[0]?.id ?? null;
  }

  const days = $derived(DAYS[repeat]);
  const firstMs = $derived(repeat === 'once' ? nextAt(at) : (nextFire({ time: hhmm(at), weekdays: days }) ?? nextAt(at)));
  const needsAuto = $derived(repeat !== 'once' || task !== 'none' || method === 'wol');
  const wolOk = $derived(wake.wol.armed);
  const summary = $derived(
    `${repeat === 'once' ? `Wakes ${dayWord(firstMs)}` : `Wakes ${daysLabel(days).toLowerCase()}`} at ${hm(at)}` +
      (task === 'none' ? '' : `, ${task === 'shortcut' ? `runs “${shortcut?.name ?? 'a shortcut'}”` : task === 'updates' ? 'installs updates' : `mines for ${fmtDur(mineHours * 3600)}`}${sleepAfter ? ', then sleeps' : ''}`) +
      (repeat === 'once' ? '.' : `. Next: ${whenAt(firstMs)}.`),
  );

  async function setTimer(at_ms: number | null) {
    busy = at_ms ? 'set' : 'clear';
    try {
      onstate(await api.post('/power/wake-timer', { at_ms }));
      haptic('success');
      if (at_ms) toast.success(`Wakes ${dayWord(at_ms)} at ${timeOfDay(at_ms)}`, { icon: 'sunrise' });
      else toast.show('Wake timer off', { icon: 'sunrise' });
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  async function create() {
    busy = 'set';
    try {
      const body = wakeAutomation({ min: at, days, method, task, shortcut: shortcut ? { id: shortcut.id, name: shortcut.name } : null, mineHours, sleepAfter });
      let a = await api.post<Automation>('/automations', body);
      // a one-off run disarms itself first (real `automation.set_enabled`), like the When… schedules
      if (repeat === 'once') a = await api.put<Automation>(`/automations/${a.id}`, { actions: [{ action: 'automation.set_enabled', args: { id: a.id, enabled: false } }, ...a.actions] }).catch(() => a);
      oncreated(a);
      haptic('success');
      toast.success(summary.replace(/ Next:.*$/, ''), { icon: 'sunrise', action: { label: 'View', run: () => nav.push('automations', { edit: a.id }) } });
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
  /** "Windows Update · Automatic maintenance" → title + subtitle, so the label never truncates */
  const split = (label: string) => {
    const [t, ...rest] = label.split(' · ');
    return { t, s: rest.join(' · ') || undefined };
  };
</script>

<Sheet bind:open title="Wake Up" subtitle="Wake the PC at a set time" detents={['large']}>
  <div class="sh">
    <div class="wheel"><TimeWheel bind:value={at} label="Wake at" /></div>
    <Segmented options={REPEATS} bind:value={repeat} label="Repeat" size="sm" />

    {#if hasAuto}
      <div class="sect">
        <span class="lbl">Then</span>
        <div class="list" role="listbox" aria-label="Then">
          {#each TASKS as t (t.id)}
            {@const on = task === t.id}
            <Pressable class="opt {on ? 'on' : ''}" role="option" selected={on} disabled={t.off} haptic="select" feedback="highlight" onclick={() => pickTask(t.id)}>
              <span class="o-ic"><Icon name={t.icon} size={16} stroke={2.1} /></span>
              <span class="o-t"><b>{t.title}</b><span>{t.sub}</span></span>
              <span class="o-ck" aria-hidden="true">{#if on}<Icon name="check" size={18} stroke={2.6} />{/if}</span>
            </Pressable>
          {/each}
        </div>
      </div>
      {#if task === 'mine'}
        <div class="row">
          <span class="rl">Mine for</span>
          <Segmented options={[1, 3, 5].map((v) => ({ value: String(v), label: fmtDur(v * 3600) }))} value={String(mineHours)} onchange={(v) => (mineHours = Number(v))} label="Mining hours" size="sm" />
        </div>
      {:else if task === 'shortcut' && shortcuts.length > 1}
        <div class="chips" role="listbox" aria-label="Shortcut">
          {#each shortcuts.slice(0, 6) as s (s.id)}
            <Pressable class="chip {shortcut?.id === s.id ? 'on' : ''}" role="option" selected={shortcut?.id === s.id} haptic="select" onclick={() => (shortcutId = s.id)}>{s.name}</Pressable>
          {/each}
        </div>
      {/if}
      {#if task !== 'none'}
        <div class="row">
          <span class="rl"><Icon name="sleep" size={16} stroke={2} /> Sleep when done</span>
          <Switch checked={sleepAfter} label="Sleep when done" onchange={(v) => (sleepAfter = v)} />
        </div>
      {/if}
      <div class="sect">
        <span class="lbl">Wake with</span>
        <Segmented
          options={[
            { value: 'timer', label: 'Wake Timer' },
            { value: 'wol', label: 'Wake-on-LAN' },
          ]}
          bind:value={method}
          label="Wake with"
          size="sm"
        />
        <p class="hint">
          {#if method === 'timer'}
            {wake.timers_allowed ? 'Works from Sleep and Hibernate. Not after Shut Down.' : 'Wake timers are off in this power plan — use Wake-on-LAN.'}
          {:else}
            {wolOk ? `Sent over the network${wake.wol.from_off ? ' — works even after Shut Down' : ' — from Sleep and Hibernate'}.` : 'Wake-on-LAN isn’t set up on this PC yet.'}
          {/if}
        </p>
      </div>
    {/if}

    {#if needsAuto}
      <p class="foot">Saved as an automation{repeat === 'once' ? ' that runs once' : ''}. Change it any time in Automations.</p>
    {/if}

    {#if wake.others.length}
      <div class="wrap">
        <ListGroup header="Other Wake Timers" footer="Set by Windows or other apps. They can also wake the PC.">
          {#each wake.others as o (o.label + o.at_ms)}
            {@const l = split(o.label)}
            <ListRow title={l.t} subtitle={l.s} icon="clock" iconTint="neutral" value="{dayWord(o.at_ms)} {hm(minOfDay(o.at_ms))}" />
          {/each}
        </ListGroup>
      </div>
    {/if}
  </div>
  {#snippet footer()}
    <div class="cta">
      <p class="cap">{summary}</p>
      {#if needsAuto}
        <Button variant="filled" size="lg" full icon="automation" loading={busy === 'set'} disabled={(method === 'timer' && !wake.timers_allowed) || (method === 'wol' && !wolOk)} onclick={create}>
          {repeat === 'once' ? 'Schedule Wake' : `Wake ${REPEATS.find((r) => r.value === repeat)?.label}`}
        </Button>
      {:else}
        <Button variant="filled" size="lg" full icon="sunrise" loading={busy === 'set'} disabled={!wake.timers_allowed} onclick={() => setTimer(firstMs)}>{wake.timer ? 'Change' : 'Set'} Wake Timer</Button>
      {/if}
      {#if wake.timer}
        <Button variant="plain" size="sm" full loading={busy === 'clear'} onclick={() => setTimer(null)}>Turn Off Wake Timer ({hm(minOfDay(wake.timer.at_ms))})</Button>
      {/if}
    </div>
  {/snippet}
</Sheet>

<style>
  .sh {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .cta {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sh :global(.group) {
    margin: 0;
  }
  .wheel {
    padding: var(--sp-2) 0;
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .sect {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .lbl {
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .hint {
    margin: 0 var(--sp-4);
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.35;
  }
  .list {
    display: flex;
    flex-direction: column;
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
  }
  .list :global(.opt) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 54px;
    padding: 8px var(--sp-4);
    text-align: left;
    position: relative;
  }
  .list :global(.opt + .opt)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 58px;
    right: 0;
    border-top: 0.5px solid var(--separator);
  }
  .o-ic {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 8px;
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }
  .o-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.3;
  }
  .o-t b {
    font-size: var(--fs-body);
    font-weight: var(--w-regular, 400);
    color: var(--label);
  }
  .o-t span {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .o-ck {
    width: 20px;
    flex: none;
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 4px var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .rl {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    flex: 1;
    min-width: 0;
    color: var(--label);
  }
  .rl :global(svg) {
    color: var(--label-3);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .chips :global(.chip) {
    min-height: 36px;
    padding: 0 14px;
    display: inline-flex !important;
    align-items: center;
    border-radius: var(--r-pill);
    background: var(--surface);
    color: var(--label);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .chips :global(.chip.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .cap {
    margin: 0 var(--sp-2);
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
  .foot {
    margin: 0 var(--sp-2);
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .wrap :global(.lrow .title),
  .wrap :global(.lrow .sub) {
    white-space: normal;
  }
</style>
