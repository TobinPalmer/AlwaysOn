<!--
  Monthly goal: a net-earnings target (after electricity) with month-to-date progress, the
  end-of-month projection at the current net/day within your mining schedule, and a mark for where
  you "should" be today. When behind, it proposes the smallest schedule extension that closes the gap
  (cheapest hours first) and applies it in one tap — confirm sheet, then an undo toast.
  One per-page preference, stored on this phone (earningsGoal). Unset → a single "Set" row.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { money } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { MinerScheduleWindow } from '$lib/types/miner';
  import { hmText, joinMeta } from '../shared';
  import { minerCfg } from '../configStore.svelte.js';
  import type { DayBar } from './data';
  import { earningsGoal } from './goal.svelte.js';
  import { addsText, hoursText, planExtension, scheduledDay, type Economics, type Extension } from './plan';

  interface Props {
    /** last-30-days bars (null while loading) */
    bars: DayBar[] | null;
    /** projected net per day (after electricity), mining around the clock */
    netDay: number | null;
    /** gross/day, draw and rates — lets the projection follow the schedule (null while loading) */
    econ?: Economics | null;
  }
  let { bars, netDay: netDay24, econ = null }: Props = $props();

  // the miner only runs inside "When to Mine" windows: project with what the schedule allows
  const rules = $derived(minerCfg.cfg?.rules);
  const windows = $derived(rules?.enabled && rules.windows.length ? rules.windows : null);
  const sched = $derived(econ ? scheduledDay(econ, windows) : null);
  const netDay = $derived(sched ? sched.net : netDay24);

  const goal = $derived(earningsGoal.usd);

  // ---- month maths (local time)
  let nowMs = $state(Date.now());
  $effect(() => {
    const iv = setInterval(() => (nowMs = Date.now()), 300e3);
    return () => clearInterval(iv);
  });
  const month = $derived.by(() => {
    const d = new Date(nowMs);
    const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    return {
      start,
      end,
      name: d.toLocaleDateString(undefined, { month: 'long' }),
      last: new Date(end - 1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      days: Math.round((end - start) / 86400e3),
      elapsed: (nowMs - start) / (end - start),
      remaining: (end - nowMs) / 86400e3,
    };
  });
  const mtd = $derived(bars ? bars.filter((b) => b.day >= month.start).reduce((s, b) => s + b.net, 0) : null);
  const pace = $derived(mtd != null && netDay != null ? mtd + netDay * month.remaining : null);
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const f = $derived(goal && mtd != null ? clamp01(mtd / goal) : 0);
  const fp = $derived(goal && pace != null ? clamp01(pace / goal) : 0);
  const need = $derived(goal && mtd != null && month.remaining > 0 ? Math.max(0, goal - mtd) / month.remaining : null);

  const status = $derived.by((): { tone: 'good' | 'warn' | 'neutral'; icon: 'check-circle' | 'trending-up' | 'warning' | 'clock'; text: string } | null => {
    if (!goal || mtd == null) return null;
    if (mtd >= goal) return { tone: 'good', icon: 'check-circle', text: mtd - goal >= 0.01 ? `Goal reached — ${money(mtd - goal)} over` : 'Goal reached' };
    if (netDay == null) return { tone: 'neutral', icon: 'clock', text: 'Waiting for a live estimate' };
    if (netDay <= 0) return { tone: 'warn', icon: 'warning', text: 'Power costs more than mining earns right now' };
    if (pace != null && pace >= goal) return { tone: 'good', icon: 'trending-up', text: `On track — about ${money(pace)} by ${month.last}` };
    return { tone: 'warn', icon: 'warning', text: `${money(goal - (pace ?? 0))} short at this pace` };
  });
  const meta = $derived(
    goal && mtd != null && mtd < goal
      ? joinMeta(
          netDay != null ? `${money(netDay)}/day${sched && sched.hours < 23.9 ? ` over ${hoursText(sched.hours)}` : ' now'}` : null,
          need != null ? `needs ${money(need)}/day` : null,
        )
      : undefined,
  );

  // ---- behind pace: the smallest schedule extension that closes the gap
  const plan = $derived.by((): Extension | null => {
    if (!econ || !windows || !goal || pace == null || mtd == null || pace >= goal || mtd >= goal) return null;
    const days = Math.floor(month.remaining);
    if (days < 1) return null;
    const p = planExtension(econ, windows as MinerScheduleWindow[], goal - pace, days);
    return p && p.perDay * days >= 0.5 ? p : null;
  });
  const planEnd = $derived(plan ? (pace ?? 0) + plan.perDay * Math.floor(month.remaining) : null);
  const planWhen = $derived(plan ? (plan.offPeak ? (plan.overnight ? 'overnight, off-peak' : 'at the off-peak rate') : plan.overnight ? 'overnight' : 'a day') : '');
  const planMoved = $derived(plan ? (plan.after.end !== plan.before.end ? { k: 'until', v: plan.after.end } : { k: 'from', v: plan.after.start }) : null);
  const planAdds = $derived(plan ? addsText(plan, hmText) : '');
  let confirmOpen = $state(false);
  function applyPlan() {
    const p = plan;
    const cfg = minerCfg.cfg;
    if (!p || !cfg) return;
    const prev = $state.snapshot(cfg.rules.windows) as MinerScheduleWindow[];
    const i = p.index;
    minerCfg.save((c) => {
      if (c.rules.windows[i]) c.rules.windows[i] = { ...p.after };
    });
    confirmOpen = false;
    haptic('success');
    toast.undo(`Mining now runs ${planMoved?.k} ${hmText(planMoved?.v ?? '')}`, () => minerCfg.save((c) => (c.rules.windows = prev)));
  }

  // ---- editor
  let open = $state(false);
  let text = $state('');
  let input = $state<HTMLInputElement>();
  const round5 = (v: number) => Math.max(5, Math.round(v / 5) * 5);
  const presets = $derived.by(() => {
    if (netDay == null || netDay <= 0) return [10, 25, 50, 100];
    const base = round5(netDay * 30);
    return [...new Set([round5(base * 0.5), base, round5(base * 1.5), round5(base * 2)])];
  });
  function edit() {
    text = goal ? String(goal) : '';
    open = true;
    setTimeout(() => input?.select(), 350);
  }
  const value = $derived.by(() => {
    const v = Number(text.replace(',', '.').replace(/[^0-9.]/g, ''));
    return text.trim() === '' || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
  });
  const invalid = $derived(value == null || value <= 0 || value > 100000);
  function save() {
    if (invalid || value == null) return;
    earningsGoal.set(value);
    open = false;
    haptic('success');
  }
  function remove() {
    const prev = goal;
    earningsGoal.set(null);
    open = false;
    haptic('light');
    if (prev) toast.undo('Monthly goal removed', () => earningsGoal.set(prev));
  }
</script>

{#if !goal}
  <ListGroup>
    <ListRow icon="star" iconTint="accent" title="Monthly Goal" subtitle="Track net earnings against a target" value="Set" chevron haptic="light" onclick={edit} />
  </ListGroup>
{:else}
  <Card title="{month.name} Goal" icon="star" tint="accent">
    {#snippet accessory()}<Button variant="plain" size="sm" onclick={edit}>Edit</Button>{/snippet}
    {#if mtd == null}
      <div class="sk" aria-hidden="true"><Skeleton w="52%" h="28px" delay={0} /><Skeleton h="10px" r="5px" delay={0} /><Skeleton w="70%" h="14px" delay={0} /></div>
    {:else}
      <div class="top num">
        <b class:neg={mtd < 0}>{money(mtd)}</b>
        <span class="of">of {money(goal)}</span>
        <span class="pct">{Math.round(clamp01(mtd / goal) * 100)}%</span>
      </div>
      <div
        class="bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(f * 100)}
        aria-label="{month.name} goal progress"
        aria-valuetext="{money(mtd)} of {money(goal)}{pace != null ? `, about ${money(pace)} projected` : ''}"
      >
        <i class="proj" style="transform:scaleX({fp})"></i>
        <i class="done" class:met={mtd >= goal} style="transform:scaleX({f})"></i>
        {#if mtd < goal}<span class="tick" style="left:{month.elapsed * 100}%" title="Where you'd be at an even pace"></span>{/if}
      </div>
      {#if status}
        <p class="st {status.tone}"><Icon name={status.icon} size={15} /><span>{status.text}</span></p>
      {/if}
      {#if meta}<p class="meta num">{meta}</p>{/if}
      {#if plan && planMoved}
        <div class="plan">
          <span class="pi"><Icon name="clock" size={16} stroke={2.2} /></span>
          <div class="pt">
            <b>Mine {hoursText(plan.hours)} more {planWhen}</b>
            <span class="adds num">{planAdds}</span>
            <span class="num">{plan.enough ? `to hit ${money(goal)}` : `to reach about ${money(planEnd)}`} · +{money(plan.perDay)}/day</span>
          </div>
          <Button size="sm" variant="tinted" onclick={() => (confirmOpen = true)}>Extend</Button>
        </div>
      {/if}
    {/if}
  </Card>
{/if}

<Sheet bind:open={confirmOpen} title="Extend Mining Hours" subtitle="When to Mine" detents={['medium']}>
  {#snippet leading()}<Button variant="plain" size="sm" onclick={() => (confirmOpen = false)}>Cancel</Button>{/snippet}
  {#if plan && planMoved}
    <div class="body">
      <ListGroup footer="Your other rules (plugged in, paused apps, thermal guard) still apply. Undo from the notice, or edit it in Miner Settings.">
        <ListRow title="Now" value="{hmText(plan.before.start)} – {hmText(plan.before.end)}" icon="clock" iconTint="neutral" chevron={false} />
        <ListRow title="After" value="{hmText(plan.after.start)} – {hmText(plan.after.end)}" icon="clock" iconTint="accent" chevron={false} />
        <ListRow title="Adds" subtitle={planAdds.replace(/^Adds /, '')} value="{hoursText(plan.hours)} a day · +{money(plan.perDay)}" icon="trending-up" iconTint="good" chevron={false} />
        <ListRow title="By {month.last}" value={money(planEnd)} icon="star" iconTint="accent" chevron={false} />
      </ListGroup>
      <Button variant="filled" size="lg" full onclick={applyPlan}>Mine {planMoved.k === 'until' ? 'Until' : 'From'} {hmText(planMoved.v)}</Button>
    </div>
  {/if}
</Sheet>

<Sheet bind:open title="Monthly Goal" subtitle="Net earnings after electricity" detents={['medium']}>
  {#snippet leading()}<Button variant="plain" size="sm" onclick={() => (open = false)}>Cancel</Button>{/snippet}
  {#snippet trailing()}<Button variant="plain" size="sm" disabled={invalid} onclick={save}>Save</Button>{/snippet}
  <form
    class="body"
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <label class="field surface" class:bad={invalid && text.trim() !== ''}>
      <span class="cur">$</span>
      <input
        bind:this={input}
        bind:value={text}
        type="text"
        inputmode="decimal"
        enterkeyhint="done"
        autocomplete="off"
        placeholder="0"
        aria-label="Monthly goal in US dollars"
        aria-invalid={invalid && text.trim() !== ''}
        class="num"
      />
      <span class="unit">/ month</span>
    </label>
    <div class="chips" role="group" aria-label="Suggested goals">
      {#each presets as p (p)}
        <Pressable class="chip num {value === p ? 'on' : ''}" pressed={value === p} haptic="select" onclick={() => (text = String(p))}>${p}</Pressable>
      {/each}
    </div>
    <p class="fine num">
      {#if netDay != null}
        At today's rate you'd net about {money(netDay * 30)} a month.
      {/if}
      {#if value && !invalid}
        That's {money(value / month.days)} a day.
      {/if}
      Saved on this phone.
    </p>
    {#if goal}
      <Button variant="destructive" onclick={remove}>Remove Goal</Button>
    {/if}
  </form>
</Sheet>

<style>
  .sk {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .top b {
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    color: var(--label);
    letter-spacing: -0.01em;
    line-height: 1.1;
  }
  .of {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .pct {
    margin-left: auto;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .bar {
    position: relative;
    height: 10px;
    margin-top: var(--sp-3);
    border-radius: 5px;
    background: var(--fill-2);
    overflow: hidden;
  }
  .bar i {
    position: absolute;
    inset: 0;
    display: block;
    border-radius: 5px;
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
  }
  .proj {
    background: color-mix(in oklch, var(--accent) 30%, transparent);
  }
  .done {
    background: var(--accent);
  }
  .done.met {
    background: var(--good);
  }
  .tick {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--label);
    opacity: 0.55;
  }
  :global([data-motion='reduce']) .bar i {
    transition: none;
  }
  .st {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .st.good {
    color: var(--good);
  }
  .st.warn {
    color: var(--warn);
  }
  .st.neutral {
    color: var(--label-2);
  }
  .meta {
    margin: 2px 0 0 21px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .neg {
    color: var(--bad);
  }
  .plan {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .pi {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .pt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pt b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .pt .adds {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-4) var(--sp-6);
  }
  .field {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    border: 1.5px solid transparent;
    transition: border-color 160ms;
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  .field.bad {
    border-color: var(--bad);
  }
  .cur {
    font-size: var(--fs-title2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .unit {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    font: inherit;
    font-size: 40px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
    padding: 0;
  }
  input::placeholder {
    color: var(--label-4);
  }
  .chips {
    display: flex;
    gap: var(--sp-2);
  }
  .chips :global(.chip) {
    flex: 1;
    min-height: 44px;
    display: grid;
    place-items: center;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .chips :global(.chip.on) {
    background: var(--accent);
    color: var(--on-accent, #fff);
  }
  .fine {
    margin: 0 4px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
  }
</style>
