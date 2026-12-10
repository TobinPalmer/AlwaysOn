// Camera page shapes for features the agent doesn't have yet (motion events, alerts, AI watch).
// Mocked in pages/media/mock/cameraEvents.ts; reported as backend gaps.

export type EventKind = 'person' | 'pet' | 'motion';

/** GET /camera/events?device=&limit= → { events: CameraEvent[] } (newest first). Topic `camera.events` → { event }. */
export interface CameraEvent {
  id: string;
  /** start of the clip, epoch ms */
  ts: number;
  device: number;
  kind: EventKind;
  duration_s: number;
  /** AI one-line summary of the clip */
  summary: string;
  /** what was detected, e.g. "Cat", "Person", "Robot vacuum" */
  label?: string;
  /** where it ended up, e.g. "on the sofa" (drives follow-up questions) */
  where?: string;
  /** GET → JPEG keyframe; `?w=` for a smaller thumbnail */
  thumb_url: string;
}

/** GET/PUT /camera/alerts — push notification switches. */
export interface CameraAlerts {
  person: boolean;
  pet: boolean;
  motion: boolean;
}

/** GET /camera/watch → { rules }, POST /camera/watch {prompt} → { rule }, DELETE /camera/watch/{id}. */
export interface WatchRule {
  id: string;
  /** what the user typed */
  prompt: string;
  /** the AI's normalised reading of it ("A person enters the living room") */
  summary: string;
  created_ms: number;
  last_match_ms: number | null;
}
