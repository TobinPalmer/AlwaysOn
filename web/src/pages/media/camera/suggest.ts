// Frame- and event-aware questions for the camera AI sheet: the last person / pet events become
// "Who walked by at 7:42 PM?" / "Is the cat still on the sofa?", plus one question that fits the
// camera and the light level of the current frame.

import { timeOfDay } from '$lib/core/format';
import type { CameraEvent } from './types';

const DAY = 86_400_000;

export function cameraSuggestions(events: CameraEvent[], o: { desk: boolean; luma: number | null; now?: number }): string[] {
  const now = o.now ?? Date.now();
  const recent = events.filter((e) => now - e.ts < DAY);
  const out: { q: string; ts: number }[] = [];
  const person = recent.find((e) => e.kind === 'person');
  const pet = recent.find((e) => e.kind === 'pet');
  if (person) out.push({ q: o.desk && person.where === 'at the desk' ? `Who was at the desk at ${timeOfDay(person.ts)}?` : `Who walked by at ${timeOfDay(person.ts)}?`, ts: person.ts });
  if (pet) {
    const who = (pet.label ?? 'pet').toLowerCase();
    out.push({ q: pet.where ? `Is the ${who} still ${pet.where}?` : `Where is the ${who} now?`, ts: pet.ts });
  }
  // newest event first, at most two
  const qs = out.sort((a, b) => b.ts - a.ts).map((x) => x.q);
  qs.push(o.desk ? 'Is anyone at the desk?' : 'Is anyone there?');
  if (o.luma !== null && o.luma < 0.22) qs.push('Are the lights on?');
  else if (!o.desk) qs.push('Is the window open?');
  if (recent.length > 2) qs.push('Summarize today');
  return [...new Set(qs)].slice(0, 4);
}
