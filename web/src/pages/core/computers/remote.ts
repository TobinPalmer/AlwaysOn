// Remote actions on any paired computer (not only the one on screen), with the feedback the card
// menu and the Manage sheet share: haptics + one toast each.
import { computers, type Computer } from '$lib/core/computers.svelte.js';
import { ApiError } from '$lib/core/api';
import { haptic } from '$lib/core/haptics';
import { toast } from '$lib/core/toast.svelte.js';

function reason(e: unknown, c: Computer): string {
  const err = e as ApiError;
  if (err instanceof ApiError) {
    if (err.status === 501) return `${c.name} can’t do that.`;
    if (err.status === 403) return 'This phone isn’t allowed to do that.';
    if (err.code === 'timeout') return `${c.name} took too long to answer.`;
    if (err.message) return err.message;
  }
  return `Couldn’t reach ${c.name}.`;
}

/** `POST /find-pc`: it unmutes, speaks and flashes so you can find it in the house. */
export async function findComputer(c: Computer): Promise<boolean> {
  haptic('medium');
  try {
    const r = await computers.find(c.id);
    haptic('success');
    const how = [r.spoke && 'speaking', r.flashed && 'flashing its windows'].filter(Boolean).join(' and ');
    toast.success(`Playing a sound on ${c.name}`, { detail: how ? `It’s ${how} at full volume.` : 'It’s showing a notification.' });
    return true;
  } catch (e) {
    haptic('error');
    toast.error(`Couldn’t play a sound on ${c.name}`, { detail: reason(e, c) });
    return false;
  }
}

/** `POST /power/lock|sleep` right away. */
export async function powerComputer(c: Computer, action: 'lock' | 'sleep'): Promise<boolean> {
  haptic('medium');
  try {
    await computers.power(c.id, action);
    haptic('success');
    if (action === 'lock') toast.success(`Locked ${c.name}`, { icon: 'lock' });
    else {
      const relay = computers.wakeRelay(c);
      toast.success(`${c.name} is going to sleep`, { icon: 'moon', detail: relay ? `Wake it from here any time (via ${relay.name}).` : undefined });
    }
    return true;
  } catch (e) {
    haptic('error');
    toast.error(`Couldn’t ${action} ${c.name}`, { detail: reason(e, c) });
    return false;
  }
}
