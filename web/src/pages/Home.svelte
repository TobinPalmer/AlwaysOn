<!--
  Home: status line + AI briefing on top, then a two-column widget grid (full + half widgets, dense
  packing, optional swipeable stacks). Long-press any widget (or tap Edit) → jiggle mode: drag (or
  focus the grip and use the arrow keys / Move buttons) to reorder, minus to remove (with Undo), "+"
  opens the Add sheet with live previews and a size picker. Layout persists in settings.widgets
  ({ order, hidden, sizes, stacks }). Pull down (or the search button) opens the command bar.
  Demo params: ?edit=1  ?empty=1  ?offline=1  ?add=1  ?briefing=error|expanded|quiet|writing
  Empty Home and the Add sheet both offer "Use Suggested Layout" (DEFAULT_ORDER/DEFAULT_HIDDEN, Undo toast).
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, scale } from 'svelte/transition';
  import { tick, untrack } from 'svelte';
  import Page from '$lib/ui/Page.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import OfflineBanner from '$lib/ui/OfflineBanner.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { WIDGETS, DEFAULT_ORDER, DEFAULT_HIDDEN, widgetById, sizesOf, spanOf, SIZE_LABEL, type WidgetSize } from '$widgets/index';
  import { settings } from '$lib/core/settings.svelte.js';
  import { session, caps } from '$lib/core/session.svelte.js';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { topic, hub } from '$lib/core/live.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { duration, ago } from '$lib/core/format';
  import { defaultFollowups } from '$lib/core/ai';
  import type { PageProps } from '$lib/router/routes';
  import { nav } from '$lib/router/router.svelte.js';
  import PowerSchedulePill from './core/control/PowerSchedulePill.svelte';
  import { lastSeenAt } from './core/home/offline.svelte.js';
  import { qcEditor } from './core/control/qc.svelte.js';
  import { computers } from '$lib/core/computers.svelte.js';
  import type { SystemSample } from '$lib/types/system';
  import type { CalendarTopic } from '$lib/types/extras';
  import type { MediaState } from '$lib/types/desktop';

  let { params = {} }: PageProps = $props();
  const wparams = $derived(params as Record<string, string>);

  // ------------------------------------------------------------------ layout model
  type Layout = { order: string[]; hidden: string[]; sizes?: Record<string, WidgetSize>; stacks?: string[][] };
  const saved = $derived(settings.current.widgets as Layout | undefined);
  const order = $derived.by(() => {
    const o = (saved?.order ?? DEFAULT_ORDER).filter((id) => widgetById.has(id));
    for (const id of DEFAULT_ORDER) if (!o.includes(id)) o.push(id);
    return o;
  });
  // widgets the user has never seen (added in an update) start hidden if they're in DEFAULT_HIDDEN
  const hidden = $derived(new Set([...(saved?.hidden ?? []), ...DEFAULT_HIDDEN.filter((id) => !saved?.order?.includes(id))]));
  const sizes = $derived<Record<string, WidgetSize>>(saved?.sizes ?? {});
  const stacksRaw = $derived<string[][]>(saved?.stacks ?? []);

  const available = (id: string) => {
    const w = widgetById.get(id);
    return !!w && (!w.cap || !caps.known || caps.has(w.cap));
  };
  const visible = $derived(wparams.empty === '1' ? [] : order.filter((id) => !hidden.has(id) && available(id)));
  const hiddenList = $derived(order.filter((id) => hidden.has(id) && available(id)));

  const sizeOf = (id: string): WidgetSize => {
    const w = widgetById.get(id)!;
    const s = sizes[id];
    return s && sizesOf(w).includes(s) ? s : sizesOf(w)[0];
  };

  type Slot = { key: string; ids: string[]; span: 'full' | 'half'; title: string };
  const slots = $derived.by<Slot[]>(() => {
    const vis = new Set(visible);
    const stacks = stacksRaw.map((s) => s.filter((id) => vis.has(id))).filter((s) => s.length > 1);
    const out: Slot[] = [];
    const used = new Set<string>();
    for (const id of visible) {
      if (used.has(id)) continue;
      const st = stacks.find((s) => s.includes(id));
      const ids = st ?? [id];
      ids.forEach((x) => used.add(x));
      out.push({
        key: st ? `stack:${ids.join('+')}` : id,
        ids,
        span: ids.some((x) => spanOf(sizeOf(x)) === 'full') ? 'full' : 'half',
        title: st ? `Stack: ${ids.map((x) => widgetById.get(x)!.title).join(', ')}` : widgetById.get(id)!.title,
      });
    }
    return out;
  });
  const slotByKey = $derived(new Map(slots.map((s) => [s.key, s])));

  let dragOrder = $state<string[] | null>(null);
  const shownSlots = $derived(dragOrder ? dragOrder.map((k) => slotByKey.get(k)).filter((s): s is Slot => !!s) : slots);

  const current = (): Layout => ({ order: [...order], hidden: [...hidden], sizes: { ...sizes }, stacks: stacksRaw.map((s) => [...s]) });
  function commit(patch: Partial<Layout>) {
    settings.set('widgets', { ...current(), ...patch });
  }
  function saveSlots(keys: string[]) {
    const ids = keys.flatMap((k) => slotByKey.get(k)?.ids ?? []);
    commit({ order: [...ids, ...order.filter((id) => !ids.includes(id))] });
  }

  // ------------------------------------------------------------------ edit mode
  let editing = $state(untrack(() => params.edit === '1'));
  let entered = $state(false);
  let addOpen = $state(untrack(() => params.add === '1'));
  let liveMsg = $state('');
  $effect(() => {
    const t = setTimeout(() => (entered = true), 900);
    return () => clearTimeout(t);
  });

  function startEditing() {
    if (editing) return;
    haptic('medium');
    editing = true;
  }
  function stopEditing() {
    editing = false;
    haptic('light');
  }
  function say(msg: string) {
    liveMsg = '';
    void tick().then(() => (liveMsg = msg));
  }

  function hide(id: string) {
    const w = widgetById.get(id)!;
    const prev = current();
    haptic('light');
    commit({ hidden: [...hidden, id], stacks: stacksRaw.map((s) => s.filter((x) => x !== id)).filter((s) => s.length > 1) });
    say(`${w.title} removed`);
    toast.show(`Removed ${w.title}`, {
      icon: 'minus',
      duration: 5000,
      action: {
        label: 'Undo',
        run: () => {
          settings.set('widgets', prev);
          haptic('select');
          say(`${w.title} restored`);
        },
      },
    });
  }
  function add(id: string, size: WidgetSize) {
    const w = widgetById.get(id)!;
    haptic('success');
    commit({
      hidden: [...hidden].filter((h) => h !== id),
      order: [...visible, id, ...order.filter((x) => x !== id && !visible.includes(x))],
      sizes: { ...sizes, [id]: size },
    });
    say(`${w.title} added at the end`);
    addOpen = false;
  }
  function resize(id: string, size: WidgetSize) {
    haptic('select');
    commit({ sizes: { ...sizes, [id]: size } });
  }

  // ------------------------------------------------------------------ suggested layout
  /** the shipped default: DEFAULT_ORDER minus DEFAULT_HIDDEN, every widget at its first size, no stacks */
  const suggested = (): Layout => ({ order: [...DEFAULT_ORDER], hidden: [...DEFAULT_HIDDEN], sizes: {}, stacks: [] });
  const isSuggested = $derived.by(() => {
    if (wparams.empty === '1') return false;
    const want = DEFAULT_ORDER.filter((id) => !DEFAULT_HIDDEN.includes(id) && available(id));
    const sizedDefault = (id: string) => !sizes[id] || sizes[id] === sizesOf(widgetById.get(id)!)[0];
    return want.length === visible.length && want.every((id, i) => visible[i] === id && sizedDefault(id)) && !stacksRaw.some((s) => s.length > 1);
  });
  /** one tap back to the suggested layout, with Undo (it can replace a lot of arranging) */
  function useSuggested() {
    const prev = current();
    haptic('success');
    settings.set('widgets', suggested());
    addOpen = false;
    editing = false;
    say('Suggested layout restored');
    toast.show('Restored Suggested Layout', {
      icon: 'wand',
      duration: 6000,
      action: {
        label: 'Undo',
        run: () => {
          settings.set('widgets', prev);
          haptic('select');
          say('Previous layout restored');
        },
      },
    });
  }

  // ------------------------------------------------------------------ stacks
  function stackWithNext(key: string) {
    const i = slots.findIndex((s) => s.key === key);
    const a = slots[i];
    const b = slots[i + 1];
    if (!a || !b) return;
    const merged = [...a.ids, ...b.ids];
    haptic('medium');
    commit({ stacks: [...stacksRaw.filter((s) => !s.some((x) => merged.includes(x))), merged] });
    say(`Stacked ${merged.map((x) => widgetById.get(x)!.title).join(' and ')}`);
  }
  function unstack(id: string) {
    haptic('light');
    commit({ stacks: stacksRaw.filter((s) => !s.includes(id)) });
    say('Stack split');
  }
  function removeFromStack(id: string) {
    haptic('light');
    commit({ stacks: stacksRaw.map((s) => s.filter((x) => x !== id)).filter((s) => s.length > 1) });
  }

  const stackEls: Record<string, HTMLDivElement> = {};
  let stackIdx = $state<Record<string, number>>({});
  let touchedAt: Record<string, number> = {};
  function onStackScroll(key: string) {
    const el = stackEls[key];
    if (!el) return;
    const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
    if (stackIdx[key] !== i) {
      stackIdx[key] = i;
      haptic('tick');
    }
  }
  function goStack(key: string, i: number, smooth = true) {
    const el = stackEls[key];
    if (!el) return;
    el.scrollTo({ left: i * el.clientWidth, behavior: smooth && !settings.reducedMotion ? 'smooth' : 'auto' });
  }
  // smart rotate: surface what matters (an event starting soon, something playing), otherwise rotate
  const calT = topic<CalendarTopic>('calendar');
  const mediaT = topic<MediaState>('media');
  function smartPick(ids: string[]): string | null {
    const now = Date.now();
    if (ids.includes('calendar') && calT.value?.events.some((e) => !e.all_day && e.start_ms - now < 30 * 60e3 && e.end_ms > now)) return 'calendar';
    if (ids.includes('media') && (mediaT.value as { playing?: boolean } | undefined)?.playing) return 'media';
    return null;
  }
  $effect(() => {
    if (editing) return;
    const t = setInterval(() => {
      if (settings.reducedMotion || document.hidden) return;
      for (const s of slots) {
        if (s.ids.length < 2 || Date.now() - (touchedAt[s.key] ?? 0) < 20_000) continue;
        const cur = stackIdx[s.key] ?? 0;
        const pick = smartPick(s.ids);
        const next = pick ? s.ids.indexOf(pick) : (cur + 1) % s.ids.length;
        if (next !== cur) goStack(s.key, next);
      }
    }, 10_000);
    return () => clearInterval(t);
  });

  // ------------------------------------------------------------------ AI context (long-press menu)
  // Visible text, walked node by node so adjacent lines don't run together ("a day.Design review").
  // textContent-based: while the context menu is open the widget is visibility:hidden (lifted copy shown).
  const wEls: Record<string, HTMLElement> = {};
  function widgetText(id: string) {
    const root = wEls[id];
    if (!root) return '';
    const parts: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        // decorative (aria-hidden) and non-visual nodes are skipped; screen-reader-only text is kept
        n.parentElement?.closest('style, script, [aria-hidden="true"]') && !n.parentElement?.closest('.sr-only')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      // units and punctuation stick to the value before them ("72" "°" → "72°")
      if (parts.length && /^[%°$€£.,:;!?)\]/]/.test(t)) parts[parts.length - 1] += t;
      else if (parts.length && /[($/]$/.test(parts[parts.length - 1])) parts[parts.length - 1] += t;
      else parts.push(t);
    }
    const s = parts.join('\n');
    return s.length > 320 ? s.slice(0, 317).trimEnd() + '…' : s;
  }
  // Compact copy of a live topic value: small enough to send, rich enough to reason about.
  function compact(v: unknown, depth = 0): unknown {
    if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.length > 140 ? v.slice(0, 137) + '…' : v;
    if (depth > 3) return undefined;
    if (Array.isArray(v)) return v.slice(0, 6).map((x) => compact(x, depth + 1));
    if (typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 24)) {
        if (/history|samples|series|points|_b64|art|icon|thumbnail/i.test(k)) continue;
        const c = compact(x, depth + 1);
        if (c !== undefined) o[k] = c;
      }
      return o;
    }
    return undefined;
  }
  function snapshot(id: string) {
    const w = widgetById.get(id)!;
    const live: Record<string, unknown> = {};
    for (const t of w.topics ?? []) {
      const v = topic(t).value;
      if (v != null) live[t] = compact(v);
    }
    return { shown: widgetText(id) || null, size: sizeOf(id), live, at: new Date().toISOString() };
  }
  function explain(id: string, question?: string) {
    const w = widgetById.get(id)!;
    overlays.openExplain({ title: w.title, topic: id, data: snapshot(id), followups: defaultFollowups(id) }, question);
  }

  function widgetMenu(id: string, slot: Slot): MenuItem[] {
    const w = widgetById.get(id)!;
    const sz = sizesOf(w);
    const i = slots.findIndex((s) => s.key === slot.key);
    const next = slots[i + 1];
    const items: MenuItem[] = [
      { label: 'Ask about this', icon: 'sparkle', run: () => explain(id, `What should I know about my ${w.title.toLowerCase()} right now?`) },
      { label: 'Explain', icon: 'info', run: () => explain(id) },
    ];
    if (sz.length > 1) for (const s of sz) items.push({ label: SIZE_LABEL[s], icon: s === 'small' ? 'minimize' : 'maximize', checked: sizeOf(id) === s, run: () => resize(id, s) });
    if (slot.ids.length > 1) {
      items.push({ label: 'Remove from Stack', icon: 'minus', run: () => removeFromStack(id) });
      items.push({ label: 'Split Stack', icon: 'apps', run: () => unstack(id) });
      // stacks rotate on their own; long-press a page to pull it out
    } else if (next && next.span === slot.span) {
      items.push({ label: `Stack with ${next.ids.length > 1 ? 'Stack' : widgetById.get(next.ids[0])!.title}`, icon: 'copy', run: () => stackWithNext(slot.key) });
    }
    if (id === 'toggles') items.push({ label: 'Edit Controls', icon: 'sliders', run: () => qcEditor.requested++ });
    items.push({ label: 'Edit Home Screen', icon: 'edit', run: startEditing });
    items.push({ label: 'Remove Widget', icon: 'minus', destructive: true, run: () => hide(id) });
    return items;
  }

  // ------------------------------------------------------------------ keyboard / VoiceOver reorder
  async function moveSlot(key: string, delta: number) {
    const keys = slots.map((s) => s.key);
    const i = keys.indexOf(key);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= keys.length) {
      haptic('warning');
      say(`${slotByKey.get(key)?.title} is already ${delta < 0 ? 'first' : 'last'}`);
      return;
    }
    keys.splice(i, 1);
    keys.splice(j, 0, key);
    saveSlots(keys);
    haptic('tick');
    say(`${slotByKey.get(key)?.title} moved to position ${j + 1} of ${keys.length}`);
    await tick();
    (document.querySelector(`[data-handle="${CSS.escape(key)}"]`) as HTMLElement | null)?.focus();
  }
  function handleKey(e: KeyboardEvent, key: string) {
    const d = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
    if (!d) return;
    e.preventDefault();
    void moveSlot(key, d);
  }

  // ------------------------------------------------------------------ drag to reorder
  let grid = $state<HTMLDivElement>();
  const els: Record<string, HTMLElement> = {};
  let drag = $state<{ id: string; x: number; y: number } | null>(null);
  let ptr = { x: 0, y: 0, gx: 0, gy: 0, pid: -1, armed: false, sx: 0, sy: 0, id: '' };
  let raf = 0;
  let scroller: HTMLElement | null = null;

  function gridPoint(cx: number, cy: number) {
    const r = grid!.getBoundingClientRect();
    return { x: cx - r.left, y: cy - r.top };
  }
  function place() {
    if (!drag || !grid) return;
    const el = els[drag.id];
    if (!el) return;
    const p = gridPoint(ptr.x, ptr.y);
    drag = { id: drag.id, x: p.x - ptr.gx - el.offsetLeft, y: p.y - ptr.gy - el.offsetTop };
  }
  function down(e: PointerEvent, key: string) {
    if (!editing || e.button > 0) return;
    const el = els[key];
    if (!el || !grid) return;
    const p = gridPoint(e.clientX, e.clientY);
    ptr = { x: e.clientX, y: e.clientY, gx: p.x - el.offsetLeft, gy: p.y - el.offsetTop, pid: e.pointerId, armed: false, sx: e.clientX, sy: e.clientY, id: key };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scroller = grid.closest('[data-page-scroller]');
  }
  async function move(e: PointerEvent) {
    if (e.pointerId !== ptr.pid) return;
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    if (!ptr.armed) {
      if (Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) < 6) return;
      ptr.armed = true;
      dragOrder = slots.map((s) => s.key);
      drag = { id: ptr.id, x: 0, y: 0 };
      haptic('light');
      loop();
    }
    await reorder();
  }
  async function reorder() {
    if (!drag || !dragOrder) return;
    const id = drag.id;
    for (const other of dragOrder) {
      if (other === id) continue;
      const r = els[other]?.getBoundingClientRect();
      if (!r) continue;
      // hit the middle 70% so neighbours of different sizes don't oscillate
      const ix = r.width * 0.15;
      const iy = r.height * 0.15;
      if (ptr.x > r.left + ix && ptr.x < r.right - ix && ptr.y > r.top + iy && ptr.y < r.bottom - iy) {
        const next = dragOrder.filter((v) => v !== id);
        next.splice(dragOrder.indexOf(other), 0, id);
        if (next.join() !== dragOrder.join()) {
          dragOrder = next;
          haptic('tick');
          await tick();
        }
        break;
      }
    }
    place();
  }
  function loop() {
    cancelAnimationFrame(raf);
    const stepFn = () => {
      if (!drag) return;
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const edge = 90;
        let v = 0;
        if (ptr.y < r.top + edge) v = -Math.ceil(((r.top + edge - ptr.y) / edge) * 14);
        else if (ptr.y > r.bottom - edge - 80) v = Math.ceil(((ptr.y - (r.bottom - edge - 80)) / edge) * 14);
        if (v) {
          scroller.scrollTop += v;
          void reorder();
        }
      }
      place();
      raf = requestAnimationFrame(stepFn);
    };
    raf = requestAnimationFrame(stepFn);
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== ptr.pid) return;
    ptr.pid = -1;
    cancelAnimationFrame(raf);
    if (drag && dragOrder) {
      const final = dragOrder;
      const key = drag.id;
      saveSlots(final);
      haptic('select');
      say(`${slotByKey.get(key)?.title} moved to position ${final.indexOf(key) + 1} of ${final.length}`);
    }
    drag = null;
    dragOrder = null;
  }

  // SpringBoard-style jiggle: every tile gets its own (stable) phase and a ±15% duration.
  function rnd(s: string, salt: number) {
    let h = 2166136261 ^ salt;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return ((h >>> 0) % 10000) / 10000;
  }
  const jiggle = (key: string) => {
    const dur = 0.34 * (0.85 + rnd(key, 7) * 0.3);
    return `--jd: ${dur.toFixed(3)}s; --d: ${(-rnd(key, 13) * dur).toFixed(3)}s; --dir: ${rnd(key, 29) > 0.5 ? 1 : -1}`;
  };

  // ------------------------------------------------------------------ header
  const sys = topic<SystemSample>('system');
  const greeting = $derived.by(() => {
    const h = new Date().getHours();
    return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  });
  let offline = $state(false);
  const isOff = $derived(offline || params.offline === '1');
  const conn = $derived.by(() => {
    if (isOff) return { tone: 'warn', label: 'Offline' };
    switch (hub.status) {
      case 'live':
        return { tone: 'good', label: 'Connected' };
      case 'reconnecting':
        return { tone: 'warn', label: 'Reconnecting…' };
      case 'offline':
        return { tone: 'bad', label: 'Offline' };
      default:
        return { tone: 'neutral', label: 'Connecting…' };
    }
  });
  // live uptime only while connected; offline the header says when the PC was last heard from instead
  const uptime = $derived(!isOff && sys.value?.uptime_s ? `${duration(sys.value.uptime_s, 1)} uptime` : null);
  const seenAt = $derived(lastSeenAt(params.offline === '1'));
  let clock = $state(Date.now());
  $effect(() => {
    if (!isOff) return;
    clock = Date.now();
    const t = setInterval(() => (clock = Date.now()), 15_000);
    return () => clearInterval(t);
  });
  const seen = $derived(isOff && seenAt ? `seen ${ago(seenAt, Math.max(clock, seenAt))}` : null);
  const pcName = $derived(computers.active?.name ?? session.info?.name ?? 'Your PC');

  // ------------------------------------------------------------------ add sheet
  let pick = $state<Record<string, WidgetSize>>({});
  let query = $state('');
  const addable = $derived(hiddenList.map((id) => widgetById.get(id)!));
  const found = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return addable;
    return addable.filter((w) => `${w.title} ${w.blurb ?? ''} ${w.id}`.toLowerCase().includes(q));
  });
  const SIZE_SHORT: Record<WidgetSize, string> = { small: 'S', medium: 'M', large: 'L' };
  /** S/M/L always read left to right, whatever order the widget lists its sizes in */
  const SIZE_ORDER: WidgetSize[] = ['small', 'medium', 'large'];
  $effect(() => {
    if (!addOpen) query = '';
  });
</script>

<Page title={greeting} compactTitle="Home" computerChip={false} onpull={() => overlays.openCommand('')} pullLabel="Pull to ask or search" class="home-page">
  {#snippet leading()}
    {#if editing}
      <Button round variant="gray" size="sm" icon="plus" label="Add widget" onclick={() => (addOpen = true)} />
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if editing}
      <Button variant="plain" onclick={stopEditing}><span class="done">Done</span></Button>
    {:else}
      <Button round variant="gray" size="sm" icon="search" label="Search or ask" haptic="tick" onclick={() => overlays.openCommand('')} />
      <Button variant="plain" onclick={startEditing}>Edit</Button>
    {/if}
  {/snippet}
  {#snippet header()}
    <p class="status" aria-label="{pcName}, {conn.label}{uptime ? `, ${uptime}` : ''}{seen ? `, ${seen}` : ''}">
      <span class="dot tone-{conn.tone}" aria-hidden="true"></span>
      <!-- the computer chip: opens the sidebar (switch / add / manage computers) -->
      <button class="pc" onclick={() => (haptic('tick'), (computers.drawer = true))} aria-label="{pcName}. Switch computer" aria-haspopup="dialog">
        <span class="pcn">{pcName}</span><Icon name="chevron-down" size={13} stroke={2.6} />
      </button>
      <span class="sep" aria-hidden="true">·</span>
      <span>{conn.label}</span>
      {#if uptime}<span class="sep" aria-hidden="true">·</span><span>{uptime}</span>{/if}
      {#if seen}<span class="sep" aria-hidden="true">·</span><span class="seen">{seen}</span>{/if}
    </p>
  {/snippet}

  <OfflineBanner force={params.offline === '1'} lastSeen={seenAt} bind:offline />

  {#if !editing}
    <PowerSchedulePill compact class="home-sched" onopen={() => nav.tab('control')} />
  {/if}

  <div class="sr-only" aria-live="assertive" role="status">{liveMsg}</div>

  <div
    class="grid"
    class:stagger={!entered}
    class:editing
    class:dragging={!!drag}
    class:dim={offline}
    bind:this={grid}
    role="list"
    aria-label="Widgets"
  >
    {#each shownSlots as slot, i (slot.key)}
      {@const stacked = slot.ids.length > 1}
      <div
        class="w {slot.span}"
        class:lifted={drag?.id === slot.key}
        role="listitem"
        aria-label={slot.title}
        bind:this={() => els[slot.key], (el) => (els[slot.key] = el)}
        style={drag?.id === slot.key ? `transform: translate3d(${drag.x}px, ${drag.y}px, 0) scale(1.03)` : ''}
        animate:flip={{ duration: drag?.id === slot.key || settings.reducedMotion ? 0 : 320, easing: (t) => 1 - Math.pow(1 - t, 3) }}
      >
        <div class="inner" style={jiggle(slot.key)}>
          {#if stacked}
            <div
              class="stack"
              role="group"
              aria-roledescription="widget stack"
              aria-label={slot.title}
              bind:this={() => stackEls[slot.key], (el) => (stackEls[slot.key] = el)}
              onscroll={() => onStackScroll(slot.key)}
              onpointerdown={() => (touchedAt[slot.key] = Date.now())}
            >
              {#each slot.ids as id, j (id)}
                {@const w = widgetById.get(id)!}
                <div class="spage" bind:this={() => wEls[id], (el) => (wEls[id] = el)} aria-hidden={(stackIdx[slot.key] ?? 0) !== j}>
                  <ContextMenu items={widgetMenu(id, slot)} title={w.title} disabled={editing}>
                    <w.component size={sizeOf(id)} params={wparams} />
                  </ContextMenu>
                </div>
              {/each}
            </div>
            <div class="dots" role="tablist" aria-label="Stack pages">
              {#each slot.ids as id, j (id)}
                <button
                  class="sd"
                  class:on={(stackIdx[slot.key] ?? 0) === j}
                  role="tab"
                  aria-selected={(stackIdx[slot.key] ?? 0) === j}
                  aria-label="Show {widgetById.get(id)!.title}"
                  onclick={() => {
                    touchedAt[slot.key] = Date.now();
                    goStack(slot.key, j);
                  }}
                ></button>
              {/each}
            </div>
          {:else}
            {@const id = slot.ids[0]}
            {@const w = widgetById.get(id)!}
            <div class="single" bind:this={() => wEls[id], (el) => (wEls[id] = el)}>
              <ContextMenu items={widgetMenu(id, slot)} title={w.title} disabled={editing}>
                <w.component size={sizeOf(id)} params={wparams} />
              </ContextMenu>
            </div>
          {/if}
        </div>
        {#if editing}
          <!-- pointer-only drag surface; keyboard / VoiceOver use the grip + Move buttons below -->
          <div
            class="shield"
            aria-hidden="true"
            onpointerdown={(e) => down(e, slot.key)}
            onpointermove={move}
            onpointerup={up}
            onpointercancel={up}
            transition:fade={{ duration: 120 }}
          ></div>
          <button
            class="minus"
            aria-label="Remove {stacked ? widgetById.get(slot.ids[stackIdx[slot.key] ?? 0])!.title : slot.title}"
            onclick={() => hide(slot.ids[stacked ? (stackIdx[slot.key] ?? 0) : 0])}
            transition:scale={{ duration: 220, start: 0.4 }}
          >
            <Icon name="minus" size={14} stroke={3} />
          </button>
          <button
            class="grip"
            data-handle={slot.key}
            aria-label="Reorder {slot.title}, position {i + 1} of {shownSlots.length}"
            aria-describedby="reorder-hint"
            onkeydown={(e) => handleKey(e, slot.key)}
            onclick={() => say(`${slot.title}, position ${i + 1} of ${shownSlots.length}. Use arrow keys or the Move buttons to reorder.`)}
            transition:scale={{ duration: 220, start: 0.4 }}
          >
            <Icon name="grip" size={14} stroke={2.5} />
          </button>
          <div class="movers">
            <button class="mv" aria-label="Move {slot.title} up" disabled={i === 0} onclick={() => moveSlot(slot.key, -1)}>
              <Icon name="chevron-up" size={14} stroke={2.6} />
            </button>
            <button class="mv" aria-label="Move {slot.title} down" disabled={i === shownSlots.length - 1} onclick={() => moveSlot(slot.key, 1)}>
              <Icon name="chevron-down" size={14} stroke={2.6} />
            </button>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  {#if editing}
    <div class="add" transition:fade={{ duration: 180 }}>
      <Button variant="tinted" full icon="plus" onclick={() => (addOpen = true)}>Add Widgets{addable.length ? ` (${addable.length})` : ''}</Button>
      <p class="hint" id="reorder-hint">
        Drag widgets to rearrange them, or focus <span class="mi"><Icon name="grip" size={9} stroke={3} /></span> and use the arrow keys. Tap
        <span class="mi"><Icon name="minus" size={9} stroke={3.5} /></span> to remove one. Long-press a widget to resize or stack it.
      </p>
    </div>
  {/if}

  {#if !visible.length && !editing}
    <div class="empty">
      <!-- composed illustration: a miniature Home — one wide widget over two squares, theme tokens only -->
      <div class="eart" aria-hidden="true">
        <span class="etile wide">
          <i class="edot" style:--t="var(--accent)"></i>
          <b class="eline w60"></b>
          <span class="ebars"><i style:--h="38%"></i><i style:--h="64%"></i><i style:--h="46%"></i><i style:--h="82%"></i><i style:--h="58%"></i><i style:--h="70%"></i></span>
        </span>
        <span class="etile">
          <i class="edot" style:--t="var(--good)"></i>
          <b class="ebig"></b>
          <b class="eline w50"></b>
        </span>
        <span class="etile">
          <i class="edot" style:--t="var(--warn)"></i>
          <span class="ering"></span>
        </span>
        <span class="eplus"><Icon name="plus" size={16} stroke={2.6} /></span>
      </div>
      <h2 class="etitle">No Widgets on Home</h2>
      <p class="ebody">Add widgets to see your PC at a glance — stats, media, the miner, your next event and more.</p>
      <div class="eacts">
        <Button variant="filled" icon="plus" onclick={() => (addOpen = true)}>Add Widgets</Button>
        <Button variant="gray" icon="wand" onclick={useSuggested}>Use Suggested Layout</Button>
      </div>
    </div>
  {/if}
</Page>

{#snippet suggestRow()}
  <div class="suggest">
    <span class="gico"><Icon name="wand" size={18} /></span>
    <div class="gt">
      <strong>Suggested Layout</strong>
      <span>{isSuggested ? 'Home is using it now.' : 'The recommended widgets, sizes and order — in one tap.'}</span>
    </div>
    <Button variant="tinted" size="sm" disabled={isSuggested} onclick={useSuggested}>{isSuggested ? 'In Use' : 'Use'}</Button>
  </div>
{/snippet}

<Sheet bind:open={addOpen} title="Add Widgets" detents={['large']}>
  {#if !addable.length}
    <EmptyState compact icon="check-circle" tone="good" title="Every widget is on Home" body="Remove one to see it here again." />
    {@render suggestRow()}
  {:else}
    <div class="gsearch">
      <SearchField bind:value={query} placeholder="Search Widgets" cancel={false} />
    </div>
    {#if !query.trim()}{@render suggestRow()}{/if}
    {#if !found.length}
      <EmptyState compact icon="search" title="No Results for “{query.trim()}”" body="Try a widget name like Battery or Network." />
    {/if}
    <div class="gallery">
      {#each found as w (w.id)}
        {@const sz = sizesOf(w)}
        {@const sel = pick[w.id] ?? sizeOf(w.id)}
        <section class="gi" aria-label={w.title}>
          <header class="gh">
            <span class="gico"><Icon name={w.icon} size={18} /></span>
            <div class="gt">
              <strong>{w.title}</strong>
              {#if w.blurb}<span>{w.blurb}</span>{/if}
            </div>
            {#if sz.length > 1}
              <div class="gsize">
                <Segmented
                  size="sm"
                  label="{w.title} size"
                  options={SIZE_ORDER.filter((s) => sz.includes(s)).map((s) => ({ value: s, label: SIZE_SHORT[s] }))}
                  value={sel}
                  onchange={(v) => {
                    haptic('select');
                    pick[w.id] = v;
                  }}
                />
              </div>
            {:else}
              <span class="gone" title="Available in one size">{SIZE_LABEL[sel]}</span>
            {/if}
          </header>
          <div class="pv {spanOf(sel)}" inert aria-hidden="true">
            {#key sel}
              <w.component size={sel} params={{ preview: '1' }} />
            {/key}
          </div>
          <Button variant="filled" full icon="plus" onclick={() => add(w.id, sel)}>Add {SIZE_LABEL[sel]} Widget</Button>
        </section>
      {/each}
    </div>
  {/if}
</Sheet>

<style>
  /* tighter large title: Home's greeting sits right under the nav row */
  :global(.home-page .large) {
    margin-top: -6px;
    padding-bottom: 0 !important;
  }
  :global(.home-page .pheader) {
    padding-bottom: 10px !important;
  }
  /* scheduled restart/shutdown Live Activity sits above the widgets */
  :global(.pill.home-sched) {
    margin: 0 0 12px;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 6px;
    /* 12px of invisible padding each way so the computer chip's 44pt hit area isn't clipped */
    margin: -11px 0 -12px;
    padding: 12px 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
  }
  .status .pc {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: var(--label);
    font-weight: var(--w-semibold);
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  /* 44pt hit area around the compact chip */
  .status .pc::after {
    content: '';
    position: absolute;
    inset: -12px -10px;
  }
  .status .pc:active {
    opacity: 0.5;
  }
  .status .pc :global(svg) {
    flex: none;
    color: var(--label-2);
  }
  .pcn {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sep {
    color: var(--label-3);
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--label-3);
  }
  .dot.tone-good {
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--good) 22%, transparent);
  }
  .dot.tone-warn {
    background: var(--warn);
  }
  .dot.tone-bad {
    background: var(--bad);
  }

  .grid {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-auto-flow: row dense;
    gap: var(--gap);
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .grid.dim .inner {
    opacity: 0.55;
    filter: saturate(0.6);
  }
  .w {
    position: relative;
    min-width: 0;
    grid-column: span 2;
  }
  .w.half {
    grid-column: span 1;
    aspect-ratio: 1;
  }
  .single,
  .spage {
    height: 100%;
  }
  .w.half .single > :global(.cm-host),
  .w.half .single > :global(.cm-host > .card),
  .w.half .single > :global(.card),
  .spage > :global(.cm-host),
  .spage > :global(.cm-host > .card) {
    height: 100%;
  }
  /* small widgets read like iOS widgets: the whole tile is the button, no chevron eating the title */
  .w.half :global(.card .chev) {
    display: none;
  }
  .inner {
    position: relative;
    height: 100%;
  }
  .w.lifted {
    z-index: 10;
    transition: none;
  }
  .w.lifted .inner {
    animation: none !important;
    filter: drop-shadow(0 14px 28px oklch(0 0 0 / 0.28));
  }

  /* stacks: swipe sideways, snap per widget; dots below */
  .stack {
    display: flex;
    height: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
    border-radius: var(--r-card);
    overscroll-behavior-x: contain;
  }
  .stack::-webkit-scrollbar {
    display: none;
  }
  .spage {
    flex: 0 0 100%;
    scroll-snap-align: start;
    scroll-snap-stop: always;
  }
  .dots {
    position: absolute;
    left: 50%;
    bottom: -11px;
    transform: translateX(-50%);
    display: flex;
    gap: 2px;
    z-index: 2;
  }
  .sd {
    position: relative;
    width: 12px;
    height: 10px;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
  }
  .sd::before {
    content: '';
    position: absolute;
    inset: 2.5px 3.5px;
    border-radius: 50%;
    background: var(--label-3);
    transition: background-color var(--dur-fast) var(--ease-out);
  }
  .sd.on::before {
    background: var(--label);
  }
  .sd::after {
    content: '';
    position: absolute;
    inset: -14px -4px;
  }

  /* jiggle: per-tile phase (--d) and ±15% duration (--jd) */
  .editing .inner {
    animation: jiggle var(--jd, 0.34s) ease-in-out infinite alternate;
    animation-delay: var(--d);
  }
  .editing .w.half .inner {
    animation-name: jiggle-small;
  }
  @keyframes jiggle {
    from {
      transform: rotate(calc(var(--dir) * -0.35deg));
    }
    to {
      transform: rotate(calc(var(--dir) * 0.35deg));
    }
  }
  @keyframes jiggle-small {
    from {
      transform: rotate(calc(var(--dir) * -1deg));
    }
    to {
      transform: rotate(calc(var(--dir) * 1deg));
    }
  }
  :global([data-motion='reduce']) .editing .inner {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .editing .inner {
      animation: none;
    }
    .grid {
      transition: none;
    }
  }
  .editing.dragging {
    touch-action: none;
  }

  .shield {
    position: absolute;
    inset: 0;
    z-index: 5;
    border-radius: var(--r-card);
    touch-action: none;
    cursor: grab;
  }
  .lifted .shield {
    cursor: grabbing;
  }
  .minus,
  .grip {
    position: absolute;
    z-index: 6;
    top: -7px;
    width: 26px;
    height: 26px;
    border: 0;
    padding: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--surface-3, var(--fill));
    box-shadow:
      0 0 0 0.5px var(--separator),
      0 2px 8px oklch(0 0 0 / 0.22);
    cursor: pointer;
  }
  .minus {
    left: -7px;
  }
  .grip {
    right: -7px;
    cursor: grab;
  }
  .minus::after,
  .grip::after {
    content: '';
    position: absolute;
    inset: -9px;
  }
  .minus:focus-visible,
  .grip:focus-visible,
  .mv:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* Move up/down: visually hidden until focused (VoiceOver swipes to them; keyboard tabs to them) */
  .movers {
    position: absolute;
    z-index: 7;
    right: 8px;
    bottom: 8px;
    display: flex;
    gap: 6px;
  }
  .mv {
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--surface-3, var(--fill));
    box-shadow: 0 2px 8px oklch(0 0 0 / 0.22);
    clip-path: inset(50%);
    opacity: 0;
  }
  .mv:focus-visible {
    clip-path: none;
    opacity: 1;
  }
  .mv:disabled {
    display: none;
  }

  .add {
    margin-top: var(--sp-6);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .hint {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    padding: 0 var(--sp-4);
    line-height: 1.45;
  }
  .mi {
    display: inline-grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: var(--fill);
    color: var(--label);
    vertical-align: -2px;
  }
  .done {
    font-weight: var(--w-semibold);
  }

  /* add sheet */
  .suggest {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: var(--sp-3) 0 var(--sp-4);
    margin-bottom: var(--sp-2);
    border-bottom: 0.5px solid var(--separator);
  }
  .suggest .gt span {
    line-height: 1.3;
  }

  /* empty Home */
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: var(--sp-8, 48px) var(--sp-4) var(--sp-6);
  }
  .eart {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    width: 148px;
    margin-bottom: var(--sp-5, 20px);
  }
  .etile {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 6px;
    aspect-ratio: 1;
    padding: 10px;
    border-radius: 14px;
    background: var(--fill);
    box-shadow: inset 0 0 0 0.5px var(--separator);
  }
  .etile.wide {
    grid-column: 1 / -1;
    aspect-ratio: auto;
    height: 64px;
  }
  .edot {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    background: var(--t);
  }
  .eline {
    height: 6px;
    border-radius: 3px;
    background: var(--fill-2, var(--separator));
  }
  .w60 {
    width: 60%;
  }
  .w50 {
    width: 50%;
  }
  .ebig {
    width: 70%;
    height: 14px;
    margin-top: auto;
    border-radius: 4px;
    background: var(--label-3);
    opacity: 0.55;
  }
  .ebars {
    position: absolute;
    right: 10px;
    bottom: 10px;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 34px;
  }
  .ebars i {
    width: 6px;
    height: var(--h);
    border-radius: 2px;
    background: color-mix(in oklch, var(--accent) 55%, transparent);
  }
  .ering {
    width: 30px;
    height: 30px;
    margin: auto 0 0 auto;
    border-radius: 50%;
    border: 4px solid var(--track, var(--separator));
    border-top-color: var(--warn);
    border-right-color: var(--warn);
    transform: rotate(-20deg);
  }
  .eplus {
    position: absolute;
    right: -10px;
    bottom: -10px;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--on-accent, #fff);
    background: var(--accent);
    box-shadow: 0 0 0 3px var(--bg);
  }
  .etitle {
    margin: 0;
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
  }
  .ebody {
    margin: 6px 0 0;
    max-width: 34ch;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
  .eacts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-3);
    margin-top: var(--sp-5, 20px);
  }
  .gallery {
    display: flex;
    flex-direction: column;
    gap: var(--sp-6);
    padding: var(--sp-2) 0 var(--sp-6);
  }
  .gi {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .gh {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .gico {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 15%, transparent);
  }
  .gt {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .gsize {
    flex: none;
    width: 104px;
  }
  .gone {
    flex: none;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .gsearch {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: var(--sp-1) 0 var(--sp-3);
    background: var(--bg-sheet);
  }
  .seen {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .gt strong {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .gt span {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .pv {
    pointer-events: none;
    align-self: center;
    width: 100%;
  }
  .pv.half {
    width: calc(50% - var(--gap) / 2);
    aspect-ratio: 1;
  }
  .pv.half > :global(.card) {
    height: 100%;
  }
</style>
