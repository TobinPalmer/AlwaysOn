// AlwaysOn line icon set — hand-authored, SF-Symbols-inspired.
// 24x24 viewBox, stroke-based, rendered with fill="none" stroke="currentColor" stroke-width=1.75
// stroke-linecap=round stroke-linejoin=round by the <Icon> component.
// Elements that must be solid carry fill="currentColor" stroke="none" explicitly.

const F = 'fill="currentColor" stroke="none"';

const GEAR =
  'M10.43 5.18L10.71 2.84A9.25 9.25 0 0 1 13.29 2.84L13.57 5.18A7 7 0 0 1 15.71 6.06L17.57 4.61A9.25 9.25 0 0 1 19.39 6.43L17.94 8.29A7 7 0 0 1 18.82 10.43L21.16 10.71A9.25 9.25 0 0 1 21.16 13.29L18.82 13.57A7 7 0 0 1 17.94 15.71L19.39 17.57A9.25 9.25 0 0 1 17.57 19.39L15.71 17.94A7 7 0 0 1 13.57 18.82L13.29 21.16A9.25 9.25 0 0 1 10.71 21.16L10.43 18.82A7 7 0 0 1 8.29 17.94L6.43 19.39A9.25 9.25 0 0 1 4.61 17.57L6.06 15.71A7 7 0 0 1 5.18 13.57L2.84 13.29A9.25 9.25 0 0 1 2.84 10.71L5.18 10.43A7 7 0 0 1 6.06 8.29L4.61 6.43A9.25 9.25 0 0 1 6.43 4.61L8.29 6.06A7 7 0 0 1 10.43 5.18Z';

const SPARKLE = 'M12 3C12.5 9 15 11.5 21 12C15 12.5 12.5 15 12 21C11.5 15 9 12.5 3 12C9 11.5 11.5 9 12 3Z';

const SPEAKER =
  'M3.5 9.5v5a1 1 0 0 0 1 1H7l4.3 3.6a.75.75 0 0 0 1.2-.6V5.5a.75.75 0 0 0-1.2-.6L7 8.5H4.5a1 1 0 0 0-1 1Z';

const MIC = '<rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v4"/>';

const CAMERA =
  '<path d="M3 8.5a2 2 0 0 1 2-2h2.2l1.5-2.25A1.5 1.5 0 0 1 10 3.5h4a1.5 1.5 0 0 1 1.25.75l1.5 2.25H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.5"/>';

const BELL = '<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9Z"/><path d="M10.25 20.5a2 2 0 0 0 3.5 0"/>';

const EYE =
  '<path d="M2.5 12C4.5 8 8 5.5 12 5.5s7.5 2.5 9.5 6.5c-2 4-5.5 6.5-9.5 6.5s-7.5-2.5-9.5-6.5Z"/><circle cx="12" cy="12" r="3"/>';

const SLASH = '<path d="M3.5 3.5l17 17"/>';

const TRAY = 'M4 15.5v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3';

const SHIELD = 'M12 2.75 4.5 5.5v6c0 4.75 3.2 8.25 7.5 9.75 4.3-1.5 7.5-5 7.5-9.75v-6Z';

const GAUGE_ARC = 'M4.21 18A9 9 0 1 1 19.79 18';

export const icons = {
  // ── Tabs ────────────────────────────────────────────────────────────
  home: '<path d="M3 11 12 3.5l9 7.5"/><path d="M5.5 9.5V19a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9.5"/><path d="M10 20.5V16a2 2 0 0 1 4 0v4.5"/>',
  control:
    '<rect x="3" y="4.5" width="18" height="6.5" rx="3.25"/><circle cx="17.75" cy="7.75" r="1.75" ' +
    F +
    '/><rect x="3" y="13" width="18" height="6.5" rx="3.25"/><circle cx="6.25" cy="16.25" r="1.5"/>',
  miner: '<path d="M10 4Q19.75 4.25 20 14Q15.75 8.25 10 4Z"/><path d="M4 20 14.75 9.25"/>',
  assistant:
    '<path d="M10 5C10.44 10.33 12.67 12.56 18 13C12.67 13.44 10.44 15.67 10 21C9.56 15.67 7.33 13.44 2 13C7.33 12.56 9.56 10.33 10 5Z"/><path d="M18.5 2.25C18.68 4.42 19.58 5.32 21.75 5.5C19.58 5.68 18.68 6.58 18.5 8.75C18.32 6.58 17.42 5.68 15.25 5.5C17.42 5.32 18.32 4.42 18.5 2.25Z"/>',
  more: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  sparkle: `<path d="${SPARKLE}"/>`,
  // Selected-tab variants: the same outlines (same stroke, same bounds) with solid interiors, so
  // switching tabs never shifts or re-weights the glyph — only the fill changes.
  'home-fill':
    '<path d="M12 4.75 5.5 10.2V19a1.5 1.5 0 0 0 1.5 1.5h3V16a2 2 0 0 1 4 0v4.5h3a1.5 1.5 0 0 0 1.5-1.5v-8.8Z" fill="currentColor"/><path d="M3 11 12 3.5l9 7.5"/>',
  'control-fill':
    '<path fill="currentColor" fill-rule="evenodd" d="M6.25 4.5h11.5a3.25 3.25 0 0 1 0 6.5H6.25a3.25 3.25 0 0 1 0-6.5ZM17.75 5.35a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8Z"/><path fill="currentColor" fill-rule="evenodd" d="M6.25 13h11.5a3.25 3.25 0 0 1 0 6.5H6.25a3.25 3.25 0 0 1 0-6.5ZM6.25 13.95a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 1 0 0-4.6Z"/>',
  'miner-fill': '<path d="M10 4Q19.75 4.25 20 14Q15.75 8.25 10 4Z" fill="currentColor"/><path d="M4 20 14.75 9.25"/>',
  'assistant-fill':
    '<path fill="currentColor" d="M10 5C10.44 10.33 12.67 12.56 18 13C12.67 13.44 10.44 15.67 10 21C9.56 15.67 7.33 13.44 2 13C7.33 12.56 9.56 10.33 10 5Z"/><path fill="currentColor" d="M18.5 2.25C18.68 4.42 19.58 5.32 21.75 5.5C19.58 5.68 18.68 6.58 18.5 8.75C18.32 6.58 17.42 5.68 15.25 5.5C17.42 5.32 18.32 4.42 18.5 2.25Z"/>',
  'more-fill':
    '<g fill="currentColor"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></g>',
  pin: '<path d="M9.25 3.5h5.5l-.9 5.4 3.4 3.35v1.75H6.75v-1.75l3.4-3.35Z"/><path d="M12 14v6.5"/>',
  'pin-off': '<path d="M9.25 3.5h5.5l-.9 5.4 3.4 3.35v1.75H6.75v-1.75l3.4-3.35Z"/><path d="M12 14v6.5"/>' + SLASH,

  // ── Hardware ────────────────────────────────────────────────────────
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9.5 2.5V6M14.5 2.5V6M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5"/>',
  gpu: '<path d="M2.5 5H4a1 1 0 0 1 1 1v14"/><rect x="5" y="7" width="16.5" height="10" rx="2"/><circle cx="14.5" cy="12" r="2.75"/><path d="M8.5 17v2.5h5V17M8.5 10v4"/>',
  memory:
    '<rect x="2.5" y="6.5" width="19" height="9" rx="1.5"/><path d="M7 9.5v3M10.5 9.5v3M13.5 9.5v3M17 9.5v3M5.5 15.5V18M9 15.5V18M15 15.5V18M18.5 15.5V18"/>',
  disk: '<rect x="2.5" y="13" width="19" height="7" rx="2"/><path d="M2.5 15 5.4 5.9A2 2 0 0 1 7.3 4.5h9.4a2 2 0 0 1 1.9 1.4L21.5 15"/><circle cx="6.5" cy="16.5" r="1" ' +
    F +
    '/><circle cx="9.5" cy="16.5" r="1" ' +
    F +
    '/>',
  network:
    '<circle cx="12" cy="12" r="9"/><path d="M12 3c-2.5 2.5-3.75 5.5-3.75 9s1.25 6.5 3.75 9c2.5-2.5 3.75-5.5 3.75-9S14.5 5.5 12 3ZM3 12h18"/>',
  wifi:
    '<path d="M8.82 15.32a4.5 4.5 0 0 1 6.36 0M5.64 12.14a9 9 0 0 1 12.72 0M2.45 8.95a13.5 13.5 0 0 1 19.1 0"/><circle cx="12" cy="18.5" r="1.5" ' +
    F +
    '/>',
  ethernet:
    '<path d="M2.5 6A1.5 1.5 0 0 1 4 4.5h16A1.5 1.5 0 0 1 21.5 6v9a1.5 1.5 0 0 1-1.5 1.5h-3v2a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-2H4A1.5 1.5 0 0 1 2.5 15Z"/><path d="M7.5 8v2.5M10.5 8v2.5M13.5 8v2.5M16.5 8v2.5"/>',
  battery:
    '<rect x="2" y="7" width="17" height="10" rx="2.5"/><path d="M21.5 10.5v3"/><rect x="4.75" y="9.75" width="8" height="4.5" rx="1" ' +
    F +
    '/>',
  'battery-charging':
    '<path d="M8 7H4.5A2.5 2.5 0 0 0 2 9.5v5A2.5 2.5 0 0 0 4.5 17H7M14 7h2.5A2.5 2.5 0 0 1 19 9.5v5a2.5 2.5 0 0 1-2.5 2.5H13M21.5 10.5v3"/><path d="M12 4.5 8.75 12h4.5L10 19.5"/>',
  bolt: '<path d="M13.5 2.5 4.5 13.5H12l-1.5 8 9-11H12l1.5-8Z"/>',
  thermometer:
    '<path d="M10 13.54V5a2 2 0 0 1 4 0v8.54a4 4 0 1 1-4 0Z"/><path d="M12 15V8.5"/><circle cx="12" cy="17" r="1.75" ' +
    F +
    '/>',
  fan: '<circle cx="12" cy="12" r="2"/><path d="M12 10C9.75 8.75 9 6.5 10 4.5c1-1.9 4-1.9 5 0 .9 1.8.2 4-1.4 5.9"/><path d="M12 10C9.75 8.75 9 6.5 10 4.5c1-1.9 4-1.9 5 0 .9 1.8.2 4-1.4 5.9" transform="rotate(120 12 12)"/><path d="M12 10C9.75 8.75 9 6.5 10 4.5c1-1.9 4-1.9 5 0 .9 1.8.2 4-1.4 5.9" transform="rotate(240 12 12)"/>',
  gauge: `<path d="${GAUGE_ARC}"/><circle cx="12" cy="13.5" r="1.5"/><path d="M13.1 12.4 16.5 9"/>`,
  speedtest: `<path d="${GAUGE_ARC}"/><path d="M7.24 11.25 5.94 10.5M12 8.5V7M16.76 11.25l1.3-.75"/><circle cx="12" cy="13.5" r="1.5"/><path d="M12.75 12.2 15 8.3"/>`,
  power: '<path d="M12 3v8"/><path d="M17.66 7.34a8 8 0 1 1-11.32 0"/>',
  restart: '<path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  sleep:
    '<path d="M18 14.17A7.5 7.5 0 1 1 9.83 6a5.83 5.83 0 0 0 8.17 8.17Z"/><path d="M14.5 3h4.5l-4.5 5h4.5"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.28 5.28l1.42 1.42M17.3 17.3l1.42 1.42M5.28 18.72l1.42-1.42M17.3 6.7l1.42-1.42"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2.5"/>',
  unlock:
    '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 7.75-1.4M12 14.5v2.5"/>',
  volume: `<path d="${SPEAKER}"/><path d="M16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>`,
  'volume-mute': `<path d="${SPEAKER}"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5"/>`,
  mic: MIC,
  // "-off" variants: the glyph is knocked out around the slash via precomputed dash patterns.
  'mic-off':
    '<rect x="9" y="2.5" width="6" height="11.5" rx="3" stroke-dasharray="10.44 14.53 4.4 0"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0" stroke-dasharray="11.85 5.4 3.18 0"/><path d="M12 17.5v4"/>' +
    SLASH,
  camera: CAMERA,
  'camera-off':
    '<path d="M3 8.5a2 2 0 0 1 2-2h2.2l1.5-2.25A1.5 1.5 0 0 1 10 3.5h4a1.5 1.5 0 0 1 1.25.75l1.5 2.25H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" stroke-dasharray="1.46 6.04 24.57 6.5 23.95 0"/><circle cx="12" cy="13" r="3.5" stroke-dasharray="6.9 6.18 2.18 6.18" stroke-dashoffset="16.83"/>' +
    SLASH,
  screen: '<rect x="2.5" y="3.5" width="19" height="13" rx="2"/><path d="M12 16.5v4M8 20.5h8"/>',
  keyboard:
    '<rect x="2" y="5.5" width="20" height="13" rx="2.5"/><path d="M6 9.5h.01M9 9.5h.01M12 9.5h.01M15 9.5h.01M18 9.5h.01M7.5 12.5h.01M10.5 12.5h.01M13.5 12.5h.01M16.5 12.5h.01M8 15.5h8"/>',
  mouse: '<rect x="6" y="2.5" width="12" height="19" rx="6"/><path d="M12 6.5V10"/>',
  laptop: '<rect x="4.5" y="5" width="15" height="10.5" rx="1.5"/><path d="M2 18.5h20"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.75"/><path d="M10.5 18.5h3"/>',
  tablet: '<rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M10.75 18.5h2.5"/>',
  desktop: '<rect x="2.5" y="4" width="13" height="10" rx="1.75"/><path d="M6.5 18.5h5M9 14v4.5"/><rect x="17.5" y="4" width="4" height="14.5" rx="1.25"/><path d="M19.5 7.5h.01"/>',
  scan: '<path d="M3.5 8V6A2.5 2.5 0 0 1 6 3.5h2M16 3.5h2A2.5 2.5 0 0 1 20.5 6v2M20.5 16v2a2.5 2.5 0 0 1-2.5 2.5h-2M8 20.5H6A2.5 2.5 0 0 1 3.5 18v-2M7 12h10"/>',
  'face-id': '<path d="M3.5 8V6A2.5 2.5 0 0 1 6 3.5h2M16 3.5h2A2.5 2.5 0 0 1 20.5 6v2M20.5 16v2a2.5 2.5 0 0 1-2.5 2.5h-2M8 20.5H6A2.5 2.5 0 0 1 3.5 18v-2M9 9v1.5M15 9v1.5M12 9v4h-1M9.25 15.75a4 4 0 0 0 5.5 0"/>',
  devices:
    '<path d="M18 8V6a1.5 1.5 0 0 0-1.5-1.5h-12A1.5 1.5 0 0 0 3 6v8a1.5 1.5 0 0 0 1.5 1.5H13M2 19h11"/><rect x="15.5" y="10" width="6.5" height="11" rx="1.5"/>',
  headphones:
    '<path d="M3.5 19V12.5a8.5 8.5 0 0 1 17 0V19"/><path d="M3.5 14H6a1.5 1.5 0 0 1 1.5 1.5V19A1.5 1.5 0 0 1 6 20.5H5A1.5 1.5 0 0 1 3.5 19ZM20.5 14H18a1.5 1.5 0 0 0-1.5 1.5V19a1.5 1.5 0 0 0 1.5 1.5h1a1.5 1.5 0 0 0 1.5-1.5Z"/>',
  airpods:
    '<path d="M10.5 7.5a3.5 3.5 0 1 0-2.5 3.35V18.75a1.25 1.25 0 0 0 2.5 0Z"/><path d="M13.5 7.5a3.5 3.5 0 1 1 2.5 3.35V18.75a1.25 1.25 0 0 1-2.5 0Z"/>',
  server:
    '<rect x="3" y="3.5" width="18" height="7.5" rx="2"/><rect x="3" y="13" width="18" height="7.5" rx="2"/><path d="M6.5 7.25h.01M9.5 7.25h.01M6.5 16.75h.01M9.5 16.75h.01"/>',
  bluetooth: '<path d="M7 7.5l10 9-5 4.5V3l5 4.5-10 9"/>',

  // ── Media ───────────────────────────────────────────────────────────
  play:
    '<path d="M6.5 5.2a1.2 1.2 0 0 1 1.8-1.04l11.2 6.8a1.2 1.2 0 0 1 0 2.08l-11.2 6.8a1.2 1.2 0 0 1-1.8-1.04Z" ' +
    F +
    '/>',
  pause:
    '<rect x="6" y="4.5" width="4" height="15" rx="1.25" ' + F + '/><rect x="14" y="4.5" width="4" height="15" rx="1.25" ' + F + '/>',
  next:
    '<path d="M4.5 6.2a1 1 0 0 1 1.55-.83l8.4 5.8a1 1 0 0 1 0 1.66l-8.4 5.8a1 1 0 0 1-1.55-.83Z" ' +
    F +
    '/><rect x="16.5" y="5" width="3" height="14" rx="1.25" ' +
    F +
    '/>',
  previous:
    '<path d="M19.5 6.2a1 1 0 0 0-1.55-.83l-8.4 5.8a1 1 0 0 0 0 1.66l8.4 5.8a1 1 0 0 0 1.55-.83Z" ' +
    F +
    '/><rect x="4.5" y="5" width="3" height="14" rx="1.25" ' +
    F +
    '/>',
  music: '<path d="M9 18V5.5L20 3.5V15.5"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="15.5" r="2.5"/>',
  bell: BELL,
  'bell-off':
    '<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9Z" stroke-dasharray="20.96 8.48 17.74 5.86" stroke-dashoffset="47.84"/><path d="M10.25 20.5a2 2 0 0 0 3.5 0"/>' +
    SLASH,
  focus:
    '<circle cx="12" cy="12" r="9.25"/><path d="M17 12.44A5 5 0 1 1 11.56 7a3.89 3.89 0 0 0 5.44 5.44Z" ' + F + '/>',
  eye: EYE,
  'eye-off':
    '<path d="M2.5 12C4.5 8 8 5.5 12 5.5s7.5 2.5 9.5 6.5c-2 4-5.5 6.5-9.5 6.5s-7.5-2.5-9.5-6.5Z" stroke-dasharray="4.2 5.44 18.84 5.44 14.64 0"/><circle cx="12" cy="12" r="3" stroke-dasharray="2.96 6.22 2.98 6.22" stroke-dashoffset="12.95"/>' +
    SLASH,

  // ── Actions ─────────────────────────────────────────────────────────
  package:
    '<path d="M12 2.75l8.5 4.75v9L12 21.25 3.5 16.5v-9Z"/><path d="M3.5 7.5 12 12.25l8.5-4.75M12 12.25v9M7.75 5.13l8.5 4.75"/>',
  download: `<path d="M12 3.5v12M7 10.5l5 5 5-5"/><path d="${TRAY}"/>`,
  upload: `<path d="M12 15.5v-12M7 8.5l5-5 5 5"/><path d="${TRAY}"/>`,
  refresh:
    '<path d="M3.5 12a8.5 8.5 0 0 1 14.6-5.9L20.5 8.5M20.5 3.5v5h-5M20.5 12a8.5 8.5 0 0 1-14.6 5.9L3.5 15.5M3.5 20.5v-5h5"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5M3.5 3.5v5h5"/><path d="M12 7.5V12l3 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5"/>',
  settings: `<path d="${GEAR}"/><circle cx="12" cy="12" r="3"/>`,
  sliders:
    '<path d="M3.5 6h5M12.5 6h8M3.5 12h10M17.5 12h3M3.5 18h3M10.5 18h10"/><circle cx="10.5" cy="6" r="2"/><circle cx="15.5" cy="12" r="2"/><circle cx="8.5" cy="18" r="2"/>',
  filter: '<path d="M3.5 4.5h17l-6.5 8v6l-4 2v-8Z"/>',
  'chevron-right': '<path d="M9 5.5l6.5 6.5L9 18.5"/>',
  'chevron-left': '<path d="M15 5.5 8.5 12l6.5 6.5"/>',
  'chevron-down': '<path d="M5.5 9l6.5 6.5L18.5 9"/>',
  'chevron-up': '<path d="M5.5 15 12 8.5l6.5 6.5"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  trash:
    '<path d="M3.5 6.5h17M9 6.5V4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M5.5 6.5l1 13a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5l1-13M10 10.5V17M14 10.5V17"/>',
  // SF "archivebox": lidded box with a handle slot
  archive:
    '<rect x="3" y="4" width="18" height="4.5" rx="1.25"/><path d="M4.75 8.5v10a2 2 0 0 0 2 2h10.5a2 2 0 0 0 2-2v-10M10 12.5h4"/>',
  edit: '<path d="M15.5 4.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/><path d="M13.5 6.5l3 3"/>',
  copy: '<rect x="8.5" y="8.5" width="12.5" height="12.5" rx="2.5"/><path d="M15.5 8.5V5.5A2.5 2.5 0 0 0 13 3H5.5A2.5 2.5 0 0 0 3 5.5V13a2.5 2.5 0 0 0 2.5 2.5h3"/>',
  share:
    '<path d="M8.5 9H7a2 2 0 0 0-2 2v8.5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V11a2 2 0 0 0-2-2h-1.5"/><path d="M12 14.5V2.5M8.5 6 12 2.5 15.5 6"/>',
  link: '<path d="M10.5 13.5a4.24 4.24 0 0 0 6 0l3-3a4.24 4.24 0 0 0-6-6l-1 1"/><path d="M13.5 10.5a4.24 4.24 0 0 0-6 0l-3 3a4.24 4.24 0 0 0 6 6l1-1"/>',
  external: '<path d="M13.5 3.5h7v7M20.5 3.5 11 13"/><path d="M18 14v4.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2H10"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="M21 3l-6.5 18-4-7.5-7.5-4Z"/>',
  'arrow-up': '<path d="M12 20V4.5M5.5 11 12 4.5l6.5 6.5"/>',
  'arrow-down': '<path d="M12 4v15.5M5.5 13l6.5 6.5 6.5-6.5"/>',
  'arrow-up-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 16.5v-9M8 11l4-4 4 4"/>',

  // ── Status ──────────────────────────────────────────────────────────
  info:
    '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.75" r="1.1" ' + F + '/>',
  warning:
    '<path d="M10.3 4.2a2 2 0 0 1 3.4 0l7.6 13.2a2 2 0 0 1-1.7 3H4.4a2 2 0 0 1-1.7-3Z"/><path d="M12 9.5V14"/><circle cx="12" cy="17" r="1.05" ' +
    F +
    '/>',
  error:
    '<path d="M8.48 3.5h7.04l4.98 4.98v7.04l-4.98 4.98H8.48L3.5 15.52V8.48Z"/><path d="M12 7.5V13"/><circle cx="12" cy="16.5" r="1.05" ' +
    F +
    '/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="M8 12.25l2.75 2.75L16 9.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  shield: `<path d="${SHIELD}"/>`,
  vpn: `<path d="${SHIELD}"/><rect x="9" y="11" width="6" height="4.5" rx="1"/><path d="M10.25 11V9.75a1.75 1.75 0 0 1 3.5 0V11"/>`,
  key: '<circle cx="7.5" cy="16.5" r="4"/><path d="M10.4 13.6 20 4M17 7l2.5 2.5M14.5 9.5l2 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c0-3.6 3.4-6.5 7.5-6.5s7.5 2.9 7.5 6.5"/>',
  hand: '<path d="M8 14.5V6a1.5 1.5 0 0 1 3 0v5.5M11 11.5V4.5a1.5 1.5 0 0 1 3 0v7M14 11.5V5.5a1.5 1.5 0 0 1 3 0V12"/><path d="M17 12V8a1.5 1.5 0 0 1 3 0v6.5a6.5 6.5 0 0 1-6.5 6.5h-1a6 6 0 0 1-4.75-2.33L4.1 14.3a1.5 1.5 0 0 1 2.3-1.9L8 14.5"/>',

  // ── Weather ─────────────────────────────────────────────────────────
  cloud: '<path d="M7 19h10.5a4 4 0 0 0 .7-7.94 6 6 0 0 0-11.6-1.06A4.5 4.5 0 0 0 7 19Z"/>',
  'cloud-sun':
    '<circle cx="8.5" cy="8.5" r="3.25" stroke-dasharray="11.3 8.6" stroke-dashoffset="12.6"/><path d="M8.5 2v1.5M2 8.5h1.5M3.9 3.9l1.06 1.06M13.1 3.9l-1.06 1.06"/><path d="M9.5 20.5H18a3.5 3.5 0 0 0 .6-6.95 5 5 0 0 0-9.65-.9A3.9 3.9 0 0 0 9.5 20.5Z"/>',
  'cloud-rain':
    '<path d="M8 15.5h8.5a3.5 3.5 0 0 0 .6-6.95 5 5 0 0 0-9.65-.9A3.9 3.9 0 0 0 8 15.5Z"/><path d="M8.5 18.5 7.5 21M12.5 18.5 11.5 21M16.5 18.5 15.5 21"/>',
  umbrella: '<path d="M21 12a9 9 0 0 0-18 0Z"/><path d="M12 12v6.5a2.25 2.25 0 0 1-4.5 0M12 2.5V3"/>',

  // ── Files & apps ────────────────────────────────────────────────────
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15H17"/>',
  folder:
    '<path d="M3 7a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.6.8l1 1.4a2 2 0 0 0 1.6.8H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  file: '<path d="M14 2.5H7a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5Z"/><path d="M14 2.5v4a1 1 0 0 0 1 1h4"/>',
  clipboard:
    '<path d="M8.5 4.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-13a2 2 0 0 0-2-2h-1.5"/><rect x="8.5" y="2.5" width="7" height="4" rx="1.25"/>',
  qr: '<rect x="3.5" y="3.5" width="6" height="6" rx="1.5"/><rect x="14.5" y="3.5" width="6" height="6" rx="1.5"/><rect x="3.5" y="14.5" width="6" height="6" rx="1.5"/><path d="M6.5 6.5h.01M17.5 6.5h.01M6.5 17.5h.01M14.5 14.5h3v3M20.5 14.5h.01M14.5 20.5h.01M17.5 20.5h3v-3"/>',
  window: '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M2.5 8.5h19M5.5 6.25h.01M8 6.25h.01"/>',
  apps:
    '<circle cx="5.5" cy="5.5" r="2" ' + F + '/><circle cx="12" cy="5.5" r="2" ' + F + '/><circle cx="18.5" cy="5.5" r="2" ' + F +
    '/><circle cx="5.5" cy="12" r="2" ' + F + '/><circle cx="12" cy="12" r="2" ' + F + '/><circle cx="18.5" cy="12" r="2" ' + F +
    '/><circle cx="5.5" cy="18.5" r="2" ' + F + '/><circle cx="12" cy="18.5" r="2" ' + F + '/><circle cx="18.5" cy="18.5" r="2" ' + F + '/>',
  image:
    '<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><circle cx="8.5" cy="9" r="1.75"/><path d="M21 15l-3.8-3.8a1.5 1.5 0 0 0-2.1 0L5.5 20.5"/>',
  text: '<path d="M3 19 8 5.5 13 19M4.85 14h6.3"/><circle cx="17.5" cy="16" r="3"/><path d="M20.5 13v6"/>',
  automation:
    '<path d="M17 2.5l3 3-3 3M4 11.5V10a4.5 4.5 0 0 1 4.5-4.5H20M7 21.5l-3-3 3-3M20 12.5V14a4.5 4.5 0 0 1-4.5 4.5H4"/>',
  shortcut: '<path d="M12 3.5 3 8.25 12 13l9-4.75Z"/><path d="M3 12.25 12 17l9-4.75M3 16.25 12 21l9-4.75"/>',
  wand:
    '<path d="M4 20 13 11"/><path d="M17 3C17.22 5.67 18.33 6.78 21 7C18.33 7.22 17.22 8.33 17 11C16.78 8.33 15.67 7.22 13 7C15.67 6.78 16.78 5.67 17 3Z"/><path d="M7 4v3M5.5 5.5h3"/><circle cx="19.5" cy="16" r="1" ' +
    F +
    '/>',
  command:
    '<path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9h11A2.5 2.5 0 1 0 15 6.5v11a2.5 2.5 0 1 0 2.5-2.5h-11A2.5 2.5 0 1 0 9 17.5Z"/>',

  // ── Data ────────────────────────────────────────────────────────────
  activity: '<path d="M2.5 12h4l3-7.5 5 15 3-7.5h4"/>',
  chart: '<rect x="4" y="12" width="4" height="8.5" rx="1"/><rect x="10" y="4" width="4" height="16.5" rx="1"/><rect x="16" y="8" width="4" height="12.5" rx="1"/>',
  'trending-up': '<path d="M3 17.5l6-6 4 4 8-8M15 7.5h6v6"/>',
  timeline:
    '<circle cx="5.5" cy="5" r="1.75"/><circle cx="5.5" cy="12" r="1.75"/><circle cx="5.5" cy="19" r="1.75"/><path d="M5.5 6.75v3.5M5.5 13.75v3.5M10.5 5h10M10.5 12h10M10.5 19h7"/>',
  coin:
    '<path d="M4 7c0-1.66 3.58-3 8-3s8 1.34 8 3-3.58 3-8 3-8-1.34-8-3Z"/><path d="M4 7v10c0 1.66 3.58 3 8 3s8-1.34 8-3V7M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/>',
  dollar:
    '<circle cx="12" cy="12" r="9"/><path d="M14.5 9.25c-.4-1.1-1.4-1.75-2.5-1.75h-.75a2.25 2.25 0 0 0 0 4.5h1.5a2.25 2.25 0 0 1 0 4.5H12c-1.1 0-2.1-.65-2.5-1.75M12 6.25V7.5M12 16.5v1.25"/>',

  // ── Handles & misc ──────────────────────────────────────────────────
  grip:
    '<circle cx="9" cy="6" r="1.5" ' + F + '/><circle cx="15" cy="6" r="1.5" ' + F + '/><circle cx="9" cy="12" r="1.5" ' + F +
    '/><circle cx="15" cy="12" r="1.5" ' + F + '/><circle cx="9" cy="18" r="1.5" ' + F + '/><circle cx="15" cy="18" r="1.5" ' + F + '/>',
  'drag-handle': '<path d="M4 7h16M4 12h16M4 17h16"/>',
  ellipsis:
    '<circle cx="5" cy="12" r="1.75" ' + F + '/><circle cx="12" cy="12" r="1.75" ' + F + '/><circle cx="19" cy="12" r="1.75" ' + F + '/>',
  cursor: '<path d="M4.5 4.5 11 20l2.3-6.7L20 11Z"/>',
  star: '<path d="M12 3.1L14.7 8.88L21.04 9.66L16.37 14.02L17.58 20.29L12 17.2L6.42 20.29L7.63 14.02L2.96 9.66L9.3 8.88Z"/>',

  // ── Added set (window, media, places, feedback) ─────────────────────
  // Aliases (same glyph, both names work): pencil = edit, globe = network, pickaxe = miner.
  // The sound glyph is `volume`; `speaker` below is the speaker *device*.
  maximize: '<path d="M14.5 3.5h6v6M20.5 3.5 14 10M9.5 20.5h-6v-6M3.5 20.5 10 14"/>',
  minimize: '<path d="M14 4.5V10h5.5M20.5 3.5 14 10M10 19.5V14H4.5M3.5 20.5 10 14"/>',
  record: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5" ' + F + '/>',
  stop: '<rect x="5.5" y="5.5" width="13" height="13" rx="2.5" ' + F + '/>',
  speaker:
    '<rect x="5.5" y="2.5" width="13" height="19" rx="2.5"/><circle cx="12" cy="14.5" r="3.5"/><circle cx="12" cy="7" r="1.1" ' +
    F +
    '/>',
  airplay: '<path d="M6.5 17.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1.5"/><path d="M12 15l4.5 5.5h-9Z"/>',
  film: '<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M7.5 3.5v17M16.5 3.5v17M3 8h4.5M3 12h4.5M3 16h4.5M16.5 8H21M16.5 12H21M16.5 16H21"/>',
  gamepad:
    '<path d="M7 6.5h10a5 5 0 0 1 4.9 6l-.9 4.4a2.5 2.5 0 0 1-4.3 1.2l-2.2-2.6h-5l-2.2 2.6A2.5 2.5 0 0 1 3 16.9l-.9-4.4A5 5 0 0 1 7 6.5Z"/><path d="M7.5 9.5v4M5.5 11.5h4"/><circle cx="15.5" cy="10.25" r="1.05" ' +
    F +
    '/><circle cx="17.75" cy="12.75" r="1.05" ' +
    F +
    '/>',
  waveform: '<path d="M3.5 10.5v3M7 7.5v9M10.5 4v16M14 7v10M17.5 9.5v5M21 11v2"/>',
  'display-off': '<path d="M7 3.5h12.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1"/><path d="M14.5 16.5h-10a2 2 0 0 1-2-2V7.5"/><path d="M12 16.5v4M8 20.5h8"/>' + SLASH,
  sidebar: '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M9 4v16M5.25 8h1.5M5.25 11h1.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M12 3c-2.5 2.5-3.75 5.5-3.75 9s1.25 6.5 3.75 9c2.5-2.5 3.75-5.5 3.75-9S14.5 5.5 12 3ZM3 12h18"/>',
  router:
    '<rect x="2.5" y="13" width="19" height="7.5" rx="2"/><path d="M6.5 16.75h.01M9.5 16.75h.01M17 13V9"/><path d="M14.5 6.75a3.5 3.5 0 0 1 5 0M12.5 4.25a6.4 6.4 0 0 1 9 0"/>',
  'wifi-off':
    '<path d="M8.82 15.32a4.5 4.5 0 0 1 6.36 0M5.64 12.14A9 9 0 0 1 8 10.44M11.66 9.51a9 9 0 0 1 6.7 2.63M2.45 8.95A13.5 13.5 0 0 1 4.62 7.2M8.05 5.59a13.5 13.5 0 0 1 13.5 3.36"/><circle cx="12" cy="18.5" r="1.5" ' +
    F +
    '/>' +
    SLASH,
  briefcase: '<rect x="2.5" y="7" width="19" height="13" rx="2.5"/><path d="M8.5 7V5a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 15.5 5v2M2.5 12.5h19"/>',
  door: '<path d="M5.5 21V4.5A1.5 1.5 0 0 1 7 3h10a1.5 1.5 0 0 1 1.5 1.5V21M3 21h18"/><circle cx="15" cy="12.5" r="1.05" ' + F + '/>',
  coffee:
    '<path d="M4.5 9.5h12v6a4.5 4.5 0 0 1-4.5 4.5H9a4.5 4.5 0 0 1-4.5-4.5Z"/><path d="M16.5 11h1.25a2.5 2.5 0 0 1 0 5H16.3"/><path d="M8.5 3c-.75 1 .75 2 0 3.5M12.5 3c-.75 1 .75 2 0 3.5"/>',
  bed: '<path d="M2.5 19V5.5M2.5 15.5h19V19M21.5 15.5V12a3 3 0 0 0-3-3H11v6.5"/><circle cx="6.75" cy="11.25" r="2"/>',
  snowflake:
    '<path d="M12 2.5v19M3.77 7.25l16.46 9.5M3.77 16.75l16.46-9.5"/><path d="M9.5 4 12 6.5 14.5 4M9.5 20 12 17.5 14.5 20"/><path d="M9.5 4 12 6.5 14.5 4M9.5 20 12 17.5 14.5 20" transform="rotate(60 12 12)"/><path d="M9.5 4 12 6.5 14.5 4M9.5 20 12 17.5 14.5 20" transform="rotate(120 12 12)"/>',
  leaf: '<path d="M5 19C4 11 9 4.5 20 4c.5 11-6 16-15 15Z"/><path d="M5 19c3-5 6.5-8 10-10"/>',
  pencil: '<path d="M15.5 4.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/><path d="M13.5 6.5l3 3"/>',
  'thumbs-up':
    '<path d="M7.5 10.5v10h-3a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z"/><path d="M7.5 10.5 11 3.5a2.5 2.5 0 0 1 2.5 2.5v3.5h5.2a2 2 0 0 1 2 2.4l-1.4 7a2 2 0 0 1-2 1.6H7.5"/>',
  'thumbs-down':
    '<g transform="matrix(1 0 0 -1 0 24)"><path d="M7.5 10.5v10h-3a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z"/><path d="M7.5 10.5 11 3.5a2.5 2.5 0 0 1 2.5 2.5v3.5h5.2a2 2 0 0 1 2 2.4l-1.4 7a2 2 0 0 1-2 1.6H7.5"/></g>',
  'sign-out': '<path d="M9.5 20.5H6a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h3.5"/><path d="M15.5 16.5 20 12l-4.5-4.5M20 12H9"/>',
  translate:
    '<path d="M3 5.5h9M7.5 3v2.5M10 5.5c-.8 3.8-3.2 6.7-6.5 8.5M5.5 8.5c1.2 2.4 3 4.3 5.3 5.5"/><path d="M12 20.5l4-9.5 4 9.5M13.4 17.25h5.2"/>',
  backspace:
    '<path d="M8.6 5h10.9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8.6a1.5 1.5 0 0 1-1.15-.54L2.5 12l4.95-6.46A1.5 1.5 0 0 1 8.6 5Z"/><path d="M11.5 9.5l5 5M16.5 9.5l-5 5"/>',
  'trending-down': '<path d="M3 6.5l6 6 4-4 8 8M15 16.5h6v-6"/>',
  pickaxe: '<path d="M10 4Q19.75 4.25 20 14Q15.75 8.25 10 4Z"/><path d="M4 20 14.75 9.25"/>',
  'speaker-wave': `<path d="${SPEAKER}"/><path d="M16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>`,
  droplet: '<path d="M12 3c3.5 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.5-6.8 6-11Z"/>',
  wind: '<path d="M3 8.5h10.5A2.5 2.5 0 1 0 11 6M3 12h15.5a2.75 2.75 0 1 1-2.75 2.75M3 15.5h6"/>',
  sunrise:
    '<path d="M7 17a5 5 0 0 1 10 0M2.5 17h19M6 20.5h12"/><path d="M12 3.5v6M9.5 6 12 3.5 14.5 6"/><path d="M4.2 11.2l1.4 1.1M19.8 11.2l-1.4 1.1"/>',
  sunset:
    '<path d="M7 17a5 5 0 0 1 10 0M2.5 17h19M6 20.5h12"/><path d="M12 9.5v-6M9.5 7 12 9.5 14.5 7"/><path d="M4.2 11.2l1.4 1.1M19.8 11.2l-1.4 1.1"/>',
  location: '<path d="M12 21.5s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12Z"/><circle cx="12" cy="9.5" r="2.5"/>',
  'bell-ring': BELL + '<path d="M2.75 8.5A9.5 9.5 0 0 1 5.5 3.25M21.25 8.5A9.5 9.5 0 0 0 18.5 3.25"/>',
  video: '<rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="M15.5 10.5l5-3v9l-5-3Z"/>',
  // square.and.pencil (new message / new chat)
  compose:
    '<path d="M11 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V13"/><path d="M17.7 3.8a1.9 1.9 0 0 1 2.7 2.7l-8.1 8.1-3.6.9.9-3.6Z"/>',
  // ── Listening modes (AirPods-style): a listener (head + shoulders) in every glyph ──
  'person-bust': '<path d="M8.8 7.6a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z"/><path d="M7.2 20v-.7a4.8 4.8 0 0 1 9.6 0v.7"/>',
  transparency:
    '<path d="M9.5 9a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0z"/><path d="M8.6 19.6v-.3a3.4 3.4 0 0 1 6.8 0v.3"/><path d="M6.2 8.6a6 6 0 0 0 0 6.8M3.8 6.4a9 9 0 0 0 0 11.2M17.8 8.6a6 6 0 0 1 0 6.8M20.2 6.4a9 9 0 0 1 0 11.2"/>',
  'adaptive-audio':
    '<path d="M7.6 8.4a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z"/><path d="M6 20v-.7a4.8 4.8 0 0 1 9.6 0v.7"/><path d="M18.6 1.9q.55 2.95 3.5 3.5q-2.95 .55 -3.5 3.5q-.55 -2.95 -3.5 -3.5q2.95 -.55 3.5 -3.5z" ' +
    F +
    '/>',
  'noise-cancellation':
    '<path d="M9.5 9a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0z"/><path d="M8.6 19.6v-.3a3.4 3.4 0 0 1 6.8 0v.3"/><path d="M6.4 4.6a9 9 0 0 0 0 13.8a14 14 0 0 1 0 -13.8zM17.6 4.6a9 9 0 0 1 0 13.8a14 14 0 0 0 0 -13.8z" fill="currentColor"/>',
  // play.rectangle (video / watch)
  'play-rectangle': '<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M10 9.2v5.6l4.8-2.8Z" ' + F + '/>',
  // Tailscale mark: 3×3 dots, the "T" solid and the rest faint
  tailscale: [
    [5, 5, 0.35], [12, 5, 0.35], [19, 5, 0.35],
    [5, 12, 1], [12, 12, 1], [19, 12, 1],
    [5, 19, 0.35], [12, 19, 1], [19, 19, 0.35],
  ]
    .map(([x, y, o]) => `<circle cx="${x}" cy="${y}" r="2.4" ${F}${o < 1 ? ` opacity="${o}"` : ''}/>`)
    .join(''),
} as const satisfies Record<string, string>;

export type IconName = keyof typeof icons;
