// Pointer-driven drag-to-reorder for lists and grids (same feel as the Home widget editor):
// press a handle, move past a small slop, the item lifts and follows the finger, neighbours
// flow around it (pair with `animate:flip`), the scroller auto-scrolls near its edges.
//
//   const r = new Reorder({ commit: (ids) => save(ids) });
//   {#each r.view(ids) as id (id)} <div bind:this={r.els[id]} style={r.style(id)} animate:flip>
//     <span onpointerdown={(e) => r.down(e, id, ids)} onpointermove={r.move} onpointerup={r.up} onpointercancel={r.up}>

import { tick } from 'svelte';
import { haptic } from '$lib/core/haptics';

export class Reorder {
  order = $state<string[] | null>(null);
  drag = $state<{ id: string; x: number; y: number } | null>(null);
  els: Record<string, HTMLElement> = {};
  #ptr = { x: 0, y: 0, pid: -1, armed: false, sx: 0, sy: 0, id: '', ox: 0, oy: 0 };
  #ids: string[] = [];
  #raf = 0;
  #scroller: HTMLElement | null = null;
  #commit: (ids: string[]) => void;
  #slop: number;

  constructor(o: { commit: (ids: string[]) => void; slop?: number }) {
    this.#commit = o.commit;
    this.#slop = o.slop ?? 6;
  }

  view(ids: string[]) {
    return this.order ?? ids;
  }

  style(id: string) {
    const d = this.drag;
    return d?.id === id ? `transform: translate3d(${d.x}px, ${d.y}px, 0) scale(1.03); z-index: 5; position: relative;` : '';
  }

  down = (e: PointerEvent, id: string, ids: string[]) => {
    if (e.button > 0) return;
    const el = this.els[id];
    if (!el) return;
    e.preventDefault();
    this.#ids = ids;
    this.#ptr = { x: e.clientX, y: e.clientY, pid: e.pointerId, armed: false, sx: e.clientX, sy: e.clientY, id, ox: 0, oy: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.#scroller = el.closest('[data-page-scroller]') ?? el.closest('.content');
  };

  move = async (e: PointerEvent) => {
    const p = this.#ptr;
    if (e.pointerId !== p.pid) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (!p.armed) {
      if (Math.hypot(p.x - p.sx, p.y - p.sy) < this.#slop) return;
      p.armed = true;
      this.order = [...this.#ids];
      this.drag = { id: p.id, x: 0, y: 0 };
      haptic('light');
      this.#loop();
    }
    await this.#reorder();
  };

  up = (e: PointerEvent) => {
    if (e.pointerId !== this.#ptr.pid) return;
    this.#ptr.pid = -1;
    cancelAnimationFrame(this.#raf);
    const final = this.order;
    const changed = final && final.join() !== this.#ids.join();
    this.drag = null;
    this.order = null;
    if (final && changed) {
      haptic('select');
      this.#commit(final);
    }
  };

  /** Keyboard / a11y fallback: move an item by ±1. */
  nudge(ids: string[], id: string, dir: -1 | 1) {
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j], next[i]];
    haptic('tick');
    this.#commit(next);
  }

  // the lifted element's natural position moves as the order changes; keep it under the finger
  #place() {
    const d = this.drag;
    if (!d) return;
    const el = this.els[d.id];
    if (!el) return;
    const p = this.#ptr;
    // measure the untransformed rect by removing our own transform from it
    const r = el.getBoundingClientRect();
    const baseX = r.left - d.x;
    const baseY = r.top - d.y;
    if (!p.ox && !p.oy) {
      p.ox = p.sx - baseX;
      p.oy = p.sy - baseY;
    }
    // scale(1.03) is applied around the centre; ignore it (it's tiny) for positioning
    this.drag = { id: d.id, x: p.x - p.ox - baseX, y: p.y - p.oy - baseY };
  }

  async #reorder() {
    const d = this.drag;
    const order = this.order;
    if (!d || !order) return;
    const p = this.#ptr;
    for (const other of order) {
      if (other === d.id) continue;
      const r = this.els[other]?.getBoundingClientRect();
      if (!r) continue;
      const ix = r.width * 0.15;
      const iy = r.height * 0.2;
      if (p.x > r.left + ix && p.x < r.right - ix && p.y > r.top + iy && p.y < r.bottom - iy) {
        const next = order.filter((v) => v !== d.id);
        next.splice(order.indexOf(other), 0, d.id);
        if (next.join() !== order.join()) {
          this.order = next;
          haptic('tick');
          await tick();
        }
        break;
      }
    }
    this.#place();
  }

  #loop() {
    cancelAnimationFrame(this.#raf);
    const step = () => {
      if (!this.drag) return;
      const sc = this.#scroller;
      if (sc) {
        const r = sc.getBoundingClientRect();
        const edge = 80;
        let v = 0;
        if (this.#ptr.y < r.top + edge) v = -Math.ceil(((r.top + edge - this.#ptr.y) / edge) * 12);
        else if (this.#ptr.y > r.bottom - edge) v = Math.ceil(((this.#ptr.y - (r.bottom - edge)) / edge) * 12);
        if (v) {
          sc.scrollTop += v;
          void this.#reorder();
        }
      }
      this.#place();
      this.#raf = requestAnimationFrame(step);
    };
    this.#raf = requestAnimationFrame(step);
  }
}
