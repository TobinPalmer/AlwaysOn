// Long-run completion notices. Watches the live job list: when a run that took longer than LONG_MS ends,
// tell the user — a system notification when the page is in the background (through the service worker
// when there is one, so it works from the home-screen app), and a toast with "Show" when they come back
// or are looking at something else.
import { toast } from '$lib/core/toast.svelte.js';
import { haptic } from '$lib/core/haptics';
import type { ShellJob } from '$lib/types/extras';
import { STATUS, duration, statusText } from '../term';

export const LONG_MS = 10_000;

export type Perm = NotificationPermission | 'unsupported';
export const notifyPerm = (): Perm => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

export async function askNotify(): Promise<Perm> {
  if (typeof Notification === 'undefined') return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

async function systemNotify(title: string, body: string, tag: string, url: string) {
  if (notifyPerm() !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.showNotification(title, { body, tag, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url } });
      return true;
    }
    const n = new Notification(title, { body, tag });
    n.onclick = () => {
      window.focus();
      location.hash = url.slice(url.indexOf('#'));
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

export class JobWatcher {
  #seen = new Map<string, ShellJob['status']>();
  #queued: ShellJob[] = [];
  #primed = false;
  constructor(
    private open: (id: string) => void,
    private viewing: (id: string) => boolean,
  ) {}

  /** call with each new job list */
  update(jobs: ShellJob[] | null) {
    if (!jobs) return;
    for (const j of jobs) {
      const before = this.#seen.get(j.id);
      this.#seen.set(j.id, j.status);
      if (!this.#primed || before !== 'running' || j.status === 'running') continue;
      if ((j.ended_ms ?? Date.now()) - j.started_ms < LONG_MS) continue;
      this.#finished(j);
    }
    this.#primed = true;
  }

  #finished(j: ShellJob) {
    const ok = j.status === 'success';
    const title = ok ? 'Command finished' : `Command ${STATUS[j.status].label.toLowerCase()}`;
    const body = `${j.command.length > 60 ? j.command.slice(0, 59) + '…' : j.command}\n${statusText(j)} after ${duration((j.ended_ms ?? Date.now()) - j.started_ms)}`;
    if (document.visibilityState === 'hidden') {
      systemNotify(title, body, `shell-${j.id}`, `${location.origin}${location.pathname}#/terminal?job=${encodeURIComponent(j.id)}`);
      this.#queued.push(j);
    } else if (!this.viewing(j.id)) this.#toast(j);
  }

  /** page became visible again: show what finished meanwhile */
  flush() {
    const q = this.#queued.splice(0);
    if (q.length === 1) this.#toast(q[0]);
    else if (q.length > 1) toast.show(`${q.length} commands finished while you were away`, { icon: 'bell' });
  }

  #toast(j: ShellJob) {
    const ok = j.status === 'success';
    const msg = `${ok ? 'Finished' : STATUS[j.status].label}: ${j.command.length > 32 ? j.command.slice(0, 31) + '…' : j.command}`;
    const opts = { icon: 'terminal' as const, detail: `${statusText(j)} · ${duration((j.ended_ms ?? Date.now()) - j.started_ms)}`, action: { label: 'Show', run: () => this.open(j.id) } };
    haptic(ok ? 'success' : 'error');
    if (ok) toast.success(msg, opts);
    else toast.error(msg, opts);
  }
}
