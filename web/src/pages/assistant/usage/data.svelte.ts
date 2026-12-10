// Shared data for AI Usage and its Advanced page: assistant status (polled), /ai/settings, the persisted
// history and the model list. One cached instance, so pushing to Advanced (and back) shows the numbers
// instantly instead of skeletons; each page calls `usageData.start()` in onMount and the returned stop.

import { api } from '$lib/core/api';
import { caps } from '$lib/core/session.svelte.js';
import { toast } from '$lib/core/toast.svelte.js';
import { haptic } from '$lib/core/haptics';
import type { AiModel, AiRecentCall, AiSettings, AiStatus } from '$lib/types/ai';
import { loadModels, shortName, effortLabel } from '../models';
import { hoursFromCalls, type HistBucket } from '../usage';

/** Fields the agent may not send yet (backend gaps; see lib/mock/ext/assistant.ts). */
export type Settings = AiSettings & {
  /** pause briefings + anomaly checks when the background pool is under this % (0 = never) */
  pause_background_below_pct?: number;
  /** model for briefings + anomaly checks, overriding fast_model (null = fast_model) */
  background_model?: string | null;
  /** epoch ms when background_model reverts on its own (null = stays) */
  background_model_until_ms?: number | null;
};
export type Call = AiRecentCall & { summary?: string };

const has = (c: string) => !caps.known || caps.has(c);

class UsageData {
  st = $state<AiStatus | null>(null);
  stErr = $state<string | null>(null);
  cfg = $state<Settings | null>(null);
  models = $state<AiModel[]>([]);
  now = $state(Date.now());
  days = $state<HistBucket[] | null>(null);
  daysErr = $state<string | null>(null);
  /** per-hour history (backend gap); null = not loaded, false = the agent doesn't have it */
  hours = $state<HistBucket[] | null | false>(null);
  savingCfg = $state(false);

  /** recent calls, oldest first */
  recent = $derived<Call[]>(this.st ? [...(this.st.runner.recent as Call[])].sort((a, b) => a.ts - b.ts) : []);
  /** hourly rows: the agent's (backend gap) or bucketed from the recent calls */
  hourRows = $derived<HistBucket[]>(this.hours ? this.hours : hoursFromCalls(this.recent, 48, this.now));

  #users = 0;
  #stop: (() => void) | null = null;

  get hasAi() {
    return has('ai');
  }

  loadStatus = async (quota = false) => {
    if (!this.hasAi) return;
    try {
      this.st = await api.get<AiStatus>('/ai/status', { query: { warm: 0, ...(quota ? { quota: 1 } : {}) } });
      this.stErr = null;
    } catch (e) {
      if (!this.st) this.stErr = (e as Error).message || 'Couldn’t reach the assistant';
    }
  };
  loadSettings = async () => {
    if (!this.hasAi) return;
    try {
      this.cfg = await api.get<Settings>('/ai/settings');
    } catch {
      /* the controls just stay hidden */
    }
  };
  loadHistory = async () => {
    if (!this.hasAi) return;
    const [d, h] = await Promise.allSettled([api.get<{ days: HistBucket[] }>('/ai/usage/history', { query: { days: 14 } }), api.get<{ hours?: HistBucket[] }>('/ai/usage/history', { query: { hours: 48 } })]);
    if (d.status === 'fulfilled' && Array.isArray(d.value?.days)) {
      this.days = d.value.days;
      this.daysErr = null;
    } else if (!this.days) this.daysErr = d.status === 'rejected' ? (d.reason as Error).message || 'Couldn’t load history' : 'No history from the agent';
    // older agents ignore ?hours and answer with days (or 404): fall back to the recent calls
    this.hours = h.status === 'fulfilled' && Array.isArray(h.value?.hours) ? h.value.hours : false;
  };
  refreshAll = async (quota = false) => {
    this.now = Date.now();
    await Promise.allSettled([this.loadStatus(quota), this.loadSettings(), this.loadHistory()]);
  };

  /** Load (cached after the first page) and poll while at least one page is mounted. */
  start = () => {
    if (this.#users++ === 0) {
      this.now = Date.now();
      void this.loadStatus();
      void this.loadSettings();
      void this.loadHistory();
      if (!this.models.length)
        loadModels()
          .then((r) => (this.models = r.models))
          .catch(() => {});
      const poll = setInterval(() => {
        this.now = Date.now();
        if (document.visibilityState === 'visible') void this.loadStatus();
      }, 15000);
      const hist = setInterval(() => document.visibilityState === 'visible' && void this.loadHistory(), 5 * 60e3);
      this.#stop = () => {
        clearInterval(poll);
        clearInterval(hist);
      };
    }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      if (--this.#users === 0) {
        this.#stop?.();
        this.#stop = null;
      }
    };
  };

  modelOf = (id: string) => this.models.find((m) => m.id === id);
  nameOf = (id: string) => shortName(this.modelOf(id), id);
  /** "Gemini 3.8 Flash (Medium)": tells apart variants of one model */
  fullName = (id: string) => {
    const e = this.modelOf(id)?.effort ?? id.match(/-(low|medium|high|xhigh|max)$/)?.[1];
    return e ? `${this.nameOf(id)} (${effortLabel(e)})` : this.nameOf(id);
  };

  /** background override (backend gap `background_model`) while it's in effect */
  get bgOverride(): string | null {
    const c = this.cfg;
    if (!c?.background_model) return null;
    if (c.background_model_until_ms && c.background_model_until_ms <= this.now) return null;
    return c.background_model;
  }

  /** The model a feature runs on, as the agent reports it (status.defaults.features), else the config. */
  modelForFeature = (f: string): string => {
    const bg = f === 'briefing' || f === 'anomalies';
    if (bg && this.bgOverride) return this.bgOverride;
    const st = this.st;
    const cfg = this.cfg;
    return st?.defaults.features[f] ?? (bg || f === 'command' ? (st?.defaults.fast ?? cfg?.fast_model) : (st?.defaults.chat ?? cfg?.chat_model)) ?? '';
  };

  /** Optimistic PUT /ai/settings; resolves true when the agent took it. */
  saveCfg = async (patch: Partial<Settings>, msg?: string): Promise<boolean> => {
    if (!this.cfg) return false;
    const prev = this.cfg;
    this.savingCfg = true;
    this.cfg = { ...this.cfg, ...patch };
    try {
      this.cfg = await api.put<Settings>('/ai/settings', patch);
      if (msg) toast.show(msg, { icon: 'check' });
      return true;
    } catch (e) {
      this.cfg = prev;
      haptic('error');
      toast.error(e);
      return false;
    } finally {
      this.savingCfg = false;
    }
  };
}

export const usageData = new UsageData();
