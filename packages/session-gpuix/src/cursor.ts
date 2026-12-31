import type { CursorValue } from "@gpuix/react";

/** The cursors of CSS that gpuix has, all under the same names. */
const CURSORS: ReadonlySet<string> = new Set<CursorValue>([
  "default",
  "auto",
  "pointer",
  "text",
  "vertical-text",
  "crosshair",
  "grab",
  "grabbing",
  "move",
  "all-scroll",
  "col-resize",
  "row-resize",
  "ew-resize",
  "ns-resize",
  "nwse-resize",
  "nesw-resize",
  "n-resize",
  "e-resize",
  "s-resize",
  "w-resize",
  "ne-resize",
  "nw-resize",
  "se-resize",
  "sw-resize",
  "not-allowed",
  "no-drop",
  "alias",
  "copy",
  "context-menu",
]);

const isCursor = (name: string): name is CursorValue => CURSORS.has(name);

/** The page's cursor, or the usual one: gpuix can neither hide it nor show that it waits. */
export const cursorOf = (name: string): CursorValue => (isCursor(name) ? name : "default");
