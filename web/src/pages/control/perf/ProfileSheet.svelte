<!--
  Create / edit a performance profile: name & icon, the mode, fan curve, GPU mode and power-limit
  preset it applies, the games that trigger it, and the times of day it runs. Opened from the
  Profiles page, from the 24 h timeline, and from the AI designer's "Save as Profile" (which seeds
  a custom curve). Deleting is undoable (toast).
  What it applies starts from "Copy settings from: Current / Gaming / Night…" with a one-line
  summary ("Turbo · Cool fans · Max limits"); the four individual controls (mode, fans, GPU,
  limits) sit collapsed under "Customize" — open by default only when editing or seeded.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import AppIcon from './AppIcon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { MODE_META, PRESETS } from '../curve';
  import { appIcon as gameIcon, installed, loadInstalled } from '../../miner/apps.svelte.js';
  import { DAY_NAME, DAY_SHORT, PROFILE_ICONS, blockId, daysLabel, hhmm, iconColor, profileColors, profileSummary, profiles, type PerfProfile, type ProfileInput, type ScheduleBlock } from './profiles.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { GpuMode, PerfMode } from '$lib/types/system';
  import type { LimitPresetId } from './types';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    open?: boolean;
    /** edit this profile; otherwise create (optionally seeded) */
    profile?: PerfProfile | null;
    seed?: Partial<ProfileInput> | null;
    modes: PerfMode[];
    gpuModes: GpuMode[];
    /** the PC's mode right now — "Copy settings from: Current" */
    currentMode?: PerfMode | null;
  }
  let { open = $bindable(false), profile = null, seed = null, modes, gpuModes, currentMode = null }: Props = $props();

  const blank = (): ProfileInput => ({ name: '', icon: 'gamepad', mode: 'turbo', curve: null, curves: null, gpu_mode: null, limits: null, apps: [], schedule: [], when_mining: false, enabled: true });
  let f = $state<ProfileInput>(blank());
  let saving = $state(false);
  let picking = $state(false);

  // reset the form each time it opens
  let wasOpen = false;
  $effect(() => {
    const o = open;
    if (o && !wasOpen) {
      const src = profile ? { ...profile } : { ...blank(), ...(seed ?? {}) };
      f = JSON.parse(JSON.stringify({ ...blank(), ...src, id: undefined }));
      picking = false;
      // a brand-new profile starts from the PC as it is now; edits and seeds show the controls
      const seeded = !!seed && ('mode' in seed || 'curve' in seed || 'curves' in seed);
      customize = !!profile || seeded;
      copied = profile || seeded ? null : 'current';
      if (copied === 'current' && currentMode) f.mode = currentMode;
      void loadInstalled();
    }
    wasOpen = o;
  });

  const curveOpts = $derived([
    { value: 'mode', label: 'Mode' },
    ...PRESETS.filter((p) => p.id !== 'max').map((p) => ({ value: p.id, label: p.label })),
    ...(f.curves ? [{ value: 'custom', label: 'AI Custom' }] : []),
  ]);
  let curveSel = $derived(f.curve ?? 'mode');

  // ------------------------------------------------------------------ copy settings from…
  let customize = $state(false);
  /** 'current' | a profile id | null (hand-tuned) */
  let copied = $state<string | null>(null);
  const others = $derived((profiles.state?.profiles ?? []).filter((x) => x.id !== profile?.id));
  const sources = $derived([
    { id: 'current', label: 'Current', icon: (currentMode ? MODE_META[currentMode].icon : 'activity') as IconName, color: 'var(--accent)' },
    ...others.slice(0, 5).map((x) => ({ id: x.id, label: x.name, icon: x.icon as IconName, color: '' })),
  ]);
  const otherColors = $derived(profileColors(others));
  function copyFrom(id: string) {
    copied = id;
    if (id === 'current') {
      f.mode = currentMode && modes.includes(currentMode) ? currentMode : f.mode;
      f.curve = null;
      f.curves = null;
      f.gpu_mode = null;
      f.limits = null;
      return;
    }
    const src = others.find((x) => x.id === id);
    if (!src) return;
    f.mode = src.mode;
    f.curve = src.curve;
    f.curves = src.curves ? JSON.parse(JSON.stringify(src.curves)) : null;
    f.gpu_mode = src.gpu_mode;
    f.limits = src.limits;
  }
  const summaryLine = $derived(profileSummary(f));
  /** what "Keep" means in the summary, so it never reads as just "Turbo" */
  const summaryFull = $derived(
    summaryLine + (f.curve ? '' : ' · Mode’s fans') + (f.limits ? '' : ' · Current limits'),
  );
  const gpuOpts = $derived([{ value: 'keep', label: 'Keep' }, ...gpuModes.filter((g) => g !== 'ultimate').map((g) => ({ value: g, label: g === 'eco' ? 'Eco' : 'Standard' }))]);
  let gpuSel = $derived<string>(f.gpu_mode ?? 'keep');
  let limSel = $derived<string>(f.limits ?? 'keep');

  const games = $derived(installed.all.filter((a) => !f.apps.some((x) => x.exe.toLowerCase() === a.exe.toLowerCase())).sort((a, b) => (b.last_played_ms ?? 0) - (a.last_played_ms ?? 0)));

  function addApp(a: { exe: string; name: string; icon_url: string | null }) {
    haptic('select');
    f.apps = [...f.apps, { exe: a.exe, name: a.name, icon_url: a.icon_url }];
    if (!f.name.trim() && f.apps.length === 1) f.name = a.name.length <= 24 ? a.name : 'Gaming';
  }
  function removeApp(exe: string) {
    haptic('light');
    f.apps = f.apps.filter((a) => a.exe !== exe);
  }
  function addBlock() {
    haptic('light');
    const last = f.schedule[f.schedule.length - 1];
    const start = last ? (last.end + 60) % 1440 : 1320;
    f.schedule = [...f.schedule, { id: blockId(), start, end: (start + 480) % 1440, days: [] }];
  }
  function setBlock(id: string, patch: Partial<ScheduleBlock>) {
    f.schedule = f.schedule.map((b) => (b.id === id ? { ...b, ...patch } : b));
  }
  function toggleDay(b: ScheduleBlock, d: number) {
    haptic('select');
    const cur = b.days?.length ? b.days : [0, 1, 2, 3, 4, 5, 6];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort();
    if (!next.length) return;
    setBlock(b.id, { days: next.length === 7 ? [] : next });
  }

  const problem = $derived(!f.name.trim() ? 'Name it' : !f.apps.length && !f.schedule.length ? 'Add a game or a time' : f.schedule.some((b) => b.start === b.end) ? 'A time block starts and ends at the same time' : null);

  async function save() {
    if (problem || saving) return;
    saving = true;
    const body: ProfileInput = { ...f, name: f.name.trim(), curves: f.curve === 'custom' ? f.curves : null };
    try {
      if (profile) await profiles.update(profile.id, body);
      else await profiles.create(body);
      haptic('success');
      toast.success(profile ? 'Profile saved' : `${body.name} added`, { icon: body.icon, detail: profile ? undefined : 'Switches automatically' });
      open = false;
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      saving = false;
    }
  }

  async function remove() {
    if (!profile) return;
    const p = profile;
    open = false;
    haptic('warning');
    try {
      await profiles.remove(p.id);
      toast.undo(`${p.name} deleted`, () => {
        const { id: _id, ...rest } = p;
        void profiles.create(rest).catch(toast.error);
      });
    } catch (e) {
      toast.error(e);
    }
  }
</script>

<Sheet bind:open title={profile ? 'Edit Profile' : 'New Profile'} detents={['large']}>
  {#snippet trailing()}
    <Button size="sm" variant="filled" loading={saving} disabled={!!problem} onclick={save}>{profile ? 'Save' : 'Add'}</Button>
  {/snippet}
  <div class="ps">
    <div class="ident surface">
      <div class="icons" role="listbox" aria-label="Icon">
        {#each PROFILE_ICONS as ic (ic)}
          <Pressable class="ic {f.icon === ic ? 'on' : ''}" style="--tc:{iconColor(ic)}" role="option" selected={f.icon === ic} label={ic} haptic="select" onclick={() => (f.icon = ic)}>
            <Icon name={ic} size={18} stroke={2.1} />
          </Pressable>
        {/each}
      </div>
      <label class="name">
        <span class="sr-only">Name</span>
        <input bind:value={f.name} placeholder="Name — “Gaming”, “Night”" maxlength="32" autocomplete="off" />
      </label>
    </div>

    <ListGroup header="Applies">
      <div class="copy">
        <span class="c-l">Copy settings from</span>
        <div class="chips" role="radiogroup" aria-label="Copy settings from">
          {#each sources as src (src.id)}
            {@const c = src.color || otherColors.get(src.id) || 'var(--accent)'}
            <Pressable class="chip {copied === src.id ? 'on' : ''}" role="radio" selected={copied === src.id} haptic="select" onclick={() => copyFrom(src.id)} style="--cc:{c}">
              <Icon name={src.icon} size={14} stroke={2.2} /><span>{src.label}</span>
            </Pressable>
          {/each}
        </div>
      </div>
      <button type="button" class="sum" aria-expanded={customize} onclick={() => (haptic('light'), (customize = !customize))}>
        <span class="s-t">
          <b>{summaryFull}</b>
          <small>{customize ? 'Hide controls' : 'Customize mode, fans, graphics and limits'}</small>
        </span>
        <span class="s-chev" class:open={customize}><Icon name="chevron-down" size={16} stroke={2.4} /></span>
      </button>
      {#if customize}
      <div class="more" class:still={settings.reducedMotion}>
      <div class="ctl">
        <span class="c-l">Mode</span>
        <Segmented value={f.mode} size="sm" label="Mode" options={modes.map((m) => ({ value: m, label: MODE_META[m].label }))} onchange={(v) => ((f.mode = v as PerfMode), (copied = null))} />
      </div>
      <div class="ctl">
        <span class="c-l">Fan Curve</span>
        <Segmented value={curveSel} size="sm" label="Fan curve" options={curveOpts} onchange={(v) => ((f.curve = v === 'mode' ? null : v), (copied = null))} />
      </div>
      {#if gpuModes.length}
        <div class="ctl">
          <span class="c-l">Graphics</span>
          <Segmented value={gpuSel} size="sm" label="Graphics" options={gpuOpts} onchange={(v) => ((f.gpu_mode = v === 'keep' ? null : (v as GpuMode)), (copied = null))} />
        </div>
      {/if}
      <div class="ctl">
        <span class="c-l">Power Limits</span>
        <Segmented
          value={limSel}
          size="sm"
          label="Power limits"
          options={[
            { value: 'keep', label: 'Keep' },
            { value: 'quiet', label: 'Quiet' },
            { value: 'stock', label: 'Stock' },
            { value: 'max', label: 'Max' },
          ]}
          onchange={(v) => ((f.limits = v === 'keep' ? null : (v as LimitPresetId)), (copied = null))}
        />
      </div>
      </div>
      {/if}
    </ListGroup>

    <ListGroup header="When These Games Open" footer={installed.loaded && !installed.ok ? 'This PC doesn’t list installed games yet.' : 'Games take priority over scheduled times.'}>
      {#each f.apps as a (a.exe)}
        <div class="app">
          <AppIcon src={a.icon_url ?? gameIcon(a.exe)} name={a.name} size={30} fallback="gamepad" />
          <span class="a-n">{a.name}</span>
          <Button size="sm" variant="plain" round icon="minus" label="Remove {a.name}" onclick={() => removeApp(a.exe)} />
        </div>
      {/each}
      <ListRow title={picking ? 'Done Adding' : 'Add a Game'} icon={picking ? 'check' : 'plus'} iconTint="accent" haptic="light" onclick={() => (picking = !picking)} />
      {#if picking}
        <div class="pick">
          {#if !installed.loaded}
            <Skeleton h={44} r="10px" /><Skeleton h={44} r="10px" />
          {:else if !games.length}
            <p class="none">{installed.ok ? 'All your games are already added.' : 'No games found.'}</p>
          {:else}
            {#each games.slice(0, 12) as g (g.exe)}
              <Pressable class="g" label="Add {g.name}" onclick={() => addApp(g)}>
                <AppIcon src={g.icon_url} name={g.name} size={28} fallback="gamepad" />
                <span class="a-n">{g.name}</span>
                <Icon name="plus" size={16} stroke={2.2} />
              </Pressable>
            {/each}
          {/if}
        </div>
      {/if}
    </ListGroup>

    <ListGroup header="At These Times" footer={f.schedule.length ? undefined : 'For example Silent overnight, or Turbo while mining during the day.'}>
      {#each f.schedule as b (b.id)}
        <div class="blk">
          <div class="b-row">
            <Stepper size="sm" label="Starts" value={b.start} min={0} max={1410} step={30} format={hhmm} onchange={(v) => setBlock(b.id, { start: v })} />
            <span class="to">to</span>
            <Stepper size="sm" label="Ends" value={b.end} min={0} max={1410} step={30} format={hhmm} onchange={(v) => setBlock(b.id, { end: v })} />
            <Button size="sm" variant="plain" round icon="trash" label="Remove time block" onclick={() => (haptic('light'), (f.schedule = f.schedule.filter((x) => x.id !== b.id)))} />
          </div>
          <div class="days" role="group" aria-label="Days — {daysLabel(b.days)}">
            {#each DAY_SHORT as d, i (i)}
              {@const on = !b.days?.length || b.days.includes(i)}
              <button type="button" class="day" class:on aria-pressed={on} aria-label={DAY_NAME[i]} onclick={() => toggleDay(b, i)}>{d}</button>
            {/each}
            <small>{b.end < b.start ? 'Ends the next morning' : daysLabel(b.days)}</small>
          </div>
        </div>
      {/each}
      <ListRow title="Add a Time" icon="clock" iconTint="accent" haptic="light" onclick={addBlock} />
      {#if f.schedule.length}
        <ListRow title="Only While Mining" subtitle="Times apply only when the miner is running">
          {#snippet accessory()}
            <Switch checked={!!f.when_mining} label="Only while mining" onchange={(v) => (f.when_mining = v)} />
          {/snippet}
        </ListRow>
      {/if}
    </ListGroup>

    {#if problem && (f.name || f.apps.length || f.schedule.length)}
      <p class="hint">{problem}</p>
    {/if}

    {#if profile}
      <ListGroup>
        <ListRow title="Switch Automatically" subtitle={f.enabled ? 'On — follows its games and times' : 'Off — kept for later'}>
          {#snippet accessory()}
            <Switch checked={f.enabled} label="Switch automatically" onchange={(v) => (f.enabled = v)} />
          {/snippet}
        </ListRow>
      </ListGroup>
      <Button variant="destructive" full icon="trash" onclick={remove}>Delete Profile</Button>
    {/if}
  </div>
</Sheet>

<style>
  .ps {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding-bottom: var(--sp-6, 32px);
  }
  .ps :global(.group) {
    margin: var(--sp-2) 0 0;
  }
  .ident {
    border-radius: var(--r-card);
    padding: var(--sp-3) var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .icons {
    display: flex;
    gap: var(--sp-2);
    justify-content: space-between;
  }
  .icons :global(.ic) {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid !important;
    place-items: center;
    background: var(--fill-3);
    color: var(--label-2);
    position: relative;
  }
  .icons :global(.ic::after) {
    content: '';
    position: absolute;
    inset: -3px;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--tc, var(--accent));
    opacity: 0;
    transform: scale(0.9);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-ui) var(--ease-out);
  }
  .icons :global(.ic.on) {
    color: var(--tc, var(--accent));
  }
  .icons :global(.ic.on::after) {
    opacity: 1;
    transform: none;
  }
  .copy {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px var(--sp-4);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chips :global(.chip) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .chips :global(.chip svg) {
    color: var(--cc);
  }
  .chips :global(.chip.on) {
    background: color-mix(in srgb, var(--cc) 18%, transparent);
    color: var(--cc);
    box-shadow: inset 0 0 0 1.5px var(--cc);
  }
  .sum {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: 10px var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .sum:active {
    background: var(--fill-4, var(--fill-3));
  }
  .s-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .s-t b {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .s-t small {
    font-size: var(--fs-footnote);
    color: var(--accent);
  }
  .s-chev {
    flex: none;
    color: var(--label-3);
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .s-chev.open {
    transform: rotate(180deg);
  }
  .more {
    box-shadow: inset 0 0.5px 0 var(--separator);
    animation: ao-fade-in 220ms var(--ease-out) both;
  }
  .more.still {
    animation: none;
  }
  .name input {
    width: 100%;
    border: 0;
    outline: 0;
    background: var(--fill-3);
    border-radius: var(--r-control);
    padding: 12px 14px;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    text-align: center;
    font-weight: var(--w-semibold);
  }
  .name input::placeholder {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .ctl {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px var(--sp-4) 12px;
  }
  .ctl + .ctl,
  .app + .app,
  .blk + .blk {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .c-l {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .app {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 4px var(--sp-2) 4px var(--sp-4);
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .a-n {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pick {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 4px var(--sp-3) var(--sp-3);
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .pick :global(.g) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    min-height: 44px;
    padding: 4px 8px;
    border-radius: 10px;
    color: var(--accent);
  }
  .none {
    margin: 0;
    padding: 8px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .blk {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px var(--sp-3) 12px var(--sp-4);
  }
  .b-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .to {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .days {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .day {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 0;
    background: var(--fill-3);
    color: var(--label-2);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    cursor: pointer;
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .day.on {
    background: var(--accent);
    color: var(--on-accent, #fff);
  }
  .days small {
    margin-left: 4px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .hint {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
