// Notification automations owned by the timeline: privacy alerts (camera / mic used → push via
// `alert.send`, event trigger on topic `timeline`) and the morning digest (schedule → action
// `timeline.digest.send`, a backend gap). Stored as ordinary automations tagged with `template`, so
// they also show (and can be edited) on the Automations page.

import { api, ApiError } from '$lib/core/api';
import type { Automation, AutomationInput } from '$lib/types/extras';

export type PrivacyMode = 'always' | 'risky';
const PRIV = ['camera', 'mic'] as const;
const T_PRIV = (s: string) => `timeline.privacy.${s}`;
const T_MORNING = 'timeline.digest';
export const MORNING_AT = '07:30';

function privacyInput(source: (typeof PRIV)[number], mode: PrivacyMode): AutomationInput {
  const what = source === 'camera' ? 'Camera' : 'Microphone';
  return {
    name: mode === 'risky' ? `${what} used while locked or by an unknown device` : `${what} used`,
    description: 'Created from Timeline · sends a notification to your devices',
    enabled: true,
    template: T_PRIV(source),
    // the agent logs locked / unknown-device access as `warning` (see backend_gaps)
    trigger: { type: 'event', topic: 'timeline', source, ...(mode === 'risky' ? { level: 'warning' } : {}) },
    conditions: [],
    actions: [{ action: 'alert.send', args: { title: `${what} in use`, body: '{title}', level: 'warning' } }],
    cooldown_s: 60,
  };
}

const morningInput = (): AutomationInput => ({
  name: 'Morning digest',
  description: 'Created from Timeline · what happened overnight, every morning',
  enabled: true,
  template: T_MORNING,
  trigger: { type: 'schedule', time: MORNING_AT },
  conditions: [],
  actions: [{ action: 'timeline.digest.send', args: { hours: 24 } }],
  cooldown_s: 0,
});

class Alerts {
  list = $state.raw<Automation[]>([]);
  /** null = not loaded yet, false = automations unavailable on this agent */
  supported = $state<boolean | null>(null);
  busy = $state(false);
  #loading: Promise<void> | null = null;

  load(force = false) {
    if (this.#loading && !force) return this.#loading;
    this.#loading = api
      .get<{ automations: Automation[] }>('/automations', { retries: 0 })
      .then((r) => {
        this.list = r.automations ?? [];
        this.supported = true;
      })
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 404 || e.unsupported)) this.supported = false;
      });
    return this.#loading;
  }

  #mine(template: string) {
    return this.list.find((a) => a.template === template);
  }

  get privacy(): { on: boolean; mode: PrivacyMode } {
    const a = PRIV.map((s) => this.#mine(T_PRIV(s))).filter((x): x is Automation => !!x && x.enabled);
    const t = a[0]?.trigger;
    return { on: a.length > 0, mode: t && t.type === 'event' && t.level ? 'risky' : 'always' };
  }
  get morning(): boolean | null {
    if (!this.supported) return null;
    return !!this.#mine(T_MORNING)?.enabled;
  }

  async #upsert(template: string, input: AutomationInput | null) {
    const cur = this.#mine(template);
    if (!input) {
      if (cur) await api.put(`/automations/${encodeURIComponent(cur.id)}`, { enabled: false });
      return;
    }
    if (cur) await api.put(`/automations/${encodeURIComponent(cur.id)}`, input);
    else await api.post('/automations', input);
  }

  async setPrivacy(on: boolean, mode: PrivacyMode = this.privacy.mode) {
    this.busy = true;
    try {
      for (const s of PRIV) await this.#upsert(T_PRIV(s), on ? privacyInput(s, mode) : null);
    } finally {
      await this.load(true);
      this.busy = false;
    }
  }

  async setMorning(on: boolean) {
    this.busy = true;
    try {
      await this.#upsert(T_MORNING, on ? morningInput() : null);
    } finally {
      await this.load(true);
      this.busy = false;
    }
  }
}

export const alerts = new Alerts();
