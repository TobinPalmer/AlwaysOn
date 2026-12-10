// Suggested prompts for the empty chat, ranked by what's actually going on with the PC right now.

import type { IconName } from '$lib/ui/icons';
import type { SystemSample } from '$lib/types/system';
import type { MinerStatus } from '$lib/types/miner';
import type { PackagesTopic } from '$lib/types/packages';
import type { CalendarTopic, WeatherTopic } from '$lib/types/extras';
import type { MediaState } from '$lib/types/desktop';

export interface Suggestion {
  icon: IconName;
  title: string;
  /** small grey second line (why we suggest it) */
  hint: string;
  prompt: string;
  /** run without asking (does something rather than explains) */
  command?: boolean;
  /** what a command tile will do the moment it's tapped ("Locks immediately") */
  consequence?: string;
  /** a proactive insight: something the agent noticed, with a one-line explanation */
  insight?: string;
  /** attach the screen first */
  screen?: boolean;
  /** semantic tint of the icon */
  tint?: 'accent' | 'good' | 'warn' | 'bad' | 'cool';
  /**
   * What kind of insight this is, which sets its framing: `alert` = something is actually wrong (warn/bad
   * tint, says what's wrong); `suggestion` = all is within spec but there's a worthwhile change (neutral
   * card, accent icon, titled by its benefit); `info` = worth knowing, nothing to do.
   */
  level?: 'alert' | 'suggestion' | 'info';
  /** stable id of this kind of insight ("Don't suggest this again" silences it by kind) */
  kind?: string;
  /** a one-tap fix offered right on an insight tile (runs through the proposal flow, with confirm) */
  proposal?: InsightAction;
  /** a command that can't be undone (lock, sleep, restart…): tapping posts a proposal card to confirm instead of running */
  confirm?: InsightAction;
  score: number;
}

/** A concrete action offered next to an insight ("Switch to Silent"). */
export interface InsightAction {
  /** short button label (same field as `Proposal.title`) */
  title: string;
  /** what confirming does, in one line ("Fans quieter, about 5°C cooler") */
  effect?: string;
  /** the result line once it ran ("Silent on") */
  done?: string;
  /** what to expect after it ran ("about 5 °C cooler soon") */
  expect?: string;
  action: string;
  args: Record<string, unknown>;
  /** the agent's proposal id when it came from `/ai/anomalies` */
  proposal_id?: string;
  dangerous?: boolean;
}

/** A recent finding from the agent's anomaly watcher (`GET /ai/anomalies` → `recent[]`). */
export interface Anomaly {
  ts: number;
  title: string;
  explanation?: string | null;
  flags?: { key: string; title: string; detail?: string }[];
  /** forward-compatible: a fix the watcher proposes (backend gap — the real agent doesn't send one yet) */
  proposal?: InsightAction | null;
}

export interface LiveState {
  /** newest anomaly from the watcher (only used when it's under 3 h old) */
  anomaly?: Anomaly | null;
  /** minutes the GPU has been at or above 80°C without a break (from `/system/history`) */
  gpuHotMin?: number;
  system?: SystemSample | null;
  miner?: MinerStatus | null;
  packages?: PackagesTopic | null;
  calendar?: CalendarTopic | null;
  weather?: WeatherTopic | null;
  media?: MediaState | null;
  screen?: boolean;
}

const ago = (ms: number) => {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60e3));
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
/** the default cool-down fix (there's no GPU power-limit action yet — backend gap) */
const SILENT: InsightAction = { title: 'Switch to Silent', effect: 'Quieter fans, a few degrees cooler, slightly lower hashrate', done: 'Silent on', expect: 'about 5 °C cooler in a few minutes', action: 'perf.set_mode', args: { mode: 'silent' } };
const hours = (min: number) => (min >= 90 ? `${Math.round(min / 60)} hours` : `${Math.round(min)} min`);
/** the GPU's rated comfort zone for these heuristics: alerts start here, below it's "within spec" */
export const GPU_HOT_C = 80;
/** an anomaly explanation that itself says nothing is wrong */
const CALM = /\b(within spec|within (the )?normal|normal range|is normal|nothing (is )?wrong|safe range|not a problem|no cause for concern)\b/i;

/**
 * The single most important thing going on, phrased as an insight (or null when all is well).
 * Order: the anomaly watcher's own finding, then local heuristics: miner down, failed update, GPU hot for long.
 */
export function insight(s: LiveState): Suggestion | null {
  const a = s.anomaly;
  if (a && Date.now() - a.ts < 3 * 3600e3 && (a.explanation || a.title)) {
    const key = a.flags?.[0]?.key ?? '';
    const icon: IconName = /gpu|temp|therm|fan/.test(key) ? 'thermometer' : /mem/.test(key) ? 'memory' : /disk/.test(key) ? 'disk' : /miner|hash/.test(key) ? 'miner' : /net/.test(key) ? 'wifi' : 'sparkle';
    const thermal = icon === 'thermometer';
    const proposal = a.proposal ?? (thermal ? SILENT : undefined);
    const body = a.explanation ?? a.flags?.[0]?.detail ?? 'Noticed by the anomaly watcher';
    const gpuC = s.system?.gpu?.[0]?.temp_c;
    // In spec (the watcher says so, or the GPU is below the alert line right now): don't alarm — title it
    // by what the fix would gain, on a neutral card. Out of spec keeps the warm alert framing.
    const calm = CALM.test(body) || (thermal && gpuC != null && gpuC < GPU_HOT_C);
    if (calm) {
      // titled by the benefit: "Silent mode could cool the GPU ~5°C" (the gain read from the fix or the text)
      const silent = proposal?.action === 'perf.set_mode' && (proposal.args as { mode?: string } | undefined)?.mode === 'silent';
      const gain = /(\d+)\s*°\s*C\s*(cooler)?/i.exec(`${proposal?.expect ?? ''} ${proposal?.effect ?? ''} ${/cool[^.]*?(\d+\s*°\s*C)/i.exec(body)?.[1] ?? ''}`)?.[1];
      const title = silent && thermal ? `Silent mode could cool the GPU ~${gain ?? 5}°C` : proposal ? `${proposal.title} could help` : a.title;
      return { icon, tint: 'accent', level: proposal ? 'suggestion' : 'info', kind: `${proposal?.action ?? 'note'}:${icon}`, title, insight: body, hint: `Suggestion · ${ago(a.ts)}`, prompt: `You noticed "${a.title}" ${ago(a.ts)}. Is it worth changing anything?`, proposal, score: 1000 };
    }
    return { icon, tint: 'warn', level: 'alert', kind: `anomaly:${icon}`, title: a.title, insight: body, hint: `Noticed ${ago(a.ts)}`, prompt: `You noticed "${a.title}" ${ago(a.ts)}. What's going on, and what should I do about it?`, proposal, score: 1000 };
  }
  const m = s.miner;
  if (m && (m.state === 'failed' || m.state === 'offline')) {
    const err = (m as MinerStatus & { last_error?: string | null }).last_error;
    return { icon: 'miner', tint: 'bad', level: 'alert', kind: 'miner-down', title: m.state === 'failed' ? 'The miner stopped with an error' : 'The miner is offline', insight: err ? `It reported: ${err.slice(0, 90)}` : 'It isn’t earning right now. I can find out why and restart it.', hint: 'Needs attention', prompt: 'The miner stopped. Find out why and tell me how to get it running again.', score: 900 };
  }
  const job = s.packages?.job;
  if (job && (job.status === 'failed' || job.status === 'partial') && job.finished_ms && Date.now() - job.finished_ms < 24 * 3600e3)
    return { icon: 'package', tint: 'bad', level: 'alert', kind: 'update-failed', title: job.status === 'failed' ? 'An update failed' : 'Some updates didn’t install', insight: `The ${job.manager} job ${job.status === 'failed' ? 'failed' : 'only partly finished'} ${ago(job.finished_ms)}. I can read the log and suggest a fix.`, hint: 'Needs attention', prompt: `My ${job.manager} update ${job.status === 'failed' ? 'failed' : 'only partly finished'}. Read the log, tell me what went wrong and how to fix it.`, score: 800 };
  const gpu = s.system?.gpu?.[0];
  if (gpu?.temp_c != null && gpu.temp_c >= GPU_HOT_C && (s.gpuHotMin ?? 0) >= 45)
    return { icon: 'thermometer', tint: gpu.temp_c >= 85 ? 'bad' : 'warn', level: 'alert', kind: 'gpu-hot', title: `GPU hot for ${hours(s.gpuHotMin!)}`, insight: `It’s been at ${Math.round(gpu.temp_c)}°C or close to it the whole time. Silent mode trades a little hashrate for a cooler card.`, hint: 'Ongoing', prompt: `My GPU has been above 80°C for ${hours(s.gpuHotMin!)}. Is that a problem, and what should I change?`, proposal: SILENT, score: 700 };
  return null;
}

/**
 * Commands that can't be put back (there's no Undo for a locked / sleeping / restarted PC). Tiles and
 * pinned prompts for these go through a confirm card; everything else runs in one tap with an Undo.
 */
const IRREVERSIBLE: [RegExp, InsightAction][] = [
  [/\block\b/i, { title: 'Lock PC', action: 'power.lock', args: {}, effect: 'Locks immediately · apps keep running' }],
  [/\b(sleep|suspend)\b/i, { title: 'Sleep', action: 'power.sleep', args: {}, effect: 'Sleeps now · the miner and downloads pause' }],
  [/\bhibernate\b/i, { title: 'Hibernate', action: 'power.hibernate', args: {}, effect: 'Saves everything to disk and powers off' }],
  [/\b(restart|reboot)\b/i, { title: 'Restart', action: 'power.restart', args: {}, effect: 'Closes every app and restarts', dangerous: true }],
  [/\b(shut ?down|power off|turn off (my |the )?pc)\b/i, { title: 'Shut down', action: 'power.shutdown', args: {}, effect: 'Closes every app and powers off', dangerous: true }],
];
export function irreversible(prompt: string): InsightAction | null {
  return IRREVERSIBLE.find(([re]) => re.test(prompt))?.[1] ?? null;
}

export function suggestions(s: LiveState): Suggestion[] {
  const out: Suggestion[] = [];
  const top = insight(s);
  if (top) out.push(top);
  const sys = s.system;
  if (sys) {
    const cpu = Math.round(sys.cpu.usage);
    const top = sys.top?.cpu?.[0];
    if (cpu >= 45)
      out.push({ icon: 'cpu', tint: cpu > 80 ? 'bad' : 'warn', title: `Why is my CPU at ${cpu}%?`, hint: top ? `${top.name} is the busiest app` : 'Find what’s using it', prompt: `Why is my CPU at ${cpu}%? What's using it and is that normal?`, score: cpu });
    else out.push({ icon: 'activity', tint: 'good', title: 'Is my PC healthy?', hint: `CPU ${cpu}% · memory ${Math.round(sys.mem.percent)}%`, prompt: 'Give me a quick health check of my PC. Anything I should worry about?', score: 30 });
    const gpu = sys.gpu?.[0];
    if (gpu?.temp_c != null && gpu.temp_c >= 72)
      out.push({ icon: 'thermometer', tint: gpu.temp_c >= 82 ? 'bad' : 'warn', title: `Is ${Math.round(gpu.temp_c)}°C too hot for the GPU?`, hint: gpu.name.replace(/NVIDIA GeForce /, ''), prompt: `My GPU is at ${Math.round(gpu.temp_c)}°C. Is that too hot, and what can I do about it?`, score: gpu.temp_c });
    if (sys.mem.percent >= 75)
      out.push({ icon: 'memory', tint: 'warn', title: 'What’s eating my memory?', hint: `${Math.round(sys.mem.percent)}% in use`, prompt: "Memory is high — what's using it, and what can I safely close?", score: sys.mem.percent - 5 });
    const b = sys.battery;
    if (b && !b.plugged && b.percent < 35)
      out.push({ icon: 'battery', tint: 'warn', title: 'Make the battery last longer', hint: `${Math.round(b.percent)}% left`, prompt: 'My battery is getting low. Help me make it last — what should I change?', score: 90 - b.percent });
  } else out.push({ icon: 'activity', tint: 'good', title: 'Is my PC healthy?', hint: 'Quick health check', prompt: 'Give me a quick health check of my PC. Anything I should worry about?', score: 30 });
  const m = s.miner;
  if (m) {
    const on = m.state === 'mining';
    out.push({
      icon: 'miner',
      tint: on ? 'good' : 'accent',
      title: on ? 'How’s the miner doing?' : 'Should I start mining?',
      hint: on ? (m.earnings?.today_usd != null ? `$${m.earnings.today_usd.toFixed(2)} today` : 'Hashrate, shares and earnings') : 'Profitability right now',
      prompt: on ? 'How is the miner doing? Hashrate, rejected shares, temperatures and earnings.' : 'Is it worth starting the miner right now?',
      score: on ? 40 : 22,
    });
  }
  const pk = s.packages;
  if (pk && pk.total_updates > 0)
    out.push({ icon: 'package', tint: 'accent', title: `Summarize ${pk.total_updates} pending updates`, hint: 'Which ones matter, and do they need a restart?', prompt: `Summarize my ${pk.total_updates} pending updates. Which ones are important and do any need a restart?`, score: 35 + Math.min(20, pk.total_updates) });
  const next = s.calendar?.next;
  if (next) {
    const mins = Math.round((next.start_ms - Date.now()) / 60e3);
    if (mins > -30 && mins < 240)
      out.push({ icon: 'calendar', tint: 'cool', title: `Prep me for “${next.title}”`, hint: mins <= 0 ? 'Happening now' : mins < 60 ? `In ${mins} min` : `In ${Math.round(mins / 60)} h`, prompt: `Help me prepare for "${next.title}"${next.location ? ` at ${next.location}` : ''}. Anything I should do on my PC first?`, score: 70 - mins / 6 });
  }
  const w = s.weather;
  if (w?.today) {
    const rain = Math.max(w.today.precip_prob ?? 0, ...(w.hourly ?? []).slice(0, 10).map((h) => h.precip_prob ?? 0));
    out.push({ icon: rain >= 40 ? 'umbrella' : 'cloud-sun', tint: 'cool', title: rain >= 40 ? 'Do I need an umbrella today?' : 'What’s the weather like later?', hint: `${Math.round(w.current.temp)}° · ${w.current.condition}`, prompt: rain >= 40 ? 'Do I need an umbrella today? When is the rain coming?' : 'What will the weather be like for the rest of the day?', score: rain >= 40 ? 45 : 15 });
  }
  if (s.media?.active && s.media.title)
    out.push({ icon: 'music', tint: 'accent', title: 'Play something similar', hint: `${s.media.title} · ${s.media.artist}`, prompt: `What should I listen to next if I like "${s.media.title}" by ${s.media.artist}?`, score: 12 });
  if (s.screen) out.push({ icon: 'screen', tint: 'accent', title: 'What’s on my screen?', hint: 'Attaches a screenshot', prompt: 'What’s on my screen right now? Summarize it.', screen: true, score: 28 });
  out.push({ icon: 'moon', tint: 'accent', title: 'Make it quiet for the night', hint: 'Runs now · Silent fans, volume down', consequence: 'Runs right away', prompt: 'Switch to silent mode and turn the volume down', command: true, score: new Date().getHours() >= 21 || new Date().getHours() < 6 ? 60 : 18 });
  out.push({ icon: 'lock', tint: 'accent', title: 'Lock my PC', hint: 'Asks first · can’t be undone', consequence: 'Asks you to confirm, then locks', prompt: 'Lock my PC', command: true, confirm: irreversible('Lock my PC') ?? undefined, score: 10 });
  // one tile per topic: the insight replaces the plain prompt about the same thing
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((x) => {
      if (seen.has(x.icon)) return false;
      seen.add(x.icon);
      return true;
    });
}
