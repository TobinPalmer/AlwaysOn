<!--
  Protected actions: lists the steps that shut down / restart / remove things (as Shortcuts does),
  then the hold-to-allow button (or the "allowed" switch), and a per-automation policy
  "Allow without confirmation when I'm home" (saved as `unattended_home`).
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep } from '$lib/types/extras';
  import { slide } from 'svelte/transition';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { isDangerous, metaFor, stepTitle } from './catalog';
  import { dur } from './editor-motion';

  interface Props {
    steps: ActionStep[];
    specs?: ActionSpec[];
    allow?: boolean;
    home?: boolean;
  }
  let { steps, specs = [], allow = $bindable(false), home = $bindable(false) }: Props = $props();

  const protectedSteps = $derived(steps.map((s, i) => ({ s, i })).filter(({ s }) => isDangerous(s.action, specs)));
</script>

{#if protectedSteps.length}
  <div transition:slide={{ duration: dur(200) }}>
    <ListGroup
      header="Protected Actions"
      footer={allow
        ? home
          ? 'Runs these without asking only while your phone is home. Away from home, you’re asked first.'
          : 'It can do these without asking, even when nobody is at the PC.'
        : 'Automations run unattended, so allow these on purpose.'}
    >
      {#each protectedSteps as { s, i } (i)}
        {@const m = metaFor(s.action, specs)}
        <div class="ps">
          <span class="pi"><Icon name={m.icon} size={16} stroke={2.1} /></span>
          <span class="pt">{stepTitle(s, specs)}</span>
          <span class="pn">Step {i + 1}</span>
        </div>
      {/each}
      {#if allow}
        <div class="opt">
          <span class="ot"><Icon name="shield" size={18} stroke={2} /> Allowed without asking</span>
          <Switch checked label="Allow protected actions" tint="accent" onchange={(v) => (allow = v)} />
        </div>
        <div class="opt">
          <span class="ot"><Icon name="home" size={18} stroke={2} /> Only when I’m home</span>
          <Switch checked={home} label="Allow without confirmation only when I’m home" tint="accent" onchange={(v) => (haptic('tick'), (home = v))} />
        </div>
      {:else}
        <div class="hold">
          <HoldButton label="Hold to Allow {protectedSteps.length === 1 ? 'This Step' : `These ${protectedSteps.length} Steps`}" holdingLabel="Keep holding…" icon="shield" tone="warn" full onconfirm={() => {
              allow = true;
            }} />
        </div>
      {/if}
    </ListGroup>
  </div>
{/if}

<style>
  .ps {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 48px;
    padding: 0 var(--sp-4);
  }
  .ps + .ps,
  .ps + .opt,
  .ps + .hold,
  .opt + .opt {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .pi {
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    color: #fff;
    background: var(--warn);
  }
  .pt {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pn {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 var(--sp-4);
  }
  .ot {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
    font-size: var(--fs-body);
  }
  .ot :global(svg) {
    color: var(--label-3);
  }
  .hold {
    padding: var(--sp-3) var(--sp-4);
  }
</style>
