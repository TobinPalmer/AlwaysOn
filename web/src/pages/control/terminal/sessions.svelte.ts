// Terminal sessions (the tab strip). Each session is a persistent shell context on the PC with its own
// working folder (`cd` in it sticks) and its own runs. Backed by the agent's session API
// (GET/POST /shell/sessions, PUT/DELETE /shell/sessions/{id}, POST /shell/sessions/{id}/run); when the
// agent doesn't have it yet (404/405), sessions live on this phone and runs go through POST /shell/run
// with the session's folder, so the UI works the same against older agents.
import { api, ApiError } from '$lib/core/api';
import type { ShellJob, ShellKind } from '$lib/types/extras';
import { SHELLS } from '../term';

export interface Session {
  id: string;
  name: string;
  shell: ShellKind;
  cwd: string | null;
  created_ms: number;
  last_used_ms?: number | null;
}
type JobWithSession = ShellJob & { session?: string | null };

const LKEY = 'ao.terminal.sessions';
const AKEY = 'ao.terminal.session';
const MKEY = 'ao.terminal.jobsession';
const family = (s: ShellKind) => (s === 'pwsh' ? 'powershell' : s === 'bash' ? 'wsl' : s);
export const defaultName = (s: ShellKind) => (s === 'wsl' ? 'Ubuntu' : s === 'bash' ? 'Bash' : (SHELLS.find((x) => x.value === s)?.label ?? s).replace('PS 7', 'PowerShell 7'));

function readJson<T>(k: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(k) ?? 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
const unsupported = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501);

export class Sessions {
  list = $state<Session[]>([]);
  activeId = $state<string | null>(localStorage.getItem(AKEY));
  /** true: agent API; false: kept on this phone; null: not loaded yet */
  remote = $state<boolean | null>(null);
  #jobMap: Record<string, string> = readJson(MKEY, {});

  get active(): Session | null {
    return this.list.find((s) => s.id === this.activeId) ?? this.list[0] ?? null;
  }

  async load() {
    try {
      const r = await api.get<{ sessions: Session[] }>('/shell/sessions', { timeoutMs: 8000 });
      this.remote = true;
      this.list = r.sessions;
      if (!this.list.length) await this.create('powershell');
    } catch (e) {
      // agent without sessions (404/405) — or offline: use this phone's tabs; a live `sessions` topic
      // payload later switches back to the agent's list
      if (!unsupported(e) && this.remote) return;
      this.remote = false;
      const local = readJson<Session[]>(LKEY, []);
      this.list = local.length ? local : [this.#local('powershell'), this.#local('wsl')];
      this.#persist();
    }
  }

  /** live `shell` topic carries `sessions` when the agent supports them */
  sync(list: Session[] | undefined) {
    if (!list || this.remote === false) return;
    this.remote = true;
    this.list = list;
  }

  select(id: string) {
    this.activeId = id;
    localStorage.setItem(AKEY, id);
  }

  #local(shell: ShellKind, cwd: string | null = null): Session {
    const taken = new Set(this.list.map((s) => s.name));
    const base = defaultName(shell);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
    return { id: 'l' + Math.random().toString(36).slice(2, 8), name, shell, cwd, created_ms: Date.now(), last_used_ms: null };
  }
  #persist() {
    if (this.remote === false) localStorage.setItem(LKEY, JSON.stringify(this.list));
  }

  async create(shell: ShellKind, cwd: string | null = null): Promise<Session> {
    let s: Session;
    if (this.remote) s = await api.post<Session>('/shell/sessions', { shell, cwd: cwd ?? undefined });
    else s = this.#local(shell, cwd);
    this.list = [...this.list.filter((x) => x.id !== s.id), s];
    this.#persist();
    this.select(s.id);
    return s;
  }

  async close(id: string) {
    const i = this.list.findIndex((s) => s.id === id);
    if (i < 0) return;
    if (this.remote) await api.del(`/shell/sessions/${encodeURIComponent(id)}`);
    const next = this.list.filter((s) => s.id !== id);
    if (this.activeId === id) this.select((next[i] ?? next[i - 1] ?? next[0])?.id ?? '');
    this.list = next;
    this.#persist();
  }

  async rename(id: string, name: string) {
    const n = name.trim().slice(0, 32);
    if (!n) return;
    this.#patch(id, { name: n });
    if (this.remote) await api.put(`/shell/sessions/${encodeURIComponent(id)}`, { name: n });
  }

  async setCwd(id: string, cwd: string | null) {
    this.#patch(id, { cwd });
    if (this.remote) await api.put(`/shell/sessions/${encodeURIComponent(id)}`, { cwd });
  }

  #patch(id: string, p: Partial<Session>) {
    this.list = this.list.map((s) => (s.id === id ? { ...s, ...p } : s));
    this.#persist();
  }

  /** The session a run of `shell` belongs in: the active one when it matches, else another tab with that shell, else a new tab. */
  async target(shell: ShellKind): Promise<Session> {
    const a = this.active;
    if (a && family(a.shell) === family(shell)) return a;
    const other = this.list.find((s) => family(s.shell) === family(shell));
    if (other) {
      this.select(other.id);
      return other;
    }
    return this.create(shell);
  }

  /** Start a command in a session. `cwd` overrides the session folder for this run only. */
  async run(s: Session, command: string, cwd?: string | null): Promise<string> {
    if (this.remote) {
      const r = await api.post<{ job: string; cwd?: string | null }>(`/shell/sessions/${encodeURIComponent(s.id)}/run`, { command, cwd: cwd ?? undefined, confirm: true });
      if (r.cwd !== undefined && r.cwd !== s.cwd) this.#patch(s.id, { cwd: r.cwd });
      return r.job;
    }
    const r = await api.post<{ job: string }>('/shell/run', { shell: s.shell, command, cwd: (cwd ?? s.cwd) || undefined, confirm: true });
    this.#jobMap[r.job] = s.id;
    const keys = Object.keys(this.#jobMap);
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete this.#jobMap[k];
    localStorage.setItem(MKEY, JSON.stringify(this.#jobMap));
    return r.job;
  }

  /** Which session a job belongs to (agent field, then this phone's record, then the first tab with its shell). */
  of(j: JobWithSession): string | null {
    if (j.session && this.list.some((s) => s.id === j.session)) return j.session;
    const m = this.#jobMap[j.id];
    if (m && this.list.some((s) => s.id === m)) return m;
    return this.list.find((s) => family(s.shell) === family(j.shell))?.id ?? null;
  }
}
