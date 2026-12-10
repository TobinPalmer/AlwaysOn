<!--
  Performance profiles (route performance/profiles): bundles of mode + fan curve + GPU mode + power
  limits that switch on automatically when a game opens or at set times. Shows what's active now,
  today's 24 h timeline (tap a block to edit it, tap empty time to add one; the next scheduled switch
  is called out), and the profile list. Every profile has its own colour (list tile, timeline
  block, "On now"); app triggers show one icon plus a "+N" count. The "On now" card can take over
  for 1 hour or until tomorrow (never open-ended) and hand back early.
  API: /perf/profiles (see profiles.svelte.ts) — mocked in control/mock/perf.ts.
-->
<script lang="ts">
  import Page from '$lib/ui/Page.svelte';
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import CoachMark from '$lib/ui/CoachMark.svelte';
  import Timeline from './Timeline.svelte';
  import ProfileSheet from './ProfileSheet.svelte';
  import AppIcon from './AppIcon.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { appIcon as gameIcon, loadInstalled } from '../../miner/apps.svelte.js';
  import { MODE_META } from '../curve';
  import { blockId, clockAt, overrideChoices, profileColors, profileSummary as summary, profiles, tintStyle, whenLabel, type PerfProfile, type ProfileInput, type ProfilesState } from './profiles.svelte.js';
  import type { PerfMode } from '$lib/types/system';
  import type { PageProps } from '$lib/router/routes';
  import type { PerfStateX } from './types';

  let { params }: PageProps = $props();

  const perf = topic<PerfStateX>('perf');
  const live = topic<ProfilesState>('perf.profiles');
  $effect(() => {
    if (!profiles.state && !profiles.loading) void profiles.load();
    void loadInstalled();
  });
  // the agent pushes switches (game opened, block started) on perf.profiles
  $effect(() => {
    const v = live.value;
    if (v?.profiles) profiles.state = v;
  });

  const st = $derived(profiles.state);
  const list = $derived(st?.profiles ?? []);
  const active = $derived(list.find((p) => p.id === st?.active.profile_id) ?? null);
  const modes = $derived<PerfMode[]>(perf.value?.modes.length ? perf.value.modes : ['silent', 'balanced', 'turbo']);
  const gpuModes = $derived(perf.value?.gpu_mode_supported ? (['eco', 'standard', 'ultimate'] as const).slice() : []);

  let open = $state(false);
  let editing = $state<PerfProfile | null>(null);
  let seed = $state<Partial<ProfileInput> | null>(null);
  function edit(p: PerfProfile) {
    editing = p;
    seed = null;
    open = true;
  }
  function create(s: Partial<ProfileInput> | null = null) {
    editing = null;
    seed = s;
    open = true;
  }
  function addAt(p: PerfProfile | null, start: number) {
    const b = { id: blockId(), start, end: (start + 120) % 1440, days: [] };
    if (p) {
      editing = { ...p, schedule: [...p.schedule, b] };
      seed = null;
      open = true;
    } else create({ name: '', icon: 'moon', mode: 'silent', schedule: [b] });
  }
  $effect(() => {
    if (params?.sheet === 'new') create();
  });

  const colors = $derived(profileColors(list));
  const ov = $derived(st?.override && st.override.until > Date.now() ? st.override : null);

  // take over from the profiles — always time-boxed (1 hour / until tomorrow), never open-ended
  let ovMenu = $state<ReturnType<typeof ContextMenu>>();
  let ovBusy = $state(false);
  const ovItems = $derived<MenuItem[]>(
    overrideChoices().map((c) => ({ label: `${c.label} · ${c.detail.replace('until ', '')}`, icon: 'clock' as const, run: () => void takeOver(c.minutes, c.detail) })),
  );
  async function takeOver(minutes: number, detail: string) {
    ovBusy = true;
    try {
      await profiles.override(minutes);
      haptic('success');
      toast.undo(`Profiles paused ${detail}`, () => void resume(), { icon: 'hand' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      ovBusy = false;
    }
  }
  async function resume() {
    ovBusy = true;
    try {
      await profiles.resume();
      haptic('success');
      toast.show('Profiles back in control', { icon: 'check' });
    } catch (e) {
      toast.error(e);
    } finally {
      ovBusy = false;
    }
  }

  let tlEl = $state<HTMLElement | null>(null);
</script>

<Page title="Profiles" onrefresh={() => profiles.load()}>
  <div class="stack">
    {#if !st && profiles.error}
      <EmptyState icon="warning" tone="bad" title="Couldn’t load profiles" body={profiles.error} action={{ label: 'Try Again', icon: 'refresh', onclick: () => profiles.load() }} />
    {:else if !st}
      <Skeleton h={76} r="var(--r-card)" />
      <Skeleton h={120} r="var(--r-card)" />
      <Skeleton h={180} r="var(--r-card)" />
    {:else}
      <!-- active now -->
      <div class="now surface" aria-live="polite">
        {#if ov}
          <span class="n-ic" style={tintStyle('var(--warn)', 16)}><Icon name="hand" size={22} stroke={2.1} /></span>
          <span class="n-t">
            <small>On now</small>
            <b>You’re in control</b>
            <span>{MODE_META[ov.mode].label} until {clockAt(ov.until)}, then profiles resume</span>
          </span>
          <Button size="sm" variant="tinted" loading={ovBusy} onclick={resume}>Resume</Button>
        {:else if active}
          <span class="n-ic" style={tintStyle(colors.get(active.id) ?? 'var(--accent)', 16)}><Icon name={active.icon} size={22} stroke={2.1} /></span>
          <span class="n-t">
            <small>On now</small>
            <b>{active.name}</b>
            <span>{st.active.reason ?? summary(active)}{st.active.until ? ` · until ${clockAt(st.active.until)}` : ''}</span>
          </span>
          <ContextMenu bind:this={ovMenu} title="Pause profiles and keep {MODE_META[perf.value?.mode ?? active.mode].label}" items={ovItems}>
            <Button size="sm" variant="gray" loading={ovBusy} onclick={() => (haptic('light'), ovMenu?.show())}>Override</Button>
          </ContextMenu>
        {:else}
          <span class="n-ic tint-{MODE_META[st.base_mode].tint}"><Icon name={MODE_META[st.base_mode].icon} size={22} stroke={2.1} /></span>
          <span class="n-t">
            <small>On now</small>
            <b>Your {MODE_META[st.base_mode].label} mode</b>
            <span>No profile applies right now</span>
          </span>
        {/if}
      </div>

      <!-- timeline -->
      <Card title="Schedule" icon="clock">
        <div bind:this={tlEl}>
          <Timeline profiles={list} baseMode={st.base_mode} activeId={st.active.profile_id} {colors} pausedUntil={ov?.until ?? null} onedit={edit} onadd={addAt} />
        </div>
      </Card>
      {#if list.some((p) => p.schedule.length)}
        <CoachMark id="perf-timeline-add" anchor={tlEl} placement="bottom" icon="plus" title="Tap empty time to add a block" body="Or tap a block to change its hours." />
      {/if}

      <!-- profiles -->
      {#if list.length}
        <ListGroup header="Profiles" class="wrap2" footer="A game opening wins over a scheduled time. When nothing applies, the mode you picked on Performance is used.">
          {#each list as p (p.id)}
            <ListRow title={p.name} subtitle="{summary(p)} — {whenLabel(p)}" icon={p.icon} iconColor={colors.get(p.id)} chevron haptic="light" onclick={() => edit(p)}>
              {#snippet accessory()}
                {#if !p.enabled}
                  <span class="off">Off</span>
                {:else if p.id === st.active.profile_id}
                  <span class="on">On</span>
                {:else if p.apps.length}
                  <span class="apps" aria-label={p.apps.map((a) => a.name).join(', ')}>
                    <AppIcon src={p.apps[0].icon_url ?? gameIcon(p.apps[0].exe)} name={p.apps[0].name} size={22} fallback="gamepad" />
                    {#if p.apps.length > 1}<span class="more">+{p.apps.length - 1}</span>{/if}
                  </span>
                {/if}
              {/snippet}
            </ListRow>
          {/each}
          <ListRow title="New Profile" icon="plus" iconTint="accent" haptic="light" onclick={() => create()} />
        </ListGroup>
      {:else}
        <EmptyState
          icon="timeline"
          title="No profiles yet"
          body="Switch to Turbo with cooler fans when a game opens, or to Silent overnight — automatically."
          action={{ label: 'New Profile', icon: 'plus', onclick: () => create() }}
        />
      {/if}
    {/if}
  </div>
</Page>

<ProfileSheet bind:open profile={editing} {seed} {modes} gpuModes={[...gpuModes]} currentMode={perf.value?.mode ?? st?.base_mode ?? null} />

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding-top: var(--sp-2);
  }
  .stack > :global(.group) {
    margin: var(--sp-3) 0 0;
  }
  .now {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    animation: ao-fade-in 260ms var(--ease-out) both;
  }
  .n-ic {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    color: var(--tc);
    background: var(--tb);
  }
  .now :global(.ao-ctx),
  .now :global(button) {
    flex: none;
  }
  .tint-cool {
    --tc: var(--cool);
    --tb: color-mix(in srgb, var(--cool) 16%, transparent);
  }
  .tint-accent {
    --tc: var(--accent);
    --tb: var(--accent-soft);
  }
  .tint-bad {
    --tc: var(--bad);
    --tb: color-mix(in srgb, var(--bad) 14%, transparent);
  }
  .n-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .n-t small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .n-t b {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .n-t span {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .off,
  .on {
    font-size: var(--fs-body);
    color: var(--label-3);
  }
  .on {
    color: var(--good);
  }
  .apps {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: none;
  }
  .more {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
</style>
