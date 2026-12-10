// Mock-only art for the Apps page: app icons that read like the real exe icons (glyph shapes, no
// letters) and generated "live" window thumbnails per app kind. Pure strings, no DOM.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const svgData = (svg: string) => 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);

type Art = [top: string, bottom: string, glyph: string];
const W = '#ffffff';

const ICONS: Record<string, Art> = {
  'Visual Studio Code': ['#2aa6f2', '#0064b0', `<path fill="${W}" fill-rule="evenodd" d="M44 11l9 4v34l-9 4-19-17-9 7-4-2V23l4-2 9 7zM44 22L31 32l13 10z M16 26v12l6-6z"/>`],
  'Google Chrome': ['#ffffff', '#eceff1', `<path fill="#ea4335" d="M32 32L14.7 22A20 20 0 0 1 49.3 22z"/><path fill="#fbbc04" d="M32 32L49.3 22A20 20 0 0 1 32 52z"/><path fill="#34a853" d="M32 32L32 52A20 20 0 0 1 14.7 22z"/><circle cx="32" cy="32" r="9.6" fill="${W}"/><circle cx="32" cy="32" r="7.2" fill="#4285f4"/>`],
  Spotify: ['#232323', '#101010', `<circle cx="32" cy="32" r="20" fill="#1ed760"/><g fill="none" stroke="#121212" stroke-linecap="round"><path stroke-width="3.8" d="M20 26.5q12.5-4.6 25 1.4"/><path stroke-width="3.2" d="M21.6 33q10.5-3.6 21.2 1.2"/><path stroke-width="2.7" d="M23.2 39.2q8.4-2.6 16.4 1"/></g>`],
  Discord: ['#6672f5', '#4752c4', `<path fill="${W}" d="M21 21.5q5.5-2.8 11-3.2 5.5.4 11 3.2 4.6 7.4 4.6 18.4-4.4 4-9.4 5.1l-2.2-3.3q-4 1.4-8 0l-2.2 3.3q-5-1.1-9.4-5.1 0-11 4.6-18.4z"/><ellipse cx="26.6" cy="33.4" rx="3.1" ry="3.5" fill="#5865f2"/><ellipse cx="37.4" cy="33.4" rx="3.1" ry="3.5" fill="#5865f2"/>`],
  Terminal: ['#3a3a3e', '#151517', `<rect x="11" y="15" width="42" height="34" rx="5" fill="none" stroke="#5c5c62" stroke-width="2"/><path d="M19 26l7 6-7 6" fill="none" stroke="${W}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M30 39h13" stroke="#9fe870" stroke-width="3.6" stroke-linecap="round"/>`],
  'File Explorer': ['#5aaef5', '#1f6fd1', `<path fill="#e9a830" d="M13 21a3 3 0 0 1 3-3h10.5l4 4H48a3 3 0 0 1 3 3v19a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z"/><path fill="#ffd66b" d="M13 28h38v16a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z"/><rect x="18" y="33" width="12" height="3" rx="1.5" fill="#e9a830" opacity=".55"/>`],
  Steam: ['#1f3a5c', '#0c1622', `<circle cx="39" cy="26" r="8.5" fill="none" stroke="${W}" stroke-width="3.4"/><circle cx="39" cy="26" r="3.6" fill="${W}"/><circle cx="24" cy="40" r="5.6" fill="${W}"/><path d="M24 40L36 29M11 34l12 5.5" stroke="${W}" stroke-width="4" stroke-linecap="round"/>`],
  Obsidian: ['#2e2640', '#18131f', `<defs><linearGradient id="o" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c3a8ff"/><stop offset="1" stop-color="#6a3fd8"/></linearGradient></defs><path fill="url(#o)" d="M34 9l12 13-3.5 24L28 55 18 37z"/><path fill="${W}" opacity=".28" d="M34 9l-4 20 12.5 17L46 22z"/>`],
  Figma: ['#2b2b2b', '#151515', `<path fill="#f24e1e" d="M26 11h6v14h-6a7 7 0 0 1 0-14z"/><path fill="#ff7262" d="M32 11h6a7 7 0 0 1 0 14h-6z"/><path fill="#a259ff" d="M26 25h6v14h-6a7 7 0 0 1 0-14z"/><circle cx="38" cy="32" r="7" fill="#1abcfe"/><path fill="#0acf83" d="M26 39h6v7a7 7 0 1 1-6-7z"/>`],
  Notion: ['#ffffff', '#ececec', `<path fill="${W}" stroke="#191919" stroke-width="3.2" stroke-linejoin="round" d="M15 17l22-3 12 6v31l-24 3-10-6z"/><path d="M15 17l10 5v32M25 22l24-2" fill="none" stroke="#191919" stroke-width="3.2" stroke-linejoin="round"/><path d="M31 29v15M31 29l10 15M41 28v16" fill="none" stroke="#191919" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`],
  Slack: ['#ffffff', '#f1eef3', `<rect x="20" y="13" width="7.4" height="22" rx="3.7" fill="#36c5f0"/><rect x="28" y="20" width="22" height="7.4" rx="3.7" fill="#2eb67d"/><rect x="36.6" y="29" width="7.4" height="22" rx="3.7" fill="#ecb22e"/><rect x="14" y="36.6" width="22" height="7.4" rx="3.7" fill="#e01e5a"/>`],
  'Microsoft Edge': ['#0d6fc4', '#0a3f7c', `<defs><linearGradient id="e" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#50e6a8"/><stop offset="1" stop-color="#2fb4f0"/></linearGradient></defs><path d="M14 37a18 18 0 1 1 34.5 6.5c-3 5.4-13 6.4-16 .8-2.2-4.2 2-8.6 6.4-7.4" fill="none" stroke="url(#e)" stroke-width="7.5" stroke-linecap="round"/>`],
  Outlook: ['#1a86e0', '#0a52a8', `<rect x="22" y="19" width="30" height="26" rx="3" fill="#7cc4ff"/><path d="M22 23l15 10 15-10" fill="none" stroke="#0a52a8" stroke-width="2.6"/><rect x="11" y="23" width="22" height="22" rx="4" fill="#0a4fa0"/><ellipse cx="22" cy="34" rx="5.4" ry="6.4" fill="none" stroke="${W}" stroke-width="3"/>`],
  'Microsoft Teams': ['#6a6fd8', '#4249b0', `<circle cx="42" cy="21" r="5" fill="${W}" opacity=".7"/><rect x="35" y="29" width="15" height="15" rx="6" fill="${W}" opacity=".7"/><circle cx="27" cy="22" r="6.6" fill="${W}"/><rect x="15" y="31" width="24" height="18" rx="8" fill="${W}"/>`],
  'OBS Studio': ['#3a373c', '#171518', `<circle cx="32" cy="32" r="19" fill="none" stroke="${W}" stroke-width="3"/><circle cx="32" cy="22.5" r="6" fill="${W}"/><circle cx="40.2" cy="36.8" r="6" fill="${W}"/><circle cx="23.8" cy="36.8" r="6" fill="${W}"/>`],
  'Armoury Crate': ['#d4173a', '#7f0a1e', `<path d="M32 14l17 31H15z" fill="none" stroke="${W}" stroke-width="3.6" stroke-linejoin="round"/><path d="M32 29l6.5 11h-13z" fill="${W}"/>`],
  'NVIDIA App': ['#86c61a', '#4f7d00', `<path fill="${W}" d="M10 32q9-11 21-10.5 11 .5 23 10.5-10 11-22 10.5Q20 42 10 32z"/><circle cx="33" cy="32" r="7" fill="#5a8f00"/><circle cx="33" cy="32" r="3" fill="${W}"/>`],
  Blender: ['#2c5f91', '#183a5e', `<path d="M13 26h15M16 34h12" stroke="#f5792a" stroke-width="5" stroke-linecap="round"/><circle cx="37" cy="34" r="12" fill="none" stroke="#f5792a" stroke-width="6"/><circle cx="37" cy="34" r="4.6" fill="#e8f0f8"/>`],
  'Epic Games': ['#333333', '#0f0f0f', `<path d="M19 11h26v33l-13 9-13-9z" fill="none" stroke="${W}" stroke-width="3.2" stroke-linejoin="round"/><path d="M25 20h10M25 20v14h10M25 27h8" fill="none" stroke="${W}" stroke-width="3" stroke-linecap="round"/>`],
  'Battle.net': ['#1fa0ff', '#0a58c2', `<g fill="none" stroke="${W}" stroke-width="3.4"><ellipse cx="32" cy="32" rx="19" ry="7.5" transform="rotate(-32 32 32)"/><ellipse cx="32" cy="32" rx="19" ry="7.5" transform="rotate(32 32 32)"/><ellipse cx="32" cy="32" rx="19" ry="7.5" transform="rotate(90 32 32)"/></g>`],
  Settings: ['#9a9aa0', '#5e5e64', `<g fill="${W}">${Array.from({ length: 8 }, (_, i) => `<rect x="28.5" y="11" width="7" height="10" rx="2" transform="rotate(${i * 45} 32 32)"/>`).join('')}</g><circle cx="32" cy="32" r="13.5" fill="${W}"/><circle cx="32" cy="32" r="5.6" fill="#7a7a80"/>`],
  Calculator: ['#4a4a4e', '#232325', `<rect x="15" y="12" width="34" height="10" rx="3" fill="#8e8e93" opacity=".5"/>${[0, 1, 2, 3].flatMap((r) => [0, 1, 2].map((c) => `<rect x="${15 + c * 9}" y="${26 + r * 7}" width="7" height="5.6" rx="2" fill="${c === 2 && r > 0 ? '#ff9f0a' : '#d1d1d6'}"/>`)).join('')}<rect x="42" y="26" width="7" height="26.6" rx="2" fill="#ff9f0a"/>`],
  Photos: ['#5cb4ff', '#1b74d6', `<circle cx="43" cy="22" r="5" fill="#ffd66b"/><path fill="${W}" d="M11 47l14-17 9 10 6-6 13 13z"/>`],
  Paint: ['#ffffff', '#e9eef5', `<path fill="#f3cf95" d="M32 13c-11.6 0-21 8.2-21 18.6S19.4 51 30 51c3 0 4.2-2.2 3-4.4-1.4-2.8.6-5.2 4-5.2h5.4c6.6 0 10.6-4.4 10.6-9.6C53 21.4 43.6 13 32 13z"/><circle cx="22" cy="30" r="3.6" fill="#e5484d"/><circle cx="28.5" cy="21.5" r="3.6" fill="#3e8ef7"/><circle cx="39" cy="21" r="3.6" fill="#30a46c"/><circle cx="45" cy="29" r="3.6" fill="#8e4ec6"/>`],
  'Task Manager': ['#24896a', '#0f5440', `<path d="M11 41h8l5-12 6 17 6-24 5 14 4-6h8" fill="none" stroke="#86f5c8" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`],
  'Snipping Tool': ['#f65d7a', '#bf2c4a', `<g fill="none" stroke="${W}" stroke-width="3.4" stroke-linecap="round"><circle cx="22" cy="44" r="6"/><circle cx="42" cy="44" r="6"/><path d="M26 39.5L41 14M38 39.5L23 14"/></g>`],
  Postman: ['#ff7a45', '#e14d17', `<circle cx="32" cy="32" r="18" fill="${W}"/><path d="M22 42l14-14" stroke="#ff6c37" stroke-width="4.4" stroke-linecap="round"/><circle cx="39.5" cy="24.5" r="5" fill="#ff6c37"/>`],
  Docker: ['#2a74f5', '#0d4bc4', `<path fill="${W}" d="M10 33h42c-1.6 9.4-10 15-22.4 15C19.8 48 13 42.2 10 33z"/>${[[17, 26], [24, 26], [31, 26], [38, 26], [24, 19.4], [31, 19.4], [31, 12.8]].map(([x, y]) => `<rect x="${x}" y="${y}" width="6" height="5.4" rx="1" fill="${W}"/>`).join('')}`],
  VLC: ['#fff4e2', '#ffd9a6', `<path fill="#ff8800" d="M27 14h10l10 32H17z"/><path fill="${W}" d="M24.6 24h14.8l1.9 6H22.7zM21.4 34.4h21.2l1.9 6H19.5z"/><rect x="12" y="45" width="40" height="7" rx="3.5" fill="#ff8800"/>`],
  Ubuntu: ['#f06a35', '#c4401a', `<circle cx="32" cy="32" r="14" fill="none" stroke="${W}" stroke-width="5.4"/>${[0, 120, 240].map((a) => { const r = (a - 90) * (Math.PI / 180); return `<circle cx="${(32 + 17 * Math.cos(r)).toFixed(1)}" cy="${(32 + 17 * Math.sin(r)).toFixed(1)}" r="5.6" fill="${W}" stroke="#de5427" stroke-width="2.4"/>`; }).join('')}`],
  Notepad: ['#5fc2fa', '#1f86d6', `<path fill="${W}" d="M18 14h22l8 8v28a2 2 0 0 1-2 2H18a2 2 0 0 1-2-2V16a2 2 0 0 1 2-2z"/><path fill="#bfe3fb" d="M40 14v8h8z"/><g stroke="#1f86d6" stroke-width="2.4" stroke-linecap="round"><path d="M22 28h18M22 34h18M22 40h12"/></g>`],
};

export const APP_NAMES = Object.keys(ICONS);

/** Rounded-square app icon as a data URL (64×64 viewBox). */
export function appIcon(name: string): string {
  const [a, b, g] = ICONS[name] ?? ['#8e8e93', '#5e5e64', `<rect x="18" y="18" width="28" height="28" rx="6" fill="none" stroke="${W}" stroke-width="3.4"/>`];
  return svgData(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#bg)"/>${g}</svg>`,
  );
}

// ------------------------------------------------------------------ window thumbnails

export type ThumbKind = 'code' | 'browser' | 'music' | 'chat' | 'term' | 'files' | 'notes' | 'design' | 'game' | 'text' | 'video' | 'generic';
export const KIND: Record<string, ThumbKind> = {
  'Visual Studio Code': 'code', 'Google Chrome': 'browser', 'Microsoft Edge': 'browser', Spotify: 'music', Discord: 'chat', Slack: 'chat', 'Microsoft Teams': 'chat',
  Terminal: 'term', 'File Explorer': 'files', Obsidian: 'notes', Notion: 'notes', Figma: 'design', Steam: 'game', 'Epic Games': 'game', 'Battle.net': 'game',
  Notepad: 'text', 'OBS Studio': 'video', VLC: 'video',
};

/** deterministic 0..1 from a seed */
const rng = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

/**
 * A 16:10 SVG "screenshot" of a window. `t` (ms) animates small details (cursor, progress bars,
 * scrolling log lines) so a refreshed thumbnail visibly changes.
 */
export function windowThumb(o: { id: number; app: string; title: string; minimized: boolean; t: number }): string {
  const Wd = 320;
  const H = 200;
  const r = rng(o.id % 100000 + 7);
  const k = KIND[o.app] ?? 'generic';
  const tick = Math.floor(o.t / 1000);
  const bar = (x: number, y: number, w: number, h: number, fill: string, rx = h / 2, op = 1) => `<rect x="${x}" y="${y}" width="${Math.max(0, w).toFixed(1)}" height="${h}" rx="${rx}" fill="${fill}" opacity="${op}"/>`;
  const dark = !['browser', 'files', 'text', 'notes'].includes(k) || (k === 'notes' && o.app === 'Obsidian');
  const chrome = dark ? '#202024' : '#f3f3f3';
  const titleFg = dark ? '#c8c8cc' : '#3c3c43';
  let body = '';
  const top = 18;

  if (k === 'code') {
    body += bar(0, top, 14, H - top - 10, '#2c2c2c', 0) + bar(14, top, 62, H - top - 10, '#252526', 0) + bar(76, top, Wd - 76, H - top - 10, '#1e1e1e', 0);
    for (let i = 0; i < 4; i++) body += bar(4, top + 8 + i * 16, 6, 6, '#858585', 1.5, 0.6);
    for (let i = 0; i < 9; i++) body += bar(20 + (i % 3 === 0 ? 0 : 6), top + 8 + i * 10, 30 + r() * 20, 4, '#cccccc', 2, 0.35);
    body += bar(76, top, 90, 14, '#1e1e1e', 0) + bar(166, top, 70, 14, '#2d2d2d', 0);
    const cols = ['#569cd6', '#4ec9b0', '#ce9178', '#dcdcaa', '#9cdcfe', '#c586c0', '#6a9955'];
    const cur = 6 + (tick % 7);
    for (let i = 0; i < 15; i++) {
      const y = top + 20 + i * 10;
      if (i === cur) body += bar(76, y - 3, Wd - 76 - 28, 10, '#2a2d2e', 0);
      body += bar(80, y, 8, 3.5, '#858585', 1.5, 0.5);
      let x = 96 + (i % 4) * 8;
      const n = 1 + Math.floor(r() * 4);
      for (let j = 0; j < n; j++) {
        const w = 10 + r() * 34;
        body += bar(x, y, w, 4, cols[Math.floor(r() * cols.length)], 2, 0.9);
        x += w + 4;
      }
      if (i === cur && tick % 2 === 0) body += bar(x, y - 2, 1.4, 8, '#aeafad', 0);
    }
    for (let i = 0; i < 26; i++) body += bar(Wd - 24, top + 18 + i * 5.6, 8 + r() * 10, 2, '#9cdcfe', 1, 0.25);
    body += bar(0, H - 10, Wd, 10, '#007acc', 0);
  } else if (k === 'browser') {
    body += bar(0, top, Wd, 18, '#dee1e6', 0) + bar(8, top + 3, 92, 15, '#ffffff', 5) + bar(104, top + 5, 70, 10, '#c4c7cc', 4, 0.5);
    body += bar(0, top + 18, Wd, 20, '#ffffff', 0) + bar(42, top + 22, Wd - 84, 12, '#f1f3f4', 6);
    body += bar(0, top + 38, Wd, H - top - 38, '#ffffff', 0);
    body += bar(18, top + 50, 120, 8, '#24292f', 3) + bar(Wd - 70, top + 48, 52, 14, '#1f883d', 4);
    for (let i = 0; i < 7; i++) {
      const y = top + 72 + i * 15;
      body += bar(18, y, 8, 8, i % 3 === 0 ? '#8250df' : '#1f883d', 4) + bar(32, y, 120 + r() * 100, 5, '#24292f', 2.5, 0.8) + bar(32, y + 7, 60 + r() * 50, 3, '#57606a', 1.5, 0.5);
      body += bar(18, y + 12, Wd - 36, 0.7, '#d0d7de', 0);
    }
  } else if (k === 'music') {
    body += bar(0, top, 64, H - top, '#000000', 0) + bar(64, top, Wd - 64, H - top, '#121212', 0);
    body += `<defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f6e43"/><stop offset="1" stop-color="#121212"/></linearGradient></defs><rect x="64" y="${top}" width="${Wd - 64}" height="80" fill="url(#sg)"/>`;
    for (let i = 0; i < 6; i++) body += bar(8, top + 10 + i * 14, 36 + r() * 12, 5, '#b3b3b3', 2.5, 0.6);
    body += bar(76, top + 14, 54, 54, '#e3a33a', 4) + bar(140, top + 34, 90, 10, '#ffffff', 3) + bar(140, top + 50, 60, 5, '#b3b3b3', 2.5);
    for (let i = 0; i < 4; i++) body += bar(76 + i * 58, top + 84, 50, 50, `hsl(${(i * 67 + 200) % 360} 55% 45%)`, 4) + bar(76 + i * 58, top + 138, 40, 4, '#b3b3b3', 2, 0.6);
    body += bar(0, H - 24, Wd, 24, '#181818', 0) + bar(8, H - 20, 16, 16, '#e3a33a', 2) + bar(Wd / 2 - 8, H - 21, 16, 16, '#ffffff', 8);
    const p = ((o.t / 1000) % 214) / 214;
    body += bar(Wd / 2 - 70, H - 4, 140, 2.5, '#4d4d4d', 1.25) + bar(Wd / 2 - 70, H - 4, 140 * p, 2.5, '#1ed760', 1.25);
  } else if (k === 'chat') {
    const slack = o.app === 'Slack';
    body += bar(0, top, 26, H - top, slack ? '#3f0e40' : '#1e1f22', 0) + bar(26, top, 72, H - top, slack ? '#4a154b' : '#2b2d31', 0) + bar(98, top, Wd - 98, H - top, slack ? '#ffffff' : '#313338', 0);
    for (let i = 0; i < 6; i++) body += `<circle cx="13" cy="${top + 14 + i * 22}" r="8" fill="hsl(${i * 53 + 220} 60% ${slack ? 70 : 58}%)"/>`;
    for (let i = 0; i < 9; i++) body += bar(34, top + 10 + i * 13, 34 + r() * 26, 5, slack ? '#ffffff' : '#949ba4', 2.5, i === 2 ? 1 : 0.55);
    const fg = slack ? '#1d1c1d' : '#dbdee1';
    for (let i = 0; i < 6; i++) {
      const y = top + 12 + i * 26 - (tick % 3) * 2;
      body += `<circle cx="112" cy="${y + 6}" r="7" fill="hsl(${(i * 97) % 360} 55% 60%)"/>` + bar(124, y, 40 + r() * 20, 4.5, fg, 2, 0.9) + bar(124, y + 8, 80 + r() * 100, 4, fg, 2, 0.55) + (r() > 0.5 ? bar(124, y + 15, 50 + r() * 60, 4, fg, 2, 0.55) : '');
    }
    body += bar(106, H - 18, Wd - 116, 12, slack ? '#f2f2f2' : '#383a40', 6);
  } else if (k === 'term') {
    body += bar(0, top, Wd, H - top, '#0c0c0c', 0) + bar(0, top, 90, 13, '#1f1f1f', 0);
    const lines = ['PS C:\\Users\\tobin> bzminer -a pearl', '[bzminer] GPU0 RTX 5080 Laptop  92.4 MH/s', '[bzminer] accepted 1842/1843  (99.9%)', '[bzminer] GPU0 66°C  fan 48%  118 W', '[bzminer] new job from pool.pearl.network', '[bzminer] GPU0 RTX 5080 Laptop  92.7 MH/s', '[bzminer] accepted 1843/1844  (99.9%)', '[bzminer] share found  diff 4.29G', '[bzminer] GPU0 RTX 5080 Laptop  92.1 MH/s', '[bzminer] accepted 1844/1845  (99.9%)', '[bzminer] GPU0 66°C  fan 49%  117 W', '[bzminer] new job from pool.pearl.network'];
    const off = tick % 4;
    for (let i = 0; i < 12; i++) {
      const s = lines[(i + off) % lines.length];
      body += `<text x="8" y="${top + 26 + i * 12.5}" font-family="Consolas,ui-monospace,monospace" font-size="8.6" fill="${s.startsWith('PS') ? '#f2f2f2' : s.includes('accepted') ? '#16c60c' : s.includes('°C') ? '#f9f1a5' : '#cccccc'}">${esc(s)}</text>`;
    }
    if (tick % 2 === 0) body += bar(8, H - 12, 6, 9, '#cccccc', 0);
  } else if (k === 'files') {
    body += bar(0, top, Wd, 24, '#f9f9f9', 0) + bar(70, top + 6, 160, 12, '#ffffff', 4) + bar(0, top + 24, 72, H - top - 24, '#f3f3f3', 0) + bar(72, top + 24, Wd - 72, H - top - 24, '#ffffff', 0);
    for (let i = 0; i < 8; i++) body += bar(10, top + 34 + i * 14, 8, 7, '#e9a830', 1.5) + bar(22, top + 35, 0, 0, '#000') + bar(22, top + 35 + i * 14, 30 + r() * 14, 5, '#3c3c43', 2.5, 0.6);
    for (let i = 0; i < 12; i++) {
      const x = 86 + (i % 6) * 38;
      const y = top + 36 + Math.floor(i / 6) * 58;
      const isFile = i > 5;
      body += isFile ? bar(x + 4, y, 22, 28, '#e8eef6', 2) + bar(x + 4, y + 18, 22, 10, ['#d83b01', '#107c41', '#185abc', '#7719aa'][i % 4], 1) : bar(x, y + 4, 30, 22, '#ffd66b', 3) + bar(x, y, 14, 6, '#e9a830', 2);
      body += bar(x + 2, y + 34, 26, 4, '#3c3c43', 2, 0.55);
    }
  } else if (k === 'notes') {
    const dk = o.app === 'Obsidian';
    body += bar(0, top, 70, H - top, dk ? '#262626' : '#f7f7f5', 0) + bar(70, top, Wd - 70, H - top, dk ? '#1e1e1e' : '#ffffff', 0);
    for (let i = 0; i < 10; i++) body += bar(10, top + 10 + i * 13, 34 + r() * 20, 4.5, dk ? '#bababa' : '#37352f', 2, i === 3 ? 0.95 : 0.45);
    body += bar(96, top + 22, 150, 11, dk ? '#dadada' : '#37352f', 3);
    for (let i = 0; i < 9; i++) body += bar(96, top + 46 + i * 13, i === 4 ? 0 : 140 + r() * 70, 4.5, dk ? (i % 4 === 1 ? '#a88bfa' : '#bababa') : '#37352f', 2, 0.6);
    body += `<path d="M110 160 q20 -24 40 -6 t40 -10 t40 4" fill="none" stroke="${dk ? '#a88bfa' : '#2383e2'}" stroke-width="2" opacity=".8"/>`;
  } else if (k === 'design') {
    body += bar(0, top, 60, H - top, '#2c2c2c', 0) + bar(Wd - 66, top, 66, H - top, '#2c2c2c', 0) + bar(60, top, Wd - 126, H - top, '#1e1e1e', 0);
    for (let i = 0; i < 10; i++) body += bar(8, top + 10 + i * 12, 30 + r() * 18, 4, '#e5e5e5', 2, 0.45);
    for (let i = 0; i < 3; i++) {
      const x = 76 + i * 46;
      body += bar(x, top + 26, 38, 80, '#ffffff', 5) + bar(x + 4, top + 32, 30, 14, `hsl(${i * 120 + 10} 80% 60%)`, 3) + bar(x + 4, top + 50, 24, 4, '#1c1c1e', 2, 0.6) + bar(x + 4, top + 58, 28, 4, '#1c1c1e', 2, 0.3);
    }
    body += bar(122, top + 24, 42, 84, 'none', 6) + `<rect x="122" y="${top + 24}" width="42" height="84" rx="6" fill="none" stroke="#0d99ff" stroke-width="1.4"/>`;
    for (let i = 0; i < 8; i++) body += bar(Wd - 58, top + 12 + i * 14, 40 + r() * 10, 4, '#e5e5e5', 2, 0.4);
  } else if (k === 'game') {
    body += bar(0, top, Wd, 18, '#171d25', 0) + bar(0, top + 18, 76, H - top - 18, '#1b2838', 0) + bar(76, top + 18, Wd - 76, H - top - 18, '#2a475e', 0);
    for (let i = 0; i < 12; i++) body += bar(8, top + 26 + i * 12, 40 + r() * 20, 4.5, '#c7d5e0', 2, i === 1 ? 0.95 : 0.45);
    body += `<defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c65a24"/><stop offset="1" stop-color="#3b1d50"/></linearGradient></defs><rect x="86" y="${top + 26}" width="${Wd - 96}" height="70" rx="4" fill="url(#hg)"/>`;
    body += bar(96, top + 70, 90, 10, '#ffffff', 3) + bar(Wd - 70, top + 72, 54, 16, '#5ba32b', 3);
    for (let i = 0; i < 5; i++) body += bar(86 + i * 44, top + 104, 38, 52, `hsl(${(i * 71 + 15) % 360} 45% 38%)`, 3);
  } else if (k === 'text') {
    body += bar(0, top, Wd, 14, '#f9f9f9', 0) + bar(0, top + 14, Wd, H - top - 14, '#ffffff', 0);
    for (let i = 0; i < 12; i++) body += bar(10, top + 24 + i * 12, i % 5 === 4 ? 0 : 80 + r() * 200, 4.5, '#1c1c1e', 2, 0.65);
    if (tick % 2 === 0) body += bar(150, top + 24 + 11 * 12 - 2, 1.2, 9, '#1c1c1e', 0);
  } else if (k === 'video') {
    body += bar(0, top, Wd, H - top, '#1f1e1f', 0) + `<defs><linearGradient id="vg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2b5876"/><stop offset="1" stop-color="#4e4376"/></linearGradient></defs><rect x="10" y="${top + 8}" width="${Wd - 20}" height="112" rx="3" fill="url(#vg)"/>`;
    body += `<circle cx="${Wd - 30}" cy="${top + 22}" r="5" fill="${tick % 2 ? '#ff453a' : '#7a1f1a'}"/>`;
    for (let i = 0; i < 4; i++) body += bar(10 + i * 76, top + 128, 70, 44, '#2b2a2c', 3) + bar(16 + i * 76, top + 134, 40, 4, '#d0d0d0', 2, 0.6) + bar(16 + i * 76, top + 160, 58 * ((i * 37 + tick * 3) % 100) / 100, 4, '#3ccf6e', 2);
  } else {
    body += bar(0, top, Wd, H - top, '#2a2a2e', 0) + bar(12, top + 14, Wd - 24, 24, '#3a3a40', 5);
    for (let i = 0; i < 6; i++) body += bar(12, top + 50 + i * 20, Wd - 24 - r() * 80, 12, '#3a3a40', 4);
  }

  const tb = `<rect width="${Wd}" height="${top}" fill="${chrome}"/><text x="8" y="12.5" font-family="Segoe UI,system-ui,sans-serif" font-size="8.4" fill="${titleFg}">${esc(o.title.length > 52 ? o.title.slice(0, 51) + '…' : o.title)}</text><g stroke="${titleFg}" stroke-width="1" opacity=".8"><path d="M${Wd - 52} 9h7"/><rect x="${Wd - 33.5}" y="5.5" width="7" height="7" fill="none"/><path d="M${Wd - 13} 5.5l7 7M${Wd - 6} 5.5l-7 7"/></g>`;
  const dim = o.minimized ? `<rect width="${Wd}" height="${H}" fill="#000" opacity=".35"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Wd} ${H}" width="${Wd * 2}" height="${H * 2}"><rect width="${Wd}" height="${H}" fill="${dark ? '#1b1b1f' : '#ffffff'}"/>${body}${tb}${dim}</svg>`;
}
