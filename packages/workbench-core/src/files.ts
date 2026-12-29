import type { Download, FileRequest } from "@aperture-browser/session-client";
import { formatBytes } from "./formats.ts";
import type { UploadInProgress } from "./hooks/use-uploads.ts";

/** A file by its path in the session's files. */
export type FileKey = `uploads/${string}` | `downloads/${string}`;

export const uploadKey = (name: string): FileKey => `uploads/${name}`;
export const downloadKey = (name: string): FileKey => `downloads/${name}`;
export const isUpload = (key: FileKey) => key.startsWith("uploads/");
export const fileNameOf = (key: FileKey) => key.slice(key.indexOf("/") + 1);

function speed(bytesPerSecond: number): string {
  const [unit, size] =
    bytesPerSecond >= 1024 ** 3
      ? ["GB", 1024 ** 3]
      : bytesPerSecond >= 1024 ** 2
        ? ["MB", 1024 ** 2]
        : ["KB", 1024];
  return `${Number((bytesPerSecond / size).toFixed(1))} ${unit}/s`;
}

function left(seconds: number): string {
  const whole = Math.max(1, Math.ceil(seconds));
  if (whole < 60) {
    return `${whole} s left`;
  }
  const minutes = Math.ceil(whole / 60);
  return minutes < 60
    ? `${minutes} min left`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

export function percent(loaded: number, total: number): `${number}%` {
  return total <= 0 ? "0%" : `${Math.min(100, Math.round((100 * loaded) / total))}%`;
}

export function uploadShown({ loaded, total, rate }: UploadInProgress): string {
  return rate === undefined || rate <= 0
    ? percent(loaded, total)
    : `${speed(rate)} · ${left((total - loaded) / rate)} · ${percent(loaded, total)}`;
}

export function downloadShown({ state, receivedBytes, totalBytes }: Download): string {
  if (state === "failed") {
    return "Failed";
  }
  return state === "done" || totalBytes === undefined || totalBytes === 0
    ? formatBytes(receivedBytes)
    : percent(receivedBytes, totalBytes);
}

export function giveLabel({ multiple }: FileRequest, chosen: number): string {
  if (chosen > 1) {
    return `Give ${chosen} files`;
  }
  return multiple && chosen === 0 ? "Give the files" : "Give the file";
}

export const countedFiles = (count: number) => (count === 1 ? "1 file" : `${count} files`);
