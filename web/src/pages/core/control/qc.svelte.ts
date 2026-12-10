// The user's pick of Quick Controls for Home's widget: 4 for the small size, 8 for medium.
// Persisted per device in localStorage (a layout preference, like the widget sizes themselves).
import { QC_COUNT, QC_DEFAULT, isQc, type QcId, type QcSize } from './tiles';

const KEY = 'ao.quickControls';

function load(): Record<QcSize, QcId[]> {
  const out = { small: [...QC_DEFAULT.small], medium: [...QC_DEFAULT.medium] };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null') as Partial<Record<QcSize, string[]>> | null;
    for (const s of ['small', 'medium'] as QcSize[]) {
      const ids = raw?.[s]?.filter(isQc);
      if (ids?.length) out[s] = [...new Set(ids)].slice(0, QC_COUNT[s]);
    }
  } catch {
    /* private mode / bad JSON → defaults */
  }
  return out;
}

class QcPrefs {
  #ids = $state<Record<QcSize, QcId[]>>(typeof localStorage === 'undefined' ? { small: [...QC_DEFAULT.small], medium: [...QC_DEFAULT.medium] } : load());

  get(size: QcSize): QcId[] {
    return this.#ids[size];
  }
  set(size: QcSize, ids: QcId[]) {
    this.#ids = { ...this.#ids, [size]: [...new Set(ids)].slice(0, QC_COUNT[size]) };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.#ids));
    } catch {
      /* private mode */
    }
  }
  reset(size: QcSize) {
    this.set(size, [...QC_DEFAULT[size]]);
  }
  isDefault(size: QcSize) {
    return this.#ids[size].join() === QC_DEFAULT[size].join();
  }
}

export const qcPrefs = new QcPrefs();

/** Home's long-press "Edit Controls" asks the Quick Controls widget to open its picker. */
export const qcEditor = $state({ requested: 0 });
