// Per-phone Calendar preferences: hidden calendars (filtered client-side) and colours picked here that
// the agent couldn't store (older agents without PATCH /calendar/sources).
interface CalPrefs {
  /** source keys (id ?? name) whose events are hidden on this phone */
  hidden: string[];
  /** source key → colour chosen on this phone, until the agent reports the same colour */
  colors: Record<string, string>;
}

const KEY = 'ao.everyday.calendar';

function load(): CalPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<CalPrefs>;
    return {
      hidden: Array.isArray(v.hidden) ? v.hidden.filter((x) => typeof x === 'string') : [],
      colors: v.colors && typeof v.colors === 'object' ? v.colors : {},
    };
  } catch {
    return { hidden: [], colors: {} };
  }
}

export const calPrefs = $state<CalPrefs>(load());

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(calPrefs));
  } catch {
    /* private mode */
  }
}

export const isHidden = (key: string) => calPrefs.hidden.includes(key);

export function setHidden(key: string, hide: boolean) {
  calPrefs.hidden = hide ? [...new Set([...calPrefs.hidden, key])] : calPrefs.hidden.filter((k) => k !== key);
  save();
}

export function setColor(key: string, color: string | null) {
  const next = { ...calPrefs.colors };
  if (color) next[key] = color;
  else delete next[key];
  calPrefs.colors = next;
  save();
}

/** forget everything about a removed source */
export function forget(key: string) {
  calPrefs.hidden = calPrefs.hidden.filter((k) => k !== key);
  const next = { ...calPrefs.colors };
  delete next[key];
  calPrefs.colors = next;
  save();
}
