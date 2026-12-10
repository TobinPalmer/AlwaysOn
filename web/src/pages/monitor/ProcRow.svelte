<!--
  One process (or app group) row: swipe left to reveal a red "Hold to end" action (hold ~0.9 s to
  confirm, release to cancel), long-press for a context menu, tap for details. Protected processes
  reveal a grey "Protected" panel instead. Only one row is open at a time (parent owns `open`).
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';

  export interface Row {
    key: string;
    name: string;
    label: string;
    count: number;
    cpu: number;
    mem: number;
    pids: number[];
    exe: string | null;
    user: string | null;
    prot: string | null;
    start: number | null;
    status: string | null;
    parent: number | null;
  }

  /** a recognisable glyph + tint for common apps; falls back to the initial */
  const APP: [RegExp, IconName, string][] = [
    [/^(chrome|msedge|firefox|brave|opera|arc|vivaldi)/, 'window', 'accent'],
    [/^(code|devenv|idea|rider|pycharm|webstorm|windowsterminal|wt|powershell|pwsh|cmd|node|python|cargo|rustc|git)/, 'terminal', 'neutral'],
    [/^(spotify|vlc|musicbee|itunes|foobar)/, 'music', 'good'],
    [/^(discord|slack|teams|ms-teams|telegram|whatsapp|signal|zoom)/, 'send', 'cool'],
    [/^(bzminer|nicehash|t-rex|lolminer|xmrig|gminer|nbminer)/, 'coin', 'warn'],
    [/^(steam|epicgames|battle\.net|eadesktop|gog)/, 'apps', 'cool'],
    [/^explorer/, 'folder', 'accent'],
    [/^(nvcontainer|nvidia|nvdisplay)/, 'gpu', 'good'],
    [/^(msmpeng|nissrv|securityhealth|mpdefender)/, 'shield', 'good'],
    [/^(alwayson|ao-agent)/, 'server', 'accent'],
    [/^(obs64|obs)/, 'camera', 'bad'],
    [/^(onedrive|dropbox|googledrive)/, 'cloud', 'cool'],
    [/^(vmmem|wsl|docker|com\.docker|vmcompute)/, 'server', 'neutral'],
    [/^(audiodg|voicemeeter)/, 'volume', 'neutral'],
  ];
  export function glyph(name: string): { icon: IconName | null; tint: string } {
    const n = name.toLowerCase();
    for (const [re, icon, tint] of APP) if (re.test(n)) return { icon, tint };
    return { icon: null, tint: 'neutral' };
  }
</script>

<script lang="ts">
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { bytes } from '$lib/core/format';
  import { load } from './util';

  interface Props {
    row: Row;
    sort: 'cpu' | 'mem' | 'name';
    open: boolean;
    busy?: boolean;
    menu: MenuItem[];
    onopenchange: (open: boolean) => void;
    onselect: () => void;
    onkill: () => void;
  }
  let { row, sort, open, busy = false, menu, onopenchange, onselect, onkill }: Props = $props();

  const ACT = 104;
  const HOLD_MS = 900;

  let x = $state(0);
  let dragging = $state(false);
  $effect(() => {
    if (!dragging) x = open ? -ACT : 0;
  });

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
  }
  function move(e: PointerEvent) {
    if (!(e.buttons & 1) && e.pointerType === 'mouse') return;
    if (sx === 0 && sy === 0) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
    }
    if (axis !== 'x') return;
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0) nx = rubber(nx, 120);
    else if (nx < -ACT) nx = -ACT - rubber(-ACT - nx, 160);
    x = nx;
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
    dragging = false;
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
  }
  function click() {
    if (suppress) return;
    if (open) onopenchange(false);
    else {
      haptic('tick');
      onselect();
    }
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onopenchange(!open);
    }
  }

  // ------------------------------------------------------------------ hold to end
  let holding = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  function holdStart(e: PointerEvent) {
    if (busy || row.prot) return;
    e.stopPropagation();
    holding = true;
    haptic('light');
    timer = setTimeout(() => {
      holding = false;
      timer = null;
      haptic('heavy');
      onkill();
    }, HOLD_MS);
  }
  function holdEnd() {
    if (timer) clearTimeout(timer);
    timer = null;
    holding = false;
  }

  const g = $derived(glyph(row.name));
  const primary = $derived(sort === 'mem' ? bytes(row.mem) : `${row.cpu < 10 ? row.cpu.toFixed(1) : Math.round(row.cpu)}%`);
  const secondary = $derived(sort === 'mem' ? `${row.cpu.toFixed(1)}% CPU` : bytes(row.mem));
  const sub = $derived(
    row.count > 1
      ? `${row.count} processes${row.user ? ` · ${row.user}` : ''}`
      : `PID ${row.pids[0]}${row.user ? ` · ${row.user}` : ''}`,
  );
  const hotCpu = $derived(row.cpu >= 25);
</script>

<ContextMenu items={menu} title={row.count > 1 ? `${row.label} · ${row.count} processes` : row.label}>
  <div class="swipe" class:busy>
    <div class="act" style="width:{ACT}px" aria-hidden={!open}>
      {#if row.prot}
        <div class="locked">
          <Icon name="lock" size={18} stroke={2.2} />
          <span>Protected</span>
        </div>
      {:else}
        <button
          class="end"
          class:holding
          tabindex={open ? 0 : -1}
          aria-label="Hold to end {row.label}"
          onpointerdown={holdStart}
          onpointerup={holdEnd}
          onpointercancel={holdEnd}
          onpointerleave={holdEnd}
          oncontextmenu={(e) => e.preventDefault()}
          style="--hold:{HOLD_MS}ms"
        >
          <span class="hfill" aria-hidden="true"></span>
          <Icon name="trash" size={19} stroke={2.2} />
          <span>{busy ? 'Ending…' : holding ? 'Keep holding' : 'Hold to end'}</span>
        </button>
      {/if}
    </div>
    <div
      class="front"
      class:dragging
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label="{row.label}, {primary} {sort === 'mem' ? 'memory' : 'CPU'}"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
      onkeydown={key}
    >
      <span class="chip tint-{g.tint}">
        {#if g.icon}<Icon name={g.icon} size={18} stroke={2} />{:else}<span class="initial">{row.label.charAt(0).toUpperCase()}</span>{/if}
      </span>
      <span class="main">
        <span class="text">
          <span class="name">
            {row.label}
            {#if row.prot}<span class="lock" title="Protected"><Icon name="lock" size={12} stroke={2.4} /></span>{/if}
          </span>
          <span class="sub num">{sub}</span>
        </span>
        <span class="vals">
          <span class="pri num" style={sort !== 'mem' && hotCpu ? `color:${load(row.cpu, 25, 50)}` : ''}>{primary}</span>
          <span class="sec num">{secondary}</span>
        </span>
      </span>
    </div>
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
    transition: opacity 200ms;
  }
  .swipe.busy {
    opacity: 0.5;
  }
  .act {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
  }
  .end,
  .locked {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    overflow: hidden;
  }
  .end {
    background: var(--bad);
    color: var(--on-accent);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .end > :global(:not(.hfill)) {
    position: relative;
  }
  .hfill {
    position: absolute;
    inset: 0;
    background: var(--label);
    opacity: 0.22;
    transform: scaleX(0);
    transform-origin: right center;
    transition: transform 220ms var(--ease-out);
  }
  .end.holding .hfill {
    transform: scaleX(1);
    transition: transform var(--hold) linear;
  }
  .locked {
    background: var(--fill);
    color: var(--label-3);
  }
  .front {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding-left: var(--sp-4);
    min-height: 62px;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition:
      transform 420ms var(--spring-snappy),
      background-color 250ms;
    -webkit-tap-highlight-color: transparent;
  }
  .front.dragging {
    transition: none;
  }
  .front:active:not(.dragging) {
    background: var(--surface-2);
    transition:
      transform 420ms var(--spring-snappy),
      background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .chip {
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    border-radius: 9px;
    display: grid;
    place-items: center;
  }
  .initial {
    font-family: var(--font-rounded);
    font-weight: var(--w-bold);
    font-size: var(--fs-callout);
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-good {
    background: color-mix(in oklch, var(--good) 18%, transparent);
    color: var(--good);
  }
  .tint-warn {
    background: color-mix(in oklch, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .tint-bad {
    background: color-mix(in oklch, var(--bad) 18%, transparent);
    color: var(--bad);
  }
  .tint-cool {
    background: color-mix(in oklch, var(--cool) 18%, transparent);
    color: var(--cool);
  }
  .tint-neutral {
    background: var(--fill);
    color: var(--label-2);
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px var(--sp-4) 10px 0;
  }
  :global(.pitem + .pitem) .main::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-body);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .lock {
    display: inline-grid;
    color: var(--label-3);
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .vals {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 1px;
    flex-shrink: 0;
  }
  .pri {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
  }
  .sec {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
