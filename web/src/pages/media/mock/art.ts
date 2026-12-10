// Demo-only album artwork (SVG) for the mock tracks — simple illustrated covers so the player, its
// ambient colour and the fake desktop's Spotify window look real in screenshots.

const wrap = (body: string) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">${body}</svg>`);

const city = () => {
  let towers = '';
  let x = 0;
  let seed = 7;
  const r = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  while (x < 300) {
    const w = 14 + r() * 26;
    const h = 40 + r() * 110;
    towers += `<rect x="${x.toFixed(1)}" y="${(300 - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="#0b1720"/>`;
    for (let wy = 300 - h + 8; wy < 292; wy += 9) for (let wx = x + 4; wx < x + w - 4; wx += 7) if (r() > 0.62) towers += `<rect x="${wx.toFixed(1)}" y="${wy.toFixed(1)}" width="3" height="4" fill="#ffc27a" opacity="${(0.5 + r() * 0.5).toFixed(2)}"/>`;
    x += w + 2;
  }
  return towers;
};

export const ART: string[] = [
  // Midnight City — skyline under an orange haze
  wrap(
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f2d3a"/><stop offset=".55" stop-color="#1d5566"/><stop offset=".8" stop-color="#e0773a"/><stop offset="1" stop-color="#f3a35b"/></linearGradient><radialGradient id="g" cx=".5" cy=".78" r=".45"><stop offset="0" stop-color="#ffd59a" stop-opacity=".9"/><stop offset="1" stop-color="#ffd59a" stop-opacity="0"/></radialGradient></defs><rect width="300" height="300" fill="url(#s)"/><rect width="300" height="300" fill="url(#g)"/>${city()}<text x="22" y="40" font-family="Helvetica, Arial" font-weight="700" font-size="22" letter-spacing="6" fill="#fff" opacity=".9">M83</text>`,
  ),
  // Nights — soft green dusk, a low moon over water
  wrap(
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f3b2d"/><stop offset=".6" stop-color="#5d8a5e"/><stop offset="1" stop-color="#d7c99a"/></linearGradient><radialGradient id="m" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff8e1"/><stop offset=".7" stop-color="#fff2c8"/><stop offset="1" stop-color="#fff2c8" stop-opacity="0"/></radialGradient></defs><rect width="300" height="300" fill="url(#s)"/><circle cx="196" cy="128" r="54" fill="url(#m)" opacity=".85"/><rect y="196" width="300" height="104" fill="#20392c" opacity=".85"/><g stroke="#f6e7b8" stroke-linecap="round" opacity=".5"><line x1="170" y1="212" x2="222" y2="212" stroke-width="3"/><line x1="160" y1="226" x2="232" y2="226" stroke-width="2"/><line x1="178" y1="240" x2="214" y2="240" stroke-width="2"/></g><text x="22" y="276" font-family="Georgia, serif" font-style="italic" font-size="30" fill="#f6efd8">blond</text>`,
  ),
  // Teardrop — a single glass drop on charcoal blue
  wrap(
    `<defs><radialGradient id="b" cx=".5" cy=".42" r=".7"><stop offset="0" stop-color="#2d4c63"/><stop offset="1" stop-color="#0a131b"/></radialGradient><linearGradient id="d" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#dff3ff"/><stop offset=".5" stop-color="#7fb6d6"/><stop offset="1" stop-color="#d9733f"/></linearGradient></defs><rect width="300" height="300" fill="url(#b)"/><path d="M150 62 C150 62 92 146 92 186 a58 58 0 0 0 116 0 C208 146 150 62 150 62 Z" fill="url(#d)" opacity=".92"/><ellipse cx="128" cy="180" rx="10" ry="22" fill="#fff" opacity=".55"/><text x="150" y="282" text-anchor="middle" font-family="Helvetica, Arial" font-size="13" letter-spacing="7" fill="#c9dbe6">MEZZANINE</text>`,
  ),
  // Innerbloom — teal field with a gold bloom
  wrap(
    `<defs><radialGradient id="b" cx=".5" cy=".5" r=".75"><stop offset="0" stop-color="#1f6f6a"/><stop offset="1" stop-color="#082524"/></radialGradient></defs><rect width="300" height="300" fill="url(#b)"/><g transform="translate(150 140)" fill="#f0b84d">${Array.from({ length: 12 }, (_, i) => `<ellipse rx="16" ry="58" transform="rotate(${i * 30}) translate(0 -46)" opacity="${0.35 + (i % 3) * 0.18}"/>`).join('')}<circle r="22" fill="#ffe3a1"/></g><text x="150" y="272" text-anchor="middle" font-family="Helvetica, Arial" font-weight="300" font-size="22" letter-spacing="10" fill="#f6e3b5">BLOOM</text>`,
  ),
  // Archangel — rain under a sodium streetlight
  wrap(
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1626"/><stop offset="1" stop-color="#1b2c3f"/></linearGradient><radialGradient id="l" cx=".72" cy=".2" r=".55"><stop offset="0" stop-color="#ffb347" stop-opacity=".75"/><stop offset="1" stop-color="#ffb347" stop-opacity="0"/></radialGradient></defs><rect width="300" height="300" fill="url(#s)"/><rect width="300" height="300" fill="url(#l)"/><g stroke="#cfe3ff" stroke-width="1.2" opacity=".35">${Array.from({ length: 70 }, (_, i) => {
      const x = (i * 53) % 300;
      const y = (i * 97) % 300;
      return `<line x1="${x}" y1="${y}" x2="${x - 5}" y2="${y + 18}"/>`;
    }).join('')}</g><rect x="214" y="58" width="4" height="242" fill="#05090f"/><rect x="200" y="52" width="32" height="8" rx="3" fill="#05090f"/><text x="22" y="272" font-family="Helvetica, Arial" font-weight="700" font-size="26" fill="#e9eef5" opacity=".85">UNTRUE</text>`,
  ),
];

/** Album art per mock track index, cycling if the sim grows. */
export const artFor = (i: number) => ART[((i % ART.length) + ART.length) % ART.length];
