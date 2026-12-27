import { useSyncExternalStore } from "react";
import { type AtHand, atHandKey } from "#/features/at-hand/at-hand.queries.ts";

/** Where in the window something dragged is. */
export type Point = { readonly x: number; readonly y: number };

export interface Dropping {
  readonly dragged: AtHand;
  /** The key of what it would go before, `null` for the end; none while it is elsewhere. */
  readonly before: string | null | undefined;
}

/** How far beside the list something dragged still goes into it. */
const NEAR_PX = 12;

let dropping: Dropping | undefined;
const listeners = new Set<() => void>();

const show = (next: Dropping | undefined) => {
  if (next?.before === dropping?.before && next?.dragged === dropping?.dragged) {
    return;
  }
  dropping = next;
  for (const listener of listeners) {
    listener();
  }
};

/**
 * What something dragged at `point` would be put before. The list is looked for in the
 * page: what is dragged into it comes from the sidebar and from the workbench alike,
 * whose tabs are ordered apart from it.
 */
const placeAt = (dragged: AtHand, point: Point): string | null | undefined => {
  const list = document.querySelector("[data-console-at-hand]");
  if (list === null) {
    return undefined;
  }
  const rows = list.querySelectorAll<HTMLElement>("[data-console-at-hand-item]");
  const box = list.getBoundingClientRect();
  // With nothing in it, it lies over the sessions, and one right below it is not in it yet.
  const below = rows.length === 0 ? 0 : NEAR_PX;
  if (
    point.x < box.left - NEAR_PX ||
    point.x > box.right + NEAR_PX ||
    point.y < box.top - NEAR_PX ||
    point.y > box.bottom + below
  ) {
    return undefined;
  }
  const own = atHandKey(dragged);
  for (const row of rows) {
    const key = row.dataset.consoleAtHandItem;
    const { top, height } = row.getBoundingClientRect();
    if (key !== undefined && key !== own && point.y < top + height / 2) {
      return key;
    }
  }
  return null;
};

/** Something is dragged, at `point`; or no more, without one. */
export const dragAt = (dragged: AtHand, point: Point | undefined) => {
  if (point === undefined) {
    show(undefined);
    return;
  }
  // The same thing for as long as it is dragged, whoever tells of it.
  const same = dropping !== undefined && atHandKey(dropping.dragged) === atHandKey(dragged);
  show({
    dragged: same && dropping !== undefined ? dropping.dragged : dragged,
    before: placeAt(dragged, point),
  });
};

/** What something let go at `point` is put before; none where that is not in the list. */
export const dropAt = (dragged: AtHand, point: Point): AtHand | null | undefined => {
  const key = placeAt(dragged, point);
  show(undefined);
  if (key === undefined || key === null) {
    return key;
  }
  const at = key.lastIndexOf("/");
  const tab = key.slice(at + 1);
  return { sessionId: key.slice(0, at), tab: tab === "" ? null : Number(tab) };
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useDropping = () => useSyncExternalStore(subscribe, () => dropping);
