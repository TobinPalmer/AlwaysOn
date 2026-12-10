// Demo-only Talk & Listen data for the mock layer (wired into lib/mock/ext/media.ts):
//   • MicFeed       — rides along the mock /stream/mic socket: streams live captions of the TV
//                     murmur (partials that revise, then finalize) and synthesises + reports sound
//                     events (doorbell ding-dong, dog barks…) into the PCM so the waveform shows them.
//   • talkbackRoutes — GET /tts/voices (installed SAPI voices), POST /speak {text, rate, voice, chime},
//                     GET/PUT /mic/alerts {sounds, push, recent}.
//   • talkbackAsk   — /ai/ask topics `talkback.rewrite` (polite / shorter / Spanish rewrites),
//                     `talkback.summary` ("What did I miss?" over captions, or over the background
//                     sound-alert log when `data.source === 'alerts'`) and `talkback.translate` (live captions).
//   • a synthetic phone mic under automation (navigator.webdriver) so screenshots can show talking.

import { fail, sleep, type Body, type MockRoute } from '$lib/mock/ext';
import type { MicAlerts, SoundKind, TtsVoice } from '../talkback/types';

// ------------------------------------------------------------------------------------------ voices

export const VOICES: TtsVoice[] = [
  { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US', gender: 'female' },
  { name: 'Microsoft Guy Online (Natural) - English (United States)', lang: 'en-US', gender: 'male' },
  { name: 'Microsoft Zira Desktop - English (United States)', lang: 'en-US', gender: 'female' },
  { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US', gender: 'male' },
  { name: 'Microsoft Hazel Desktop - English (Great Britain)', lang: 'en-GB', gender: 'female' },
  { name: 'Microsoft Elvira Online (Natural) - Spanish (Spain)', lang: 'es-ES', gender: 'female' },
  { name: 'Microsoft Helena Desktop - Spanish (Spain)', lang: 'es-ES', gender: 'female' },
  { name: 'Microsoft Sabina Desktop - Spanish (Mexico)', lang: 'es-MX', gender: 'female' },
];

const MIN = 60_000;
const alerts: Required<MicAlerts> = {
  sounds: { doorbell: true, knock: true, alarm: true, baby: false, glass: true, dog: false, appliance: false },
  push: true,
  recent: [
    // 27 min ago lines up with the camera's "person" clip (mock/cameraEvents.ts), so Heard → opens it
    { kind: 'doorbell', confidence: 0.94, ts: Date.now() - 27 * MIN - 4000 },
    { kind: 'dog', confidence: 0.88, ts: Date.now() - 128 * MIN },
    { kind: 'appliance', confidence: 0.91, ts: Date.now() - 196 * MIN },
  ],
};

function remember(kind: SoundKind, confidence: number, ts: number) {
  alerts.recent.unshift({ kind, confidence, ts });
  alerts.recent.length = Math.min(alerts.recent.length, 20);
}

async function speak(b: Body) {
  const text = String(b.text ?? '').trim();
  if (!text) fail(400, 'Nothing to say');
  if (text.length > 1000) fail(400, 'That message is too long to speak');
  if (b.voice != null && !VOICES.some((v) => v.name === b.voice)) fail(404, "That voice isn't installed on your PC");
  await sleep(180 + (b.chime ? 220 : 0));
  return { ok: true };
}

export const talkbackRoutes: MockRoute[] = [
  ['GET', /^\/tts\/voices$/, () => ({ voices: VOICES, default: VOICES[0].name })],
  ['POST', /^\/speak$/, (b) => speak(b)],
  ['GET', /^\/mic\/alerts$/, () => structuredClone(alerts)],
  [
    'PUT',
    /^\/mic\/alerts$/,
    async (b) => {
      await sleep(160);
      const next = (b.sounds ?? {}) as Partial<Record<SoundKind, unknown>>;
      for (const k of Object.keys(alerts.sounds) as SoundKind[]) if (typeof next[k] === 'boolean') alerts.sounds[k] = next[k] as boolean;
      if (typeof b.push === 'boolean') alerts.push = b.push;
      return structuredClone(alerts);
    },
  ],
];

// ------------------------------------------------------------------------------------------ AI rewrite

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?¡¿…\s]+$/g, '')
    .trim();

const KNOWN: Record<string, { polite: string; short: string; es: string }> = {
  "dinner's ready": {
    polite: "Dinner's ready whenever you are — come and join us when you get a moment.",
    short: 'Dinner!',
    es: '¡La cena está lista!',
  },
  'be right there': { polite: "I'll be right there — thanks for waiting.", short: 'Coming!', es: 'Ya voy, enseguida estoy ahí.' },
  'can you check your phone': {
    polite: "Sorry to interrupt — could you take a quick look at your phone when you get a chance? I've sent you a message.",
    short: 'Check your phone, please.',
    es: '¿Puedes mirar tu teléfono?',
  },
  'time to go': { polite: "Hey, it's about time for us to head out — whenever you're ready.", short: 'Time to go!', es: 'Es hora de irnos.' },
  'please feed the cat': { polite: "Could you please feed Mochi when you get a moment? Thank you!", short: 'Feed the cat, please.', es: 'Por favor, dale de comer al gato.' },
  'can you take the trash out tonight': {
    polite: "Hi! Would you mind taking the trash out tonight, please? It goes out first thing tomorrow. Thank you!",
    short: 'Trash out tonight, please.',
    es: '¿Puedes sacar la basura esta noche, por favor?',
  },
  'turn the music down': { polite: 'Sorry — could you turn the music down a little, please? Thanks so much.', short: 'Music down, please.', es: '¿Puedes bajar la música, por favor?' },
  "i'm on my way home": { polite: "Just letting you know I'm on my way home now — see you soon!", short: 'On my way home.', es: 'Voy de camino a casa.' },
};

const ES_WORDS: Record<string, string> = {
  hi: 'hola', hello: 'hola', please: 'por favor', thanks: 'gracias', 'thank you': 'gracias', dinner: 'la cena', lunch: 'el almuerzo', ready: 'listo',
  home: 'casa', now: 'ahora', tonight: 'esta noche', tomorrow: 'mañana', yes: 'sí', no: 'no', come: 'ven', here: 'aquí', down: 'abajo',
};

function rewrite(b: Body): string {
  const d = (b.data ?? {}) as { text?: string; mode?: string };
  const text = String(d.text ?? '').trim();
  const mode = d.mode === 'short' || d.mode === 'es' ? d.mode : 'polite';
  if (!text) return '';
  const k = KNOWN[norm(text)];
  if (k) return k[mode];
  const bare = text.replace(/[.!?…]+$/, '');
  const lower = bare.charAt(0).toLowerCase() + bare.slice(1);
  if (mode === 'polite') {
    const ask = /^(can|could|will|would) you\s+/i;
    if (ask.test(bare)) return `Hi! Would you mind ${toGerund(bare.replace(ask, ''))}, please? Thank you so much.`;
    if (text.endsWith('?')) return `Sorry to bother you — ${lower}? Thanks!`;
    return `Hi there — ${lower}, please. Thank you!`;
  }
  if (mode === 'short') {
    const words = bare
      .replace(/^(hey|hi|hello|so|um|okay|ok),?\s+/i, '')
      .replace(/\b(please|just|really|actually|basically|maybe|i think|i was wondering if|could you|can you|would you)\b\s*/gi, '')
      .split(/[,;—–-]\s*/)[0]
      .trim()
      .split(/\s+/)
      .slice(0, 6)
      .join(' ');
    const s = words.charAt(0).toUpperCase() + words.slice(1);
    return s + (s.split(' ').length < 4 ? ', please.' : '.');
  }
  const dict = Object.entries(ES_WORDS).sort((a, z) => z[0].length - a[0].length);
  let out = ' ' + bare.toLowerCase() + ' ';
  for (const [en, es] of dict) out = out.replace(new RegExp(`\\b${en}\\b`, 'g'), es);
  out = out.trim();
  return (text.endsWith('?') ? '¿' : '') + out.charAt(0).toUpperCase() + out.slice(1) + (text.endsWith('?') ? '?' : '.');
}

function toGerund(phrase: string): string {
  const [verb, ...rest] = phrase.split(/\s+/);
  if (!verb) return phrase;
  const v = verb.toLowerCase();
  const g = v.endsWith('ie') ? v.slice(0, -2) + 'ying' : v.endsWith('e') && !v.endsWith('ee') ? v.slice(0, -1) + 'ing' : /[^aeiou][aeiou][bdgmnpt]$/.test(v) && v.length <= 4 ? v + v.slice(-1) + 'ing' : v + 'ing';
  return [g, ...rest].join(' ');
}

// ------------------------------------------------------------------------------------------ AI catch-up + translation

const SOUND_WORDS: Record<SoundKind, string> = {
  doorbell: 'The **doorbell** rang',
  knock: 'Someone **knocked**',
  alarm: 'A **smoke alarm** went off',
  baby: 'The **baby** was crying',
  glass: 'Something like **breaking glass**',
  dog: 'The **dog** barked',
  appliance: 'An **appliance** beeped',
};

const ALERT_NOTES: Record<SoundKind, string> = {
  doorbell: 'probably a delivery or a visitor — check the porch',
  knock: 'someone was at the door',
  alarm: '**check on the house now** if nobody is home',
  baby: 'the baby woke up',
  glass: '**worth a look on the camera**',
  dog: 'likely reacting to the doorbell or someone outside',
  appliance: 'the wash or the oven probably finished',
};

/** "What did I miss?" with nobody listening: a recap of the agent's background sound-alert log */
function alertRecap(sounds: { kind: SoundKind; ts: number; alerted?: boolean }[]): string {
  if (!sounds.length) return 'Nothing was heard at your PC today — all quiet.';
  const at = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const old = [...sounds].sort((a, z) => a.ts - z.ts);
  const urgent = old.some((s) => s.kind === 'alarm' || s.kind === 'glass');
  const out = [urgent ? '**Something may need your attention.**' : `${old.length === 1 ? 'One sound' : `${old.length} sounds`} at home today — nothing urgent.`];
  for (const s of old.slice(-4)) out.push(`- **${at(s.ts)}** · ${SOUND_WORDS[s.kind].replace(/\*\*/g, '')} — ${ALERT_NOTES[s.kind]}${s.alerted === false ? ' _(alerts are off for this)_' : ''}.`);
  if (!urgent) out.push('- No smoke alarms or breaking glass.');
  return out.join('\n');
}

function summary(b: Body): string {
  const d = (b.data ?? {}) as { lines?: string[]; sounds?: { kind: SoundKind; ts: number; alerted?: boolean }[]; source?: string };
  const lines = (d.lines ?? []).map(String);
  const sounds = d.sounds ?? [];
  if (d.source === 'alerts') return alertRecap(sounds);
  const all = lines.join(' ').toLowerCase();
  const out: string[] = [];
  if (!lines.length && !sounds.length) return "Nothing yet — it's been quiet since you started listening.";
  const tv = /forecast|council|oven|butter|glaze|degrees/.test(all);
  out.push(tv ? "Mostly the TV — nobody spoke to the room." : 'A little conversation, nothing addressed to you.');
  if (/forecast|degrees overnight|jacket/.test(all)) out.push('- **Weather:** around 4° overnight — bring a jacket tomorrow.');
  if (/council|bike lanes/.test(all)) out.push('- **News:** the council votes on the Harbour Street bike lanes after the break.');
  if (/butter|oven|glaze|fold/.test(all)) out.push('- **Cooking show:** flaky pastry — 25 min at 200°, now making a lemon glaze.');
  for (const s of sounds.slice(0, 2)) {
    const at = new Date(s.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    out.push(`- ${SOUND_WORDS[s.kind] ?? 'A sound'} at ${at}.`);
  }
  if (out.length === 1 && lines.length) out.push(`- Last heard: “${lines[lines.length - 1]}”`);
  return out.join('\n');
}

/** finals of LINES (the `b` of `a|b`) → es / fr / de */
const TR: Record<string, Partial<Record<string, string>>> = {
  "—and that's the forecast for the weekend.": { es: '—y ese es el pronóstico para el fin de semana.', fr: '—et voilà la météo du week-end.', de: '—und das ist die Vorhersage fürs Wochenende.' },
  'Temperatures drop to around four degrees overnight,': { es: 'Las temperaturas bajan a unos cuatro grados durante la noche,', fr: 'Les températures descendent à environ quatre degrés cette nuit,', de: 'Die Temperaturen sinken über Nacht auf etwa vier Grad,' },
  "so if you're heading out early tomorrow, bring a jacket.": { es: 'así que si sales temprano mañana, lleva una chaqueta.', fr: 'alors si vous sortez tôt demain, prenez une veste.', de: 'wenn Sie also morgen früh rausgehen, nehmen Sie eine Jacke mit.' },
  'Coming up after the break: the city council votes on the new bike lanes along Harbour Street.': { es: 'Después de la pausa: el ayuntamiento vota los nuevos carriles bici de Harbour Street.', fr: 'Après la pause : le conseil municipal vote sur les nouvelles pistes cyclables de Harbour Street.', de: 'Nach der Pause: Der Stadtrat stimmt über die neuen Radwege in der Harbour Street ab.' },
  'Now, back to the kitchen.': { es: 'Y ahora, de vuelta a la cocina.', fr: 'Et maintenant, retour en cuisine.', de: 'Und jetzt zurück in die Küche.' },
  "You want the butter to be really cold — that's what gives you those flakey layers.": { es: 'La mantequilla tiene que estar muy fría: eso es lo que da esas capas hojaldradas.', fr: 'Le beurre doit être bien froid — c’est ce qui donne ces couches feuilletées.', de: 'Die Butter muss richtig kalt sein — das sorgt für die blättrigen Schichten.' },
  'Fold it over once, give it a quarter turn, and fold again.': { es: 'Dóblala una vez, dale un cuarto de vuelta y vuelve a doblar.', fr: 'Pliez une fois, faites un quart de tour, et repliez.', de: 'Einmal falten, eine Vierteldrehung, und nochmal falten.' },
  "Don't worry if it looks a little rough at this stage.": { es: 'No te preocupes si se ve un poco tosca en este punto.', fr: 'Ne vous inquiétez pas si c’est un peu irrégulier à ce stade.', de: 'Keine Sorge, wenn es jetzt noch etwas grob aussieht.' },
  'Into the oven at two hundred degrees for twenty-five minutes.': { es: 'Al horno a doscientos grados durante veinticinco minutos.', fr: 'Au four à deux cents degrés pendant vingt-cinq minutes.', de: 'Bei zweihundert Grad für fünfundzwanzig Minuten in den Ofen.' },
  "And while that's baking, let's make the glaze.": { es: 'Y mientras se hornea, hagamos el glaseado.', fr: 'Et pendant la cuisson, préparons le glaçage.', de: 'Und während das backt, machen wir die Glasur.' },
  'Just icing sugar, a squeeze of lemon, and a tiny pinch of salt.': { es: 'Solo azúcar glas, un chorrito de limón y una pizca de sal.', fr: 'Juste du sucre glace, un filet de citron et une pincée de sel.', de: 'Nur Puderzucker, ein Spritzer Zitrone und eine Prise Salz.' },
  "Isn't that beautiful? Look at that colour.": { es: '¿No es precioso? Mira ese color.', fr: 'C’est magnifique, non ? Regardez cette couleur.', de: 'Ist das nicht schön? Schauen Sie sich die Farbe an.' },
};

function translate(b: Body): string {
  const d = (b.data ?? {}) as { text?: string; lang?: string };
  const text = String(d.text ?? '').trim();
  return TR[text]?.[String(d.lang)] ?? text;
}

export const talkbackAsk = { 'talkback.rewrite': rewrite, 'talkback.summary': summary, 'talkback.translate': translate };

// ------------------------------------------------------------------------------------------ captions + sounds

/** TV dialogue drifting in from the living room. `a|b` = the recogniser first hears a, then fixes it to b. */
const LINES = [
  "—and that's the forecast for the weekend.",
  'Temperatures drop to around for|four degrees overnight,',
  "so if you're heading out early tomorrow, bring a jacket.",
  'Coming up after the break: the city council votes on the new bike lanes along Harbor|Harbour Street.',
  'Now, back to the kitchen.',
  "You want the butter to be really cold — that's what gives you those flaky|flakey layers.",
  'Fold it over once, give it a quarter turn, and fold again.',
  "Don't worry if it looks a little rough at this stage.",
  'Into the oven at two hundred degrees for twenty-five minutes.',
  "And while that's baking, let's make the glaze.",
  'Just icing sugar, a squeeze of lemon, and a tiny pinch of salt.',
  "Isn't that beautiful? Look at that colour.",
];

const RATE = 16000;

function synth(kind: SoundKind): Float32Array {
  const dur = { doorbell: 1.6, dog: 0.95, baby: 2.4, alarm: 2.6, glass: 1.1, knock: 0.9, appliance: 1.3 }[kind];
  const n = Math.round(dur * RATE);
  const f = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const w = Math.random() * 2 - 1;
    let s = 0;
    if (kind === 'doorbell') {
      // ding (E5) … dong (C5), struck-bar partials with exponential decay
      for (const [f0, at] of [
        [659.25, 0],
        [523.25, 0.5],
      ] as const) {
        if (t < at) continue;
        const u = t - at;
        const env = Math.min(1, u * 400) * Math.exp(-u * 3.2);
        s += env * (Math.sin(2 * Math.PI * f0 * u) + 0.35 * Math.sin(2 * Math.PI * f0 * 2.76 * u) + 0.12 * Math.sin(2 * Math.PI * f0 * 5.4 * u)) * 0.2;
      }
    } else if (kind === 'dog') {
      for (const at of [0, 0.3, 0.62]) {
        const u = t - at;
        if (u < 0 || u > 0.16) continue;
        const env = Math.sin((Math.PI * u) / 0.16) ** 0.6;
        lp += 0.3 * (w - lp);
        const f0 = 420 - u * 900;
        s += env * (0.5 * Math.sign(Math.sin(2 * Math.PI * f0 * u)) * 0.4 + lp * 0.8) * 0.45;
      }
    } else if (kind === 'baby') {
      for (const [at, len] of [
        [0, 1.1],
        [1.3, 1.0],
      ] as const) {
        const u = t - at;
        if (u < 0 || u > len) continue;
        const env = Math.sin((Math.PI * u) / len) ** 0.5;
        const f0 = 430 + 90 * Math.sin(Math.PI * (u / len)) + 14 * Math.sin(2 * Math.PI * 6 * u);
        const ph = 2 * Math.PI * f0 * u;
        s += env * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.3 * Math.sin(3 * ph)) * 0.12;
      }
    } else if (kind === 'alarm') {
      const on = t % 0.9 < 0.5;
      s = on ? Math.sin(2 * Math.PI * 3150 * t) * 0.14 : 0;
    } else if (kind === 'knock') {
      // three knuckle thumps on a door: low-passed noise burst + a woody ~180 Hz body
      for (const at of [0, 0.24, 0.48]) {
        const u = t - at;
        if (u < 0 || u > 0.12) continue;
        lp += 0.12 * (w - lp);
        s += Math.exp(-u * 45) * (lp * 1.6 + 0.4 * Math.sin(2 * Math.PI * 180 * u)) * 0.5;
      }
    } else if (kind === 'appliance') {
      // three short 2 kHz beeps
      const u = t % 0.4;
      s = t < 1.2 && u < 0.18 ? Math.sin(2 * Math.PI * 2050 * t) * 0.12 * Math.min(1, u * 300, (0.18 - u) * 300) : 0;
    } else {
      // glass: a crack of noise, then bright decaying shards
      const crack = Math.exp(-t * 28) * w * 0.6;
      let ring = 0;
      for (const fr of [2630, 3410, 4870, 6120]) ring += Math.sin(2 * Math.PI * fr * t + fr) * Math.exp(-t * (5 + fr / 1500));
      s = crack + ring * 0.08 * (t > 0.02 ? 1 : 0) + (t > 0.25 && t < 0.6 ? w * 0.05 * Math.exp(-(t - 0.25) * 10) : 0);
    }
    f[i] = s;
  }
  return f;
}

let firstEver = true;
let lineCursor = 0;

interface TvClock {
  tvUntil: number;
  tvNext: number;
}

/**
 * Attach to the mock mic socket: call `step()` for every 40 ms chunk right before it's sent. It
 * steers the socket's TV-murmur timing so captions line up with the audible speech, mixes sound
 * events into `out`, and returns the JSON messages to emit.
 */
export class MicFeed {
  #started = false;
  #prevTv = false;
  #seg = Math.floor(Date.now() / 1000) % 100000;
  #words: string[] | null = null;
  #lineStart = 0;
  #shown = 0;
  #sent = 0;
  #per = 330;
  #nextSound = 0;
  #sound: { kind: SoundKind; pcm: Float32Array; pos: number; at: number; told: boolean } | null = null;

  step(now: number, clock: TvClock, out: Int16Array, tv: boolean): object[] {
    const msgs: object[] = [];
    if (!this.#started) {
      this.#started = true;
      clock.tvNext = now + 150;
      this.#nextSound = now + (firstEver ? 1000 : 16000 + Math.random() * 22000);
    }
    // ---- captions, synced to the murmur
    if (tv && !this.#prevTv) {
      const line = LINES[lineCursor++ % LINES.length];
      this.#words = line.split(/\s+/);
      this.#per = 300 + Math.random() * 60;
      this.#lineStart = now;
      // the first line was already playing when we connected: the recogniser catches up at once
      this.#shown = firstEver && lineCursor === 1 ? 2 : 1;
      this.#sent = 0;
      this.#seg++;
      clock.tvUntil = now + this.#words.length * this.#per + 260;
      clock.tvNext = clock.tvUntil + (Math.random() < 0.18 ? 3500 + Math.random() * 3000 : 450 + Math.random() * 1300);
    }
    if (this.#words) {
      const n = Math.min(this.#words.length, Math.max(this.#shown, Math.floor((now - this.#lineStart) / this.#per) + 1));
      if (!tv) {
        msgs.push({ type: 'caption', id: this.#seg, text: render(this.#words, this.#words.length, true), final: true, ts: this.#lineStart });
        this.#words = null;
      } else if (n > this.#sent) {
        this.#sent = n;
        msgs.push({ type: 'caption', id: this.#seg, text: render(this.#words, n, false), final: false, ts: this.#lineStart });
      }
    }
    this.#prevTv = tv;
    // ---- sound events
    if (!this.#sound && now >= this.#nextSound) {
      const kind: SoundKind = firstEver ? 'doorbell' : pick();
      firstEver = false;
      this.#sound = { kind, pcm: synth(kind), pos: 0, at: now, told: false };
    }
    const s = this.#sound;
    if (s) {
      for (let i = 0; i < out.length && s.pos < s.pcm.length; i++, s.pos++) out[i] = Math.max(-32768, Math.min(32767, out[i] + Math.round(s.pcm[s.pos] * 32767)));
      if (!s.told && now - s.at > 380) {
        s.told = true;
        const confidence = Math.round((0.82 + Math.random() * 0.16) * 100) / 100;
        msgs.push({ type: 'sound', kind: s.kind, confidence, ts: s.at });
        remember(s.kind, confidence, s.at);
      }
      if (s.pos >= s.pcm.length && s.told) {
        this.#sound = null;
        this.#nextSound = now + 18000 + Math.random() * 26000;
      }
    }
    return msgs;
  }
}

function pick(): SoundKind {
  const r = Math.random();
  return r < 0.34 ? 'dog' : r < 0.56 ? 'doorbell' : r < 0.68 ? 'knock' : r < 0.8 ? 'baby' : r < 0.9 ? 'appliance' : r < 0.96 ? 'glass' : 'alarm';
}

function render(words: string[], n: number, final: boolean): string {
  return words
    .slice(0, n)
    .map((w, i) => {
      const [first, fixed] = w.split('|');
      if (fixed === undefined) return first;
      return final || i < n - 1 ? fixed : first;
    })
    .join(' ');
}

// ------------------------------------------------------------------------------------------ synthetic phone mic (automation only)

/** Speech-like test signal (voiced syllables with a pitch contour) as a MediaStream. */
function fakeVoice(): MediaStream {
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.value = 160;
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 4.2;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = 0.5;
  const amp = ctx.createGain();
  amp.gain.value = 0.5;
  lfo.connect(lfoGain).connect(amp.gain);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 900;
  bp.Q.value = 0.8;
  const dest = ctx.createMediaStreamDestination();
  osc.connect(bp).connect(amp).connect(dest);
  const t = ctx.currentTime;
  for (let i = 0; i < 40; i++) osc.frequency.setValueAtTime(140 + ((i * 37) % 60), t + i * 0.23);
  osc.start();
  lfo.start();
  void ctx.resume();
  return dest.stream;
}

if (typeof navigator !== 'undefined' && navigator.webdriver && navigator.mediaDevices?.getUserMedia) {
  navigator.mediaDevices.getUserMedia = async () => fakeVoice();
}
