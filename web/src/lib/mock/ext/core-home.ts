// Home (core polish) mock: the AI briefing answer, the Wake-on-LAN relay and the AI layout suggestion.
//
//   ask['home.briefing']   generated FROM body.data (the facts snapshot Briefing.svelte builds from the
//                          same live topics the widgets read), so the numbers always match the widgets.
//                          Morning → overnight recap; daytime → 2–3 calm facts + exceptions; evening →
//                          tonight's plan; nothing noteworthy → one line.
//   ask['home.layout']     "Suggest a Layout for Me": JSON {order, hidden, sizes, reason} from usage/recents.
//   POST /relay/wake       Wake-on-LAN through a relay (BACKEND GAP: there is no relay service yet —
//                          the PC is asleep, so the agent can't send the magic packet itself).
//   POST /relay/notify-online  "Notify me when back online" (BACKEND GAP: relay push subscription).

import type { MockRoute, Body } from '../ext';
import { sleep } from '../ext';
import { composeBriefing, type BriefFacts } from '$widgets/briefing-facts';

// The answer is the on-device composer (the same text Briefing falls back to offline), so the mock and
// the fallback can never drift apart and every number comes from the facts snapshot.
function briefing(body: Body): string {
  return composeBriefing((body.data ?? {}) as Partial<BriefFacts>);
}

// "Suggest a Layout for Me": rank widgets by what the user opens most (recents) + what's live right now.
function layout(body: Body): string {
  const d = (body.data ?? {}) as { recents?: string[]; available?: string[]; live?: Record<string, boolean> };
  const avail = d.available ?? [];
  const score: Record<string, number> = {};
  const map: Record<string, string> = { miner: 'miner', system: 'system', calendar: 'calendar', media: 'media', packages: 'updates', weather: 'weather', camera: 'camera', network: 'network', battery: 'battery', processes: 'processes', timeline: 'alerts' };
  (d.recents ?? []).forEach((r, i) => {
    const w = map[r.split('/')[0]];
    if (w) score[w] = (score[w] ?? 0) + (8 - Math.min(i, 7));
  });
  const base = ['briefing', 'system', 'miner', 'toggles', 'calendar', 'weather', 'media', 'updates', 'battery', 'network', 'storage', 'processes', 'alerts', 'camera'];
  base.forEach((id, i) => (score[id] = (score[id] ?? 0) + (base.length - i) * 0.6));
  score.briefing = 99;
  if (d.live?.mediaPlaying) score.media = (score.media ?? 0) + 6;
  if (d.live?.minerMining) score.miner = (score.miner ?? 0) + 4;
  const ranked = avail.filter((id) => base.includes(id)).sort((a, b) => (score[b] ?? 0) - (score[a] ?? 0));
  const keep = ranked.slice(0, 9);
  const hidden = ranked.slice(9);
  return JSON.stringify({
    order: [...keep, ...hidden],
    hidden,
    sizes: { system: 'large', calendar: 'small', weather: 'small', updates: 'small', battery: 'small', briefing: 'medium' },
    stacks: [['weather', 'battery']].filter((s) => s.every((x) => keep.includes(x))),
    reason: `System and Miner first — you open them most. Weather and Battery share a stack; ${hidden.length ? `${hidden.map((h) => h[0].toUpperCase() + h.slice(1)).join(', ')} move to the Add sheet` : 'nothing is removed'}.`,
  });
}

export const ask: Record<string, (body: Body) => string> = {
  'home.briefing': briefing,
  'home.layout': layout,
};

export const routes: MockRoute[] = [
  [
    'POST',
    /^\/relay\/wake$/,
    async (b) => {
      await sleep(900);
      return { ok: true, relay: 'home-router', mac: (b.mac as string) || '9c:6b:00:1f:22:a4', sent_ms: Date.now(), eta_s: 25 };
    },
  ],
  [
    'POST',
    /^\/relay\/notify-online$/,
    async (b) => {
      await sleep(400);
      return { ok: true, subscribed: b.enabled !== false };
    },
  ],
];
