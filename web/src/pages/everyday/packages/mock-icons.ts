// Mock app icons for GET /packages/icon (only imported by the mock). Simplified, recognisable marks on an
// app-icon tile — the real agent extracts them from the winget/msstore manifest or the installed exe.
const tile = (bg: string, body: string, fg = 'none') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bg}"/>${body.replace(/FG/g, fg)}</svg>`;

const ICONS: Record<string, string> = {
  'microsoft.visualstudiocode': tile(
    '#ffffff',
    '<path d="M44.5 10 25 27.6 15.6 20.4 12 22.2v19.6l3.6 1.8L25 36.4 44.5 54l7.5-3.6V13.6z" fill="#0065A9"/><path d="M44.5 10 25 27.6l-.1 8.8L44.5 54l7.5-3.6V13.6z" fill="#007ACC"/><path d="M44.5 21.5v21L30.3 32z" fill="#fff"/><path d="m15.6 20.4 9.4 7.2v8.8l-9.4 7.2L12 41.8V22.2z" fill="#1F9CF0"/>',
  ),
  'google.chrome': tile(
    '#ffffff',
    '<path d="M32 32 13.81 21.5A21 21 0 0 1 50.19 21.5z" fill="#DB4437"/><path d="M32 32 50.19 21.5A21 21 0 0 1 32 53z" fill="#FFCD40"/><path d="M32 32 32 53A21 21 0 0 1 13.81 21.5z" fill="#0F9D58"/><circle cx="32" cy="32" r="9.8" fill="#fff"/><circle cx="32" cy="32" r="7.6" fill="#4285F4"/>',
  ),
  'discord.discord': tile(
    '#5865F2',
    '<path d="M45.6 20.2A33 33 0 0 0 37.5 17.7l-1 2.1a30.6 30.6 0 0 0-9 0l-1-2.1a33 33 0 0 0-8.1 2.5C13.3 27.9 12 35.4 12.6 42.8a33.3 33.3 0 0 0 10 5l2.1-3.3a21.5 21.5 0 0 1-3.4-1.6l.8-.6a23.7 23.7 0 0 0 20.2 0l.8.6c-1.1.6-2.2 1.2-3.4 1.6l2.1 3.3a33.2 33.2 0 0 0 10-5c.7-8.6-1.2-16-6.2-22.6z" fill="#fff"/><ellipse cx="25.6" cy="34.6" rx="3.4" ry="3.7" fill="#5865F2"/><ellipse cx="38.4" cy="34.6" rx="3.4" ry="3.7" fill="#5865F2"/>',
  ),
  'microsoft.powertoys': tile(
    '#1b1f2e',
    '<path d="M18 46V18h15a10 10 0 0 1 0 20h-7v8z" fill="none" stroke="#7FB5FF" stroke-width="6" stroke-linejoin="round"/><path d="M26 30V26h7a2 2 0 0 1 0 4z" fill="#FFB547"/><circle cx="44" cy="44" r="5" fill="#FF7A59"/>',
  ),
  'git.git': tile(
    '#ffffff',
    '<rect x="13" y="13" width="38" height="38" rx="5" transform="rotate(45 32 32)" fill="#F05033"/><g stroke="#fff" stroke-width="3.6" stroke-linecap="round" fill="none"><path d="M26 20.5 32 26.5v12"/><path d="M32 30l6.5 6.5"/></g><g fill="#fff"><circle cx="32" cy="26.5" r="3.6"/><circle cx="32" cy="41" r="3.6"/><circle cx="40" cy="38" r="3.6"/></g>',
  ),
  'obsproject.obsstudio': tile(
    '#302e31',
    '<circle cx="32" cy="32" r="20" fill="#fff"/><circle cx="32" cy="32" r="17" fill="#302e31"/><g fill="#fff"><circle cx="32" cy="22" r="6.6"/><circle cx="23.3" cy="37" r="6.6"/><circle cx="40.7" cy="37" r="6.6"/></g><g fill="#302e31"><circle cx="31" cy="21" r="3.9"/><circle cx="23.8" cy="38.6" r="3.9"/><circle cx="41.4" cy="35.4" r="3.9"/></g>',
  ),
  '9nksqgp7f2nh': tile(
    '#25D366',
    '<path d="M32 13a19 19 0 0 0-16.4 28.6L13 51l9.7-2.5A19 19 0 1 0 32 13z" fill="#fff"/><path d="M41.6 37.6c-.5-.3-3-1.5-3.5-1.6s-.8-.3-1.1.3-1.3 1.6-1.6 1.9-.6.4-1.1.1a13.8 13.8 0 0 1-6.9-6c-.5-.9.5-.8 1.4-2.7.2-.3.1-.6 0-.9l-1.6-3.8c-.4-1-.8-.8-1.1-.8h-.9a1.8 1.8 0 0 0-1.3.6 5.4 5.4 0 0 0-1.7 4 9.4 9.4 0 0 0 2 5c.2.3 2.9 4.5 7.1 6.3 2.6 1.1 3.7 1.2 5 1 .8-.1 2.5-1 2.9-2s.4-1.9.2-2.1-.4-.3-.9-.6z" fill="#25D366"/>',
  ),
  'openjs.nodejs.lts': tile(
    '#233056',
    '<path d="M32 10 51 21v22L32 54 13 43V21z" fill="#5FA04E"/><path d="M32 18.5 43.6 25.2v13.6L32 45.5 20.4 38.8V25.2z" fill="#233056"/><text x="32" y="36.6" font-family="Arial,Helvetica,sans-serif" font-size="11" font-weight="700" fill="#8CC84B" text-anchor="middle">JS</text>',
  ),
  winrt: tile(
    '#0F6CBD',
    '<g fill="#fff"><rect x="16" y="16" width="15" height="15" rx="1.5"/><rect x="33" y="16" width="15" height="15" rx="1.5"/><rect x="16" y="33" width="15" height="15" rx="1.5"/><rect x="33" y="33" width="15" height="15" rx="1.5"/></g>',
  ),
  winupdate: tile(
    '#0F6CBD',
    '<g fill="#fff" opacity=".95"><rect x="14" y="14" width="16" height="16" rx="1.5"/><rect x="34" y="14" width="16" height="16" rx="1.5"/><rect x="14" y="34" width="16" height="16" rx="1.5"/></g><circle cx="42" cy="42" r="10" fill="#fff"/><path d="M42 36.5v8m-3.6-3.4L42 44.7l3.6-3.6" stroke="#0F6CBD" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  defender: tile(
    '#1B5FAA',
    '<path d="M32 12 48 18v12c0 10-6.7 18.7-16 22-9.3-3.3-16-12-16-22V18z" fill="#fff"/><path d="M32 12v40c9.3-3.3 16-12 16-22V18z" fill="#D7E6F7"/><path d="m25 31.5 5 5 9.5-10" stroke="#1B5FAA" stroke-width="3.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  npm: tile('#CB3837', '<path d="M12 24h40v14H32v4h-8v-4H12z" fill="#fff"/><path d="M15 27h8v8h-2.6v-5.4h-2.8V35H15zm11 0h8v8h-5.2v2.6H26zm2.8 2.6v2.8h2.4v-2.8zM37 27h12v8h-2.6v-5.4h-2.4V35h-2.6v-5.4h-2v5.4H37z" fill="#CB3837"/>'),
  typescript: tile('#3178C6', '<text x="51" y="53" font-family="Arial,Helvetica,sans-serif" font-size="25" font-weight="700" fill="#fff" text-anchor="end" letter-spacing="-1">TS</text>'),
  vercel: tile('#000000', '<path d="M32 17 50 47H14z" fill="#fff"/>'),
  pnpm: tile(
    '#2b2b2b',
    '<g fill="#F9AD00"><rect x="12" y="12" width="12" height="12" rx="1.5"/><rect x="26" y="12" width="12" height="12" rx="1.5"/><rect x="40" y="12" width="12" height="12" rx="1.5"/><rect x="40" y="26" width="12" height="12" rx="1.5"/></g><g fill="#e8e8e8"><rect x="26" y="26" width="12" height="12" rx="1.5"/><rect x="12" y="40" width="12" height="12" rx="1.5"/><rect x="26" y="40" width="12" height="12" rx="1.5"/><rect x="40" y="40" width="12" height="12" rx="1.5"/></g>',
  ),
  ubuntu: tile(
    '#E95420',
    '<circle cx="32" cy="32" r="13" fill="none" stroke="#fff" stroke-width="5.4" stroke-dasharray="21 6.2" transform="rotate(-8 32 32)"/><g fill="#fff" stroke="#E95420" stroke-width="2.2"><circle cx="18" cy="32" r="5.6"/><circle cx="39" cy="19.9" r="5.6"/><circle cx="39" cy="44.1" r="5.6"/></g>',
  ),
  rust: tile(
    '#ffffff',
    '<g transform="translate(32 32)"><g fill="#000">' +
      Array.from({ length: 16 }, (_, i) => `<rect x="-2.6" y="-22.5" width="5.2" height="6" rx="1" transform="rotate(${i * 22.5})"/>`).join('') +
      '</g><circle r="17.5" fill="#000"/><circle r="13.6" fill="#fff"/><path d="M-9.5-7h11a5 5 0 0 1 0 10h-4.6l7.5 7.5H-.5L-7 3.6V10.5h-5V-7z" fill="#000"/><path d="M-7-3V-.4h7.6a1.3 1.3 0 0 0 0-2.6z" fill="#fff"/></g>',
  ),
  nvidia: tile(
    '#111111',
    '<path d="M27 22.6v-4C36 17.9 44 22 52 31.8 44.7 41 36.7 45.9 27 45.6V41.5c7.5.6 13.6-3.1 18.6-9.7-5-6-11-9.6-18.6-9.2z" fill="#76B900"/><path d="M27 27.2v-3.6c-6.5.3-11.8 3.4-15 8.2 3.4 5 8.3 8.3 15 8.7v-3.4c-4.4-.5-7.7-2.6-10.1-5.3 2.4-2.7 5.8-4.4 10.1-4.6zm0 3.3c-1.5.2-2.6.8-3.4 1.6.8 1.1 2 1.8 3.4 2.1zm0-3.3v3.3c3.4-.3 5.9 1.4 7.8 4-2.1 2.1-4.7 3.4-7.8 3.2v3.4c4.9.4 8.8-2 12-5.7-3.2-4.6-7-8.6-12-8.2z" fill="#76B900"/>',
  ),
  armourycrate: tile(
    '#0b0b0d',
    '<path d="M14 40 32 16l18 24-6 0-12-16-12 16z" fill="#E4002B"/><path d="M22 46h20l-3 4H25z" fill="#E4002B" opacity=".75"/>',
  ),
  bios: tile(
    '#1d2733',
    '<rect x="17" y="17" width="30" height="30" rx="4" fill="none" stroke="#8FB3D9" stroke-width="3"/><rect x="25" y="25" width="14" height="14" rx="2" fill="#8FB3D9"/><g stroke="#8FB3D9" stroke-width="3" stroke-linecap="round"><path d="M24 11v6M32 11v6M40 11v6M24 47v6M32 47v6M40 47v6M11 24h6M11 32h6M11 40h6M47 24h6M47 32h6M47 40h6"/></g>',
  ),
  bzminer: tile(
    '#14161a',
    '<path d="M20 14h16.5c6 0 9.5 3 9.5 7.6 0 3.3-1.8 5.5-4.6 6.5 3.7.9 6.1 3.6 6.1 7.6C47.5 41 43.6 45 36.8 45H20z" fill="none" stroke="#FF8A00" stroke-width="5" stroke-linejoin="round"/><path d="M16 50h32" stroke="#FFB347" stroke-width="4" stroke-linecap="round"/>',
  ),
};

const ALIAS: [RegExp, string][] = [
  [/^microsoft\.windowsappruntime/i, 'winrt'],
  [/^KB2267602$/i, 'defender'],
  [/^KB\d+/i, 'winupdate'],
  [/^(openssl|libssl3t64|curl|git|tzdata)$/i, 'ubuntu'],
  [/^(ripgrep|bat|stable-.*)$/i, 'rust'],
  [/^nvidia\./i, 'nvidia'],
  [/^asus\.armourycrate/i, 'armourycrate'],
  [/^asus\.bios/i, 'bios'],
  [/^bzminer/i, 'bzminer'],
];

/** SVG for a package, or null (→ 404, the page falls back to a monogram). */
export function iconSvg(manager: string, id: string): string | null {
  const k = id.toLowerCase();
  if (ICONS[k]) return ICONS[k];
  for (const [re, name] of ALIAS) if (re.test(id)) return ICONS[name];
  if (manager === 'winupdate') return ICONS.winupdate;
  return null;
}
