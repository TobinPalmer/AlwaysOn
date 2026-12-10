<!--
  "Play on": pick the PC's output device, plus automatic-switching rules (e.g. jump to AirPods as
  soon as they connect, or ask on this phone first). Rules: GET/PUT /audio/auto-switch (agent
  extension — needs agent-side automation on device connect; mocked).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { optimistic } from '$lib/core/actions';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { AudioDevice } from '$lib/types/desktop';
  import { shortName, deviceDetail } from '../audio';
  import { devIcon } from './look';
  import type { Audio, AutoSwitch } from './types';

  interface Props {
    open: boolean;
    a: Audio;
    onpick: (d: AudioDevice) => void;
  }
  let { open = $bindable(), a, onpick }: Props = $props();

  const has = (c: string) => !caps.known || caps.has(c);

  let auto = $state<AutoSwitch | null>(null);
  let autoErr = $state(false);
  $effect(() => {
    if (!open || auto) return;
    api
      .get<AutoSwitch>('/audio/auto-switch')
      .then((r) => (auto = r))
      .catch(() => (autoErr = true));
  });

  async function save(next: AutoSwitch) {
    const prev = auto;
    await optimistic({
      apply: () => (auto = next),
      rollback: () => (auto = prev),
      run: () => api.put('/audio/auto-switch', next),
      errorMessage: "Couldn't save switching rules",
    });
  }
  const setRule = (id: string, enabled: boolean) => auto && save({ ...auto, rules: auto.rules.map((r) => (r.id === id ? { ...r, enabled } : r)) });
  const anyOn = $derived(!!auto?.rules.some((r) => r.enabled));
  const they = (name: string) => (/airpods|buds|headphones|xm\d/i.test(name) ? 'they connect' : 'it connects');
</script>

<Sheet bind:open title="Play on" subtitle={a.can_switch === false ? "This PC can't switch outputs remotely" : 'Sound from your PC plays here'} detents={['medium', 'large']}>
  <ListGroup>
    {#each a.devices as d (d.id)}
      <ListRow
        title={shortName(d.name)}
        subtitle={deviceDetail(d.name)}
        icon={devIcon(d.name)}
        iconTint={d.default ? 'accent' : 'neutral'}
        checked={d.default}
        disabled={a.can_switch === false && !d.default}
        haptic={false}
        onclick={() => onpick(d)}
      />
    {/each}
  </ListGroup>
  {#if has('airpods') && !a.devices.some((d) => d.name.toLowerCase().includes('airpods'))}
    <p class="hint">AirPods not listed? Connect them on the <button class="link" onclick={() => ((open = false), nav.push('airpods'))}>AirPods</button> page.</p>
  {/if}

  {#if auto}
    <ListGroup header="Automatic switching" footer={auto.ask ? 'You’ll get a prompt on this phone to switch, so a call never jumps devices by surprise.' : 'Your PC switches as soon as the device connects — even when this app is closed.'}>
      {#each auto.rules as r (r.id)}
        <ListRow title="Switch to {r.name} when {they(r.name)}" icon={devIcon(r.name)} iconTint={r.enabled ? 'accent' : 'neutral'} haptic={false}>
          {#snippet accessory()}<Switch checked={r.enabled} label="Switch to {r.name} automatically" onchange={(v) => setRule(r.id, v)} />{/snippet}
        </ListRow>
      {/each}
      <ListRow title="Ask every time" subtitle="Confirm on this phone before switching" icon="phone" iconTint={auto.ask && anyOn ? 'accent' : 'neutral'} disabled={!anyOn} haptic={false}>
        {#snippet accessory()}<Switch checked={auto!.ask} disabled={!anyOn} label="Ask every time" onchange={(v) => auto && save({ ...auto, ask: v })} />{/snippet}
      </ListRow>
    </ListGroup>
  {:else if !autoErr}
    <div class="sk"><Skeleton w="40%" h={14} /><Skeleton w="100%" h={52} r="var(--r-card)" /></div>
  {/if}
</Sheet>

<style>
  .hint {
    margin: calc(-1 * var(--sp-4)) var(--sp-4) var(--sp-5);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .link {
    color: var(--accent);
    font: inherit;
    padding: 0;
    background: none;
    border: 0;
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 var(--sp-1);
  }
</style>
