// Mock: timeline ({entries}), digest + per-event explain answers. `addTimeline` is used by the
// other monitor mock modules to log what they do.
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockRaw, MockRoute } from '$lib/mock/ext';
import * as X from '$lib/mock/ext';
import { now } from './shared';

// ------------------------------------------------------------------------------------------ timeline

type Raw = { id: string; ts: number; source: string; level: string; title: string; detail?: string };
let tl: Raw[] | null = null;
let tlId = 1000;

function seedTimeline(): Raw[] {
  const e = (min: number, source: string, level: string, title: string, detail?: string): Raw => ({ id: `m${min}`, ts: now() - min * 60e3, source, level, title, detail });
  return [
    e(2, 'ai', 'info', 'Briefing refreshed', 'gemini-3-flash · 1.4 s'),
    e(9, 'camera', 'info', 'Camera viewed from iPhone', 'Live view · 1 min 40 s'),
    e(14, 'packages', 'info', '11 updates available', 'winget 5 · apt 3 · npm 1 · Windows Update 1'),
    e(31, 'network', 'success', 'Speed test finished', '912 Mbps down · 41 Mbps up · 12 ms'),
    e(47, 'processes', 'info', 'Ended chrome.exe', '3 processes · from iPhone'),
    e(52, 'auth', 'success', 'iPhone connected', 'Tailscale · 100.88.12.4'),
    e(66, 'ai', 'warning', 'Unusual CPU use', 'rust-analyzer.exe held 38% CPU for 6 min while you were away'),
    e(118, 'miner', 'success', 'Miner started', 'Pearl · RTX 4070 Laptop · 28.4 MH/s'),
    e(124, 'perf', 'info', 'Charge limit set to 80%', 'ASUS battery care'),
    e(170, 'miner', 'warning', 'Miner paused by thermal guard', 'GPU reached 83°C — resumed at 74°C after 3 min'),
    e(240, 'perf', 'info', 'Performance mode → Balanced'),
    e(262, 'screen', 'info', 'Screen shared to iPad', '12 min · view only'),
    e(318, 'files', 'success', 'Received 3 files from iPhone', 'IMG_2214.HEIC, IMG_2215.HEIC, Receipt.pdf → Downloads'),
    e(380, 'power', 'info', 'Woke from sleep', 'Lid opened · slept 7 h 12 min'),
    e(381, 'network', 'success', 'Wi-Fi reconnected', 'Lighthouse 5G · 6 GHz'),
    e(822, 'power', 'info', 'Went to sleep', 'Lid closed'),
    e(850, 'miner', 'info', 'Miner stopped', 'Session 4 h 06 min · 0.18 PRL'),
    e(910, 'camera', 'warning', 'Camera accessed while locked', 'Snapshot from MacBook Air'),
    e(1010, 'agent', 'success', 'Agent updated to 0.9.2', 'Restarted in 1.8 s'),
    e(1180, 'auth', 'error', 'Pairing code rejected', '3 wrong attempts from 192.168.1.77 · locked for 10 min'),
    e(1310, 'packages', 'success', 'Upgraded 4 packages', 'winget · Node.js LTS, PowerToys, 7-Zip, Git'),
    e(1440, 'mic', 'info', 'Microphone streamed to iPhone', '2 min'),
    e(1530, 'network', 'warning', 'Internet connection lost', 'Back after 48 s · gateway 192.168.1.1 unreachable'),
    e(1620, 'processes', 'success', 'Ended Steam', '6 processes · from iPhone'),
    e(1760, 'ai', 'info', 'Fan curve suggested', 'Quieter CPU curve for Balanced · applied'),
    e(1905, 'perf', 'info', 'Performance mode → Turbo', 'From Control Center'),
    e(2040, 'miner', 'success', 'Miner started', 'Scheduled · idle for 20 min'),
    e(2220, 'power', 'warning', 'Battery below 20%', 'Unplugged · about 35 min left'),
    e(2232, 'power', 'success', 'Charger connected', '240 W · ASUS'),
    e(2400, 'auth', 'success', 'MacBook Air paired', 'Safari · macOS 15'),
    e(2580, 'packages', 'error', 'Windows Update failed', 'KB5046633 · 0x800f0922 — retry tonight'),
    e(2700, 'agent', 'info', 'Agent started', 'v0.9.1 · 41 capabilities'),
  ];
}

function timeline(): Raw[] {
  tl ??= seedTimeline();
  return tl;
}

export function addTimeline(source: string, level: string, title: string, detail?: string) {
  const entry: Raw = { id: `m${tlId++}`, ts: now(), source, level, title, detail };
  timeline().unshift(entry);
  X.publish('timeline', entry);
}

function digest(hours: number): string {
  const since = now() - hours * 3600e3;
  const es = timeline().filter((e) => e.ts >= since);
  const bad = es.filter((e) => e.level === 'warning' || e.level === 'warn' || e.level === 'error');
  const cam = es.filter((e) => e.source === 'camera');
  const miner = es.filter((e) => e.source === 'miner');
  return [
    `A quiet ${hours <= 24 ? 'day' : 'stretch'} overall — **${es.length} events**, ${bad.length ? `**${bad.length} worth a look**` : 'nothing that needs you'}.`,
    '',
    `- **Miner** ran for most of it${miner.some((e) => /thermal/i.test(e.title)) ? ' and the thermal guard paused it once when the GPU touched 83°C; it resumed on its own' : ''}.`,
    cam.length ? `- **Camera** was opened ${cam.length}×${cam.some((e) => e.level === 'warning') ? ', once while the PC was locked (from your MacBook Air)' : ''}.` : '- **Camera** was never accessed.',
    '- **rust-analyzer** spiked to 38% CPU while you were away — it settled after re-indexing.',
    '- **11 updates** are waiting, including a Windows cumulative update that needs a restart.',
    '',
    '**Suggestion:** install the updates tonight and let the miner keep the GPU busy in the meantime.',
  ].join('\n');
}

function explainEvent(e: { source?: string; level?: string; title?: string; detail?: string | null }): string {
  const t = e.title ?? 'This event';
  const bad = e.level === 'warn' || e.level === 'warning' || e.level === 'error';
  const why: Record<string, string> = {
    camera: 'Someone opened the webcam through AlwaysOn. Only paired devices can do that, and the camera light on the PC turns on while it streams.',
    mic: 'A paired device listened through the PC microphone. The stream ends as soon as that device leaves the page.',
    screen: 'A paired device viewed your screen. Viewing is read-only unless remote input was turned on.',
    auth: 'This is about which devices can control your PC. Pairing needs the 6-digit code shown on the PC; repeated wrong codes lock pairing for 10 minutes.',
    miner: 'The miner runs on the GPU when the PC is idle or on schedule. The thermal guard pauses it automatically if the GPU gets too hot.',
    packages: 'Package managers (winget, apt, npm, Windows Update) were checked or updated by the agent.',
    power: 'The PC changed power state — sleep, wake, charger or battery level.',
    perf: 'The ASUS performance profile or battery care setting changed.',
    network: 'Your network connection changed or a test finished.',
    processes: 'An app was ended from AlwaysOn.',
    ai: 'The assistant did some background work, like refreshing your briefing.',
    agent: 'The AlwaysOn agent itself started, restarted or updated.',
    files: 'Files were transferred between a paired device and this PC.',
  };
  return [
    `**${t}**${e.detail ? ` — ${e.detail}` : ''}.`,
    '',
    why[e.source ?? ''] ?? 'The agent logged this so you have a record of what happened on your PC.',
    '',
    bad
      ? "**Worth a look.** If you didn't expect this, check **Devices** in Settings and remove anything you don't recognise."
      : '**Nothing to do** — this is just for your records.',
  ].join('\n');
}

export const routes: MockRoute[] = [
  ['GET', /^\/timeline$/, (_b, _m, q) => ({ entries: timeline().slice(0, Number(q.get('limit') ?? 200)) })],
];

export const raw: MockRaw[] = [
  ['POST', /^\/ai\/summarize-timeline$/, (body, init) => X.sseText(digest(Number(body.hours ?? 24)), init.signal, { feature: 'summarize-timeline' })],
];

export const ask: Record<string, (body: Body) => string> = {
  timeline: (b) => digest(Number((b.data as { hours?: number } | null)?.hours ?? 24)),
  'timeline.event': (b) => explainEvent((b.data ?? {}) as { source?: string; level?: string; title?: string; detail?: string | null }),
};
