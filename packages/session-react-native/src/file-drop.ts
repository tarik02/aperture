import type { Point } from "@aperture-browser/session-client";
import { useState } from "react";
import { Platform } from "react-native";
import { type PickedFile, readFile } from "./files.ts";
import { TOUCHED } from "./platform.ts";

/** A file or folder dragged from the system, which only desktops tell of. */
interface DroppedFile {
  readonly path: string;
  readonly name: string;
  readonly type: string;
  readonly isDirectory: boolean;
}

interface FileDragEvent {
  readonly nativeEvent: Point & { readonly files: readonly DroppedFile[] };
}

export interface IncomingFile {
  readonly name: string;
  readonly read: () => Promise<File>;
}

export const incoming = (picked: PickedFile): IncomingFile => ({
  name: picked.name,
  read: () => readFile(picked),
});

const uriOf = (path: string) => {
  const parts = Platform.OS === "windows" ? path.split("\\") : path.split("/");
  const place = parts.map(encodeURIComponent).join("/");
  return `file://${place.startsWith("/") ? "" : "/"}${place}`;
};

const dropped = ({ path, name, type, isDirectory }: DroppedFile): IncomingFile =>
  isDirectory
    ? { name, read: () => Promise.reject(new Error("It is a folder")) }
    : incoming({ uri: uriOf(path), name, type });

export interface FileDropOptions {
  readonly isOn: boolean;
  readonly onOver?: ((at: Point, types: readonly string[]) => void) | undefined;
  readonly onLeave?: (() => void) | undefined;
  readonly onDrop: (at: Point, files: readonly IncomingFile[]) => void;
}

export function useFileDrop({ isOn, onOver, onLeave, onDrop }: FileDropOptions) {
  const [isOver, setOver] = useState(false);
  const over = ({ nativeEvent: { x, y, files } }: FileDragEvent) => {
    setOver(true);
    onOver?.(
      { x, y },
      files.map(({ type }) => type),
    );
  };
  const handlers = {
    acceptsFiles: true,
    onDragEnter: over,
    onDragOver: over,
    onDragLeave: () => {
      setOver(false);
      onLeave?.();
    },
    onDrop: ({ nativeEvent: { x, y, files } }: FileDragEvent) => {
      setOver(false);
      onDrop({ x, y }, files.map(dropped));
    },
  };
  const takes = isOn && !TOUCHED;
  return { isOver: isOver && takes, handlers: takes ? handlers : undefined };
}
