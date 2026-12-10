// Human strings for the agent's run `reason` and step `error` text.
//
//   humanReason('alert event: winget: 4 upgrades finished')   → 'winget finished 4 updates'
//   humanReason('system.battery.percent = 15 <= 15')          → 'Battery hit 15%'
//   humanReason('system.gpu.0.temp_c = 87 > 85 for 60s')      → 'GPU hit 87°C for 1 min'
//   errorTitle('Armoury Crate service is not responding')     → 'Armoury Crate isn’t responding'
//
// Self-contained (no imports from triggers.ts) so triggers.reasonText can delegate here.

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function clock(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const h = Number(m[1]);
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return m[2] === '00' ? `${h12} ${ap}` : `${h12}:${m[2]} ${ap}`;
}

function dur(sec: number): string {
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  const h = sec / 3600;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hr`;
}

/** `steam.exe` / `Steam` / `steam` → `Steam` */
export function prettyApp(v: string): string {
  const base = v.replace(/\.exe$/i, '').replace(/[_-]+/g, ' ').trim();
  const KNOWN: Record<string, string> = { steam: 'Steam', obs64: 'OBS', obs: 'OBS', chrome: 'Chrome', msedge: 'Edge', code: 'VS Code', discord: 'Discord', spotify: 'Spotify', vlc: 'VLC', zoom: 'Zoom', teams: 'Teams' };
  return KNOWN[base.toLowerCase()] ?? cap(base);
}

/** metric path → [subject, unit] */
function subject(path: string): [string, string] {
  const p = path.replace(/^system\./, '');
  if (/^gpu\.\d+\.temp_c$/.test(p)) return ['GPU', '°C'];
  if (/^gpu\.\d+\.(usage|util)/.test(p)) return ['GPU load', '%'];
  if (/^cpu\.temp_c$/.test(p)) return ['CPU', '°C'];
  if (/^cpu\.usage$/.test(p)) return ['CPU load', '%'];
  if (/^mem\.percent$/.test(p)) return ['Memory', '%'];
  if (/^battery\.percent$/.test(p)) return ['Battery', '%'];
  if (/^disks?\.\d+\.percent$/.test(p)) return ['Disk', '%'];
  if (/^miner\.hashrate/.test(p)) return ['Hashrate', ''];
  if (/^miner\.(state|status)$/.test(p) || p === 'miner') return ['Miner', ''];
  if (/^packages\.(count|updates)/.test(p)) return ['Updates', ''];
  const last = p.split('.').filter((x) => !/^\d+$/.test(x)).pop() ?? p;
  return [cap(last.replace(/_/g, ' ')), ''];
}

/** The `reason` a run carries → a short sentence a person would say. */
export function humanReason(r: string | null | undefined): string {
  const s = (r ?? '').trim();
  if (!s) return 'It ran';
  if (/^(run manually|manual( run)?|manually)$/i.test(s)) return 'You ran it';
  if (/^test( run)?$/i.test(s)) return 'Test run';
  if (/^run by action$/i.test(s)) return 'Started by a shortcut or the assistant';
  if (/^plugged in$/i.test(s)) return 'PC was plugged in';
  if (/^switched to battery$/i.test(s)) return 'PC switched to battery';
  if (/^power (changed|change)$/i.test(s)) return 'Power source changed';

  const sch = /^schedule \((.+)\)$/i.exec(s);
  if (sch) return /^\d{1,2}:\d{2}$/.test(sch[1]) ? `Scheduled for ${clock(sch[1])}` : 'On its schedule';

  const ev = /^(\w+) event(?::\s*(.+))?$/i.exec(s);
  if (ev) {
    const topic = ev[1].toLowerCase();
    const title = (ev[2] ?? '').trim();
    // package managers: "winget: 4 upgrades finished" / "winget: upgrade finished"
    const pk = /^(\w+):\s*(?:(\d+)\s+)?(?:upgrades?|updates?)\s+(finished|done|complete[d]?)/i.exec(title);
    if (pk) return pk[2] ? `${pk[1]} finished ${pk[2]} update${pk[2] === '1' ? '' : 's'}` : `${pk[1]} finished updating`;
    if (topic === 'process') {
      const pr = /^(.+?)\s+(started|start|opened|exited|exit|closed)$/i.exec(title);
      if (pr) return `${prettyApp(pr[1])} ${/^(exit|exited|closed)$/i.test(pr[2]) ? 'closed' : 'opened'}`;
    }
    if (!title) return `${cap(topic)} event`;
    return cap(title.replace(/^\w+:\s*/, (x) => x.replace(':', ''))).replace(/\.$/, '');
  }

  // "<path> = <v> <op> <value>[ for <n>s]"
  const m = /^(\S+) = (.+?) (>=|<=|==|!=|>|<|contains) (\S+)(?: for (\d+)s)?$/.exec(s);
  if (m) {
    const [, path, v, op, , forS] = m;
    if (path === 'windows' || path.endsWith('.windows')) return `${prettyApp(op === 'contains' ? m[4] : v)} opened`;
    if (/idle_s$/.test(path)) return `Idle for ${dur(Number(v))}`;
    const [subj, unit] = subject(path);
    const num = Number(v);
    const val = Number.isFinite(num) ? `${Math.round(num * 10) / 10}${unit}` : v;
    const verb = op === '==' ? 'was' : op === '!=' ? 'wasn’t' : op === 'contains' ? 'showed' : 'hit';
    const tail = forS && Number(forS) > 0 ? ` for ${dur(Number(forS))}` : '';
    return `${subj} ${verb} ${val}${tail}`;
  }
  return cap(s);
}

/** A failed step's raw error → a short title (≤ ~48 chars) for list rows. Full text lives in Run Detail. */
export function errorTitle(e: string | null | undefined): string {
  const s = (e ?? '').trim();
  if (!s) return 'A step didn’t finish';
  const svc = /^(.+?) service (?:is )?not respond/i.exec(s);
  if (svc) return `${svc[1]} isn’t responding`;
  if (/not respond|unresponsive/i.test(s)) return 'The app didn’t respond';
  if (/dangerous|allow_dangerous|protected|confirm/i.test(s)) return 'Protected action blocked';
  if (/unknown action|no such action|not found.*action|action .* not found/i.test(s)) return 'Action no longer exists';
  if (/time(d)? ?out|deadline/i.test(s)) return 'Timed out';
  if (/permission|access denied|unauthori[sz]ed|forbidden/i.test(s)) return 'Permission denied';
  if (/offline|unreachable|connection refused|network/i.test(s)) return 'Couldn’t reach it';
  if (/not running|isn.t running|no process/i.test(s)) return 'It wasn’t running';
  const first = s.split(/[:;\n]|\.\s/)[0].trim();
  return first.length > 48 ? `${first.slice(0, 46).trimEnd()}…` : cap(first);
}

/** First failed step's error text of a run (or null). */
export const firstError = (r: { steps: { ok: boolean; error?: string }[] } | null | undefined) => r?.steps.find((s) => !s.ok)?.error ?? null;

/**
 * What the metric looked like when a run fired. The agent's RunResult only has `reason`; newer agents
 * may add `trigger_context {path, value, threshold, held_s}` (backend gap), which reads better:
 *   'GPU was 88°C for 72 s' · detail 'Your limit is 85°C'
 */
export interface TriggerContext {
  path?: string;
  value?: number | string | boolean;
  threshold?: number | string | boolean;
  held_s?: number;
}
export function triggerContext(reason: string | null | undefined, ctx?: TriggerContext | null): { text: string; detail?: string } {
  const exact = (s: number) => (s < 120 ? `${Math.round(s)} s` : dur(Math.round(s)));
  if (ctx?.path && typeof ctx.value === 'number') {
    const [subj, unit] = subject(ctx.path);
    const v = `${Math.round(ctx.value * 10) / 10}${unit}`;
    const text = `${subj} was ${v}${ctx.held_s ? ` for ${exact(ctx.held_s)}` : ''}`;
    const detail = typeof ctx.threshold === 'number' ? `Your limit is ${ctx.threshold}${unit}` : undefined;
    return { text, detail };
  }
  return { text: humanReason(reason) };
}

