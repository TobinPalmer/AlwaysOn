<!--
  Camera alerts in one "Notify Me" group: the built-in People / Pets / Any motion switches and their
  arming schedule, then custom AI watch rules in plain language ("Tell me when someone enters the
  room"; swipe left to delete, long-press for more), then a composer row to describe a new one.
  Everything here keeps motion detection running on the PC, and the footnote says so.
    <AlertsWatch canAi onchange={(n) => (watching = n)} />
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago, timeOfDay } from '$lib/core/format';
  import type { CameraAlerts, CameraArming, WatchRule, WatchSchedule } from './types';
  import KindIcon from './KindIcon.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ScheduleEditor from './ScheduleEditor.svelte';
  import RuleSheet from './RuleSheet.svelte';
  import SwipeDelete from './SwipeDelete.svelte';
  import { scheduleLabel, armingNext } from './schedule';
  import type { IconName } from '$lib/ui/icons';
  import type { EventKind, WatchTest } from './types';

  interface Props {
    canAi: boolean;
    /** desk camera → desk-flavoured examples */
    desk?: boolean;
    /** number of things that keep motion detection on (alerts + rules) */
    onchange?: (n: number) => void;
    /** open a clip (from a rule's test results) */
    onmatch?: (eventId: string) => void;
    /** deep link: open the alert schedule or the first rule */
    initial?: 'arming' | 'rule' | null;
  }
  let { canAi, desk = false, onchange, onmatch, initial = null }: Props = $props();

  let arming = $state<CameraArming | null>(null);
  let armOpen = $state(false);
  let ruleOpen = $state(false);
  let ruleId = $state<string | null>(null);
  // svelte-ignore state_referenced_locally
  let deep = initial; // one-shot deep link, read once on first load

  let alerts = $state<CameraAlerts | null>(null);
  let rules = $state<WatchRule[] | null>(null);
  const rule = $derived(rules?.find((r) => r.id === ruleId) ?? null);
  let failed = $state(false);
  let draft = $state('');
  let adding = $state(false);
  let input = $state<HTMLInputElement>();
  let focused = $state(false);
  /** the rule row whose swipe-to-delete is open */
  let swiped = $state<string | null>(null);

  const paused = $derived(!!arming && arming.mode !== 'always' && !arming.armed_now);
  const footnote = $derived(
    paused
      ? 'Alerts are paused while you’re using your PC, and reach this phone even when AlwaysOn is closed.'
      : canAi
        ? 'Alerts reach this phone even when AlwaysOn is closed, and watching keeps the camera light on.'
        : 'Alerts reach this phone even when AlwaysOn is closed.',
  );

  const EXAMPLES = $derived(
    desk
      ? ['Someone sits at my desk', 'The lamp is left on after midnight']
      : ['Someone enters the room', 'The cat leaves the sofa', 'The window is opened'],
  );
  // examples the user hasn't already added (a rule's prompt or its normalised summary)
  const taken = (x: string) => {
    const t = x.toLowerCase();
    return !!rules?.some((r) => r.prompt.toLowerCase() === t || t.endsWith(r.summary.toLowerCase()));
  };
  const examples = $derived(EXAMPLES.filter((x) => !taken(x)));

  /** what a rule is about → its glyph + tile colour (matches the activity timeline's kind colours) */
  type Subject = 'person' | 'pet' | 'object' | 'motion';
  /** the same chip colours as ListRow's iconTint accent / warn / cool */
  const KIND_ON: Record<EventKind, string> = { person: 'var(--accent)', pet: 'oklch(0.74 0.15 70)', motion: 'oklch(0.64 0.13 235)' };
  function subject(r: WatchRule): Subject {
    const p = `${r.prompt} ${r.summary}`.toLowerCase();
    if (/\b(cat|cats|dog|dogs|pet|pets|kitten|puppy)\b/.test(p)) return 'pet';
    if (/\b(door|window|curtain|curtains|lamp|light|lights|package|parcel|left on|left open|opened|closed)\b/.test(p)) return 'object';
    if (/\b(someone|somebody|person|people|anyone|anybody|stranger|kid|kids|child|enters?|sits?|walks?|leaves)\b/.test(p)) return 'person';
    return 'motion';
  }
  const SUBJECT: Record<Subject, { icon?: IconName; kind?: EventKind; color: string }> = {
    person: { kind: 'person', color: KIND_ON.person },
    pet: { kind: 'pet', color: KIND_ON.pet },
    object: { icon: 'door', color: 'oklch(0.66 0.11 190)' },
    motion: { icon: 'waveform', color: 'oklch(0.56 0.012 var(--hue))' },
  };

  // a dry run on the last 24 h right after a rule is added, so the AI's reading can be checked at once
  let preview = $state<{ id: string; test: WatchTest | null } | null>(null);
  async function dryRun(r: WatchRule) {
    preview = { id: r.id, test: null };
    try {
      const t = await api.post<WatchTest>(`/camera/watch/${r.id}/test`, { minutes: 1440 });
      if (preview?.id === r.id) preview = { id: r.id, test: t };
    } catch {
      if (preview?.id === r.id) preview = null; // optional extra: fail silently
    }
  }
  function openMatch(id: string) {
    haptic('light');
    onmatch?.(id);
  }

  async function load() {
    failed = false;
    try {
      const [a, w, arm] = await Promise.all([
        api.get<CameraAlerts>('/camera/alerts'),
        canAi ? api.get<{ rules: WatchRule[] }>('/camera/watch') : Promise.resolve({ rules: [] }),
        api.get<CameraArming>('/camera/arming').catch(() => null),
      ]);
      alerts = a;
      rules = w.rules;
      arming = arm;
      if (deep === 'arming' && arm) armOpen = true;
      if (deep === 'rule' && w.rules[0]) openRule(w.rules[0]);
      deep = null;
    } catch {
      failed = true;
    }
  }
  $effect(() => {
    void load();
  });
  $effect(() => {
    const n = (alerts ? Number(alerts.person) + Number(alerts.pet) + Number(alerts.motion) : 0) + (rules?.length ?? 0);
    onchange?.(n);
  });

  async function setAlert(k: keyof CameraAlerts, v: boolean) {
    if (!alerts) return;
    const prev = { ...alerts };
    alerts = { ...alerts, [k]: v };
    try {
      alerts = await api.put<CameraAlerts>('/camera/alerts', { [k]: v });
    } catch (e) {
      alerts = prev;
      toast.error(e);
    }
  }

  async function add(text = draft) {
    const prompt = text.trim();
    if (prompt.length < 4 || adding) return;
    adding = true;
    try {
      const r = await api.post<{ rule: WatchRule }>('/camera/watch', { prompt });
      rules = [...(rules ?? []), r.rule];
      draft = '';
      input?.blur();
      haptic('success');
      void dryRun(r.rule);
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      adding = false;
    }
  }
  function openRule(r: WatchRule) {
    ruleId = r.id;
    ruleOpen = true;
  }
  async function setSchedule(r: WatchRule, schedule: WatchSchedule) {
    const prev = r.schedule;
    rules = (rules ?? []).map((x) => (x.id === r.id ? { ...x, schedule } : x));
    try {
      const res = await api.put<{ rule: WatchRule }>(`/camera/watch/${r.id}`, { schedule });
      rules = (rules ?? []).map((x) => (x.id === r.id ? res.rule : x));
    } catch (e) {
      rules = (rules ?? []).map((x) => (x.id === r.id ? { ...x, schedule: prev } : x));
      toast.error(e);
    }
  }
  async function setArming(s: WatchSchedule) {
    if (!arming) return;
    const prev = arming;
    arming = { ...arming, ...s };
    try {
      arming = await api.put<CameraArming>('/camera/arming', s);
    } catch (e) {
      arming = prev;
      toast.error(e);
    }
  }
  async function remove(r: WatchRule, buzz = true) {
    if (buzz) haptic('medium');
    if (ruleId === r.id) ruleOpen = false;
    if (preview?.id === r.id) preview = null;
    rules = (rules ?? []).filter((x) => x.id !== r.id);
    try {
      await api.del(`/camera/watch/${r.id}`);
      toast.undo('Stopped watching', () => void add(r.prompt));
    } catch (e) {
      rules = [...(rules ?? []), r];
      toast.error(e);
    }
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    void add();
  }
</script>

{#snippet kindChip(kind: EventKind, on: boolean)}
  <span class="chip" style="--chip:{on ? KIND_ON[kind] : 'oklch(0.56 0.012 var(--hue))'}" aria-hidden="true"><KindIcon {kind} size={18} /></span>
{/snippet}

{#if failed}
  <ListGroup header="Notify Me">
    <ListRow title="Couldn't load alert settings" icon="warning" iconTint="warn" chevron={false} onclick={load} value="Retry" />
  </ListGroup>
{:else}
  <!-- one group: built-in categories, the arming schedule, custom AI watches, then the composer -->
  <ListGroup header="Notify Me" footer={footnote}>
    {#if !alerts}
      {#each [0, 1, 2] as i (i)}<div class="sk"><Skeleton w="38%" h={14} delay={i * 60} /></div>{/each}
    {:else}
      <ListRow title="People" subtitle="Someone walks into view">
        {#snippet leading()}{@render kindChip('person', alerts!.person)}{/snippet}
        {#snippet accessory()}<Switch checked={alerts!.person} label="Notify me about people" onchange={(v: boolean) => setAlert('person', v)} />{/snippet}
      </ListRow>
      <ListRow title="Pets" subtitle="The cat moves around">
        {#snippet leading()}{@render kindChip('pet', alerts!.pet)}{/snippet}
        {#snippet accessory()}<Switch checked={alerts!.pet} label="Notify me about pets" onchange={(v: boolean) => setAlert('pet', v)} />{/snippet}
      </ListRow>
      <ListRow title="Any motion" subtitle="Lights, curtains, the robot vacuum">
        {#snippet leading()}{@render kindChip('motion', alerts!.motion)}{/snippet}
        {#snippet accessory()}<Switch checked={alerts!.motion} label="Notify me about any motion" onchange={(v: boolean) => setAlert('motion', v)} />{/snippet}
      </ListRow>
      {#if arming}
        <ListRow title="Active" icon="clock" iconTint="neutral" value={scheduleLabel(arming)} chevron onclick={() => (armOpen = true)} />
      {/if}
    {/if}

    {#if canAi}
      {#if rules === null}
        <div class="sk sep"><Skeleton w="60%" h={14} /></div>
      {:else}
        {#each rules as r (r.id)}
          {@const s = SUBJECT[subject(r)]}
          {@const sub = `${scheduleLabel(r.schedule, true)} · ${r.last_match_ms ? `Last seen ${timeOfDay(r.last_match_ms)}` : `Added ${ago(r.created_ms)}`}`}
          <ContextMenu
            items={[
              { label: 'Edit Schedule…', icon: 'clock', run: () => openRule(r) },
              { label: 'Stop Watching', icon: 'trash', destructive: true, run: () => remove(r) },
            ]}
            title={r.prompt}
          >
            <SwipeDelete
              open={swiped === r.id}
              onopenchange={(o) => (swiped = o ? r.id : null)}
              ondelete={() => remove(r, false)}
              onselect={() => openRule(r)}
              label="{r.summary}. {sub}"
            >
              <span class="rrow">
                <span class="chip" style="--chip:{s.color}" aria-hidden="true">
                  {#if s.kind}<KindIcon kind={s.kind} size={18} />{:else if s.icon}<Icon name={s.icon} size={18} stroke={2} />{/if}
                </span>
                <span class="rmain">
                  <span class="rtext">
                    <span class="rtitle">{r.summary}</span>
                    <span class="rsub">{sub}</span>
                  </span>
                  <span class="rchev" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
                </span>
              </span>
            </SwipeDelete>
          </ContextMenu>
          {#if preview?.id === r.id}
            {@const t = preview.test}
            <div class="pv" aria-live="polite">
              {#if !t}
                <span class="pv-h shimmer">Checking the last 24 hours…</span>
              {:else if t.matches.length}
                <span class="pv-h"><Icon name="history" size={13} stroke={2.4} />Would have matched {t.matches.length === 1 ? 'once' : `${t.matches.length} times`} in the last 24 h</span>
                <span class="pv-times">
                  {#each t.matches.slice(0, 4) as m (m.event_id)}
                    <button class="pv-t num" onclick={() => openMatch(m.event_id)} disabled={!onmatch} aria-label="Open the clip from {timeOfDay(m.ts)}: {m.why}">{timeOfDay(m.ts)}</button>
                  {/each}
                  {#if t.matches.length > 4}
                    <button class="pv-t more" onclick={() => openRule(r)}>+{t.matches.length - 4} more</button>
                  {/if}
                </span>
              {:else}
                <span class="pv-h"><Icon name="check-circle" size={13} stroke={2.4} />No matches in the last 24 h</span>
                <span class="pv-s">Checked {t.checked} {t.checked === 1 ? 'clip' : 'clips'}. You’ll hear about the next one.</span>
              {/if}
              <button class="pv-x" onclick={() => (preview = null)} aria-label="Hide test results"><Icon name="close" size={12} stroke={2.6} /></button>
            </div>
          {/if}
        {/each}
        <!-- the last row: describe a custom watch in plain words -->
        <div class="add sep">
          <form class="add-row" onsubmit={submit}>
            <span class="chip add-ic" aria-hidden="true"><Icon name="sparkle" size={17} stroke={2} /></span>
            <input
              bind:this={input}
              bind:value={draft}
              class="field"
              placeholder="Describe something to watch for…"
              aria-label="Describe something to watch for"
              enterkeyhint="send"
              autocomplete="off"
              maxlength="140"
              disabled={adding}
              onfocus={() => (focused = true)}
              onblur={() => (focused = false)}
            />
            <Button round variant="filled" icon="arrow-up" label="Start watching" loading={adding} disabled={draft.trim().length < 4} onclick={() => add()} />
          </form>
          {#if focused && !draft && examples.length}
            <div class="ex">
              {#each examples as x (x)}
                <button class="ex-chip" onpointerdown={(e) => e.preventDefault()} onclick={() => (haptic('select'), (draft = x), input?.focus())}>{x}</button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/if}
  </ListGroup>
{/if}

{#if arming}
  <Sheet bind:open={armOpen} title="Alert Schedule">
    <div class="arm">
      <div class="arm-now surface" class:armed={arming.armed_now}>
        <span class="dot" aria-hidden="true"></span>
        <span class="an-t">
          <span class="an-h">{arming.armed_now ? 'Armed now — you’ll get alerts' : 'Not armed right now'}</span>
          <span class="an-s">{armingNext(arming)}</span>
        </span>
      </div>
      <ScheduleEditor value={arming} label="When alerts are active" onchange={setArming} />
      <p class="arm-f">Applies to the People, Pets and Any motion alerts. Each AI watch has its own schedule.</p>
    </div>
  </Sheet>
{/if}

{#if canAi}
  <RuleSheet bind:open={ruleOpen} {rule} onschedule={setSchedule} onremove={remove} onmatch={onmatch ? (id) => ((ruleOpen = false), onmatch(id)) : undefined} />
{/if}

<style>
  .sk {
    display: flex;
    align-items: center;
    min-height: 52px;
    padding: 0 var(--sp-4);
  }
  /* same metrics as ListRow's icon chip (30px, 8px radius, 18px glyph) */
  .chip {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--chip);
    color: #fff;
    transition: background-color 200ms var(--ease-out);
  }
  .chip[style*='--accent'] {
    color: var(--on-accent);
  }

  /* dry-run preview under a just-added watch, aligned to the row's text column */
  .pv {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: -4px 0 0;
    padding: 0 var(--sp-8) var(--sp-3) calc(var(--sp-4) + 30px + var(--sp-3));
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .pv-h {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .pv-h :global(svg) {
    color: var(--accent);
  }
  .shimmer {
    align-self: flex-start;
    color: var(--label-3);
    animation: shimmer 1.2s ease-in-out infinite alternate;
  }
  @keyframes shimmer {
    from {
      opacity: 1;
    }
    to {
      opacity: 0.45;
    }
  }
  .pv-s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .pv-times {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pv-t {
    position: relative;
    min-height: 28px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 140ms var(--ease-out);
  }
  /* 44px tall hit area */
  .pv-t::after {
    content: '';
    position: absolute;
    inset: -8px -3px;
  }
  .pv-t:active {
    transform: scale(0.95);
  }
  .pv-t.more {
    background: var(--fill-3);
    color: var(--label-2);
  }
  .pv-x {
    position: absolute;
    top: -6px;
    right: var(--sp-3);
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--label-3);
    cursor: pointer;
  }
  .pv-x:active {
    background: var(--fill-3);
  }

  .add {
    position: relative;
    display: flex;
    flex-direction: column;
  }
  .add-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-3) var(--sp-2) var(--sp-4);
  }
  /* the composer's glyph: a soft accent chip in the same 30px slot as the rows' glyphs */
  .add-ic {
    background: var(--accent-soft);
    color: var(--accent);
  }
  /* inset hairlines that start at the text column, like ListRow's */
  .add.sep::before,
  .sk.sep::before {
    content: '';
    position: absolute;
    top: 0;
    left: calc(var(--sp-4) + 30px + var(--sp-3));
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .sk.sep {
    position: relative;
  }

  /* a custom AI watch: same metrics as a ListRow (chip, title + subtitle, chevron) */
  .rrow {
    display: flex;
    align-items: center;
    min-height: var(--row-h);
    padding-left: var(--sp-4);
  }
  .rmain {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: var(--row-h);
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-left: var(--sp-3);
    padding: 10px var(--sp-4) 10px 0;
  }
  .rmain::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .rtext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .rtitle {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rsub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rchev {
    display: grid;
    color: var(--label-4);
    margin-right: -4px;
  }
  .field {
    flex: 1;
    min-width: 0;
    height: 40px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    outline: none;
    text-overflow: ellipsis;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .ex {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-3) calc(var(--sp-4) + 30px + var(--sp-3));
    animation: ao-fade-in 200ms var(--ease-out) both;
  }
  .ex-chip {
    min-height: 32px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    cursor: pointer;
    text-align: left;
  }

  .arm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: 0 var(--sp-4) var(--sp-5);
  }
  .arm-now {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: var(--sp-2) var(--sp-4);
    border-radius: var(--r-control);
  }
  .arm-now .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-4);
  }
  .arm-now.armed .dot {
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--good) 25%, transparent);
  }
  .an-t {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .an-h {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .armed .an-h {
    color: var(--label);
  }
  .an-s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .arm-f {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  @media (prefers-reduced-motion: reduce) {
    .pv,
    .ex,
    .shimmer {
      animation: none;
    }
  }
</style>
