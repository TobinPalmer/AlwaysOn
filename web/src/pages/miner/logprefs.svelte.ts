// Log page view preference (localStorage `ao.miner.log`): wrap long lines or scroll horizontally.

const KEY = 'ao.miner.log';

function load(): { wrap: boolean } {
  try {
    return { wrap: false, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { wrap: false };
  }
}

class LogPrefs {
  #v = $state(load());
  get wrap() {
    return this.#v.wrap;
  }
  set wrap(v: boolean) {
    this.#v = { ...this.#v, wrap: v };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.#v));
    } catch {
      /* private mode */
    }
  }
}

export const logPrefs = new LogPrefs();
