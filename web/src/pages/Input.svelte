<!--
  Input — remote trackpad & keyboard for the PC.

  Trackpad or Direct (the PC's screen in the pad, pinch to zoom) pointer surface with Windows gestures,
  Left/Right buttons that press on touch-down (hold Left + drag on the pad), sticky modifiers (tap = next
  key, double-tap = lock), live typing with dictation, a Gemini command mode ("select all and copy" →
  previewed keys) and an on-screen agent ("pause the music" → confirmed clicks). Shortcut keys live in a
  swipeable pager: F-row + navigation, numpad, edit, Windows, media with a volume slider. The nav bar has a
  Sound sheet (volume, mute, now playing, link to the mixer) and Trackpad settings with an animated gesture
  guide. The connection pill shows signal bars + latency; tap it for what the number means.

  Dictation can be tidied by Gemini first (punctuation, no "um"s) — you pick cleaned or as-spoken before
  it's typed. Gemini key plans can be saved as one-tap shortcut chips (stored on this phone).

  The page shell (pad, buttons, field) renders immediately; the pad says "Connecting to your PC…" until the
  input socket is up. Sheets are code-split and load the first time they open.

  While the keyboard is up the pad collapses to a strip and the whole control cluster is kept above the
  keyboard (visualViewport), so you can type and point at the same time.

  Deep links: ?mode=direct|trackpad  ?backdrop=1  ?ai=1  ?keys=num|edit|win|media
              ?sheet=settings | sound | agent[&goal=…] | command&q=… | dictate&text=…
-->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Button from '$lib/ui/Button.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Surface from './control/input/Surface.svelte';
  import KeyPager from './control/input/KeyPager.svelte';
  import ConnPill from './control/input/ConnPill.svelte';
  import { Dictation } from './control/input/dictation.svelte.js';
  import { savedShortcuts, type SavedShortcut } from './control/input/saved.svelte.js';
  import type { Step } from './control/input/plan';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { caps } from '$lib/core/session.svelte.js';
  import { InputLink, MODS, diffText, loadPrefs, monitorName, savePrefs, type GroupId, type Mod, type Shortcut } from './control/inputLink.svelte.js';
  import type { Monitor } from '$lib/types/desktop';
  import type { PageProps } from '$lib/router/routes';
  import Target from './control/input/Target.svelte';
  import { tabbar } from '$lib/ui/tabbar.svelte.js';
  import { getLayer } from '$lib/router/layer';

  let { params }: PageProps = $props();

  const has = (c: string) => !caps.known || caps.has(c);
  const enabled = $derived(has('input'));
  const canAi = $derived(has('ai'));
  const canShot = $derived(has('screen'));
  const canStream = $derived(has('screen_stream'));
  const canAudio = $derived(has('audio'));
  const canMedia = $derived(has('media'));

  // sheets are code-split: each loads the first time it opens (keeps the page's first paint light)
  const load = {
    settings: () => import('./control/input/SettingsSheet.svelte'),
    command: () => import('./control/input/CommandSheet.svelte'),
    agent: () => import('./control/input/AgentSheet.svelte'),
    sound: () => import('./control/input/SoundSheet.svelte'),
    dictate: () => import('./control/input/DictationSheet.svelte'),
  };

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
    return () => {
      for (const b of ['left', 'right'] as const) if (held[b]) link?.send({ type: 'up', button: b });
      link?.destroy();
    };
  });

  function pickMonitor(i: number, feedback = true) {
    monitorIdx = i;
    link?.setMonitor(i);
    if (feedback) haptic('select');
  }

  // ------------------------------------------------------------------ immersive: the pad, buttons and key pager
  // need the whole bottom edge, so the floating tab bar slides away while this page is the visible layer
  // (pages stay mounted across tabs, hence the layer gate). A slim handle where the bar was brings it back
  // for a few seconds — or until the next touch on the pad.
  const layer = getLayer();
  let peek = $state(false);
  let peekTimer: ReturnType<typeof setTimeout> | undefined;
  const immersive = $derived(enabled && (layer?.active ?? true));
  $effect(() => {
    if (immersive && !peek) return tabbar.request('hidden');
  });
  $effect(() => {
    if (!immersive) peek = false;
  });
  function showTabs() {
    haptic('light');
    peek = true;
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => (peek = false), 4000);
  }
  function hideTabs() {
    if (!peek) return;
    clearTimeout(peekTimer);
    peek = false;
  }
  $effect(() => () => clearTimeout(peekTimer));

  // ------------------------------------------------------------------ status (the pill is <ConnPill>)
  const status = $derived(link?.status ?? 'connecting');
  const rtt = $derived(link?.status === 'live' ? link.rtt : null);
  const band = $derived(rtt == null ? null : rtt < 60 ? 'good' : rtt < 150 ? 'fair' : 'poor');
  // announced politely, and only when the state or latency band changes (not on every ping)
  const announce = $derived(
    status === 'live'
      ? `Connected to the PC. ${band === 'good' ? 'Low latency' : band === 'fair' ? 'Some lag' : band === 'poor' ? 'High latency — the pointer may lag' : 'Measuring latency'}.`
      : status === 'connecting'
        ? 'Connecting to the PC.'
        : 'Not connected to the PC. Taps are sent when it comes back.',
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
  const shortcut = (s: Shortcut) => pressKey(s.key, s.modifiers);

  // ------------------------------------------------------------------ Left / Right: press on touch-down, release on lift
  const BUTTONS: ['left' | 'right', string][] = [
    ['left', 'Left'],
    ['right', 'Right'],
  ];
  let held = $state<Record<'left' | 'right', boolean>>({ left: false, right: false });
  function btnDown(e: PointerEvent, b: 'left' | 'right') {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault(); // keep the iOS keyboard up while pointing
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    held[b] = true;
    haptic('select');
    link?.send({ type: 'down', button: b });
  }
  function btnUp(b: 'left' | 'right') {
    if (!held[b]) return;
    held[b] = false;
    link?.send({ type: 'up', button: b });
  }

  // ------------------------------------------------------------------ keyboard field
  let field = $state<HTMLInputElement>();
  let prev = '';
  let typing = $state(false);
  let aiMode = $state(false);
  let aiText = $state('');
  let combo = $state<HTMLDivElement>();

  function oninput() {
    if (!field || !link || aiMode) return;
    const v = field.value;
    const { del, ins } = diffText(prev, v);
    for (let i = 0; i < del; i++) link.send({ type: 'key', key: 'backspace' });
    if (ins) {
      const chord = activeMods.filter((m) => m !== 'shift');
      if (chord.length && [...ins].length === 1) pressKey(ins.toLowerCase());
      else {
        link.send({ type: 'text', text: ins });
        consumeMods();
      }
    }
    prev = v;
    if (v.length > 120) field.value = prev = '';
  }
  function onkeydown(e: KeyboardEvent) {
    if (!field) return;
    if (aiMode) {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitCommand();
      }
      return;
    }
    const empty = field.value === '';
    const special: Record<string, string> = { Enter: 'enter', Tab: 'tab', Escape: 'esc' };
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
  function setAi(on: boolean) {
    aiMode = on;
    haptic('select');
    if (field) field.value = prev = '';
    aiText = '';
  }
  /** don't let taps on in-field buttons / mods steal focus from the field (keeps the keyboard up) */
  const keepFocus = (e: PointerEvent) => typing && e.preventDefault();

  // keep the cluster (pad strip, buttons, mods, field) above the on-screen keyboard
  function scroller(el: HTMLElement): HTMLElement {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
    }
    return (document.scrollingElement as HTMLElement) ?? document.documentElement;
  }
  function keepVisible() {
    if (!combo) return;
    const vv = window.visualViewport;
    const top = vv?.offsetTop ?? 0;
    const bottom = top + (vv?.height ?? window.innerHeight);
    const r = combo.getBoundingClientRect();
    const over = r.bottom + 8 - bottom;
    const room = r.top - top - 56; // don't push the top under the nav bar
    const dy = over > 0 ? Math.min(over, Math.max(0, room)) : Math.min(0, room);
    if (Math.abs(dy) > 2) scroller(combo).scrollBy({ top: dy, behavior: 'smooth' });
  }
  $effect(() => {
    if (!typing) return;
    const vv = window.visualViewport;
    let raf = 0;
    const fit = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(keepVisible);
    };
    void tick().then(fit);
    const late = setTimeout(fit, 350); // after the keyboard finishes animating in
    vv?.addEventListener('resize', fit);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(late);
      vv?.removeEventListener('resize', fit);
    };
  });

  // ------------------------------------------------------------------ dictation
  const dict = new Dictation();
  let heard = $state('');
  let dictOpen = $state(false);
  let dictRaw = $state('');
  function typeHeard(text: string) {
    if (canAi && prefs.cleanup) {
      // let Gemini tidy it first; nothing is typed until you pick a version
      dictRaw = text;
      dictOpen = true;
      field?.blur();
      return;
    }
    link?.send({ type: 'text', text: text + ' ' });
    toast.show(`Typed “${text.length > 40 ? text.slice(0, 39) + '…' : text}”`, { icon: 'keyboard', duration: 1600 });
  }
  function mic() {
    if (dict.listening) {
      dict.stop();
      haptic('light');
      return;
    }
    if (!dict.supported) {
      toast.show('Tap the mic on your iPhone keyboard to dictate', { icon: 'mic', duration: 3200 });
      field?.focus();
      return;
    }
    haptic('medium');
    heard = '';
    dict.start({
      oninterim: (t) => (heard = t),
      onfinal: (t) => {
        heard = '';
        const text = t.trim();
        if (!text) return;
        if (aiMode) {
          aiText = text;
          submitCommand();
        } else typeHeard(text);
      },
      onfail: (why) => {
        heard = '';
        toast.show(why, { icon: 'mic-off', duration: 3600 });
      },
    });
  }

  // ------------------------------------------------------------------ Gemini command mode + on-screen agent
  let commandOpen = $state(false);
  let request = $state('');
  let preset = $state<Step[] | null>(null);
  function submitCommand(q = aiText, steps: Step[] | null = null) {
    q = q.trim();
    if (!q) return;
    request = q;
    preset = steps;
    commandOpen = true;
    field?.blur();
  }
  // examples only — nothing personal (Gemini never sees your details); plain "press …" resolves on the phone
  const CMD_CHIPS = ['Select all and copy', 'Open Task Manager', 'Paste as plain text', 'Press Win+Shift+S'];
  const chips = $derived(CMD_CHIPS.filter((c) => !savedShortcuts.find(c)));
  function runSaved(s: SavedShortcut) {
    aiText = s.label;
    submitCommand(s.label, s.steps);
  }
  function forget(s: SavedShortcut) {
    haptic('medium');
    savedShortcuts.remove(s.id);
    toast.show(`Removed “${s.label}”`, { icon: 'star', duration: 3200, action: { label: 'Undo', run: () => savedShortcuts.add(s.label, s.steps) } });
  }

  let agentOpen = $state(false);
  let agentGoal = $state('');
  let agentAuto = $state(false);
  function openAgent(goal = '', auto = false) {
    agentGoal = goal;
    agentAuto = auto;
    agentOpen = true;
    haptic('light');
  }

  // ------------------------------------------------------------------ shortcuts + settings
  let group = $state<GroupId>('keys');
  let settingsOpen = $state(false);
  let soundOpen = $state(false);

  // remember which sheets have been opened so they stay mounted (close animation, kept state)
  const seen = $state({ settings: false, sound: false, command: false, agent: false, dictate: false });
  $effect(() => {
    if (settingsOpen) seen.settings = true;
    if (soundOpen) seen.sound = true;
    if (commandOpen) seen.command = true;
    if (agentOpen) seen.agent = true;
    if (dictOpen) seen.dictate = true;
  });

  // ------------------------------------------------------------------ deep links
  $effect(() => {
    const { sheet, mode, ai, goal, q, keys, text, backdrop } = params;
    untrack(() => {
      if (mode === 'direct' || mode === 'trackpad') prefs.mode = mode;
      if (backdrop === '1' || backdrop === '0') prefs.backdrop = backdrop === '1';
      if (keys === 'keys' || keys === 'num' || keys === 'edit' || keys === 'win' || keys === 'media') group = keys;
      if (ai === '1') aiMode = true;
      if (sheet === 'settings') settingsOpen = true;
      else if (sheet === 'sound') soundOpen = true;
      else if (sheet === 'dictate' && text) {
        dictRaw = text;
        dictOpen = true;
      } else if (sheet === 'agent') openAgent(goal ?? '', !!goal);
      else if (sheet === 'command' && q) {
        aiMode = true;
        aiText = q;
        submitCommand(q);
      }
    });
  });
</script>

<Page title="Trackpad & Keyboard" large={false} class={immersive && !peek ? 'input-immersive' : ''}>
  {#snippet actions()}
    {#if enabled}
      {#if canAudio || canMedia}
        <Button variant="plain" icon="volume" round label="Sound" onclick={() => (soundOpen = true)} />
      {/if}
      <Button variant="plain" icon="sliders" round label="Trackpad settings" onclick={() => (settingsOpen = true)} />
    {/if}
  {/snippet}

  {#if !enabled}
    <EmptyState icon="keyboard" title="Remote input unavailable" body="The agent on this PC can’t control the mouse and keyboard." />
  {:else}
    <div class="stack" class:typing onpointerdowncapture={hideTabs}>
      <!-- status + mode -->
      <div class="bar">
        <ConnPill {link} initialOpen={params.conn === '1'} />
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
      <p class="sr" id="input-status" aria-live="polite">{announce}</p>

      {#if prefs.mode === 'direct' && monitors.length > 1 && !typing}
        <div class="mons" role="listbox" aria-label="Display">
          {#each monitors as m (m.index)}
            <Pressable class="mon {m.index === monitorIdx ? 'on' : ''}" role="option" selected={m.index === monitorIdx} haptic={false} onclick={() => pickMonitor(m.index)}>
              <Icon name={m.primary ? 'desktop' : 'laptop'} size={16} />
              <span>{monitorName(m.name, `Display ${m.index + 1}`)}</span>
            </Pressable>
          {/each}
        </div>
      {/if}

      <div class="combo" bind:this={combo}>
        <Surface {link} {prefs} {monitor} compact={typing} short={aiMode} {canStream} {canShot} describedby="input-status" />

        <!-- buttons -->
        <div class="clicks">
          {#each BUTTONS as [b, l] (b)}
            <button
              type="button"
              class="cb {b}"
              class:down={held[b]}
              aria-label="{l} mouse button"
              aria-pressed={held[b]}
              onpointerdown={(e) => btnDown(e, b)}
              onpointerup={() => btnUp(b)}
              onpointercancel={() => btnUp(b)}
              onlostpointercapture={() => btnUp(b)}
              oncontextmenu={(e) => e.preventDefault()}
              onclick={(e) => {
                if (e.detail === 0) link?.send({ type: 'click', button: b }); // keyboard activation
              }}
            >
              {l}
            </button>
          {/each}
        </div>

        <!-- modifiers -->
        <div class="mods" role="group" aria-label="Modifier keys. Tap for the next key, double-tap to lock.">
          {#each MODS as m (m.id)}
            <Pressable
              class="mod {mods[m.id]}"
              role="switch"
              pressed={mods[m.id] !== 'off'}
              label="{m.label}{mods[m.id] === 'lock' ? ', locked' : mods[m.id] === 'once' ? ', next key' : ''}"
              haptic={false}
              onpointerdown={keepFocus}
              onclick={() => toggleMod(m.id)}
            >
              {#if mods[m.id] === 'lock'}<Icon name="lock" size={13} />{/if}
              <span>{m.label}</span>
            </Pressable>
          {/each}
        </div>

        <!-- typing / command field -->
        <div class="field" class:focus={typing} class:ai={aiMode}>
          <Icon name={aiMode ? 'sparkle' : 'keyboard'} size={20} />
          {#if aiMode}
            <input
              bind:this={field}
              bind:value={aiText}
              type="text"
              placeholder="Tell your PC what to press or type…"
              autocomplete="off"
              enterkeyhint="go"
              aria-label="Gemini command"
              {onkeydown}
              onfocus={() => (typing = true)}
              onblur={() => (typing = false)}
            />
          {:else}
            <input
              bind:this={field}
              type="text"
              placeholder={activeMods.length ? `${activeMods.map((m) => MODS.find((x) => x.id === m)?.label).join(' + ')} + key…` : 'Type to send to PC'}
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              enterkeyhint="send"
              aria-label="Type on the PC"
              {oninput}
              {onkeydown}
              onfocus={() => (typing = true)}
              onblur={() => {
                typing = false;
                if (field) field.value = prev = '';
              }}
            />
          {/if}
          {#if aiMode && aiText.trim()}
            <button type="button" class="fb send" aria-label="Preview keys" onpointerdown={keepFocus} onclick={() => submitCommand()}>
              <Icon name="arrow-up" size={18} />
            </button>
          {:else}
            <button type="button" class="fb" class:live={dict.listening} aria-label={dict.listening ? 'Stop dictation' : 'Dictate'} aria-pressed={dict.listening} onpointerdown={keepFocus} onclick={mic}>
              <Icon name={dict.listening ? 'waveform' : 'mic'} size={20} />
            </button>
          {/if}
          <button type="button" class="fb" class:on={aiMode} aria-label="Gemini command mode" aria-pressed={aiMode} onpointerdown={keepFocus} onclick={() => setAi(!aiMode)}>
            <Icon name="sparkle" size={20} />
          </button>
        </div>

        {#if dict.listening}
          <p class="heard" aria-live="polite"><Icon name="waveform" size={14} /> {heard ? `“${heard}”` : 'Listening…'}</p>
        {/if}

        <!-- keystrokes land in whatever has focus on the PC — name it -->
        <Target lead={aiMode ? 'Keys go to' : 'Typing into'} class="dest" />

        {#if aiMode && !typing}
          <div class="chips" role="group" aria-label="Try">
            {#if canAi && canShot}
              <Pressable class="chip agent" haptic={false} onclick={() => openAgent()}>
                <Icon name="wand" size={16} />
                <span>Do it on screen…</span>
              </Pressable>
            {/if}
            {#each savedShortcuts.list as s (s.id)}
              <Pressable class="chip saved" haptic="select" label="{s.label}. Saved shortcut — touch and hold to remove" onclick={() => runSaved(s)} onlongpress={() => forget(s)}>
                <Icon name="star" size={14} />
                <span>{s.label}</span>
              </Pressable>
            {/each}
            {#each chips as c (c)}
              <Pressable class="chip" haptic="select" onclick={() => ((aiText = c), submitCommand(c))}>{c}</Pressable>
            {/each}
          </div>
        {/if}
      </div>

      {#if !typing}
        <p class="note">
          {#if aiMode}
            Gemini turns requests into keystrokes you can check before they’re sent. Save the ones you reuse as shortcuts.
          {:else}
            Letters are typed live. Tap a modifier for the next key, double-tap to lock it.
          {/if}
        </p>
        <KeyPager bind:group onkey={shortcut} {canAudio} {canMedia} />
      {/if}
    </div>
  {/if}
</Page>

{#if immersive && !peek}
  <!-- the tab bar is tucked away while the pad has the screen; this brings it back -->
  <button type="button" class="handle" aria-label="Show tab bar" onclick={showTabs}>
    <span aria-hidden="true"></span>
  </button>
{/if}

<!-- sheets: mounted the first time they open, then kept (so they animate closed and keep their state) -->
{#if settingsOpen || seen.settings}
  {#await load.settings() then { default: SettingsSheet }}
    <SettingsSheet bind:open={settingsOpen} bind:prefs canBackdrop={canStream || canShot} {canAi} />
  {/await}
{/if}
{#if soundOpen || seen.sound}
  {#await load.sound() then { default: SoundSheet }}
    <SoundSheet bind:open={soundOpen} onkey={shortcut} {canAudio} {canMedia} />
  {/await}
{/if}
{#if commandOpen || seen.command}
  {#await load.command() then { default: CommandSheet }}
    <CommandSheet
      bind:open={commandOpen}
      {request}
      {preset}
      {link}
      {canAi}
      onedit={(q) => {
        aiText = q;
        tick().then(() => field?.focus());
      }}
    />
  {/await}
{/if}
{#if agentOpen || seen.agent}
  {#await load.agent() then { default: AgentSheet }}
    <AgentSheet bind:open={agentOpen} {link} {monitor} goal={agentGoal} autostart={agentAuto} {canAi} {canShot} />
  {/await}
{/if}
{#if dictOpen || seen.dictate}
  {#await load.dictate() then { default: DictationSheet }}
    <DictationSheet bind:open={dictOpen} raw={dictRaw} {link} {canAi} />
  {/await}
{/if}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding-top: var(--sp-2);
    padding-bottom: var(--sp-4);
  }
  .stack :global(.group) {
    margin: 0;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
  }

  /* monitors */
  .mons {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    margin: -2px 0;
  }
  .mons :global(.mon) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    flex: none;
    min-height: 44px;
    padding: 0 16px;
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

  .combo {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    scroll-margin: var(--sp-4);
  }

  /* Left / Right + modifiers share one key style: surface card, full label colour, accent when pressed */
  .clicks {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
  .cb,
  .mods :global(.mod) {
    appearance: none;
    border: 0;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    border-radius: var(--r-control);
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .cb {
    display: grid;
    place-items: center;
    min-height: 52px;
  }
  .cb.down {
    background: var(--accent-soft);
    color: var(--accent);
    transform: scale(0.97);
  }
  .cb:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .stack.typing .cb {
    min-height: 44px;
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
    gap: 5px;
    min-height: 44px;
  }
  .mods :global(.mod.once) {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .mods :global(.mod.lock) {
    background: var(--accent);
    color: var(--on-accent);
  }

  /* field */
  .field {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 52px;
    padding: 0 4px 0 var(--sp-4);
    border-radius: var(--r-control);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    color: var(--label-3);
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .field.focus {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--accent);
    color: var(--accent);
  }
  .field.ai {
    color: var(--accent);
  }
  .field input {
    flex: 1;
    min-width: 0;
    height: 44px;
    margin-left: 4px;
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
  .fb {
    appearance: none;
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--label-2);
    -webkit-tap-highlight-color: transparent;
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .fb:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .fb.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .fb.live {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .fb.send {
    background: var(--accent);
    color: var(--on-accent);
    transform: scale(0.82);
  }
  .heard {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }

  .chips {
    display: flex;
    gap: var(--sp-2);
    overflow-x: auto;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    margin: 0 calc(var(--sp-4) * -1);
    padding: 2px 0;
    padding-inline: var(--sp-4) 36px;
    scroll-padding-inline: var(--sp-4) 36px;
    /* trailing fade: says “more this way” instead of chopping the last chip at the screen edge */
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chips :global(.chip) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    flex: none;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    white-space: nowrap;
  }
  .chips :global(.chip.saved) {
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .chips :global(.chip.saved svg) {
    color: var(--warn);
  }
  .chips :global(.chip.agent) {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: var(--w-semibold);
  }

  .note {
    margin: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.4;
    scroll-margin-bottom: var(--tabbar-space);
  }

  :global([data-motion='reduce']) .cb {
    transition: none;
    animation: none;
  }

  /* immersive: with the tab bar tucked away the page only needs to clear the handle */
  :global(.page.input-immersive) {
    --tabbar-inset: calc(var(--tabbar-bottom) + 30px);
  }
  .combo :global(.dest) {
    padding: 2px var(--sp-4) 0;
  }
  .handle {
    position: fixed;
    left: 50%;
    bottom: max(0px, calc(var(--tabbar-bottom) - 14px));
    z-index: var(--z-tabbar);
    display: grid;
    place-items: center;
    width: 132px;
    height: 44px;
    padding: 0;
    border: 0;
    background: none;
    transform: translateX(-50%);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    animation: handle-in var(--dur-ui) var(--ease-out) both;
  }
  .handle span {
    width: 44px;
    height: 5px;
    border-radius: 3px;
    background: var(--label-3);
    opacity: 0.55;
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-ui) var(--ease-out);
  }
  .handle:active span {
    opacity: 0.9;
    transform: scaleX(1.15);
  }
  .handle:focus-visible {
    outline: none;
  }
  .handle:focus-visible span {
    opacity: 1;
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  @keyframes handle-in {
    from {
      opacity: 0;
      transform: translateX(-50%) translateY(8px);
    }
  }
  :global([data-motion='reduce']) .handle {
    animation: none;
  }
</style>
