<!--
  Toast stack (mounted once in App). Bottom, above the tab bar. Finger on a toast pauses it;
  swipe it down or sideways to dismiss. Undo toasts show an action button.
-->
<script lang="ts">
  import { toast, type Toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import Icon from './Icon.svelte';

  let { tabbar = true }: { tabbar?: boolean } = $props();
  const drag = $state<Record<number, { x: number; y: number }>>({});
  let start: { id: number; x: number; y: number; pid: number } | null = null;

  function down(t: Toast, e: PointerEvent) {
    if ((e.target as HTMLElement).closest('button')) return;
    start = { id: t.id, x: e.clientX, y: e.clientY, pid: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    toast.hold(t.id);
  }
  function move(e: PointerEvent) {
    if (!start || e.pointerId !== start.pid) return;
    const dx = e.clientX - start.x;
    const dy = Math.max(-8, e.clientY - start.y);
    drag[start.id] = { x: dx, y: dy };
  }
  function up(e: PointerEvent) {
    if (!start || e.pointerId !== start.pid) return;
    const d = drag[start.id];
    const id = start.id;
    start = null;
    if (d && (Math.abs(d.x) > 90 || d.y > 40)) {
      drag[id] = { x: d.x * 3, y: d.y > 40 ? 160 : d.y };
      setTimeout(() => {
        toast.dismiss(id);
        delete drag[id];
      }, 180);
    } else {
      delete drag[id];
      toast.release(id);
    }
  }

  const ICON_FOR = { info: 'info', success: 'check-circle', warning: 'warning', error: 'error' } as const;
</script>

<div class="toaster" class:above-tabbar={tabbar} aria-live="polite" aria-atomic="false">
  {#each toast.items as t, i (t.id)}
    {@const d = drag[t.id]}
    {@const depth = toast.items.length - 1 - i}
    <div
      class="toast material kind-{t.kind}"
      class:dragging={!!d}
      role={t.kind === 'error' ? 'alert' : 'status'}
      style="--depth:{depth};{d ? `transform:translate(${d.x}px, ${d.y}px);opacity:${Math.max(0, 1 - Math.abs(d.x) / 260 - Math.max(0, d.y) / 160)}` : ''}"
      onpointerdown={(e) => down(t, e)}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
    >
      <span class="ic"><Icon name={t.icon ?? ICON_FOR[t.kind]} size={20} stroke={2} /></span>
      <span class="msg">
        <span class="m">{t.message}</span>
        {#if t.detail}<span class="d">{t.detail}</span>{/if}
      </span>
      {#if t.action}
        <button
          class="act"
          onclick={() => {
            haptic('select');
            t.action!.run();
          }}>{t.action.label}</button
        >
      {/if}
    </div>
  {/each}
</div>

<style>
  .toaster {
    position: fixed;
    left: var(--margin);
    right: var(--margin-r);
    bottom: calc(var(--safe-bottom) + 16px);
    z-index: var(--z-toast);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }
  .toaster.above-tabbar {
    bottom: calc(var(--tabbar-h) + var(--tabbar-bottom) + 12px);
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 10px;
    width: min(100%, 420px);
    min-height: 52px;
    padding: 8px 8px 8px 14px;
    border-radius: 18px;
    box-shadow: var(--shadow-float);
    touch-action: none;
    animation: toast-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
    transition:
      transform var(--dur-spring-snappy) var(--spring-snappy),
      opacity var(--dur-ui) var(--ease-out);
  }
  .toast.dragging {
    transition: none;
  }
  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateY(calc(24px * var(--dur-move))) scale(calc(1 - 0.06 * var(--dur-move)));
    }
  }
  .ic {
    display: grid;
    place-items: center;
    color: var(--label-2);
    flex-shrink: 0;
  }
  .kind-success .ic { color: var(--good); }
  .kind-warning .ic { color: var(--warn); }
  .kind-error .ic { color: var(--bad); }
  .msg {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: 4px 0;
  }
  .m {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    line-height: 1.3;
  }
  .d {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .act {
    flex-shrink: 0;
    height: 36px;
    padding: 0 14px;
    border-radius: 12px;
    background: var(--fill);
    color: var(--accent);
    font-weight: var(--w-semibold);
    font-size: var(--fs-subhead);
  }
  .act:active {
    background: var(--fill-2);
  }
</style>
