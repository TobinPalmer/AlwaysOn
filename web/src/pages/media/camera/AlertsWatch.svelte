<!--
  Camera alerts + continuous AI watch: "Notify me" switches for people / pets / motion and
  plain-language watch rules ("Tell me when someone enters the room"). Both keep motion detection
  running on the PC, and the footer says so (the camera light stays on).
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
  import { scheduleLabel } from './schedule';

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

  const EXAMPLES = $derived(
    desk
      ? ['Tell me when someone sits at my desk', 'Let me know if the lamp is left on after midnight']
      : ['Tell me when someone enters the room', 'Let me know if the cat leaves the sofa', 'Alert me if the window is opened'],
  );
  const examples = $derived(EXAMPLES.filter((x) => !rules?.some((r) => r.prompt.toLowerCase() === x.toLowerCase())).slice(0, 2));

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
      toast.success('Watching for it', { icon: 'eye' });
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
  async function remove(r: WatchRule) {
    haptic('medium');
    if (ruleId === r.id) ruleOpen = false;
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

{#if failed}
  <ListGroup header="Notify me">
    <ListRow title="Couldn't load alert settings" icon="warning" iconTint="warn" chevron={false} onclick={load} value="Retry" />
  </ListGroup>
{:else}
  <ListGroup header="Notify me" footer={arming && arming.mode !== 'always' && !arming.armed_now ? 'Alerts are paused right now — you’re using your PC. They reach this phone even when AlwaysOn is closed.' : 'Alerts reach this phone even when AlwaysOn is closed.'}>
    {#if !alerts}
      {#each [0, 1, 2] as i (i)}<div class="sk"><Skeleton w="38%" h={14} delay={i * 60} /></div>{/each}
    {:else}
      <ListRow title="People" subtitle="Someone walks into view" icon="user" iconTint={alerts.person ? 'accent' : 'neutral'}>
        {#snippet accessory()}<Switch checked={alerts!.person} label="Notify me about people" onchange={(v: boolean) => setAlert('person', v)} />{/snippet}
      </ListRow>
      <ListRow title="Pets" subtitle="The cat moves around">
        {#snippet leading()}<span class="lchip" class:on={alerts!.pet}><KindIcon kind="pet" size={18} /></span>{/snippet}
        {#snippet accessory()}<Switch checked={alerts!.pet} label="Notify me about pets" onchange={(v: boolean) => setAlert('pet', v)} />{/snippet}
      </ListRow>
      <ListRow title="Any motion" subtitle="Lights, curtains, the robot vacuum" icon="activity" iconTint={alerts.motion ? 'cool' : 'neutral'}>
        {#snippet accessory()}<Switch checked={alerts!.motion} label="Notify me about any motion" onchange={(v: boolean) => setAlert('motion', v)} />{/snippet}
      </ListRow>
      {#if arming}
        <ListRow title="Active" icon="clock" iconTint="neutral" value={scheduleLabel(arming)} onclick={() => (armOpen = true)} />
      {/if}
    {/if}
  </ListGroup>

  {#if canAi}
    <section class="watch">
      <h3 class="t-eyebrow">Watch with AI</h3>
      <div class="card surface">
        {#if rules === null}
          <div class="sk"><Skeleton w="60%" h={14} /></div>
        {:else}
          {#each rules as r (r.id)}
            <ContextMenu
              items={[
                { label: 'Edit Schedule…', icon: 'clock', run: () => openRule(r) },
                { label: 'Stop Watching', icon: 'trash', destructive: true, run: () => remove(r) },
              ]}
              title={r.prompt}
            >
              <button class="rule" onclick={() => openRule(r)} aria-haspopup="dialog">
                <span class="r-ic" aria-hidden="true"><Icon name="eye" size={17} stroke={2.2} /></span>
                <span class="r-t">
                  <span class="r-title">{r.summary}</span>
                  <span class="r-sub">
                    <span class="sch" class:on={(r.schedule?.mode ?? 'always') !== 'always'}>{scheduleLabel(r.schedule, true)}</span>
                    <span class="r-last">{r.last_match_ms ? `Last seen ${timeOfDay(r.last_match_ms)}` : `Added ${ago(r.created_ms)}`}</span>
                  </span>
                </span>
                <span class="r-chev" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
              </button>
            </ContextMenu>
          {/each}
          <form class="add" onsubmit={submit}>
            <input
              bind:this={input}
              bind:value={draft}
              class="field"
              placeholder={EXAMPLES[0]}
              aria-label="Describe what to watch for"
              enterkeyhint="send"
              autocomplete="off"
              maxlength="140"
              disabled={adding}
            />
            <Button round variant="filled" icon="arrow-up" label="Start watching" loading={adding} disabled={draft.trim().length < 4} onclick={() => add()} />
          </form>
          {#if examples.length && !draft}
            <div class="ex">
              {#each examples as x (x)}
                <button class="chip" onclick={() => (draft = x)}>{x}</button>
              {/each}
            </div>
          {/if}
        {/if}
      </div>
      <p class="t-footnote foot">Tap a watch to set when it’s active or test it on recent clips. The AI checks the camera when it sees motion and tells you in plain words. Alerts and watches keep the camera on at your PC, so its light stays on.</p>
    </section>
  {/if}
{/if}

{#if arming}
  <Sheet bind:open={armOpen} title="Alert Schedule">
    <div class="arm">
      <div class="arm-now surface" class:armed={arming.armed_now}>
        <span class="dot" aria-hidden="true"></span>
        <span>{arming.armed_now ? 'Armed now — you’ll get alerts' : arming.mode === 'away' ? 'Not armed — you’re using your PC' : 'Not armed — outside these hours'}</span>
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
  .lchip {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    background: oklch(0.56 0.012 var(--hue));
  }
  .lchip.on {
    background: oklch(0.74 0.15 70);
  }
  .watch {
    margin: 0 0 var(--sp-6);
  }
  .watch h3 {
    margin: 0 var(--sp-4) var(--sp-2);
  }
  .card {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .rule {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 60px;
    padding: var(--sp-2) var(--sp-3) var(--sp-2) var(--sp-4);
    border: 0;
    border-bottom: 0.5px solid var(--separator);
    background: var(--surface);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 200ms var(--ease-out);
  }
  .rule:active {
    background: color-mix(in oklch, var(--surface), var(--label) 6%);
    transition: none;
  }
  .rule:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .r-chev {
    flex: none;
    display: grid;
    color: var(--label-4);
  }
  .sch {
    flex: none;
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }
  .sch.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .r-last {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
    gap: var(--sp-2);
    min-height: 48px;
    padding: 0 var(--sp-4);
    border-radius: var(--r-control);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .arm-now .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-4);
  }
  .arm-now.armed {
    color: var(--label);
  }
  .arm-now.armed .dot {
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--good) 25%, transparent);
  }
  .arm-f {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .r-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--r-sm);
    background: var(--accent);
    color: var(--on-accent);
  }
  .r-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .r-title {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .r-sub {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    margin-top: 2px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .add {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-4);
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
    padding: 0 var(--sp-4) var(--sp-3);
  }
  .chip {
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
  .foot {
    margin: var(--sp-2) var(--sp-4) 0;
    color: var(--label-3);
  }
</style>
