import type { Recording, Size } from "@aperture-browser/session-client";
import { formatBytes, formatDuration } from "./formats.ts";
import { type Kept, recordingIsEdited } from "./hooks/use-recordings.ts";

/** How many a menu lists; the others are in the gallery. */
export const KEPT_LISTED = 6;

export type RecordingOutcome = "Finished" | "Failed" | "Editing" | "Edit failed";

export function recordingOutcome(recording: Recording): RecordingOutcome {
  if (recording.state === "failed") {
    return "Failed";
  }
  if (recordingIsEdited(recording)) {
    return "Editing";
  }
  return recording.edit?.state === "failed" ? "Edit failed" : "Finished";
}

export function keptFacts(kept: Kept): string {
  if (kept.kind === "screenshot") {
    return `Screenshot · ${formatBytes(kept.screenshot.bytes)}`;
  }
  const { recording } = kept;
  return [
    "Recording",
    recording.duration_ms === null ? undefined : formatDuration(recording.duration_ms),
    recording.bytes === null ? undefined : formatBytes(recording.bytes),
    recordingOutcome(recording),
  ]
    .filter((fact) => fact !== undefined)
    .join(" · ");
}

export function keptPreview(kept: Kept, fileUrl: (path: string) => string): string | undefined {
  if (kept.kind === "screenshot") {
    return fileUrl(kept.screenshot.preview);
  }
  return kept.recording.preview === null ? undefined : fileUrl(kept.recording.preview);
}

export function keptPage(kept: Kept): string {
  const { title, url } = kept.kind === "screenshot" ? kept.screenshot : kept.recording;
  return title.trim() === "" ? url : title;
}

/** The size it says it has; a recording's is known by its video alone. */
export function keptSize(kept: Kept): Size | undefined {
  if (kept.kind === "recording") {
    return undefined;
  }
  const { width, height } = kept.screenshot;
  return width > 0 && height > 0 ? { width, height } : undefined;
}
