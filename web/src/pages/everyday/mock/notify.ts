// Mock data for the Send to PC page (merged by lib/mock/ext/everyday.ts).
import { publish, sleep, fail, type Body, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash, rnd, fmtTime, iso } from './util';

// ============================================================================= desktop (send to PC)

const desktopRoutes: MockRoute[] = [
  ['POST', /^\/notify$/, async (b) => (await sleep(250), b.title || b.body ? { ok: true } : fail(400, 'Add a title or message'))],
  ['POST', /^\/speak$/, async (b) => (await sleep(200), String(b.text ?? '').trim() ? { ok: true } : fail(400, 'Nothing to say'))],
  [
    'POST',
    /^\/open-url$/,
    async (b) => {
      await sleep(250);
      const url = String(b.url ?? '');
      if (!/^(https?|mailto|tel|spotify|steam|discord|ms-settings|zoommtg|msteams|slack|obsidian):/i.test(url)) fail(400, 'That kind of link can’t be opened on your PC');
      return { ok: true };
    },
  ],
  ['POST', /^\/clipboard$/, async () => (await sleep(150), { ok: true })],
];

export const ext: MockExt = {
  routes: desktopRoutes,
  ask: {
  notify: (b) => {
    const d = b.data as { text?: string; mode?: string; style?: string } | null;
    const t = (d?.text ?? '').trim() || 'Dinner is ready';
    const bare = t.replace(/[.!?\s]*$/, '');
    if (d?.style === 'fix')
      return t
        .replace(/\bi\b/g, 'I')
        .replace(/\b(teh|hte)\b/gi, 'the')
        .replace(/\bdont\b/gi, 'don’t')
        .replace(/\bim\b/gi, 'I’m')
        .replace(/\bredy\b/gi, 'ready')
        .replace(/\bpls\b/gi, 'please')
        .replace(/\bur\b/gi, 'your')
        .replace(/\s+/g, ' ')
        .replace(/^./, (c) => c.toUpperCase())
        .replace(/([^.!?])$/, '$1.');
    if (d?.style === 'shorter') {
      const words = bare.split(/\s+/);
      return words.length > 6 ? words.slice(0, 6).join(' ').replace(/[,;:]$/, '') + '.' : `${bare}!`;
    }
    if (d?.mode === 'speak') return `Hey! Quick heads-up: ${bare}. Come take a look when you get a sec.`;
    return t.length < 40 ? `${t.replace(/[.!]*$/, '')} — come down when you can!` : t.replace(/\s+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  },
  },
};
