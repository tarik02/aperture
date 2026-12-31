/** What became of a field's text: so many characters were erased before what was written. */
export interface Change {
  readonly erased: number;
  readonly written: string;
}

/**
 * How a field's text changed, for the page's field, which has a caret of its own at the
 * end of all this.
 *
 * On a phone what differs is all that follows the first difference: a keyboard that mends
 * a word goes back to it, and the page's caret is behind what came after. With `inserted`,
 * what was put between two parts that stayed is taken for written alone: keys moved the
 * field's caret, and the page's with it.
 */
export const changeOf = (before: string, now: string, inserted: boolean): Change => {
  const had = Array.from(before);
  const has = Array.from(now);
  let same = 0;
  while (same < had.length && same < has.length && had[same] === has[same]) {
    same += 1;
  }
  const after = has.length - (had.length - same);
  if (inserted && after >= same && had.slice(same).join("") === has.slice(after).join("")) {
    return { erased: 0, written: has.slice(same, after).join("") };
  }
  return { erased: had.length - same, written: has.slice(same).join("") };
};
