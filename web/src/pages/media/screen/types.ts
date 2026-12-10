// Shared types for the Screen page pieces.

/** normalized to the monitor (0..1) */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** GET /screen/windows (mock-only for now — the agent's /windows has no positions) */
export interface WinRect {
  id: string;
  app?: string;
  title?: string;
  focused?: boolean;
  rect: Rect;
}

/** POST /ai/vision/suggest (mock-only for now) */
export interface VisionSuggestion {
  label: string;
  prompt: string;
  icon?: string;
  tone?: 'warn' | 'accent';
}
export interface SuggestResponse {
  monitor: number;
  context: { app: string | null; title: string | null; dialog: { app: string; title: string } | null };
  suggestions: VisionSuggestion[];
}
