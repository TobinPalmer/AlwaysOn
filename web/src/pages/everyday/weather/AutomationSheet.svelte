<!-- Weather as an automation trigger: "If outside > 30°, switch to Silent" etc. Builds a native automation
     (metric trigger on the hub's `weather` topic) and POSTs it to /automations. -->
<script lang="ts">
  import type { ActionStep, AutomationInput } from '$lib/types/extras';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import { api } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { fromC } from '../wx';

  interface Props {
    open?: boolean;
    imperial: boolean;
    unit: string;
    canSilent: boolean;
    canMiner: boolean;
  }
  let { open = $bindable(false), imperial, unit, canSilent, canMiner }: Props = $props();

  type Kind = 'hot' | 'tomorrow' | 'rain';
  let kind = $state<Kind>('hot');
  let hot = $state(30);
  let tomorrow = $state(35);
  let rain = $state(70);
  let silent = $state(true);
  let pause = $state(false);
  let notify = $state(true);
  let busy = $state(false);
  let inited = false;
  $effect(() => {
    if (!open || inited) return;
    inited = true;
    hot = fromC(30, imperial);
    tomorrow = fromC(35, imperial);
    silent = canSilent;
    pause = !canSilent && canMiner;
  });

  const deg = (v: number) => `${v}${unit}`;
  const KINDS = [
    { value: 'hot' as Kind, label: 'Hot outside' },
    { value: 'tomorrow' as Kind, label: 'Hot tomorrow' },
    { value: 'rain' as Kind, label: 'Rain soon' },
  ];
  const actions = $derived.by(() => {
    const a: ActionStep[] = [];
    if (silent && canSilent) a.push({ action: 'perf.set_mode', args: { mode: 'silent' } });
    if (pause && canMiner) a.push({ action: 'miner.pause', args: {} });
    return a;
  });
  const doing = $derived(
    [silent && canSilent ? 'switch the fans to Silent' : '', pause && canMiner ? 'pause mining' : '', notify ? 'notify me' : ''].filter(Boolean),
  );
  const when = $derived(
    kind === 'hot' ? `it’s over ${deg(hot)} outside for 15 minutes` : kind === 'tomorrow' ? `tomorrow’s high is ${deg(tomorrow)} or more (checked at 8 PM)` : `there’s a ${rain}% chance of rain in the next hour`,
  );
  const sentence = $derived(`When ${when}, ${doing.length ? doing.join(doing.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ' and $1') : '…'}.`);
  const valid = $derived(actions.length > 0 || notify);

  function body(): AutomationInput {
    const base = { enabled: true, conditions: [], notify, description: 'Created from Weather · uses the forecast for where your PC is.' };
    // notify-only automations still need one action
    const acts: ActionStep[] = actions.length ? actions : [{ action: 'alert.send', args: { title: 'Weather', body: sentence, level: 'info' } }];
    if (kind === 'hot')
      return { ...base, name: `${actions.length ? (silent && canSilent ? 'Silent fans' : 'Pause mining') : 'Tell me'} when it’s over ${deg(hot)} outside`, trigger: { type: 'metric', path: 'weather.current.temp', op: '>', value: hot, for_s: 900 }, actions: acts, cooldown_s: 3 * 3600, notify: actions.length ? notify : false };
    if (kind === 'tomorrow')
      return {
        ...base,
        name: `Heat tomorrow (${deg(tomorrow)}+)`,
        trigger: { type: 'schedule', time: '20:00' },
        conditions: [{ type: 'metric', path: 'weather.daily.1.max', op: '>=', value: tomorrow }],
        actions: acts,
        cooldown_s: 12 * 3600,
        notify: actions.length ? notify : false,
      };
    return { ...base, name: `Rain within the hour (${rain}%)`, trigger: { type: 'metric', path: 'weather.hourly.1.precip_prob', op: '>=', value: rain }, actions: acts, cooldown_s: 3 * 3600, notify: actions.length ? notify : false };
  }

  async function create() {
    busy = true;
    try {
      const a = await api.post<{ id: string; name: string }>('/automations', body());
      haptic('success');
      open = false;
      toast.success('Automation created', { detail: a.name, action: { label: 'View', run: () => nav.push('automations') } });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title="Weather automation" subtitle="Runs on your PC, using its forecast">
  {#if caps.known && !caps.has('automations')}
    <p class="note">Automations are turned off on this PC.</p>
  {:else}
    <div class="seg"><Segmented options={KINDS} value={kind} onchange={(v) => (kind = v)} label="Trigger" /></div>

    <ListGroup header="When">
      {#if kind === 'hot'}
        <ListRow title="Outside is above" icon="thermometer" iconTint="warn" subtitle="For 15 minutes">
          {#snippet accessory()}<Stepper label="Temperature" bind:value={hot} min={fromC(20, imperial)} max={fromC(45, imperial)} format={deg} />{/snippet}
        </ListRow>
      {:else if kind === 'tomorrow'}
        <ListRow title="Tomorrow’s high reaches" icon="sun" iconTint="bad" subtitle="Checked every evening at 8 PM">
          {#snippet accessory()}<Stepper label="Temperature" bind:value={tomorrow} min={fromC(25, imperial)} max={fromC(48, imperial)} format={deg} />{/snippet}
        </ListRow>
      {:else}
        <ListRow title="Chance of rain next hour" icon="umbrella" iconTint="cool">
          {#snippet accessory()}<Stepper label="Chance of rain" bind:value={rain} min={30} max={100} step={10} unit="%" />{/snippet}
        </ListRow>
      {/if}
    </ListGroup>

    <ListGroup header="Do">
      {#if canSilent}
        <ListRow title="Switch fans to Silent" icon="fan" iconTint="accent">
          {#snippet accessory()}<Switch bind:checked={silent} label="Switch fans to Silent" />{/snippet}
        </ListRow>
      {/if}
      {#if canMiner}
        <ListRow title="Pause mining" subtitle="Resume it from Miner" icon="pickaxe" iconTint="warn">
          {#snippet accessory()}<Switch bind:checked={pause} label="Pause mining" />{/snippet}
        </ListRow>
      {/if}
      <ListRow title="Notify me" icon="bell" iconTint="bad">
        {#snippet accessory()}<Switch bind:checked={notify} label="Notify me" />{/snippet}
      </ListRow>
    </ListGroup>

    <p class="preview">{sentence}</p>
  {/if}

  {#snippet footer()}
    <Button variant="filled" full loading={busy} disabled={!valid || (caps.known && !caps.has('automations'))} onclick={create}>Create automation</Button>
  {/snippet}
</Sheet>

<style>
  .seg {
    margin-bottom: var(--sp-5);
  }
  .preview {
    margin: 4px var(--sp-4) var(--sp-2);
    padding: 12px 14px;
    border-radius: 12px;
    background: color-mix(in oklch, var(--accent) 10%, transparent);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    text-wrap: pretty;
  }
  .note {
    padding: var(--sp-5);
    color: var(--label-2);
    text-align: center;
  }
</style>
