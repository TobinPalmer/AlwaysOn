<!--
  "When" section of the automation builder: the current trigger as a sentence with a Change button
  (opens the kind picker), then the friendly editors for that kind. Writes the server trigger shape.
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import type { AutomationTrigger, CompareOp, Weekday } from '$lib/types/extras';
  import type { WindowsState } from '$lib/types/desktop';
  import type { NetworkStatus } from '$lib/types/system';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Stepper from '$lib/ui/Stepper.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import FormSheet from './FormSheet.svelte';
  import EditorDays from './EditorDays.svelte';
  import EditorPhone from './EditorPhone.svelte';
  import { dur } from './editor-motion';
  import {
    EVENT_PRESETS,
    FOCUS_MODES,
    PATH,
    TRIGGER_KINDS,
    TRIGGER_SECTIONS,
    appName,
    cronInterval,
    cronToSimple,
    daysText,
    defaultTrigger,
    exitExe,
    exitPattern,
    intervalCron,
    kindOf,
    triggerHeadline,
    triggerText,
    type TriggerKind,
  } from './triggers';
  import type { DraftFix } from './editor-checks';

  interface Props {
    trigger: AutomationTrigger;
    /** one-tap tweaks for the current trigger (editor-checks optimizeFixes), shown under its controls */
    fixes?: DraftFix[];
    onfix?: (f: DraftFix) => void;
  }
  let { trigger = $bindable(), fixes = [], onfix }: Props = $props();

  let picking = $state(false);
  const kind = $derived(kindOf(trigger));
  const meta = $derived(TRIGGER_KINDS.find((k) => k.kind === kind) ?? { title: 'Custom Trigger', icon: 'sliders' as const, tint: 'neutral' as const, hint: '', note: undefined });

  const windows = topic<WindowsState>('windows');
  const system = topic<Record<string, unknown>>('system');
  const network = topic<NetworkStatus>('network');

  function choose(k: TriggerKind, unavailable?: string) {
    if (unavailable) {
      haptic('warning');
      return;
    }
    haptic('select');
    if (k !== kind) trigger = defaultTrigger(k);
    picking = false;
  }

  // ---- time
  const simple = $derived(trigger.type === 'schedule' ? (trigger.cron ? cronToSimple(trigger.cron) : { time: trigger.time ?? '23:00', weekdays: trigger.weekdays ?? [] }) : null);
  function setTime(time: string, weekdays: Weekday[]) {
    trigger = { type: 'schedule', time, weekdays };
  }

  // ---- interval
  const EVERY = [
    { value: '5', label: '5 min' },
    { value: '15', label: '15 min' },
    { value: '30', label: '30 min' },
    { value: '60', label: '1 hr' },
    { value: '180', label: '3 hr' },
  ];
  const every = $derived(trigger.type === 'schedule' ? (cronInterval(trigger.cron) ?? 15) : 15);

  // ---- event-shaped kinds (app closes, phone)
  const ev = $derived(trigger.type === 'event' ? trigger : null);
  function setEvent(patch: { source?: string; contains?: string }) {
    if (!ev) return;
    trigger = { ...ev, ...patch };
  }
  const phoneFocus = $derived.by(() => {
    const m = /^(.*?)\s+(on|off)$/i.exec(ev?.contains ?? '');
    return { focus: m?.[1] || 'Work', state: m?.[2]?.toLowerCase() === 'off' ? 'off' : 'on' };
  });
  const phonePct = $derived(Number(/(\d+)\s*%/.exec(ev?.contains ?? '')?.[1] ?? 20));

  // ---- metric helpers
  const metric = $derived(trigger.type === 'metric' ? trigger : null);
  function setMetric(patch: Partial<{ path: string; op: CompareOp; value: number | string | boolean; for_s: number }>) {
    const base = metric ?? { type: 'metric' as const, path: '', op: '==' as CompareOp, value: 0, for_s: 0 };
    trigger = { ...base, ...patch, type: 'metric' };
  }
  const n = (v: unknown, d: number) => (typeof v === 'number' ? v : Number(v) || d);
  const sections = TRIGGER_SECTIONS.map((s) => ({ s, kinds: TRIGGER_KINDS.filter((k) => k.section === s) })).filter((x) => x.kinds.length);

  // ---- battery
  const battMode = $derived(trigger.type === 'power' ? (trigger.on === 'plugged' ? 'plugged' : 'unplugged') : metric && metric.op.startsWith('>') ? 'rises' : 'drops');
  function setBattMode(m: string) {
    const v = metric?.path === PATH.battery ? n(metric.value, 20) : m === 'rises' ? 80 : 20;
    if (m === 'drops') trigger = { type: 'metric', path: PATH.battery, op: '<=', value: v, for_s: 0 };
    else if (m === 'rises') trigger = { type: 'metric', path: PATH.battery, op: '>=', value: v, for_s: 0 };
    else trigger = { type: 'power', on: m === 'plugged' ? 'plugged' : 'battery' };
  }

  // ---- temperature
  const FOR = [
    { value: '0', label: 'Instantly' },
    { value: '30', label: '30 s' },
    { value: '60', label: '1 min' },
    { value: '300', label: '5 min' },
  ];

  // live reading for the threshold slider's "now" tick (system.gpu.0.temp_c / system.cpu.temp_c)
  function readPath(root: unknown, path: string): number | null {
    let cur: unknown = root;
    for (const part of path.replace(/^system\./, '').split('.')) {
      if (cur == null || typeof cur !== 'object') return null;
      cur = (cur as Record<string, unknown>)[part];
    }
    return typeof cur === 'number' && Number.isFinite(cur) ? cur : null;
  }
  const nowTemp = $derived(metric && kind === 'temp' ? readPath(system.value, metric.path) : null);
  /** 50–100 °C slider → 0..1 */
  const tempPos = (c: number) => Math.max(0, Math.min(1, (c - 50) / 50));

  // ---- miner
  const MINER = [
    { value: 'mining', label: 'Starts' },
    { value: 'stopped', label: 'Stops' },
    { value: 'paused', label: 'Pauses' },
    { value: 'error', label: 'Errors' },
  ];

  // ---- app
  const openApps = $derived.by(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const w of windows.value?.windows ?? []) {
      const name = (w.app || w.exe.replace(/\.exe$/i, '')).trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push(name);
    }
    return out.slice(0, 8);
  });

  // ---- network
  const netMode = $derived(!metric ? 'vpn-off' : metric.path === PATH.ssid ? 'wifi' : metric.path === PATH.online ? (metric.value === false || metric.value === 'false' ? 'offline' : 'online') : metric.value === false || metric.value === 'false' ? 'vpn-off' : 'vpn-on');
  function setNet(m: string) {
    if (m === 'vpn-off') setMetric({ path: PATH.vpn, op: '==', value: false, for_s: 0 });
    else if (m === 'vpn-on') setMetric({ path: PATH.vpn, op: '==', value: true, for_s: 0 });
    else if (m === 'offline') setMetric({ path: PATH.online, op: '==', value: false, for_s: 30 });
    else if (m === 'online') setMetric({ path: PATH.online, op: '==', value: true, for_s: 0 });
    else setMetric({ path: PATH.ssid, op: '==', value: network.value?.ssid ?? '', for_s: 0 });
  }

  // ---- event
  const eventPreset = $derived.by(() => {
    const t = trigger;
    if (t.type !== 'event') return undefined;
    return EVENT_PRESETS.find((e) => {
      const p = e as { topic: string; source?: string; contains?: string; level?: string };
      return p.topic === t.topic && p.source === t.source && p.contains === t.contains && p.level === t.level;
    });
  });
  function setPreset(p: (typeof EVENT_PRESETS)[number]) {
    const { id: _id, title: _t, ...rest } = p;
    trigger = { type: 'event', ...rest };
  }

  // ---- custom
  const OPS: CompareOp[] = ['>', '>=', '<', '<=', '==', '!=', 'contains'];
  function parseValue(s: string): number | string | boolean {
    const t = s.trim();
    if (t === 'true' || t === 'false') return t === 'true';
    if (t !== '' && Number.isFinite(Number(t))) return Number(t);
    return t;
  }

  const idleKnown = $derived(system.value === undefined || 'idle_s' in (system.value ?? {}));
  /** the inline controls below already show every detail: the header only names the gist */
  const headline = $derived(triggerHeadline(trigger));
</script>

<ListGroup header="When">
  <div class="tw">
    <Pressable class="tw-head" feedback="highlight" onclick={() => (picking = true)} label="Change trigger. Currently: {triggerText(trigger)}">
      <span class="chip" data-tint={meta.tint}><Icon name={meta.icon} size={18} stroke={2} /></span>
      <span class="tw-text">
        <span class="tw-kind">{meta.title}</span>
        <span class="tw-sentence" class:one={headline !== triggerText(trigger)}>{headline}</span>
      </span>
      <span class="tw-change">Change <Icon name="chevron-right" size={14} stroke={2.4} /></span>
    </Pressable>

    {#key kind}
      <div class="tw-body" in:fade={{ duration: dur(160) }}>
        {#if kind === 'time'}
          {#if simple}
            <label class="line">
              <span class="lbl">Time</span>
              <input class="field time num" type="time" value={simple.time} onchange={(e) => e.currentTarget.value && setTime(e.currentTarget.value, simple.weekdays)} />
            </label>
            <EditorDays days={simple.weekdays} onchange={(d: Weekday[]) => setTime(simple.time, d)} />
            <p class="foot">Repeats {daysText(simple.weekdays)}.</p>
          {:else if trigger.type === 'schedule'}
            <p class="foot">Custom schedule <code>{trigger.cron}</code>. Editing it here switches to a simple daily time.</p>
            <button class="link" onclick={() => setTime('09:00', [])}>Use a simple time instead</button>
          {/if}
        {:else if kind === 'battery'}
          <Segmented
            size="sm"
            label="Battery trigger"
            value={battMode}
            onchange={setBattMode}
            options={[
              { value: 'drops', label: 'Drops to' },
              { value: 'rises', label: 'Rises to' },
              { value: 'unplugged', label: 'Unplugged' },
              { value: 'plugged', label: 'Plugged in' },
            ]}
          />
          {#if metric}
            <Slider
              label="Battery level"
              icon="battery"
              tone="accent"
              showValue
              step={0.05}
              value={n(metric.value, 20) / 100}
              format={(v) => `${Math.round(v * 100)}%`}
              onchange={(v) => setMetric({ value: Math.max(5, Math.min(100, Math.round(v * 100))) })}
            />
          {/if}
        {:else if kind === 'temp' && metric}
          <Segmented size="sm" label="Sensor" value={metric.path === PATH.cpuTemp ? 'cpu' : 'gpu'} onchange={(v) => setMetric({ path: v === 'cpu' ? PATH.cpuTemp : PATH.gpuTemp })} options={[{ value: 'gpu', label: 'GPU' }, { value: 'cpu', label: 'CPU' }]} />
          <span class="lbl sub">Goes above</span>
          <div class="thr">
            <Slider
              label="Temperature threshold"
              icon="thermometer"
              tone="accent"
              showValue
              step={0.02}
              value={(n(metric.value, 80) - 50) / 50}
              format={(v) => `${Math.round(50 + v * 50)}°C`}
              valueText={(v) => `${Math.round(50 + v * 50)} degrees${nowTemp != null ? `, now ${Math.round(nowTemp)} degrees` : ''}`}
              onchange={(v) => setMetric({ op: '>', value: Math.round(50 + v * 50) })}
            />
            {#if nowTemp != null}
              <span class="now" style="--p:{tempPos(nowTemp)}" aria-hidden="true">
                <i></i>
                <b>now {Math.round(nowTemp)}°C</b>
              </span>
            {/if}
          </div>
          <span class="lbl sub">For at least</span>
          <Segmented size="sm" label="For at least" value={String(metric.for_s ?? 0)} onchange={(v) => setMetric({ for_s: Number(v) })} options={FOR} />
          {#if fixes.length}
            <div class="fixes" role="group" aria-label="Suggested tweaks" transition:fade={{ duration: dur(150) }}>
              {#each fixes as f (f.id)}
                <button type="button" class="fx" title={f.reason} onclick={() => (haptic('select'), onfix?.(f))}>
                  <Icon name="plus" size={13} stroke={2.8} />
                  {f.label}
                </button>
              {/each}
            </div>
          {/if}
        {:else if kind === 'miner' && metric}
          <Segmented size="sm" label="When the miner" value={String(metric.value)} onchange={(v) => setMetric({ op: '==', value: v })} options={MINER} />
        {:else if kind === 'app' && metric}
          <label class="line col">
            <span class="lbl">App or window title contains</span>
            <input class="field" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="e.g. steam" value={String(metric.value ?? '')} oninput={(e) => setMetric({ value: e.currentTarget.value })} />
          </label>
          {#if openApps.length}
            <div class="chips" aria-label="Open on the PC now">
              <span class="lbl sub">Open now</span>
              {#each openApps as a (a)}
                <button class="pill" class:on={String(metric.value).toLowerCase() === a.toLowerCase()} onclick={() => { haptic('tick'); setMetric({ value: a.toLowerCase() }); }}>{a}</button>
              {/each}
            </div>
          {/if}
        {:else if kind === 'idle' && metric}
          <Slider
            label="Idle for"
            icon="moon"
            tone="accent"
            showValue
            step={1 / 23}
            value={(Math.max(5, n(metric.value, 900) / 60) - 5) / 115}
            format={(v) => `${Math.round((5 + v * 115) / 5) * 5} min`}
            onchange={(v) => setMetric({ op: '>=', value: Math.round((5 + v * 115) / 5) * 5 * 60 })}
          />
          {#if !idleKnown}
            <p class="foot warn" transition:fade={{ duration: dur(150) }}><Icon name="info" size={13} stroke={2.2} /> This PC doesn’t report idle time yet, so this trigger won’t fire until it does.</p>
          {/if}
        {:else if kind === 'network'}
          <Segmented
            size="sm"
            label="Network change"
            value={netMode}
            onchange={setNet}
            options={[
              { value: 'vpn-off', label: 'VPN drops' },
              { value: 'vpn-on', label: 'VPN on' },
              { value: 'offline', label: 'Offline' },
              { value: 'wifi', label: 'Wi-Fi' },
            ]}
          />
          {#if netMode === 'wifi' && metric}
            <label class="line col">
              <span class="lbl">Joins network</span>
              <input class="field" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder={network.value?.ssid ?? 'Network name'} value={String(metric.value ?? '')} oninput={(e) => setMetric({ value: e.currentTarget.value })} />
            </label>
          {/if}
        {:else if kind === 'event'}
          <div class="opts" role="radiogroup" aria-label="Event">
            {#each EVENT_PRESETS as p (p.id)}
              <button class="opt" role="radio" aria-checked={eventPreset?.id === p.id} onclick={() => { haptic('select'); setPreset(p); }}>
                <span>{p.title}</span>
                {#if eventPreset?.id === p.id}<Icon name="check" size={18} stroke={2.4} />{/if}
              </button>
            {/each}
            {#if !eventPreset && trigger.type === 'event'}
              <div class="opt on" role="radio" aria-checked="true">
                <span>Custom: {trigger.source ?? trigger.topic}{trigger.contains ? ` · “${trigger.contains}”` : ''}</span>
                <Icon name="check" size={18} stroke={2.4} />
              </div>
            {/if}
          </div>
        {:else if kind === 'manual'}
          <p class="foot">It won’t run on its own. Start it from this list, a shortcut, or by asking the assistant.</p>
        {:else if kind === 'interval'}
          <Segmented size="sm" label="Repeat every" value={String(EVERY.some((e) => e.value === String(every)) ? every : 15)} onchange={(v) => (trigger = { type: 'schedule', cron: intervalCron(Number(v)) })} options={EVERY} />
          <p class="foot">Runs around the clock. Add a time condition under Only If to limit it to certain hours.</p>
        {:else if kind === 'sun' && metric}
          <Segmented
            size="sm"
            label="Sun"
            value={(metric.op === '!=') !== (metric.value === false || metric.value === 'false') ? 'sunset' : 'sunrise'}
            onchange={(v) => setMetric({ op: '==', value: v === 'sunrise' })}
            options={[
              { value: 'sunset', label: 'Sunset', icon: 'sunset' },
              { value: 'sunrise', label: 'Sunrise', icon: 'sunrise' },
            ]}
          />
          <p class="foot">Uses the PC’s local weather, so it follows the seasons.</p>
        {:else if kind === 'boot'}
          <p class="foot">Runs once each time the PC starts, as soon as AlwaysOn is up (within 10 minutes of boot).</p>
        {:else if kind === 'app-close' && ev}
          <label class="line col">
            <span class="lbl">Program name</span>
            <input class="field" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="e.g. steam.exe" value={exitExe(ev.contains)} onchange={(e) => setEvent({ contains: exitPattern(e.currentTarget.value || 'steam.exe') })} />
          </label>
          {#if openApps.length}
            <div class="chips" aria-label="Open on the PC now">
              <span class="lbl sub">Open now</span>
              {#each openApps as a (a)}
                <button class="pill" class:on={exitExe(ev.contains).toLowerCase().replace(/\.exe$/, '') === a.toLowerCase()} onclick={() => { haptic('tick'); setEvent({ contains: exitPattern(`${a.toLowerCase()}.exe`) }); }}>{appName(a)}</button>
              {/each}
            </div>
          {/if}
        {:else if kind === 'game'}
          <p class="foot">Fires when a game on the miner’s pause list starts (Miner › Pause for Games). For any game, choose Any Game Launches.</p>
        {:else if kind === 'game-launch'}
          <div class="chips" aria-label="Launchers">
            {#each ['Steam', 'Epic Games', 'Xbox'] as l (l)}<span class="pill static"><Icon name="gamepad" size={14} stroke={2.2} /> {l}</span>{/each}
          </div>
          <p class="foot warn"><Icon name="info" size={13} stroke={2.2} /> Fires for any game from these launchers. The PC needs an AlwaysOn agent update before this trigger can fire.</p>
        {:else if kind === 'updates' && metric}
          <div class="line">
            <span class="lbl">Updates waiting</span>
            <Stepper size="sm" label="Updates" min={1} max={50} value={n(metric.value, 5)} format={(v) => `${v} or more`} onchange={(v) => setMetric({ op: '>=', value: v })} />
          </div>
        {:else if kind === 'miner-perf' && metric}
          <Segmented
            size="sm"
            label="Mining drop"
            value={metric.path === PATH.profit ? 'profit' : 'hash'}
            onchange={(v) => setMetric(v === 'profit' ? { path: PATH.profit, op: '<', value: 1 } : { path: PATH.hashDrop, op: '==', value: true })}
            options={[
              { value: 'hash', label: 'Hashrate drops' },
              { value: 'profit', label: 'Profit falls' },
            ]}
          />
          {#if metric.path === PATH.profit}
            <div class="line">
              <span class="lbl">Below, per day</span>
              <Stepper size="sm" label="Daily profit" min={0} max={50} step={0.25} value={n(metric.value, 1)} format={(v) => `$${v.toFixed(2)}`} onchange={(v) => setMetric({ value: v })} />
            </div>
          {/if}
          <span class="lbl sub">For at least</span>
          <Segmented size="sm" label="For at least" value={String(metric.for_s ?? 0)} onchange={(v) => setMetric({ for_s: Number(v) })} options={FOR} />
        {:else if (kind === 'phone-location' || kind === 'phone-battery' || kind === 'phone-focus') && ev}
          {#if kind === 'phone-location'}
            <Segmented
              size="sm"
              label="Phone location"
              value={/arriv/i.test(ev.contains ?? '') ? 'arrive' : 'leave'}
              onchange={(v) => setEvent({ contains: v === 'arrive' ? 'arrived home' : 'left home' })}
              options={[
                { value: 'leave', label: 'I leave home' },
                { value: 'arrive', label: 'I arrive home' },
              ]}
            />
          {:else if kind === 'phone-battery'}
            <span class="lbl sub">Phone battery drops below</span>
            <Segmented
              size="sm"
              label="Phone battery below"
              value={String(phonePct)}
              onchange={(v) => setEvent({ contains: `below ${v}%` })}
              options={['10', '20', '30', '50'].map((v) => ({ value: v, label: `${v}%` }))}
            />
          {:else}
            <div class="chips" aria-label="Focus">
              <span class="lbl sub">Focus</span>
              {#each FOCUS_MODES as f (f)}
                <button class="pill" class:on={phoneFocus.focus === f} onclick={() => { haptic('tick'); setEvent({ contains: `${f} ${phoneFocus.state}` }); }}>{f}</button>
              {/each}
            </div>
            <Segmented
              size="sm"
              label="Focus turns"
              value={phoneFocus.state}
              onchange={(v) => setEvent({ contains: `${phoneFocus.focus} ${v}` })}
              options={[
                { value: 'on', label: 'Turns on' },
                { value: 'off', label: 'Turns off' },
              ]}
            />
          {/if}
          <EditorPhone source={ev.source ?? 'location'} event={ev.contains ?? ''} />
        {:else if metric}
          <label class="line col">
            <span class="lbl">Value path</span>
            <input class="field mono" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value={metric.path} onchange={(e) => setMetric({ path: e.currentTarget.value.trim() })} />
          </label>
          <div class="pair">
            <input class="field mono" type="text" aria-label="Value" value={String(metric.value)} onchange={(e) => setMetric({ value: parseValue(e.currentTarget.value) })} />
          </div>
          <div class="chips" role="radiogroup" aria-label="Comparison">
            {#each OPS as o (o)}
              <button class="pill mono" role="radio" aria-checked={metric.op === o} class:on={metric.op === o} onclick={() => { haptic('tick'); setMetric({ op: o }); }}>{o}</button>
            {/each}
          </div>
          <p class="foot">Advanced trigger made by the assistant or the API. Fires when the live value matches.</p>
        {/if}
      </div>
    {/key}
  </div>
</ListGroup>

<FormSheet bind:open={picking} title="Choose Trigger" noDone>
  {#each sections as sec, si (sec.s)}
    <ListGroup header={sec.s} footer={si === sections.length - 1 ? 'Automations run on the PC, even when your phone is asleep.' : sec.s === 'My Phone' ? 'Your iPhone tells the PC through a one-time Shortcuts automation.' : undefined}>
      {#each sec.kinds as k (k.kind)}
        <div class="pk" class:off={!!k.unavailable}>
          <ListRow
            icon={k.icon}
            iconTint={k.unavailable ? 'neutral' : k.tint}
            title={k.title}
            subtitle={k.unavailable ? `${k.hint} · ${k.unavailable}` : k.note ? `${k.hint} · ${k.note}` : k.hint}
            checked={k.kind === kind}
            haptic={false}
            onclick={() => choose(k.kind, k.unavailable)}
            chevron={false}
          />
        </div>
      {/each}
    </ListGroup>
  {/each}
</FormSheet>

<style>
  .tw {
    display: flex;
    flex-direction: column;
  }
  :global(.tw-head) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    min-height: 64px;
    text-align: left;
  }
  .chip {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: #fff;
    background: var(--accent);
  }
  .chip[data-tint='good'] {
    background: var(--good);
  }
  .chip[data-tint='warn'] {
    background: var(--warn);
  }
  .chip[data-tint='bad'] {
    background: var(--bad);
  }
  .chip[data-tint='cool'] {
    background: var(--cool);
  }
  .chip[data-tint='neutral'] {
    background: oklch(0.55 0.01 260);
  }
  :global([data-theme='dark']) .chip:not([data-tint='neutral']):not([data-tint='accent']) {
    color: oklch(0.16 0.01 260);
  }
  .tw-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tw-kind {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .tw-sentence {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    text-wrap: balance;
  }
  .tw-sentence.one {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tw-change {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    flex-shrink: 0;
  }
  .tw-body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-1) var(--sp-4) var(--sp-4);
    border-top: 0.5px solid var(--separator);
    padding-top: var(--sp-4);
  }
  .line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 44px;
  }
  .line.col {
    flex-direction: column;
    align-items: stretch;
    gap: var(--sp-2);
  }
  .lbl {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .lbl.sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    margin-bottom: -4px;
  }
  .field {
    font: inherit;
    font-size: 16px;
    color: var(--label);
    background: var(--fill-3);
    border: 0;
    border-radius: var(--r-control);
    min-height: 44px;
    padding: 0 var(--sp-3);
    outline: none;
    width: 100%;
    box-sizing: border-box;
  }
  .field:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .field.time {
    width: auto;
    min-width: 128px;
    font-variant-numeric: tabular-nums;
    font-weight: var(--w-semibold);
    font-size: 17px;
    text-align: center;
  }
  .field.mono {
    font-family: var(--font-mono);
    font-size: 16px;
  }
  .pair {
    display: flex;
    gap: var(--sp-2);
  }
  .pk.off {
    opacity: 0.5;
  }
  .foot {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
    display: flex;
    gap: 6px;
    align-items: flex-start;
  }
  .foot.warn :global(svg) {
    color: var(--warn);
    flex-shrink: 0;
    margin-top: 2px;
  }
  .foot code {
    font-family: var(--font-mono);
    font-size: 0.95em;
    color: var(--label-2);
  }
  .link {
    align-self: flex-start;
    border: 0;
    background: none;
    padding: 0;
    min-height: 36px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .chips .lbl.sub {
    width: 100%;
    margin-bottom: 0;
  }
  /* threshold slider: neutral fill up to the threshold (safe), red tint only on the track above it
     (where it would fire), plus a tick at the live reading. The tint is the track's own background,
     so it always starts exactly at the fill edge, even mid-drag. */
  .thr {
    position: relative;
    --accent: oklch(0.86 0.006 260);
    --on-accent: var(--label);
    --fill: color-mix(in srgb, var(--bad) 16%, transparent);
  }
  :global([data-theme='dark']) .thr {
    --accent: oklch(0.4 0.008 260);
    --fill: color-mix(in srgb, var(--bad) 26%, transparent);
  }
  .now {
    position: absolute;
    inset: 0 0 auto;
    height: 52px;
    pointer-events: none;
  }
  .now i {
    position: absolute;
    top: 8px;
    bottom: 8px;
    left: calc(var(--p) * 100%);
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--label);
    opacity: 0.55;
  }
  .now b {
    position: absolute;
    top: calc(100% + 4px);
    left: clamp(0px, calc(var(--p) * 100% - 34px), calc(100% - 68px));
    width: 68px;
    text-align: center;
    font-size: var(--fs-caption, 12px);
    font-weight: var(--w-medium, 500);
    color: var(--label-3);
    white-space: nowrap;
  }
  .thr:has(.now) {
    padding-bottom: 20px;
  }
  .fixes {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .fx {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px 0 12px;
    /* filled tinted capsule: a one-tap suggestion */
    border: 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-subhead);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform var(--dur-press) var(--ease-out),
      opacity var(--dur-press) var(--ease-out);
  }
  .fx:active {
    transform: scale(0.96);
    opacity: 0.7;
  }
  .fx:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .pill {
    min-height: 36px;
    padding: 0 var(--sp-3);
    border-radius: var(--r-pill);
    border: 0;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--label);
    background: var(--fill-3);
    cursor: pointer;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .pill:active {
    transform: scale(0.95);
  }
  .pill.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .pill.static {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: default;
    color: var(--label-2);
  }
  .pill.mono {
    font-family: var(--font-mono);
    min-width: 44px;
  }
  .opts {
    display: flex;
    flex-direction: column;
    margin: calc(var(--sp-2) * -1) calc(var(--sp-4) * -1) calc(var(--sp-3) * -1);
  }
  .opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 48px;
    padding: 0 var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-body);
    color: var(--label);
    text-align: left;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    position: relative;
  }
  .opt + .opt {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .opt::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--label);
    opacity: 0;
    transition: opacity var(--dur-press, 0.12s) var(--ease-out);
    pointer-events: none;
  }
  .opt:active::after {
    opacity: 0.06;
  }
  .opt :global(svg) {
    color: var(--accent);
    flex-shrink: 0;
  }
  :global([data-motion='reduce']) .pill,
  :global([data-motion='reduce']) .fx {
    transition: none;
  }
</style>
