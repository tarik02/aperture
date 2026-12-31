import { useState } from "react";
import { useNow } from "@aperture-browser/ui/hooks/use-now";
import { ANSWER_WITHIN_SECONDS } from "../lease.ts";

/** Another one who asks is another component, by its key. */
export function useAnswerTime(): number {
  const now = useNow(true, 250);
  const [startedAt] = useState(() => now || Date.now());
  return Math.max(0, ANSWER_WITHIN_SECONDS - Math.floor(Math.max(0, now - startedAt) / 1000));
}
