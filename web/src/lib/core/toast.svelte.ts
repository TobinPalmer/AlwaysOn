// Toasts / undo snackbars. Rendered by <Toaster/> (mounted once in App.svelte).
//
//   toast.show('Copied')                                   // quiet confirmation
//   toast.success('Miner started')
//   toast.error(err)                                       // ApiError or string
//   toast.undo('Process killed', () => restore())          // 5 s undo window

import type { IconName } from '$lib/ui/icons';
import { ApiError } from './api';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  id: number;
  message: string;
  detail?: string;
  kind: ToastKind;
  icon?: IconName;
  action?: { label: string; run: () => void };
  duration: number;
  createdAt: number;
}

type ToastInput = Partial<Omit<Toast, 'id' | 'createdAt' | 'message'>>;

let nextId = 1;

class Toasts {
  items = $state<Toast[]>([]);
  #timers = new Map<number, ReturnType<typeof setTimeout>>();

  show(message: string, opts: ToastInput = {}): number {
    const t: Toast = { id: nextId++, message, kind: 'info', duration: 3200, createdAt: Date.now(), ...opts };
    // collapse identical messages; keep at most 3
    this.items = [...this.items.filter((x) => x.message !== message), t].slice(-3);
    this.#schedule(t);
    return t.id;
  }

  success(message: string, opts: ToastInput = {}) {
    return this.show(message, { kind: 'success', icon: 'check-circle', ...opts });
  }

  warning(message: string, opts: ToastInput = {}) {
    return this.show(message, { kind: 'warning', icon: 'warning', ...opts });
  }

  error(err: unknown, opts: ToastInput = {}) {
    const message =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : typeof err === 'string' ? err : 'Something went wrong';
    return this.show(message, { kind: 'error', icon: 'error', duration: 4500, ...opts });
  }

  undo(message: string, onUndo: () => void, opts: ToastInput = {}) {
    let id = 0;
    id = this.show(message, {
      duration: 5000,
      ...opts,
      action: {
        label: 'Undo',
        run: () => {
          onUndo();
          this.dismiss(id);
        },
      },
    });
    return id;
  }

  dismiss(id: number) {
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    this.items = this.items.filter((t) => t.id !== id);
  }

  /** Pause auto-dismiss (finger on the toast). */
  hold(id: number) {
    clearTimeout(this.#timers.get(id));
  }

  release(id: number) {
    const t = this.items.find((x) => x.id === id);
    if (t) this.#schedule({ ...t, duration: 2000 });
  }

  #schedule(t: Toast) {
    clearTimeout(this.#timers.get(t.id));
    this.#timers.set(
      t.id,
      setTimeout(() => this.dismiss(t.id), t.duration),
    );
  }
}

export const toast = new Toasts();
