import { createStoredString } from "@aperture-browser/ui/hooks/use-stored";
import * as Schema from "effect/Schema";
import { useMemo } from "react";

const KEPT = 5;
const StringList = Schema.Array(Schema.String);
const stored = createStoredString("aperture.console.recent-sessions");

const parse = (raw: string | undefined): ReadonlyArray<string> => {
  if (raw === undefined) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Schema.is(StringList)(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Notes that a session was opened in this browser: the last few are kept at hand. */
export const noteOpened = (id: string) => {
  const recent = parse(stored.get());
  if (recent[0] === id) {
    return;
  }
  stored.set(JSON.stringify([id, ...recent.filter((one) => one !== id)].slice(0, KEPT)));
};

export const useRecentSessions = () => {
  const raw = stored.use();
  return useMemo(() => parse(raw), [raw]);
};
