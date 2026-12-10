<!--
  "Play on": pick the PC's output device, plus automatic-switching rules. Every row shares the same
  two-line layout (device name / detail: the driver, or "Connected · 71%" for AirPods from the
  `airpods` topic). Rules read like Settings › Bluetooth: device as the title, the trigger as the
  subtitle ("When they connect", "When a call starts", "When Discord plays"). "Add Rule…" opens an
  inline editor (device chips + trigger) that saves through the same PUT /audio/auto-switch as the
  switches; hold a custom rule to delete it.
  Rules: GET/PUT /audio/auto-switch (agent: per-device 'connect' rules; 'call' / 'app' triggers are
  an extension — mocked, see the backend-gap notes).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { optimistic } from '$lib/core/actions';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { topic } from '$lib/core/live.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import type { AudioDevice } from '$lib/types/desktop';
  import type { AirPodsTopic } from '$lib/types/extras';
  import { shortName, deviceDetail } from '../audio';
  import { devIcon } from './look';
  import type { Audio, AutoSwitch, Session, SwitchRule, SwitchTrigger } from './types';

  interface Props {
    open: boolean;
    a: Audio;
    onpick: (d: AudioDevice) => void;
  }
  let { open = $bindable(), a, onpick }: Props = $props();

  const has = (c: string) => !caps.known || caps.has(c);

  // AirPods battery for their output row
  const pt = topic<AirPodsTopic>('airpods');
  const isPods = (name: string) => /airpods/i.test(name);
  function podsDetail(): string {
    const p = pt.value;
    if (!p?.connected) return 'Connected';
    const parts = [p.left?.percent, p.right?.percent].filter((x): x is number => typeof x === 'number');
    const pc = p.min_percent ?? (parts.length ? Math.min(...parts) : null);
    return pc != null ? `Connected · ${Math.round(pc)}%` : 'Connected';
  }
  const detail = (d: AudioDevice) => (isPods(d.name) ? podsDetail() : (deviceDetail(d.name) ?? (devIcon(d.name) === 'headphones' ? 'Bluetooth' : 'Output')));

  // ---------------------------------------------------------------- rules
  let auto = $state<AutoSwitch | null>(null);
  let autoErr = $state(false);
  $effect(() => {
    if (!open || auto) return;
    api
      .get<AutoSwitch>('/audio/auto-switch')
      .then((r) => (auto = r))
      .catch(() => (autoErr = true));
  });

  async function save(next: AutoSwitch, msg = "Couldn't save switching rules") {
    const prev = auto;
    return optimistic({
      apply: () => (auto = next),
      rollback: () => (auto = prev),
      run: () => api.put<AutoSwitch>('/audio/auto-switch', next),
      errorMessage: msg,
    });
  }
  const setRule = (id: string, enabled: boolean) => auto && save({ ...auto, rules: auto.rules.map((r) => (r.id === id ? { ...r, enabled } : r)) });
  const anyOn = $derived(!!auto?.rules.some((r) => r.enabled));
  const plural = (name: string) => /airpods|buds|headphones|xm\d/i.test(name);
  const trig = (r: SwitchRule) => r.trigger ?? 'connect';
  function when(r: SwitchRule): string {
    const t = trig(r);
    if (t === 'call') return 'When a call starts';
    if (t === 'app') return `When ${r.app || 'an app'} plays`;
    return plural(r.name) ? 'When they connect' : 'When it connects';
  }
  const custom = (r: SwitchRule) => trig(r) !== 'connect';

  async function removeRule(r: SwitchRule) {
    if (!auto) return;
    const prev = auto;
    haptic('warning');
    const ok = await save({ ...auto, rules: auto.rules.filter((x) => x.id !== r.id) }, "Couldn't delete the rule");
    if (ok !== undefined) toast.undo(`Deleted “${shortName(r.name)} · ${when(r).toLowerCase()}”`, () => void save(prev), { icon: 'trash' });
  }

  // ---------------------------------------------------------------- add rule (inline editor)
  let adding = $state(false);
  let devId = $state<string | null>(null);
  let trigger = $state<SwitchTrigger>('call');
  let appName = $state<string | null>(null);
  const sessions = $derived(((a.sessions ?? []) as Session[]).filter((s) => s.id !== 'system' && !/system sounds/i.test(s.name)));
  const dev = $derived(a.devices.find((d) => d.id === devId) ?? null);
  /** built-in speakers never "connect"; only plug-in / wireless outputs do */
  const canConnect = $derived(!!dev && devIcon(dev.name) !== 'speaker');
  const TRIGGERS = $derived<{ v: SwitchTrigger; title: string; sub: string; icon: 'link' | 'phone' | 'music' }[]>([
    { v: 'connect', title: dev && plural(dev.name) ? 'When they connect' : 'When it connects', sub: canConnect ? 'As soon as the PC sees the device' : 'Only for headphones and displays', icon: 'link' },
    { v: 'call', title: 'When a call starts', sub: 'Teams, Zoom, Discord or Meet opens a call', icon: 'phone' },
    { v: 'app', title: 'When an app plays', sub: 'Pick the app below', icon: 'music' },
  ]);

  function startAdd() {
    haptic('light');
    const pods = a.devices.find((d) => isPods(d.name)) ?? a.devices.find((d) => !d.default) ?? a.devices[0];
    devId = pods?.id ?? null;
    trigger = 'call';
    appName = sessions[0]?.name ?? null;
    adding = true;
  }
  function pickDev(d: AudioDevice) {
    haptic('select');
    devId = d.id;
    if (trigger === 'connect' && devIcon(d.name) === 'speaker') trigger = 'call';
  }
  function pickTrigger(t: SwitchTrigger) {
    if (t === 'connect' && !canConnect) return;
    haptic('select');
    trigger = t;
    if (t === 'app' && !appName) appName = sessions[0]?.name ?? null;
  }
  const ready = $derived(!!dev && (trigger !== 'app' || !!appName) && (trigger !== 'connect' || canConnect));
  const newId = $derived(dev ? (trigger === 'connect' ? dev.id : `${dev.id}:${trigger}${trigger === 'app' && appName ? `:${appName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`) : '');
  const dupe = $derived(auto?.rules.find((r) => r.id === newId) ?? null);

  async function addRule() {
    if (!auto || !dev || !ready) return;
    const rule: SwitchRule = { id: newId, name: dev.name, enabled: true, trigger, device_id: dev.id, app: trigger === 'app' ? appName : null };
    const rules = dupe ? auto.rules.map((r) => (r.id === newId ? { ...r, enabled: true } : r)) : [...auto.rules, rule];
    const ok = await save({ ...auto, rules }, "Couldn't add the rule");
    if (ok === undefined) return;
    haptic('success');
    toast.success(`${shortName(dev.name)} · ${when(rule).toLowerCase()}`, { icon: devIcon(dev.name) });
    adding = false;
  }
  $effect(() => {
    if (!open) adding = false;
  });
</script>

<Sheet bind:open title="Play on" subtitle={a.can_switch === false ? "This PC can't switch outputs remotely" : 'Sound from your PC plays here'} detents={['medium', 'large']}>
  <ListGroup>
    {#each a.devices as d (d.id)}
      <ListRow
        title={shortName(d.name)}
        subtitle={detail(d)}
        icon={devIcon(d.name)}
        iconTint={d.default ? 'accent' : 'neutral'}
        checked={d.default}
        disabled={a.can_switch === false && !d.default}
        haptic={false}
        onclick={() => onpick(d)}
      />
    {/each}
  </ListGroup>
  {#if has('airpods') && !a.devices.some((d) => isPods(d.name))}
    <p class="hint">AirPods not listed? Connect them on the <button class="link" onclick={() => ((open = false), nav.push('airpods'))}>AirPods</button> page.</p>
  {/if}

  {#if auto}
    <ListGroup header="Automatic switching" footer={auto.ask ? 'You’ll get a prompt on this phone to switch, so a call never jumps devices by surprise. Hold a custom rule to delete it.' : 'Your PC switches by itself — even when this app is closed — and goes back when the trigger ends. Hold a custom rule to delete it.'}>
      {#each auto.rules as r (r.id)}
        {#snippet row()}
          <ListRow title={shortName(r.name)} subtitle={when(r)} icon={devIcon(r.name)} iconTint={r.enabled ? 'accent' : 'neutral'} haptic={false}>
            {#snippet accessory()}<Switch checked={r.enabled} label="Switch to {shortName(r.name)} {when(r).toLowerCase()}" onchange={(v) => setRule(r.id, v)} />{/snippet}
          </ListRow>
        {/snippet}
        {#if custom(r)}
          <ContextMenu items={[{ label: 'Delete Rule', icon: 'trash', destructive: true, run: () => removeRule(r) }]} title="{shortName(r.name)} · {when(r)}">
            {@render row()}
          </ContextMenu>
        {:else}
          {@render row()}
        {/if}
      {/each}
      {#if !adding}
        <ListRow title="Add Rule…" icon="plus" iconTint="accent" iconStyle="tinted" haptic={false} onclick={startAdd} />
      {/if}
      <ListRow title="Ask every time" subtitle="Confirm on this phone before switching" icon="phone" iconTint={auto.ask && anyOn ? 'accent' : 'neutral'} disabled={!anyOn} haptic={false}>
        {#snippet accessory()}<Switch checked={auto!.ask} disabled={!anyOn} label="Ask every time" onchange={(v) => auto && save({ ...auto, ask: v })} />{/snippet}
      </ListRow>
    </ListGroup>

    {#if adding}
      <section class="editor" aria-labelledby="np-rule-hd">
        <h3 class="ed-hd t-eyebrow" id="np-rule-hd">New rule · switch to</h3>
        <div class="devs" role="radiogroup" aria-label="Output">
          {#each a.devices as d (d.id)}
            <Pressable class="dev {devId === d.id ? 'on' : ''}" role="radio" pressed={devId === d.id} label={shortName(d.name)} haptic={false} onclick={() => pickDev(d)}>
              <Icon name={devIcon(d.name)} size={16} stroke={2.1} />
              <span>{shortName(d.name)}</span>
            </Pressable>
          {/each}
        </div>
        <ListGroup header="When">
          {#each TRIGGERS as t (t.v)}
            <ListRow title={t.title} subtitle={t.sub} icon={t.icon} iconTint={trigger === t.v ? 'accent' : 'neutral'} checked={trigger === t.v} disabled={t.v === 'connect' && !canConnect} haptic={false} onclick={() => pickTrigger(t.v)} />
          {/each}
        </ListGroup>
        {#if trigger === 'app'}
          <div class="devs apps" role="radiogroup" aria-label="App">
            {#each sessions as s (s.id)}
              <Pressable class="dev {appName === s.name ? 'on' : ''}" role="radio" pressed={appName === s.name} label={s.name} haptic="select" onclick={() => (appName = s.name)}>
                <span>{s.name}</span>
              </Pressable>
            {:else}
              <p class="none">No apps are playing sound right now — start the app on your PC, then pick it here.</p>
            {/each}
          </div>
        {/if}
        <p class="sum" aria-live="polite">
          {#if dev && ready}
            {#if dupe}You already have this rule{dupe.enabled ? '' : ' — adding turns it back on'}.{:else}Your PC switches to <b>{shortName(dev.name)}</b> {when({ id: '', name: dev.name, enabled: true, trigger, app: appName }).toLowerCase()}, then goes back.{/if}
          {:else}
            Pick a device and when it should take over.
          {/if}
        </p>
        <div class="ed-btns">
          <Button variant="gray" onclick={() => ((adding = false), haptic('light'))}>Cancel</Button>
          <Button variant="filled" icon="plus" disabled={!ready || (!!dupe && dupe.enabled)} onclick={addRule}>Add Rule</Button>
        </div>
      </section>
    {/if}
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

  .editor {
    margin: 0 0 var(--sp-6);
    animation: ao-fade-in 240ms var(--ease-out) both;
  }
  .ed-hd {
    margin: 0;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .devs {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-5);
  }
  .devs.apps {
    margin: calc(-1 * var(--sp-3)) 0 var(--sp-4);
  }
  .devs :global(.dev) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--surface);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .devs :global(.dev) :global(svg) {
    color: var(--accent);
  }
  .devs :global(.dev.on) {
    background: var(--accent);
    box-shadow: none;
    color: var(--on-accent);
  }
  .devs :global(.dev.on) :global(svg) {
    color: inherit;
  }
  .none {
    margin: 0;
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sum {
    margin: 0 0 var(--sp-3);
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .sum b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .ed-btns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
  :global([data-motion='reduce']) .editor {
    animation: none;
  }
</style>
