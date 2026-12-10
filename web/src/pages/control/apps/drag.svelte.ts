// Drag-a-window-onto-a-workspace session. The row starts it (thumbnail held, then moved); the page
// renders the ghost + a drop tray from this state. Drop targets are any element with
// `data-drop-ws="<workspace name>"` under the finger (the ghost has pointer-events: none).
import type { WindowInfo } from '$lib/types/desktop';
import { haptic } from '$lib/core/haptics';

export class WinDrag {
  w = $state<WindowInfo | null>(null);
  x = $state(0);
  y = $state(0);
  over = $state<string | null>(null);
  /** ghost size + grab offset */
  gw = 0;
  gh = 0;
  ox = 0;
  oy = 0;
  #drop: (w: WindowInfo, ws: string) => void;

  constructor(drop: (w: WindowInfo, ws: string) => void) {
    this.#drop = drop;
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
    addEventListener('pointermove', this.#move, { passive: true });
    addEventListener('pointerup', this.#end);
    addEventListener('pointercancel', this.#cancel);
    addEventListener('keydown', this.#key);
  }

  #move = (e: PointerEvent) => {
    if (!this.w) return;
    this.x = e.clientX;
    this.y = e.clientY;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-drop-ws]');
    const ws = el?.dataset.dropWs ?? null;
    if (ws !== this.over) {
      this.over = ws;
      if (ws) haptic('select');
    }
  };
  #end = () => {
    const { w, over } = this;
    this.#stop();
    if (w && over && over !== w.workspace) {
      haptic('success');
      this.#drop(w, over);
    }
  };
  #cancel = () => this.#stop();
  #key = (e: KeyboardEvent) => e.key === 'Escape' && this.#stop();
  #stop() {
    this.w = null;
    this.over = null;
    removeEventListener('pointermove', this.#move);
    removeEventListener('pointerup', this.#end);
    removeEventListener('pointercancel', this.#cancel);
    removeEventListener('keydown', this.#key);
  }
}
