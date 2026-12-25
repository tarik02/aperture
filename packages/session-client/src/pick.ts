import type * as pb from "./gen/aperture/live/v1/live_pb.ts";

/** An element of the watched tab's page, picked by a press on it. */
export interface PickedElement {
  readonly id: string;
  /**
   * A CSS selector that finds it alone in its document, through the shadow trees it is in,
   * as the session's automation takes one.
   */
  readonly selector: string;
  readonly tag: string;
  /** What it is called: its label, or else the text it shows. */
  readonly name: string;
  /** The text it shows, cut short. */
  readonly text: string;
  /** Its opening tag, cut short. */
  readonly html: string;
  /** The address of the page it was picked in. */
  readonly page: string;
  /** The address of the frame it is in, where that is not the page itself. */
  readonly frame: string | undefined;
  /** Where it was in the tab as it was picked, in the target's logical pixels. */
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** The part of it that was in sight, as a PNG picture. */
  readonly picture: Blob | undefined;
}

/** A picked element with what was written about it, which may be nothing. */
export interface ElementAnnotation extends PickedElement {
  readonly note: string;
}

export const pickedElementOf = (element: pb.PickedElement, page: string): PickedElement => ({
  id: element.id,
  selector: element.selector,
  tag: element.tag,
  name: element.name,
  text: element.text,
  html: element.html,
  page,
  frame: element.frame,
  box: { x: element.x, y: element.y, width: element.width, height: element.height },
  picture:
    element.picture.length === 0
      ? undefined
      : new Blob([new Uint8Array(element.picture)], { type: "image/png" }),
});

/** What was picked and written about it, as text for an agent to read. */
export const annotationsText = (annotations: readonly ElementAnnotation[]): string => {
  const pages = [...new Set(annotations.map((one) => one.page))];
  return pages
    .map((page) => {
      const listed = annotations
        .filter((one) => one.page === page)
        .map((one, index) =>
          [
            `${index + 1}. ${one.html}`,
            `   selector: ${one.selector}`,
            ...(one.frame === undefined ? [] : [`   frame: ${one.frame}`]),
            ...(one.name === "" ? [] : [`   name: ${JSON.stringify(one.name)}`]),
            ...(one.note.trim() === ""
              ? []
              : [`   note: ${one.note.trim().replaceAll("\n", "\n     ")}`]),
          ].join("\n"),
        );
      return [`Elements picked on ${page}`, ...listed].join("\n\n");
    })
    .join("\n\n");
};
