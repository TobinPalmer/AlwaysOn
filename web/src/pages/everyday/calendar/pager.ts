// Horizontal pager for the week strip / month grid: the node is the viewport, its first child the track
// holding three pages [previous, current, next]. Drag follows the finger (rubber-banded vertically by
// the browser's pan-y), release springs to the neighbour (velocity aware) and calls `onpage(±1)` inside
// flushSync so the track can snap back to the centre page without a flash. Two-finger pinch reports
// `onpinch('out' | 'in')`. Programmatic jumps call `slideIn(dir)` for a short spring from the side.
import { flushSync } from 'svelte';
import { spring, VelocityTracker, SPRINGS } from '$lib/core/motion';
import { haptic } from '$lib/core/haptics';

export interface PagerOptions {
  onpage: (delta: -1 | 1) => void;
  onpinch?: (dir: 'out' | 'in') => void;
}

export function pager(node: HTMLElement, initial: PagerOptions) {
  let opts = initial;
  const track = node.firstElementChild as HTMLElement;
  let x = 0;
  let anim: { cancel: () => { value: number; velocity: number } } | null = null;
  const vt = new VelocityTracker();
  const pts = new Map<number, { x: number; y: number }>();
  let pinch0 = 0;
  let pinched = false;
  let start = { x: 0, y: 0, base: 0 };
  let axis: 'x' | 'y' | null = null;
  let id: number | null = null;

  const set = (v: number) => {
    x = v;
    track.style.transform = v ? `translate3d(calc(-100% + ${v}px),0,0)` : '';
  };
  const dist = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  function settle(to: number, velocity = 0, done?: () => void) {
    anim?.cancel();
    anim = spring({
      from: x,
      to,
      velocity,
      ...SPRINGS.snappy,
      onUpdate: (v) => set(v),
      onDone: () => {
        anim = null;
        done?.();
      },
    });
  }

  function commit(delta: -1 | 1, velocity: number) {
    haptic('select');
    const w = node.clientWidth;
    settle(-delta * w, velocity, () => {
      flushSync(() => opts.onpage(delta));
      set(0);
    });
  }

  function down(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && opts.onpinch) {
      pinch0 = dist();
      pinched = false;
      if (axis === 'x') settle(0);
      axis = 'y'; // stop paging while pinching
      return;
    }
    if (pts.size > 1) return;
    id = e.pointerId;
    if (anim) {
      // catch the page mid-flight
      const s = anim.cancel();
      anim = null;
      x = s.value;
    }
    start = { x: e.clientX, y: e.clientY, base: x };
    axis = x ? 'x' : null;
    vt.reset();
    vt.add(e.clientX, e.clientY);
  }

  function move(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && opts.onpinch && pinch0 && !pinched) {
      const r = dist() / pinch0;
      if (r > 1.35 || r < 0.7) {
        pinched = true;
        haptic('select');
        opts.onpinch(r > 1 ? 'out' : 'in');
      }
      return;
    }
    if (e.pointerId !== id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axis === 'x') node.setPointerCapture?.(e.pointerId);
    }
    if (axis !== 'x') return;
    vt.add(e.clientX, e.clientY);
    set(start.base + dx);
  }

  function up(e: PointerEvent) {
    pts.delete(e.pointerId);
    if (pts.size === 0) pinch0 = 0;
    if (e.pointerId !== id) return;
    id = null;
    if (axis !== 'x') {
      axis = null;
      return;
    }
    axis = null;
    const v = vt.velocity.x;
    const w = node.clientWidth;
    if (x < -w * 0.22 || (v < -380 && x < 0)) commit(1, v);
    else if (x > w * 0.22 || (v > 380 && x > 0)) commit(-1, v);
    else settle(0, v);
  }

  // a horizontal drag must not also "click" the day under the finger
  function click(e: MouseEvent) {
    if (Math.abs(x) > 4 || (start.base === 0 && Math.abs(e.clientX - start.x) > 8)) {
      e.stopPropagation();
      e.preventDefault();
    }
  }

  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', up);
  node.addEventListener('pointercancel', up);
  node.addEventListener('click', click, true);

  return {
    update(o: PagerOptions) {
      opts = o;
    },
    destroy() {
      anim?.cancel();
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      node.removeEventListener('click', click, true);
    },
  };
}

/** Spring a freshly rendered page in from one side (programmatic jumps: Today, month taps). */
export function slideIn(node: HTMLElement | undefined, dir: -1 | 1) {
  const track = node?.firstElementChild as HTMLElement | null | undefined;
  if (!node || !track) return;
  const w = node.clientWidth * 0.35 * dir;
  track.style.opacity = '0.4';
  spring({
    from: w,
    to: 0,
    ...SPRINGS.snappy,
    onUpdate: (v) => {
      track.style.transform = v ? `translate3d(calc(-100% + ${v}px),0,0)` : '';
      track.style.opacity = String(1 - (Math.abs(v) / Math.abs(w || 1)) * 0.6);
    },
    onDone: () => {
      track.style.transform = '';
      track.style.opacity = '';
    },
  });
}
