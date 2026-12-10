// Mock for Clipboard: PC clipboard, the `clipboard` change topic, the PC's clipboard history and
// the AI tools (Clean Up / Translate / Summarize, code + JSON helpers, OCR/describe via /ai/vision).
//
// The history holds two images (a receipt photo and a desktop screenshot) with thumbnails served by
// GET /clipboard/history/{id}/thumb, and recent sensitive clips (a one-time code 35 s old, a Wi-Fi
// password 80 s old) so the masking + two-minute expiry countdown are visible on first load. The
// `clipboard` topic is published only on change (cadence 0); nothing here polls.
//
// Debug: `#/clipboard?demo=url|otp|code|json|address|email|image|private` puts that kind of clip on
// the fake PC (once per value) so every content-aware state can be screenshotted.
//
// History entries carry `source_app` like the real agent (exe of the copying app; `ao-agent.exe` for
// clips set through POST /clipboard), and DELETE /clipboard/history/{id} removes one entry.
import type { ClipboardContent, ClipboardHistoryEntry, ClipboardTopic } from '$lib/types/desktop';
import { EXT, publish, sleep, sse, fail, type Body, type MockAction, type MockRaw, type MockRoute } from '$lib/mock/ext';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

// ------------------------------------------------------------------ sample clips

const SAMPLE = `hey — quick recap from today's call:\n\n- move the  miner to night-only (11pm -7am)\n-  fan curve feels too loud on balanced,try something quieter\n- order the 2tb ssd before friday ?? prices r going up\n\nalso the wifi keeps dropping when the gpu is under load, might be the 5ghz band. lmk`;
const URL_CLIP = 'https://www.theverge.com/2026/12/9/24318842/nvidia-rtx-5080-super-review-benchmarks?utm_source=twitter&utm_medium=social&utm_campaign=verge_social&fbclid=IwAR2xQ9';
const OTP_CLIP = 'Your Microsoft account verification code is 482913. It expires in 10 minutes.';
const CODE_CLIP = `pub async fn poll_clipboard(ctx:&Ctx)->Result<()>{
    let mut last=None;
    loop{
        let seq=platform::clipboard_seq();
        if seq==last {tokio::time::sleep(Duration::from_millis(1500)).await;continue}
        last=seq;
        if let Some(e)=snapshot(){ ctx.hub().publish("clipboard",preview(&e)); }
    }
}`;
const JSON_CLIP = `{"miner":"bzminer","algo":"kheavyhash","pool":"stratum+ssl://kas.2miners.com:16119","wallet":"kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva","worker":"desk-4080","intensity":85,"devices":[0],"schedule":{"start":"23:00","end":"07:00"}}`;
const ADDRESS_CLIP = 'Tartine Bakery\n600 Guerrero St, San Francisco, CA 94110';
const EMAIL_CLIP = 'maya.lindqvist@northwind.studio';
const PS_CLIP = "Get-PnpDevice -Class Bluetooth | Where-Object Status -eq 'Error' | Format-Table FriendlyName, InstanceId";
const FLIGHT_CLIP = 'UA 1342 · SFO → SEA · Thu 12 Dec · departs 7:05 AM · gate F12 · seat 14C · confirmation K7PX2M';
const WIFI_CLIP = 'Guest Wi-Fi: Hearth-5G — password amber-fox-2291';
const REPLY_CLIP = 'Thanks for the quick turnaround on the quote — Tuesday works for the install. Could you confirm the arrival window and whether you need access to the breaker panel?';

// ------------------------------------------------------------------ fake receipt photo (canvas)

const RECEIPT_LINES = [
  ['CAFÈ EL MAGNÍFIC', 'c', 1.25],
  ["Carrer de l'Argenteria, 64", 'c'],
  ['08003 Barcelona · NIF B-61234567', 'c'],
  ['-', 'rule'],
  ['Mesa 7|09/12/2026 10:42'],
  ['-', 'rule'],
  ['2  Café con leche|5,60'],
  ['1  Cruasán de mantequilla|2,80'],
  ['1  Tostada con tomate|4,50'],
  ['1  Zumo de naranja natural|3,90'],
  ['-', 'rule'],
  ['Base imponible|15,27'],
  ['IVA 10%|1,53'],
  ['TOTAL|16,80 €', 'b', 1.2],
  ['Pagado con tarjeta|**** 4417'],
  ['-', 'rule'],
  ['¡Gracias por su visita!', 'c'],
  ['WiFi: Magnific_Guest · Clave: cafe2026', 'c'],
] as const;
export const RECEIPT_TEXT = `CAFÈ EL MAGNÍFIC
Carrer de l'Argenteria, 64
08003 Barcelona · NIF B-61234567

Mesa 7 — 09/12/2026 10:42

2  Café con leche               5,60
1  Cruasán de mantequilla       2,80
1  Tostada con tomate           4,50
1  Zumo de naranja natural      3,90

Base imponible                 15,27
IVA 10%                         1,53
TOTAL                        16,80 €
Pagado con tarjeta         **** 4417

¡Gracias por su visita!
WiFi: Magnific_Guest · Clave: cafe2026`;
const RECEIPT_EN = `CAFÈ EL MAGNÍFIC
Carrer de l'Argenteria, 64
08003 Barcelona · Tax ID B-61234567

Table 7 — 09/12/2026 10:42

2  Coffee with milk             5.60
1  Butter croissant             2.80
1  Toast with tomato            4.50
1  Fresh orange juice           3.90

Subtotal                       15.27
VAT 10%                         1.53
TOTAL                        €16.80
Paid by card               **** 4417

Thank you for your visit!
Wi-Fi: Magnific_Guest · Password: cafe2026`;
const RECEIPT_DESC = `A photo of a paper receipt from **Cafè El Magnífic** in Barcelona, lying on a wooden table. It lists two café con leche, a butter croissant, tomato toast and a fresh orange juice — **€16.80** in total, paid by card ending 4417, on 9 December at 10:42. The guest Wi-Fi password (*cafe2026*) is printed at the bottom.`;
const RW = 1080;
const RH = 1350;
let receipt: string | null = null;

function drawReceipt(): string {
  if (receipt) return receipt;
  const c = document.createElement('canvas');
  c.width = RW;
  c.height = RH;
  const g = c.getContext('2d');
  if (!g) return (receipt = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  // wooden table
  const wood = g.createLinearGradient(0, 0, RW, RH);
  wood.addColorStop(0, '#6b4a32');
  wood.addColorStop(0.5, '#7d573b');
  wood.addColorStop(1, '#5a3d29');
  g.fillStyle = wood;
  g.fillRect(0, 0, RW, RH);
  g.globalAlpha = 0.08;
  for (let y = 0; y < RH; y += 7) {
    g.fillStyle = y % 21 ? '#000' : '#fff';
    g.fillRect(0, y + Math.sin(y / 40) * 3, RW, 2);
  }
  g.globalAlpha = 1;
  // paper
  g.save();
  g.translate(RW / 2, RH / 2 + 10);
  g.rotate(-0.035);
  const pw = 700;
  const ph = 1180;
  g.shadowColor = 'rgba(0,0,0,0.45)';
  g.shadowBlur = 40;
  g.shadowOffsetY = 18;
  g.fillStyle = '#f7f4ec';
  g.fillRect(-pw / 2, -ph / 2, pw, ph);
  g.shadowColor = 'transparent';
  const shade = g.createLinearGradient(-pw / 2, 0, pw / 2, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.05)');
  shade.addColorStop(0.5, 'rgba(255,255,255,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.07)');
  g.fillStyle = shade;
  g.fillRect(-pw / 2, -ph / 2, pw, ph);
  // text
  g.fillStyle = '#2a2622';
  let y = -ph / 2 + 90;
  const L = -pw / 2 + 56;
  const R = pw / 2 - 56;
  for (const row of RECEIPT_LINES) {
    const [t, mode, scale] = row as unknown as [string, string?, number?];
    const size = 30 * (scale ?? 1);
    g.font = `${mode === 'b' || (scale ?? 1) > 1 ? 700 : 500} ${size}px "Courier New", ui-monospace, monospace`;
    if (mode === 'rule') {
      g.fillText('- '.repeat(22), L, y);
      y += 52;
      continue;
    }
    if (mode === 'c') {
      g.textAlign = 'center';
      g.fillText(t, 0, y);
      g.textAlign = 'left';
    } else {
      const [a, b] = t.split('|');
      g.fillText(a, L, y);
      if (b) {
        g.textAlign = 'right';
        g.fillText(b, R, y);
        g.textAlign = 'left';
      }
    }
    y += size * 1.75;
  }
  // barcode-ish footer
  for (let i = 0; i < 64; i++) g.fillRect(L + 60 + i * 7.6, ph / 2 - 120, i % 3 ? 3 : 5, 56);
  g.restore();
  return (receipt = c.toDataURL('image/jpeg', 0.84));
}

// ------------------------------------------------------------------ fake desktop screenshot (canvas)

const SW = 1920;
const SH = 1080;
let shot: string | null = null;

function drawScreenshot(): string {
  if (shot) return shot;
  const c = document.createElement('canvas');
  c.width = SW;
  c.height = SH;
  const g = c.getContext('2d');
  if (!g) return (shot = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  const bg = g.createLinearGradient(0, 0, SW, SH);
  bg.addColorStop(0, '#1d3b6e');
  bg.addColorStop(1, '#4b2a6b');
  g.fillStyle = bg;
  g.fillRect(0, 0, SW, SH);
  // window
  g.fillStyle = '#16181d';
  g.shadowColor = 'rgba(0,0,0,0.5)';
  g.shadowBlur = 50;
  g.fillRect(220, 120, 1480, 820);
  g.shadowColor = 'transparent';
  g.fillStyle = '#23262d';
  g.fillRect(220, 120, 1480, 56);
  ['#ff5f57', '#febc2e', '#28c840'].forEach((col, i) => {
    g.fillStyle = col;
    g.beginPath();
    g.arc(256 + i * 34, 148, 10, 0, Math.PI * 2);
    g.fill();
  });
  g.fillStyle = '#e8eaf0';
  g.font = '600 34px system-ui, sans-serif';
  g.fillText('GPU temperature — last 24 h', 290, 250);
  // bar chart
  const vals = [52, 55, 61, 58, 64, 72, 78, 74, 69, 81, 84, 79, 66, 62, 70, 76, 83, 86, 80, 71, 63, 58, 54, 51];
  vals.forEach((v, i) => {
    const h = (v - 40) * 11;
    g.fillStyle = v > 80 ? '#ff7a59' : '#5aa9ff';
    g.fillRect(300 + i * 54, 880 - h, 36, h);
  });
  g.fillStyle = '#3a3f4a';
  g.fillRect(290, 882, 1320, 2);
  return (shot = c.toDataURL('image/jpeg', 0.84));
}

/** images that were sent to the fake PC (data URLs), by history id */
const sent = new Map<string, string>();
const imageOf = (e: H): string | null => sent.get(e.id) ?? (e.width === RW && e.height === RH ? drawReceipt() : e.width === SW && e.height === SH ? drawScreenshot() : null);

/** JPEG thumbnail (longest side `size`) of a history image, as a real image/jpeg response */
async function thumbOf(src: string, size: number): Promise<Response> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const s = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * s));
  c.height = Math.max(1, Math.round(img.naturalHeight * s));
  c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.75));
  return new Response(blob, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=3600' } });
}

// ------------------------------------------------------------------ state

type H = ClipboardHistoryEntry & { id: string; /** exe that copied it (GET /clipboard/history `source_app`) */ source_app: string | null };
const t0 = Date.now();
let seq = 140;
const tx = (text: string, ago: number, app: string | null): H => ({ id: String(seq--), ts: t0 - ago, kind: 'text', text, chars: text.length, source_app: app });

let hist: H[] = [
  tx(SAMPLE, 20 * SEC, 'slack.exe'),
  tx(OTP_CLIP, 35 * SEC, 'PhoneExperienceHost.exe'),
  tx(WIFI_CLIP, 80 * SEC, 'OUTLOOK.EXE'),
  tx(URL_CLIP, 9 * MIN, 'chrome.exe'),
  tx(CODE_CLIP, 14 * MIN, 'Code.exe'),
  { id: String(seq--), ts: t0 - 21 * MIN, kind: 'image', width: RW, height: RH, source_app: 'Photos.exe' },
  tx(JSON_CLIP, 33 * MIN, 'Code.exe'),
  { id: String(seq--), ts: t0 - 45 * MIN, kind: 'image', width: SW, height: SH, source_app: 'SnippingTool.exe' },
  tx(ADDRESS_CLIP, 52 * MIN, 'chrome.exe'),
  tx(EMAIL_CLIP, 80 * MIN, 'OUTLOOK.EXE'),
  tx(PS_CLIP, 2 * HOUR + 10 * MIN, 'WindowsTerminal.exe'),
  tx(FLIGHT_CLIP, 3 * HOUR + 25 * MIN, 'OUTLOOK.EXE'),
  tx(REPLY_CLIP, 7 * HOUR + 40 * MIN, 'OUTLOOK.EXE'),
];
let nextId = 141;
let clip: ClipboardContent = { kind: 'text', text: SAMPLE, truncated: false };
let changedMs = t0 - 20 * SEC;
let isPrivate = false;

/** clips set through the API (sent from a phone) are owned by the agent itself */
const AGENT = 'ao-agent.exe';
function pushText(text: string, app: string | null = AGENT) {
  hist = [{ id: String(nextId++), ts: Date.now(), kind: 'text' as const, text: text.slice(0, 4000), chars: text.length, source_app: app }, ...hist.filter((h) => h.kind !== 'text' || h.text !== text)].slice(0, 25);
}
function pushImage(w: number, h: number, data?: string) {
  const id = String(nextId++);
  if (data) sent.set(id, data);
  hist = [{ id, ts: Date.now(), kind: 'image' as const, width: w, height: h, source_app: AGENT }, ...hist].slice(0, 25);
}
function changed() {
  changedMs = Date.now();
  isPrivate = false;
  setTimeout(() => publish('clipboard', topic()), 120);
}

function topic(): ClipboardTopic {
  applyDemo();
  const top = isPrivate ? null : hist[0];
  return {
    changed_ms: changedMs,
    private: isPrivate,
    latest: top ? { id: top.id, kind: top.kind, preview: top.text?.slice(0, 200) ?? null, chars: top.chars ?? null, width: top.width ?? null, height: top.height ?? null } : null,
    count: hist.length,
  };
}

const DEMO: Record<string, string> = { url: URL_CLIP, otp: OTP_CLIP, code: CODE_CLIP, json: JSON_CLIP, address: ADDRESS_CLIP, email: EMAIL_CLIP, text: SAMPLE };
/** the app each demo clip was "copied" in */
const DEMO_APP: Record<string, string> = { url: 'chrome.exe', otp: 'PhoneExperienceHost.exe', code: 'Code.exe', json: 'Code.exe', address: 'chrome.exe', email: 'OUTLOOK.EXE', text: 'slack.exe' };
let lastDemo = '';
function applyDemo() {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const d = q.get('demo') ?? '';
  if (!d || d === lastDemo) return;
  lastDemo = d;
  if (d === 'image') {
    clip = { kind: 'image', image: drawReceipt(), width: RW, height: RH };
    hist = [{ id: String(nextId++), ts: Date.now() - 6 * SEC, kind: 'image' as const, width: RW, height: RH, source_app: 'Photos.exe' }, ...hist.filter((h) => !(h.kind === 'image' && h.width === RW))];
  } else if (d === 'private') {
    isPrivate = true;
    changedMs = Date.now() - 4 * SEC;
    return;
  } else if (DEMO[d]) {
    clip = { kind: 'text', text: DEMO[d], truncated: false };
    pushText(DEMO[d], DEMO_APP[d] ?? null);
    hist[0].ts = Date.now() - 6 * SEC;
  } else return;
  isPrivate = false;
  changedMs = Date.now() - 6 * SEC;
}

// ------------------------------------------------------------------ AI answers

const CLEAN = `Hey — quick recap from today's call:\n\n- Move the miner to night-only (11 pm – 7 am).\n- The fan curve feels too loud on Balanced; try something quieter.\n- Order the 2 TB SSD before Friday — prices are going up.\n\nAlso, the Wi-Fi keeps dropping when the GPU is under load. It might be the 5 GHz band. Let me know.`;
const TRANSLATE: Record<string, string> = {
  Spanish: `Hola — resumen rápido de la llamada de hoy:\n\n- Pasar el minero a solo de noche (de 23:00 a 7:00).\n- La curva del ventilador suena demasiado en Equilibrado; prueba algo más silencioso.\n- Pedir el SSD de 2 TB antes del viernes: los precios están subiendo.\n\nAdemás, el Wi-Fi se cae cuando la GPU está bajo carga; podría ser la banda de 5 GHz. Avísame.`,
  French: `Salut — petit récap de l'appel d'aujourd'hui :\n\n- Passer le minage en mode nuit uniquement (23 h – 7 h).\n- La courbe des ventilateurs est trop bruyante en Équilibré ; essayer quelque chose de plus silencieux.\n- Commander le SSD de 2 To avant vendredi — les prix augmentent.\n\nAussi, le Wi-Fi décroche quand le GPU est sous charge. C'est peut-être la bande 5 GHz. Dis-moi.`,
  German: `Hey – kurze Zusammenfassung vom heutigen Call:\n\n- Den Miner nur nachts laufen lassen (23–7 Uhr).\n- Die Lüfterkurve ist auf „Ausgewogen“ zu laut; etwas Leiseres ausprobieren.\n- Die 2-TB-SSD vor Freitag bestellen – die Preise steigen.\n\nAußerdem bricht das WLAN ab, wenn die GPU unter Last ist. Könnte am 5-GHz-Band liegen. Sag Bescheid.`,
  Japanese: `今日の通話のまとめ:\n\n- マイニングを夜間のみ(23時〜7時)にする。\n- 「バランス」のファンカーブがうるさいので、もっと静かな設定を試す。\n- 2TBのSSDを金曜までに注文する — 値上がりしている。\n\nそれと、GPUに負荷がかかるとWi-Fiが切れる。5GHz帯が原因かも。連絡ください。`,
};
const SUMMARY = `**Three to-dos from the call:** switch the miner to nights only, make the Balanced fan curve quieter, and buy the 2 TB SSD before Friday.\n\nOne open issue: Wi-Fi drops under GPU load — possibly the 5 GHz band.`;
const CODE_EXPLAIN = `**Watches the PC clipboard and broadcasts each change.**\n\n- Loops forever, reading the OS clipboard *sequence number* (cheap — it doesn't open the clipboard).\n- If the number hasn't changed, it sleeps 1.5 s and checks again.\n- When it changes, it takes a \`snapshot()\` of the content and publishes a short preview on the \`clipboard\` topic so connected phones update instantly.\n\nWorth noting: the function never returns, so its \`Result<()>\` is only there for the \`?\` operator style.`;
const CODE_FORMAT = `pub async fn poll_clipboard(ctx: &Ctx) -> Result<()> {
    let mut last = None;
    loop {
        let seq = platform::clipboard_seq();
        if seq == last {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            continue;
        }
        last = seq;
        if let Some(e) = snapshot() {
            ctx.hub().publish("clipboard", preview(&e));
        }
    }
}`;
const CODE_BUGS = `- **Busy loop when the sequence number is unavailable.** On macOS/Linux \`clipboard_seq()\` returns \`None\`, so \`seq == last\` is always true after the first pass — fine — but on the very first pass \`last\` is \`None\` too, so nothing is ever published. Initialise \`last\` with a sentinel or publish once before the loop.\n- **No back-off after a change.** If a clipboard manager rewrites the clipboard constantly, the loop never sleeps. Sleep at the end of every iteration instead.\n- **\`snapshot()\` blocks the async runtime.** Wrap it in \`spawn_blocking\`.`;
const JSON_EXPLAIN = `**A crypto-miner configuration for this PC.**\n\n- **Miner:** BzMiner on the *kHeavyHash* algorithm (Kaspa).\n- **Pool:** 2Miners over SSL, port 16119, paying the \`kaspa:qr0lr…skewva\` wallet.\n- **Worker name:** \`desk-4080\`, GPU **0** only, at **85 %** intensity.\n- **Schedule:** runs only between **23:00 and 07:00**.`;
const ADDRESS_ES = 'Tartine Bakery\n600 Guerrero St, San Francisco, CA 94110 (Panadería Tartine)';

const textOf = (b: Body) => String((b.data as { text?: string } | null)?.text ?? '');
const langOf = (b: Body) => String((b.data as { language?: string } | null)?.language ?? 'Spanish');
const tidy = (t: string) => t.replace(/[ \t]+/g, ' ').replace(/\s([,.;!?])/g, '$1').replace(/(^|[.!?]\s+|\n-?\s*)([a-z])/g, (_m, a, c) => a + c.toUpperCase()).trim();
const firstSentence = (t: string) => t.split(/(?<=[.!?])\s|\n/).find((s) => s.trim().length > 12)?.trim() ?? t.slice(0, 120);

export const ask: Record<string, (b: Body) => string> = {
  'clipboard.cleanup': (b) => (textOf(b) === SAMPLE ? CLEAN : tidy(textOf(b))),
  'clipboard.translate': (b) => {
    const t = textOf(b);
    const lang = langOf(b);
    if (t === RECEIPT_TEXT) return lang === 'Spanish' ? RECEIPT_TEXT : lang === 'English' ? RECEIPT_EN : `(${lang}) ${RECEIPT_EN}`;
    if (t === SAMPLE) return lang === 'English' ? CLEAN : (TRANSLATE[lang] ?? `(${lang}) ${CLEAN}`);
    if (t === ADDRESS_CLIP && lang === 'Spanish') return ADDRESS_ES;
    return lang === 'English' ? tidy(t) : `(${lang}) ${t}`;
  },
  'clipboard.summarize': (b) => (textOf(b) === SAMPLE ? SUMMARY : textOf(b) === RECEIPT_TEXT ? '**Café receipt, Barcelona:** breakfast for two — **€16.80** incl. 10 % VAT, paid by card ••4417.' : `**In short:** ${firstSentence(textOf(b))}`),
  'clipboard.explain-code': (b) => (textOf(b) === CODE_CLIP ? CODE_EXPLAIN : `**What it does:** ${firstSentence(textOf(b))}\n\n- Runs the command shown and prints the result.`),
  'clipboard.format-code': (b) => (textOf(b) === CODE_CLIP ? CODE_FORMAT : textOf(b).replace(/[ \t]+$/gm, '')),
  'clipboard.find-bugs': (b) => (textOf(b) === CODE_CLIP ? CODE_BUGS : 'Nothing obviously wrong — it reads cleanly. Double-check the inputs it expects.'),
  'clipboard.explain-json': (b) => (textOf(b) === JSON_CLIP ? JSON_EXPLAIN : `**A JSON object** with ${Object.keys(JSON.parse(textOf(b) || '{}')).length} top-level fields.`),
};

// /ai/vision: answer for clipboard images, hand everything else to the next mock (media's).
const OCR_RE = /^Extract all readable text from this image/;
const DESC_RE = /^Describe this image in two or three sentences/;
const visionHandler: MockRaw[2] = (b, init, m, q) => {
  const prompt = String(b.prompt ?? '');
  const mine = b.source === 'image' && (OCR_RE.test(prompt) || DESC_RE.test(prompt));
  if (!mine) {
    const next = EXT.raw.find(([meth, re, h]) => meth === 'POST' && h !== visionHandler && re.test('/ai/vision'));
    return next ? next[2](b, init, m, q) : new Response('{"error":"vision unavailable"}', { status: 501 });
  }
  const isReceipt = clip.kind === 'image' && clip.image === receipt && typeof b.data_base64 === 'string' && b.data_base64.length > 1000;
  const text = OCR_RE.test(prompt)
    ? isReceipt
      ? RECEIPT_TEXT
      : 'No text found.'
    : isReceipt
      ? RECEIPT_DESC
      : 'A photo taken on your iPhone — mostly a close-up with soft, even lighting. There’s no readable text in it.';
  return sse(async function* (sig) {
    yield ['meta', { request_id: 'cv' + Date.now(), model: 'gemini-4-carbon-medium' }];
    await sleep(1100, sig);
    const parts = OCR_RE.test(prompt) ? text.split(/(?<=\n)/) : (text.match(/\S+\s*/g) ?? [text]);
    for (const p of parts) {
      yield ['delta', { text: p }];
      await sleep(OCR_RE.test(prompt) ? 45 : 28 + Math.random() * 30, sig);
    }
    yield ['done', { text, model: 'gemini-4-carbon-medium', latency_ms: 2600, actions: [] }];
  }, init.signal);
};

export const raw: MockRaw[] = [
  ['POST', /^\/ai\/vision$/, visionHandler],
  [
    'GET',
    /^\/clipboard\/history\/([^/]+)\/thumb$/,
    async (_b, _init, m, q) => {
      const e = hist.find((h) => h.id === m[1]);
      const src = e?.kind === 'image' ? imageOf(e) : null;
      if (!src) return new Response(JSON.stringify({ error: 'no such image', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      return thumbOf(src, Math.min(1024, Math.max(32, Number(q.get('size')) || 160)));
    },
  ],
];

// ------------------------------------------------------------------ REST + topic

export const routes: MockRoute[] = [
  ['GET', /^\/clipboard$/, () => {
    applyDemo();
    return clip;
  }],
  ['POST', /^\/clipboard$/, (b) => {
    if (typeof b.text === 'string') {
      clip = { kind: 'text', text: b.text, truncated: false };
      pushText(b.text);
    } else if (typeof b.image === 'string') {
      clip = { kind: 'image', image: b.image, width: 1170, height: 2532 };
      pushImage(1170, 2532, b.image);
    } else fail(400, 'text or image required');
    changed();
    return { ok: true };
  }],
  ['GET', /^\/clipboard\/history$/, () => {
    applyDemo();
    return { entries: hist, max: 25 };
  }],
  ['DELETE', /^\/clipboard\/history$/, () => {
    hist = [];
    setTimeout(() => publish('clipboard', topic()), 60);
    return { ok: true };
  }],
  ['DELETE', /^\/clipboard\/history\/([^/]+)$/, (_b, m) => {
    if (!hist.some((h) => h.id === m[1])) return fail(404, `clip ${m[1]}`);
    hist = hist.filter((h) => h.id !== m[1]);
    sent.delete(m[1]);
    setTimeout(() => publish('clipboard', topic()), 60);
    return { ok: true };
  }],
  ['POST', /^\/clipboard\/history\/([^/]+)\/copy$/, (_b, m) => {
    const e = hist.find((h) => h.id === m[1]);
    if (!e) return fail(404, `clip ${m[1]}`);
    if (e.kind === 'image') {
      const img = imageOf(e);
      if (!img) return fail(410, 'that image is no longer available');
      clip = { kind: 'image', image: img, width: e.width ?? 0, height: e.height ?? 0 };
      hist = [{ ...e, ts: Date.now() }, ...hist.filter((h) => h !== e)];
      changed();
      return { ok: true };
    }
    if (!e.text) return fail(400, 'empty clip');
    clip = { kind: 'text', text: e.text, truncated: false };
    pushText(e.text);
    changed();
    return { ok: true };
  }],
  ['POST', /^\/open-url$/, (b) => (typeof b.url === 'string' && b.url ? { ok: true } : fail(400, 'url required'))],
];

export const topics = { clipboard: topic };
export const cadence = { clipboard: 0 };
export const caps = { clipboard_history: true };

export const actions: MockAction[] = [
  {
    id: 'clipboard.set',
    title: 'Set clipboard',
    args: { text: 'string' },
    dangerous: false,
    run: (a) => {
      const t = String(a.text ?? '');
      clip = { kind: 'text', text: t, truncated: false };
      pushText(t);
      changed();
      return { ok: true };
    },
  },
  { id: 'clipboard.get', title: 'Read clipboard', args: null, dangerous: false, run: () => clip },
];
