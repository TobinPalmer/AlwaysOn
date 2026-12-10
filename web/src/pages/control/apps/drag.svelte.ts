// Drag-a-window-onto-a-workspace session. The row starts it (thumbnail held, then moved); the page
// renders the ghost + a drop tray from this state. Drop targets are any element with
// `data-drop-ws="<workspace name>"` under the finger (the ghost has pointer-events: none), or
// `data-drop-mon="<monitor index>"` (the display mini-map / tray) when a monitor drop is wired.
import type { WindowInfo } from '$lib/types/desktop';
import { haptic } from '$lib/core/haptics';

export class WinDrag {
  w = $state<WindowInfo | null>(null);
  x = $state(0);
  y = $state(0);
  over = $state<string | null>(null);
  /** monitor index under the finger (data-drop-mon) */
  overMon = $state<number | null>(null);
  /** ghost size + grab offset */
  gw = 0;
  gh = 0;
  ox = 0;
  oy = 0;
  #drop: (w: WindowInfo, ws: string) => void;
  #dropMon?: (w: WindowInfo, monitor: number) => void;

  constructor(drop: (w: WindowInfo, ws: string) => void, dropMon?: (w: WindowInfo, monitor: number) => void) {
    this.#drop = drop;
    this.#dropMon = dropMon;
  }

  start(w: WindowInfo, e: PointerEvent, from: DOMRect) {
    this.w = w;
    this.gw = from.width * 1.5;
    this.gh = from.height * 1.5;
    this.ox = (e.clientX - from.left) * 1.5;
    this.oy = (e.clientY - from.top) * 1.5;
    this.x = e.clientX;
    this.y = e.clientY;
    this.over = null;
    this.overMon = null;
    addEventListener('pointermove', this.#move, { passive: true });
    addEventListener('pointerup', this.#end);
    addEventListener('pointercancel', this.#cancel);
    addEventListener('keydown', this.#key);
  }

  #move = (e: PointerEvent) => {
    if (!this.w) return;
    this.x = e.clientX;
    this.y = e.clientY;
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const el = hit?.closest<HTMLElement>('[data-drop-ws]');
    const ws = el?.dataset.dropWs ?? null;
    if (ws !== this.over) {
      this.over = ws;
      if (ws) haptic('select');
    }
    const m = this.#dropMon ? hit?.closest<HTMLElement>('[data-drop-mon]')?.dataset.dropMon : undefined;
    const mon = m != null ? Number(m) : null;
    if (mon !== this.overMon) {
      this.overMon = mon;
      if (mon != null) haptic('select');
    }
  };
  #end = () => {
    const { w, over, overMon } = this;
    this.#stop();
    if (w && over && over !== w.workspace) {
      haptic('success');
      this.#drop(w, over);
    } else if (w && overMon != null && this.#dropMon) {
      this.#dropMon(w, overMon);
    }
  };
  #cancel = () => this.#stop();
  #key = (e: KeyboardEvent) => e.key === 'Escape' && this.#stop();
  #stop() {
    this.w = null;
    this.over = null;
    this.overMon = null;
    removeEventListener('pointermove', this.#move);
    removeEventListener('pointerup', this.#end);
    removeEventListener('pointercancel', this.#cancel);
    removeEventListener('keydown', this.#key);
  }
}
