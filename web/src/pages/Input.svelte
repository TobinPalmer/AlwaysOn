<script lang="ts">
  import { onMount } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Switch from '$lib/ui/Switch.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import KeyCap from './control/KeyCap.svelte';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { caps } from '$lib/core/session.svelte';
  import { InputLink, MODS, SHORTCUT_GROUPS, diffText, loadPrefs, savePrefs, type Mod, type Shortcut } from './control/inputLink.svelte';
  import type { Monitor, MouseButton } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';

  let { params: _params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('input'));

  // ------------------------------------------------------------------ link + prefs
  let link = $state<InputLink | null>(null);
  let prefs = $state(loadPrefs());
  $effect(() => savePrefs($state.snapshot(prefs)));

  let monitors = $state<Monitor[]>([]);
  let monitorIdx = $state(0);
  const monitor = $derived(monitors.find((m) => m.index === monitorIdx) ?? monitors[0]);

  onMount(() => {
    if (!enabled) return;
    link = new InputLink(monitorIdx);
    api
      .get<{ monitors: Monitor[] }>('/screen/monitors')
      .then((r) => {
        monitors = r.monitors ?? [];
        const p = monitors.find((m) => m.primary);
        if (p && p.index !== monitorIdx) pickMonitor(p.index, false);
      })
      .catch(() => {});
    return () => link?.destroy();
  });

  function pickMonitor(i: number, feedback = true) {
    monitorIdx = i;
    link?.setMonitor(i);
    if (feedback) haptic('select');
  }

  const statusText = $derived(
    !link ? 'Connecting…' : link.status === 'live' ? 'Connected' : link.status === 'connecting' ? 'Connecting…' : 'Not connected',
  );

  // ------------------------------------------------------------------ modifiers (tap = next key, double-tap = lock)
  let mods = $state<Record<Mod, 'off' | 'once' | 'lock'>>({ ctrl: 'off', alt: 'off', shift: 'off', win: 'off' });
  const lastTap: Partial<Record<Mod, number>> = {};
  const activeMods = $derived(MODS.filter((m) => mods[m.id] !== 'off').map((m) => m.id));

  function toggleMod(id: Mod) {
    const now = performance.now();
    const quick = now - (lastTap[id] ?? 0) < 320;
    lastTap[id] = now;
    const cur = mods[id];
    if (cur === 'once' && quick) {
      mods[id] = 'lock';
      haptic('medium');
    } else {
      mods[id] = cur === 'off' ? 'once' : 'off';
      haptic('select');
    }
  }
  function consumeMods() {
    for (const m of MODS) if (mods[m.id] === 'once') mods[m.id] = 'off';
  }

  function pressKey(key: string, extra: Mod[] = []) {
    const all = [...new Set([...activeMods, ...extra])];
    link?.send({ type: 'key', key, modifiers: all.length ? all : undefined });
    consumeMods();
  }
  function shortcut(s: Shortcut) {
    pressKey(s.key, s.modifiers);
  }
  function click(button: MouseButton, extra?: { x: number; y: number }) {
    link?.send({ type: 'click', button, ...extra });
  }

  // ------------------------------------------------------------------ trackpad
  interface Pt {
    x: number;
    y: number;
    x0: number;
    y0: number;
    t: number;
  }
  const pts = new Map<number, Pt>();
  let dots = $state<{ id: number; x: number; y: number }[]>([]);
  let g: { t0: number; max: number; moved: boolean; drag: boolean; down: boolean; at?: { x: number; y: number } } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let dragging = $state(false);
  let touched = $state(false);
  let pad = $state<HTMLDivElement>();
  let screenBox = $state<HTMLDivElement>();

  const TAP_MS = 240;
  const SLOP = 7;

  function local(e: PointerEvent) {
    const r = pad!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function norm(e: PointerEvent) {
    const r = (screenBox ?? pad)!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  }

  function pdown(e: PointerEvent) {
    if (!link || (e.pointerType === 'mouse' && e.button !== 0)) return;
    pad!.setPointerCapture(e.pointerId);
    touched = true;
    const now = performance.now();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: now });
    const l = local(e);
    dots = [...dots, { id: e.pointerId, ...l }];
    if (pts.size === 1) {
      g = { t0: now, max: 1, moved: false, drag: false, down: false };
      if (prefs.mode === 'direct') {
        g.at = norm(e);
        link.moveTo(g.at.x, g.at.y);
      }
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        if (g && !g.moved && pts.size === 1 && prefs.mode === 'trackpad') {
          g.drag = true;
          dragging = true;
          link?.send({ type: 'down', button: 'left' });
          haptic('medium');
        }
      }, 460);
    } else if (g) {
      g.max = Math.max(g.max, pts.size);
      clearTimeout(holdTimer);
    }
  }

  function pmove(e: PointerEvent) {
    const p = pts.get(e.pointerId);
    if (!p || !g || !link) return;
    const now = performance.now();
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    const dt = Math.max(1, now - p.t);
    p.x = e.clientX;
    p.y = e.clientY;
    p.t = now;
    const d = dots.find((x) => x.id === e.pointerId);
    if (d) Object.assign(d, local(e));

    if (!g.moved && Math.hypot(p.x - p.x0, p.y - p.y0) > SLOP) {
      g.moved = true;
      clearTimeout(holdTimer);
    }
    if (!g.moved) return;

    if (pts.size >= 2) {
      // two-finger scroll: one wheel notch per ~28 px of centroid travel
      const k = (prefs.natural ? -1 : 1) / (28 * pts.size);
      link.scroll(dx * k, dy * k);
      return;
    }
    if (g.max > 1) return; // a finger lifted mid-scroll — don't jerk the cursor

    if (prefs.mode === 'direct') {
      const n = norm(e);
      g.at = n;
      if (!g.down) {
        link.send({ type: 'down', button: 'left', x: n.x, y: n.y });
        g.down = true;
        dragging = true;
      }
      link.moveTo(n.x, n.y);
      return;
    }
    // trackpad: base speed + pointer acceleration
    const speed = Math.hypot(dx, dy) / dt; // px per ms
    const gain = (0.9 + prefs.speed * 2.4) * (1 + Math.min(speed, 2.5) * 0.85);
    link.move(dx * gain, dy * gain);
  }

  function pup(e: PointerEvent) {
    if (!pts.delete(e.pointerId)) return;
    dots = dots.filter((d) => d.id !== e.pointerId);
    if (pts.size || !g || !link) return;
    clearTimeout(holdTimer);
    const gg = g;
    g = null;
    dragging = false;
    if (gg.drag || gg.down) {
      link.send({ type: 'up', button: 'left', ...(gg.down && gg.at ? gg.at : {}) });
      haptic('light');
      return;
    }
    const quick = performance.now() - gg.t0 < (gg.max > 1 ? TAP_MS + 80 : TAP_MS);
    if (gg.moved || !quick || e.type === 'pointercancel') return;
    if (prefs.mode === 'trackpad' && !prefs.tapToClick && gg.max === 1) return;
    const at = prefs.mode === 'direct' && gg.at ? gg.at : undefined;
    click(gg.max === 1 ? 'left' : gg.max === 2 ? 'right' : 'middle', at);
    haptic(gg.max === 1 ? 'light' : 'medium');
  }

  // ------------------------------------------------------------------ keyboard
  let field = $state<HTMLInputElement>();
  let prev = '';
  let typing = $state(false);

  function oninput() {
    if (!field || !link) return;
    const v = field.value;
    const { del, ins } = diffText(prev, v);
    for (let i = 0; i < del; i++) link.send({ type: 'key', key: 'backspace' });
    if (ins) {
      const chord = activeMods.filter((m) => m !== 'shift');
      if (chord.length && [...ins].length === 1) {
        pressKey(ins.toLowerCase());
      } else {
        link.send({ type: 'text', text: ins });
        consumeMods();
      }
    }
    prev = v;
    if (v.length > 120) field.value = prev = '';
  }
  function onkeydown(e: KeyboardEvent) {
    if (!field) return;
    const empty = field.value === '';
    const special: Record<string, string> = { Enter: 'enter', Tab: 'tab', Escape: 'escape' };
    if (special[e.key]) {
      e.preventDefault();
      pressKey(special[e.key]);
      if (e.key === 'Enter') field.value = prev = '';
      haptic('light');
    } else if (empty && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      pressKey(e.key.toLowerCase());
    } else if (empty && e.key.startsWith('Arrow')) {
      e.preventDefault();
      pressKey(e.key.slice(5).toLowerCase());
    }
  }
  function openKeyboard() {
    haptic('light');
    field?.focus();
  }

  // ------------------------------------------------------------------ shortcuts
  type Group = (typeof SHORTCUT_GROUPS)[number]['id'];
  let group = $state<Group>('nav');
  const groupKeys = $derived(SHORTCUT_GROUPS.find((x) => x.id === group)?.keys ?? []);

  let settingsOpen = $state(false);
</script>

<Page title="Trackpad & Keyboard" large={false}>
  {#snippet actions()}
    {#if enabled}
      <Button variant="plain" icon="sliders" round label="Trackpad settings" onclick={() => (settingsOpen = true)} />
    {/if}
  {/snippet}

  {#if !enabled}
    <EmptyState icon="keyboard" title="Remote input unavailable" body="The agent on this PC can’t control the mouse and keyboard." />
  {:else}
    <div class="stack">
      <!-- status + mode -->
      <div class="bar">
        <Pressable
          class="pill {link?.status ?? 'connecting'}"
          label={link?.status === 'offline' ? 'Reconnect' : statusText}
          haptic="light"
          onclick={() => link?.status !== 'live' && link?.reconnect()}
        >
          <span class="led" aria-hidden="true"></span>
          <span>{statusText}</span>
          {#if link?.status === 'live' && link.rtt != null}
            <span class="rtt metric">{link.rtt} ms</span>
          {:else if link?.status === 'offline'}
            <span class="retry">Retry</span>
          {/if}
        </Pressable>
        <Segmented
          size="sm"
          label="Pointer mode"
          options={[
            { value: 'trackpad', label: 'Trackpad' },
            { value: 'direct', label: 'Direct' },
          ]}
          bind:value={prefs.mode}
          onchange={() => haptic('select')}
        />
      </div>

      {#if prefs.mode === 'direct' && monitors.length > 1}
        <div class="mons" role="listbox" aria-label="Display">
          {#each monitors as m (m.index)}
            <Pressable class="mon {m.index === monitorIdx ? 'on' : ''}" role="option" selected={m.index === monitorIdx} haptic={false} onclick={() => pickMonitor(m.index)}>
              <Icon name={m.primary ? 'laptop' : 'screen'} size={16} />
              <span>{m.name}</span>
            </Pressable>
          {/each}
        </div>
      {/if}

      <!-- surface -->
      <div
        class="pad"
        class:direct={prefs.mode === 'direct'}
        class:dragging
        style:aspect-ratio={prefs.mode === 'direct' ? (monitor ? `${monitor.width} / ${monitor.height}` : '16 / 10') : undefined}
        bind:this={pad}
        role="application"
        aria-label={prefs.mode === 'direct' ? 'Direct touch surface' : 'Trackpad'}
        onpointerdown={pdown}
        onpointermove={pmove}
        onpointerup={pup}
        onpointercancel={pup}
        ontouchstart={(e) => e.stopPropagation()}
        oncontextmenu={(e) => e.preventDefault()}
      >
        {#if prefs.mode === 'direct'}
          <div class="screen" bind:this={screenBox}>
            <span class="screen-l">{monitor?.name ?? 'Display'}{monitor ? ` · ${monitor.width}×${monitor.height}` : ''}</span>
          </div>
        {/if}

        <div class="hint" class:gone={touched} aria-hidden="true">
          <Icon name={prefs.mode === 'direct' ? 'cursor' : 'hand'} size={28} />
          {#if prefs.mode === 'direct'}
            <p>Touch where you want to click.<br />Drag to select · two fingers to scroll</p>
          {:else}
            <p>Tap to click · two-finger tap to right-click<br />Two fingers to scroll · hold, then move to drag</p>
          {/if}
        </div>

        {#if dragging}
          <span class="drag-badge">Dragging</span>
        {/if}

        {#each dots as d (d.id)}
          <i class="dot" style:transform="translate({d.x}px, {d.y}px)" aria-hidden="true"></i>
        {/each}
      </div>

      <!-- buttons -->
      <div class="clicks">
        <Pressable class="cb l" label="Left click" haptic="light" onclick={() => click('left')}>Left</Pressable>
        <Pressable class="cb r" label="Right click" haptic="light" onclick={() => click('right')}>Right</Pressable>
      </div>

      <!-- keyboard -->
      <div class="kb" class:typing>
        <div class="mods" role="group" aria-label="Modifier keys">
          {#each MODS as m (m.id)}
            <Pressable
              class="mod {mods[m.id]}"
              role="switch"
              pressed={mods[m.id] !== 'off'}
              label="{m.label}{mods[m.id] === 'lock' ? ' (locked)' : ''}"
              haptic={false}
              onclick={() => toggleMod(m.id)}
            >
              {m.label}
              {#if mods[m.id] === 'lock'}<Icon name="lock" size={11} />{/if}
            </Pressable>
          {/each}
        </div>
        <label class="field">
          <Icon name="keyboard" size={20} />
          <input
            bind:this={field}
            type="text"
            placeholder={activeMods.length ? `${activeMods.map((m) => MODS.find((x) => x.id === m)?.label).join('+')} + key…` : 'Type to send to PC'}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="send"
            aria-label="Type on PC"
            {oninput}
            {onkeydown}
            onfocus={() => (typing = true)}
            onblur={() => {
              typing = false;
              if (field) field.value = prev = '';
            }}
          />
          {#if !typing}
            <button type="button" class="kb-open" onclick={openKeyboard}>Keyboard</button>
          {/if}
        </label>
        <p class="kb-note">Letters are typed live. Tap a modifier for the next key, double-tap to lock it.</p>
      </div>

      <!-- shortcuts -->
      <section class="keys" aria-label="Shortcuts">
        <Segmented size="sm" label="Shortcut group" options={SHORTCUT_GROUPS.map((x) => ({ value: x.id, label: x.label }))} bind:value={group} onchange={() => haptic('select')} />
        <div class="grid" class:nine={groupKeys.length > 6}>
          {#each groupKeys as k (k.id)}
            <KeyCap label={k.label} glyph={k.glyph} icon={k.icon} repeat={k.repeat} caption={groupKeys.length <= 6} onpress={() => shortcut(k)} />
          {/each}
        </div>
      </section>
    </div>
  {/if}
</Page>

<Sheet bind:open={settingsOpen} title="Trackpad">
  <div class="sheet">
    <div class="speed">
      <div class="speed-h">
        <span>Pointer speed</span>
        <span class="metric">{Math.round(prefs.speed * 100)}%</span>
      </div>
      <Slider variant="line" label="Pointer speed" bind:value={prefs.speed} icon="cursor" />
    </div>
    <ListGroup>
      <ListRow title="Natural scrolling" subtitle="Content follows your fingers" icon="arrow-up" iconTint="accent">
        {#snippet accessory()}
          <Switch label="Natural scrolling" checked={prefs.natural} onchange={(c) => (prefs.natural = c)} />
        {/snippet}
      </ListRow>
      <ListRow title="Tap to click" icon="hand" iconTint="good">
        {#snippet accessory()}
          <Switch label="Tap to click" checked={prefs.tapToClick} onchange={(c) => (prefs.tapToClick = c)} />
        {/snippet}
      </ListRow>
    </ListGroup>
    <ListGroup header="Gestures">
      <ListRow title="Click" value="Tap" icon="cursor" iconTint="neutral" />
      <ListRow title="Right-click" value="Two-finger tap" icon="ellipsis" iconTint="neutral" />
      <ListRow title="Middle-click" value="Three-finger tap" icon="mouse" iconTint="neutral" />
      <ListRow title="Scroll" value="Two-finger drag" icon="arrow-down" iconTint="neutral" />
      <ListRow title="Drag" value="Hold, then move" icon="drag-handle" iconTint="neutral" />
    </ListGroup>
  </div>
</Sheet>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-top: var(--sp-2);
  }
  .stack :global(.group) {
    margin: 0;
  }

  /* status */
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .bar :global(.pill) {
    display: inline-flex !important;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 0 12px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .led {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .bar :global(.pill.live .led) {
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-bg);
  }
  .bar :global(.pill.connecting .led) {
    background: var(--warn);
    animation: blink 1s var(--ease-in-out) infinite alternate;
  }
  .bar :global(.pill.offline) {
    color: var(--bad);
  }
  .bar :global(.pill.offline .led) {
    background: var(--bad);
  }
  .rtt {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .retry {
    color: var(--accent);
  }
  @keyframes blink {
    to {
      opacity: 0.3;
    }
  }

  /* monitors */
  .mons {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .mons :global(.mon) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    flex: none;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .mons :global(.mon.on) {
    background: var(--accent);
    color: var(--on-accent);
  }

  /* surface */
  .pad {
    position: relative;
    height: clamp(260px, 46dvh, 520px);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 0.5px var(--separator);
    overflow: hidden;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    display: grid;
    place-items: center;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .pad.dragging {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--accent);
  }
  .pad.direct {
    height: auto;
    max-height: 60dvh;
  }
  .screen {
    position: absolute;
    inset: var(--sp-2);
    border-radius: var(--r-inner);
    background: var(--fill-3);
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .screen-l {
    position: absolute;
    left: 10px;
    bottom: 8px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .hint {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-3);
    text-align: center;
    pointer-events: none;
    transition:
      opacity var(--dur-fade) var(--ease-out),
      transform var(--dur-fade) var(--ease-out);
  }
  .hint p {
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.5;
  }
  .hint.gone {
    opacity: 0;
    transform: scale(0.96);
  }
  .drag-badge {
    position: absolute;
    top: var(--sp-3);
    left: 50%;
    translate: -50% 0;
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    animation: pop var(--dur-spring-snappy) var(--spring-snappy);
  }
  .dot {
    position: absolute;
    left: -22px;
    top: -22px;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
    pointer-events: none;
    will-change: transform;
    animation: touch var(--dur-fast) var(--ease-out);
  }
  @keyframes touch {
    from {
      opacity: 0;
      scale: 0.5;
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
      scale: 0.8;
    }
  }

  /* click buttons */
  .clicks {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px;
  }
  .clicks :global(.cb) {
    display: grid !important;
    place-items: center;
    min-height: 52px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .clicks :global(.cb.l) {
    border-radius: var(--r-control) var(--r-xs) var(--r-xs) var(--r-control);
  }
  .clicks :global(.cb.r) {
    border-radius: var(--r-xs) var(--r-control) var(--r-control) var(--r-xs);
  }

  /* keyboard */
  .kb {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .mods {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .mods :global(.mod) {
    display: inline-flex !important;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 40px;
    border-radius: var(--r-control);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .mods :global(.mod.once) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .mods :global(.mod.lock) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .field {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: 0 6px 0 var(--sp-4);
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label-3);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .kb.typing .field {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--accent);
    color: var(--accent);
  }
  .field input {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    outline: none;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
  }
  .field input::placeholder {
    color: var(--label-3);
  }
  .kb-open {
    appearance: none;
    border: 0;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: var(--accent-soft);
    border-radius: var(--r-pill);
    min-height: 36px;
    padding: 0 14px;
  }
  .kb-note {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  /* shortcuts */
  .keys {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-2);
  }

  /* settings */
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .speed {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .speed-h {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-body);
  }
  .speed-h .metric {
    color: var(--label-2);
  }

  :global([data-motion='reduce']) .hint,
  :global([data-motion='reduce']) .dot,
  :global([data-motion='reduce']) .drag-badge {
    transition: none;
    animation: none;
  }
</style>
