// Mock for Clipboard: PC clipboard + AI tools.
import type { ClipboardContent } from '$lib/types/desktop';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

const SAMPLE = `hey — quick recap from today's call:\n\n- move the  miner to night-only (11pm -7am)\n-  fan curve feels too loud on balanced,try something quieter\n- order the 2tb ssd before friday ?? prices r going up\n\nalso the wifi keeps dropping when the gpu is under load, might be the 5ghz band. lmk`;
let clip: ClipboardContent = { kind: 'text', text: SAMPLE, truncated: false };

const CLEAN = `Hey — quick recap from today's call:\n\n- Move the miner to night-only (11 pm – 7 am).\n- The fan curve feels too loud on Balanced; try something quieter.\n- Order the 2 TB SSD before Friday — prices are going up.\n\nAlso, the Wi-Fi keeps dropping when the GPU is under load. It might be the 5 GHz band. Let me know.`;
const TRANSLATE = `Hola — resumen rápido de la llamada de hoy:\n\n- Pasar el minero a solo de noche (de 23:00 a 7:00).\n- La curva del ventilador suena demasiado en Equilibrado; prueba algo más silencioso.\n- Pedir el SSD de 2 TB antes del viernes: los precios están subiendo.\n\nAdemás, el Wi-Fi se cae cuando la GPU está bajo carga; podría ser la banda de 5 GHz. Avísame.`;
const SUMMARY = `**Three to-dos from the call:** switch the miner to nights only, make the Balanced fan curve quieter, and buy the 2 TB SSD before Friday.\n\nOne open issue: Wi-Fi drops under GPU load — possibly the 5 GHz band.`;
const clipText = (b: Body) => String((b.data as { text?: string } | null)?.text ?? '');
const generic = (kind: string, t: string) =>
  kind === 'summarize'
    ? `**In short:** ${t.split(/[.\n]/).find((s) => s.trim().length > 12)?.trim() ?? t.slice(0, 80)}.`
    : kind === 'translate'
      ? `(ES) ${t}`
      : t.replace(/\s+/g, ' ').replace(/\s([,.;!?])/g, '$1').replace(/^./, (c) => c.toUpperCase()).trim();

export const routes: MockRoute[] = [
  ['GET', /^\/clipboard$/, () => clip],
  ['POST', /^\/clipboard$/, (b) => {
    if (typeof b.text === 'string') clip = { kind: 'text', text: b.text, truncated: false };
    else if (typeof b.image === 'string') clip = { kind: 'image', image: b.image, width: 1170, height: 2532 };
    return { ok: true };
  }],
];
export const ask = {
  'clipboard.cleanup': (b: Body) => (clipText(b) === SAMPLE ? CLEAN : generic('cleanup', clipText(b))),
  'clipboard.translate': (b: Body) => {
    const lang = String((b.data as { language?: string } | null)?.language ?? 'Spanish');
    if (lang === 'English') return clipText(b) === SAMPLE ? CLEAN : generic('cleanup', clipText(b));
    return clipText(b) === SAMPLE && lang === 'Spanish' ? TRANSLATE : `(${lang.slice(0, 2).toUpperCase()}) ${clipText(b)}`;
  },
  'clipboard.summarize': (b: Body) => (clipText(b) === SAMPLE ? SUMMARY : generic('summarize', clipText(b))),
};
export const actions: MockAction[] = [
  { id: 'clipboard.set', title: 'Set clipboard', args: { text: 'string' }, dangerous: false, run: (a) => ((clip = { kind: 'text', text: String(a.text ?? ''), truncated: false }), { ok: true }) },
  { id: 'clipboard.get', title: 'Read clipboard', args: null, dangerous: false, run: () => clip },
];
