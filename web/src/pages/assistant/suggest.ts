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
  /** send through Command mode (does something rather than explains) */
  command?: boolean;
  /** attach the screen first */
  screen?: boolean;
  /** semantic tint of the icon */
  tint?: 'accent' | 'good' | 'warn' | 'bad' | 'cool';
  score: number;
}

export interface LiveState {
  system?: SystemSample | null;
  miner?: MinerStatus | null;
  packages?: PackagesTopic | null;
  calendar?: CalendarTopic | null;
  weather?: WeatherTopic | null;
  media?: MediaState | null;
  screen?: boolean;
}

export function suggestions(s: LiveState): Suggestion[] {
  const out: Suggestion[] = [];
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
  }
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
  out.push({ icon: 'moon', tint: 'accent', title: 'Make it quiet for the night', hint: 'Command · silent fans, lower volume', prompt: 'Switch to silent mode and turn the volume down', command: true, score: new Date().getHours() >= 21 || new Date().getHours() < 6 ? 60 : 18 });
  out.push({ icon: 'lock', tint: 'accent', title: 'Lock my PC', hint: 'Command', prompt: 'Lock my PC', command: true, score: 10 });
  return out.sort((a, b) => b.score - a.score);
}
