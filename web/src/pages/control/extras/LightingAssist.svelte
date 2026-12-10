<!--
  "Describe a look": type a mood (or tap a suggestion), the assistant streams a short rationale and
  a ```json look {mode,color,brightness,speed}. The look previews on a mini keyboard before
  anything changes; Apply sends it in one POST /lighting, Discard throws it away.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import KeyboardPreview from './KeyboardPreview.svelte';
  import { ask } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { LightingCtl } from './lighting.svelte.js';
  import { AURA_META, LEVEL_LABEL, SPEED_LABEL, colorName, splitPlan, type LightingLook } from './types';

  interface Props {
    ctl: LightingCtl;
    disabled?: boolean;
  }
  let { ctl, disabled = false }: Props = $props();

  const SUGGEST = ['Late night', 'Deep focus', 'Ocean calm', 'Game on', 'Sunset'];
  let text = $state('');
  let asked = $state('');
  let tw = $state<Typewriter | null>(null);
  let error = $state<string | null>(null);
  let applying = $state(false);
  let ctrl: AbortController | null = null;

  const prose = $derived(tw ? splitPlan<LightingLook>(tw.shown).prose : '');
  const look = $derived.by<LightingLook | null>(() => {
    if (!tw?.done) return null;
    const p = splitPlan<LightingLook>(tw.target).plan;
    if (!p || !p.mode || !/^#[0-9a-f]{6}$/i.test(p.color ?? '')) return null;
    const modes = ctl.state?.modes ?? [];
    return modes.length && !modes.includes(p.mode) ? null : p;
  });

  async function go(goal: string) {
    goal = goal.trim();
    if (!goal || disabled) return;
    ctrl?.abort();
    ctrl = new AbortController();
    asked = goal;
    error = null;
    const t = new Typewriter();
    tw = t;
    haptic('light');
    try {
      for await (const piece of ask(`Design a keyboard lighting look: ${goal}`, { topic: 'lighting.design', title: 'Lighting', data: { goal, current: ctl.state ? { mode: ctl.state.mode, color: ctl.state.color, brightness: ctl.state.brightness, speed: ctl.state.speed } : null, modes: ctl.state?.modes } }, ctrl.signal))
        t.push(piece);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') error = (e as Error).message || 'The assistant isn’t available right now';
    } finally {
      t.end();
    }
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    void go(text);
  }
  function discard() {
    ctrl?.abort();
    tw = null;
    error = null;
    haptic('light');
  }
  async function apply() {
    if (!look) return;
    applying = true;
    try {
      await ctl.set({ mode: look.mode, color: look.color.toLowerCase(), brightness: look.brightness, speed: look.speed });
      haptic('success');
      toast.success(look.name ? `“${look.name}” applied` : 'Look applied', { icon: 'keyboard' });
      tw = null;
      text = '';
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      applying = false;
    }
  }
  onDestroy(() => ctrl?.abort());
</script>

<Card title="Describe a Look" icon="wand" tint="accent" stale={disabled}>
  {#if !tw}
    <form class="ask" onsubmit={submit}>
      <input class="field" type="text" bind:value={text} placeholder="e.g. calm blue for late-night coding" enterkeyhint="go" maxlength="120" aria-label="Describe a lighting look" {disabled} />
      <Button variant="filled" size="sm" round icon="sparkle" label="Design look" disabled={disabled || !text.trim()} onclick={() => go(text)} />
    </form>
    <div class="chips">
      {#each SUGGEST as s (s)}
        <Pressable class="chip" onclick={() => go(s)} {disabled} label="Suggest a look: {s}">{s}</Pressable>
      {/each}
    </div>
  {:else}
    <p class="q t-footnote"><Icon name="sparkle" size={12} stroke={2.2} /> {asked}</p>
    {#if error}
      <p class="err">{error}</p>
      <div class="foot"><Button variant="gray" size="sm" onclick={() => go(asked)}>Try Again</Button><Button variant="plain" size="sm" onclick={discard}>Cancel</Button></div>
    {:else if !prose}
      <Skeleton lines={2} delay={0} />
    {:else}
      <div class="answer" aria-live="polite">{@html md(prose)}</div>
      {#if look}
        <div class="proposal">
          <KeyboardPreview mode={look.mode} color={look.color} brightness={look.brightness} speed={look.speed} compact />
          <p class="spec">
            {AURA_META[look.mode].label}{#if AURA_META[look.mode].colored}<span class="dot" style="--c:{look.color}"></span>{colorName(look.color)}{/if} · {LEVEL_LABEL[look.brightness]}{#if AURA_META[look.mode].animated}&nbsp;· {SPEED_LABEL[look.speed]}{/if}
          </p>
        </div>
        <div class="foot">
          <Button variant="plain" size="sm" onclick={discard}>Discard</Button>
          <Button variant="filled" size="sm" icon="check" loading={applying} {disabled} onclick={apply}>Apply</Button>
        </div>
      {:else if tw.done}
        <div class="foot"><Button variant="plain" size="sm" onclick={discard}>Done</Button></div>
      {/if}
    {/if}
  {/if}
</Card>

<style>
  .ask {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  .field {
    flex: 1;
    min-width: 0;
    height: 40px;
    padding: 0 var(--sp-3);
    border: none;
    border-radius: var(--r-control);
    background: var(--fill-2);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    outline: none;
  }
  .field::placeholder {
    color: var(--label-3);
  }
  .field:focus-visible {
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .chips :global(.chip) {
    min-height: 34px;
    padding: 0 var(--sp-3);
    display: inline-flex;
    align-items: center;
    border-radius: var(--r-pill);
    background: var(--fill-2);
    color: var(--label);
    font-size: var(--fs-subhead);
  }
  .q {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 0 var(--sp-2);
    color: var(--label-3);
  }
  .answer {
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.45;
  }
  .answer :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .proposal {
    margin-top: var(--sp-2);
  }
  .spec {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--c);
    margin-left: 4px;
    box-shadow: inset 0 0 0 0.5px oklch(0 0 0 / 0.2);
  }
  .err {
    margin: 0;
    color: var(--bad);
    font-size: var(--fs-subhead);
  }
  .foot {
    display: flex;
    gap: var(--sp-2);
    justify-content: flex-end;
    margin-top: var(--sp-3);
  }
</style>
