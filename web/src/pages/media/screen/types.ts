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
/** the one-step fix the AI would apply to an on-screen dialog (mock-only for now) — shown before it runs */
export interface DialogFix {
  /** action id: input.click | input.key | any /actions id */
  action: string;
  /** what it will do, e.g. “Click Update in Docker Desktop” */
  title: string;
  args: Record<string, unknown>;
  /** what happens next, e.g. “Installs Docker 4.37.1 and restarts the engine” */
  reason?: string;
}
export interface SuggestResponse {
  monitor: number;
  context: { app: string | null; title: string | null; dialog: { app: string; title: string; fix?: DialogFix | null } | null };
  suggestions: VisionSuggestion[];
}
