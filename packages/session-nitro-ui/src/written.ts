import type { SessionInput } from "@aperture-browser/session-client";

/** What became of a field's text: so many characters were erased before what was written. */
export interface Change {
  readonly erased: number;
  readonly written: string;
}

/**
 * How a field's text changed, for the page's field, which has a caret of its own at the end
 * of all this. What differs is all that follows the first difference: a keyboard that mends a
 * word goes back to it, and the page's caret is behind what came after.
 */
export const changeOf = (before: string, now: string): Change => {
  const had = Array.from(before);
  const has = Array.from(now);
  let same = 0;
  while (same < had.length && same < has.length && had[same] === has[same]) {
    same += 1;
  }
  return { erased: had.length - same, written: has.slice(same).join("") };
};

/** A field has something to erase at all times, or a phone tells of no Backspace. */
const REST = " ";
/** A field with more text than this begins anew. */
const LONGEST = 200;

export interface Writing {
  /** Tells the session what became of the field. */
  readonly changed: (now: string) => void;
  /** The field begins anew, as the page's caret may be anywhere by now. */
  readonly rest: () => void;
}

/** Brings what a keyboard does to a field here into the page's; `put` gives the field a text. */
export const makeWriting = (put: (text: string) => void, input: SessionInput): Writing => {
  let last = REST;
  const rest = () => {
    last = REST;
    put(REST);
  };
  rest();

  return {
    rest,
    changed: (now) => {
      const { erased, written } = changeOf(last, now);
      last = now;
      for (let at = 0; at < erased; at += 1) {
        input.press("Backspace");
      }
      const [first = "", ...lines] = written.split("\n");
      if (first !== "") {
        input.text(first);
      }
      for (const line of lines) {
        input.press("Enter");
        if (line !== "") {
          input.text(line);
        }
      }
      if (now === "" || now.length > LONGEST || lines.length > 0) {
        rest();
      }
    },
  };
};
