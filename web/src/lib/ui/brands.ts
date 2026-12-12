// Shared copy of pages/monitor/processes/brands.ts (moved here so every area can use the same marks;
// the monitor copy can switch to `import { brandIcon } from '$lib/ui/brands'`).
// Built-in brand marks for apps people recognise by their icon, used by AppIcon as the fallback
// layer (under the real icon from GET /processes/icons). This keeps a disabled Startup row or a
// Network app row recognisable even when the agent sends no icon. Simple flat marks in brand
// colours on a 48×48 grid: no gradients, no text beyond a single letter.

const svg = (body: string) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${body}</svg>`);

function sector(a0: number, a1: number, r: number) {
  const pt = (a: number) => `${(24 + r * Math.cos((a * Math.PI) / 180)).toFixed(2)} ${(24 + r * Math.sin((a * Math.PI) / 180)).toFixed(2)}`;
  return `M24 24 L${pt(a0)} A${r} ${r} 0 0 1 ${pt(a1)} Z`;
}

/** one Slack arm (pill + dot), rotated into the four-colour pinwheel */
const slackArm = (fill: string, deg: number) => `<g transform="rotate(${deg} 24 24)" fill="${fill}"><rect x="17" y="6" width="6" height="16" rx="3"/><circle cx="12" cy="19" r="3"/></g>`;

const CHROME = svg(
  `<path d="${sector(210, 330, 22)}" fill="#DB4437"/><path d="${sector(330, 450, 22)}" fill="#F4B400"/><path d="${sector(90, 210, 22)}" fill="#0F9D58"/><circle cx="24" cy="24" r="10" fill="#fff"/><circle cx="24" cy="24" r="7.6" fill="#4285F4"/>`,
);
const STEAM = svg(
  `<circle cx="24" cy="24" r="21" fill="#1B2838"/><circle cx="30" cy="18.5" r="6.6" fill="none" stroke="#fff" stroke-width="2.6"/><circle cx="30" cy="18.5" r="3.2" fill="#fff"/><path d="M8 27.5 17 31.4" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="18.5" cy="31.5" r="4.6" fill="#fff"/><circle cx="18.5" cy="31.5" r="2.2" fill="#1B2838"/><path d="M21.5 28.5 26 22.6" stroke="#fff" stroke-width="3" stroke-linecap="round"/>`,
);
const DISCORD = svg(
  `<rect x="3" y="3" width="42" height="42" rx="12" fill="#5865F2"/><path fill="#fff" d="M33.6 15.4a20 20 0 0 0-5-1.6l-.6 1.3a18.6 18.6 0 0 0-5.6 0l-.6-1.3a20 20 0 0 0-5 1.6C13.6 20.1 12.8 24.7 13.2 29.2a20.2 20.2 0 0 0 6.1 3.1l1.3-2.1c-.7-.3-1.4-.6-2-1l.5-.4a14.4 14.4 0 0 0 12.4 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a20.1 20.1 0 0 0 6.1-3.1c.5-5.2-.8-9.8-3.8-13.8z"/><ellipse cx="20.3" cy="25.4" rx="2.1" ry="2.3" fill="#5865F2"/><ellipse cx="27.7" cy="25.4" rx="2.1" ry="2.3" fill="#5865F2"/>`,
);
const SPOTIFY = svg(
  `<circle cx="24" cy="24" r="21" fill="#1DB954"/><g fill="none" stroke="#121212" stroke-linecap="round"><path d="M13 18.6c7.4-2.3 15.6-1.6 22 2" stroke-width="3.4"/><path d="M14.4 24.6c6.2-1.8 12.8-1.2 18.2 1.8" stroke-width="2.8"/><path d="M15.6 30.2c5-1.3 10-.9 14.4 1.4" stroke-width="2.3"/></g>`,
);
const CODE = svg(
  `<rect x="3" y="3" width="42" height="42" rx="10" fill="#0065A9"/><path fill="#fff" fill-rule="evenodd" d="M32.5 9 37 11.2v25.6L32.5 39 19.6 27.4l-6.3 4.8L11 31V17l2.3-1.2 6.3 4.8zm0 8.6L24.4 24l8.1 6.4zM13.6 20v8l4-4z"/>`,
);
// Teams: the person behind a purple tile with a white T
const TEAMS = svg(
  `<circle cx="36" cy="13" r="5.5" fill="#7B83EB"/><rect x="27" y="20" width="18" height="18" rx="6" fill="#7B83EB"/><rect x="3" y="10" width="30" height="30" rx="6" fill="#5B5FC7"/><path fill="#fff" d="M10 17h16v4.2h-5.9V34h-4.2V21.2H10z"/>`,
);
const SLACK = svg(`${slackArm('#36C5F0', 0)}${slackArm('#2EB67D', 90)}${slackArm('#ECB22E', 180)}${slackArm('#E01E5A', 270)}`);
// Zoom: white camera on the blue tile
const ZOOM = svg(`<rect x="3" y="3" width="42" height="42" rx="12" fill="#0B5CFF"/><rect x="10" y="16" width="20" height="16" rx="4" fill="#fff"/><path fill="#fff" d="M32 21.5 38 17.5v13L32 26.5z"/>`);
// OneDrive: a blue cloud
const ONEDRIVE = svg(
  `<g fill="#0078D4"><circle cx="18" cy="27" r="8"/><circle cx="28" cy="22" r="10"/><circle cx="37" cy="29" r="6"/><rect x="10" y="27" width="33" height="8" rx="4"/></g>`,
);

const BRANDS: Record<string, string> = {
  chrome: CHROME,
  steam: STEAM,
  steamwebhelper: STEAM,
  discord: DISCORD,
  spotify: SPOTIFY,
  code: CODE,
  teams: TEAMS,
  msteams: TEAMS,
  'ms-teams': TEAMS,
  'microsoft teams': TEAMS,
  slack: SLACK,
  zoom: ZOOM,
  'zoom workplace': ZOOM,
  onedrive: ONEDRIVE,
  'microsoft onedrive': ONEDRIVE,
};

/** "C:\…\ms-teams.exe" / "Slack.exe" / "Microsoft Teams" → brand mark data: URL, else null */
export function brandIcon(name: string | null | undefined): string | null {
  if (!name) return null;
  const k = name
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .trim()
    .toLowerCase();
  return BRANDS[k] ?? null;
}
