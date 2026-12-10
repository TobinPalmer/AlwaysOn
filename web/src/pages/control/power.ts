// Power page metadata: labels, icons, tones and copy for every PowerOp, plus schedule presets.
import type { IconName } from '$lib/ui/icons';
import type { PowerOp } from '$lib/types/system';

export interface OpMeta {
  op: PowerOp;
  label: string;
  /** compact label for segmented controls */
  short: string;
  icon: IconName;
  tone: 'accent' | 'cool' | 'warn' | 'bad' | 'neutral';
  /** runs on tap (harmless + reversible) */
  instant: boolean;
  /** closes apps / ends the session */
  danger: boolean;
  schedulable: boolean;
  warning: string;
  /** one-line hint under the tile label */
  blurb: string;
  done: string;
}

const m = (o: OpMeta) => o;

/** Display order: instant first, then guarded. */
export const OPS: Record<PowerOp, OpMeta> = {
  lock: m({ op: 'lock', label: 'Lock', blurb: 'Instantly', short: 'Lock', icon: 'lock', tone: 'accent', instant: true, danger: false, schedulable: false, warning: '', done: 'PC locked' }),
  display_off: m({ op: 'display_off', label: 'Display Off', blurb: 'Screen sleeps', short: 'Display', icon: 'screen', tone: 'neutral', instant: true, danger: false, schedulable: false, warning: '', done: 'Display turned off' }),
  sleep: m({
    op: 'sleep', label: 'Sleep', blurb: 'Low power, wakes fast', short: 'Sleep', icon: 'sleep', tone: 'cool', instant: false, danger: false, schedulable: true,
    warning: 'The PC will sleep and AlwaysOn will disconnect until it wakes. Mining and downloads pause.',
    done: 'Going to sleep…',
  }),
  hibernate: m({
    op: 'hibernate', label: 'Hibernate', blurb: 'Save session, power off', short: 'Hibernate', icon: 'moon', tone: 'cool', instant: false, danger: false, schedulable: true,
    warning: 'Your session is saved to disk and the PC powers off. You’ll need to press the power button to resume.',
    done: 'Hibernating…',
  }),
  restart: m({
    op: 'restart', label: 'Restart', blurb: 'Closes every app', short: 'Restart', icon: 'restart', tone: 'warn', instant: false, danger: true, schedulable: true,
    warning: 'All apps will close. Unsaved work may be lost. AlwaysOn reconnects when Windows is back.',
    done: 'Restarting…',
  }),
  shutdown: m({
    op: 'shutdown', label: 'Shut Down', blurb: 'Turn the PC off', short: 'Shut Down', icon: 'power', tone: 'bad', instant: false, danger: true, schedulable: true,
    warning: 'All apps will close and the PC will turn off. You won’t be able to wake it from your phone.',
    done: 'Shutting down…',
  }),
  logout: m({
    op: 'logout', label: 'Sign Out', blurb: 'End the session', short: 'Sign Out', icon: 'user', tone: 'warn', instant: false, danger: true, schedulable: false,
    warning: 'Your Windows session ends and every app closes. Unsaved work may be lost.',
    done: 'Signing out…',
  }),
};

export const DELAYS = [
  { min: 15, label: '15 min' },
  { min: 30, label: '30 min' },
  { min: 60, label: '1 hour' },
  { min: 120, label: '2 hours' },
  { min: 180, label: '3 hours' },
  { min: 480, label: '8 hours' },
];
