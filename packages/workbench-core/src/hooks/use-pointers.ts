import * as Schema from "effect/Schema";
import { useStored } from "@aperture-browser/ui/hooks/use-stored";

export const POINTERS_KEY = "aperture.session.pointers";

const isBoolean = Schema.is(Schema.Boolean);

/**
 * Whether the other members' pointers are shown over the picture, which they are unless
 * this browser was told otherwise. What this member's own pointer shows the others is not
 * part of it.
 */
export function useShownPointers() {
  return useStored(POINTERS_KEY, true, isBoolean);
}
