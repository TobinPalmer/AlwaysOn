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
  /** GET → video/mp4 of the whole clip (Range requests), for Share / Save Clip. Absent until recorded. */
  clip_url?: string;
}

/** When a watch rule (or the alerts) are active. `away` = the PC is locked or idle for 10+ minutes. */
export type ScheduleMode = 'always' | 'away' | 'custom';
export interface WatchSchedule {
  mode: ScheduleMode;
  /** custom hours, local "HH:MM" (may wrap past midnight) */
  from?: string;
  to?: string;
}

/**
 * GET /camera/recordings?device=&from=&to= → continuous-recording coverage for the scrubber.
 * GET /camera/recordings/frame?device=&ts=&w= → JPEG of the nearest recorded frame (404 = not recorded).
 */
export interface RecordingSpan {
  start_ms: number;
  end_ms: number;
}
export interface Recordings {
  device: number;
  segments: RecordingSpan[];
  /** how long footage is kept on the PC */
  retention_h: number;
}

/** POST /camera/watch/{id}/test {minutes} → which recent events would have matched this rule. */
export interface WatchTest {
  checked: number;
  matches: { event_id: string; ts: number; why: string }[];
}

/** GET/PUT /camera/arming → when motion alerts are armed (Away Mode). */
export interface CameraArming {
  mode: ScheduleMode;
  from?: string;
  to?: string;
  /** server-side: is it armed right now (PC locked / idle, or inside the custom hours) */
  armed_now: boolean;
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
  /** PUT /camera/watch/{id} {schedule} → { rule }. Missing = always. */
  schedule?: WatchSchedule;
}
