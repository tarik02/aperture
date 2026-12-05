import { createStoredString } from "@aperture-browser/ui/storage";

const stored = createStoredString("aperture.console.token");

/** The API token whoever uses this browser signed in with; none when nobody did. */
export const token = stored.get;

export const keepToken = stored.set;

/** Hears that the token changed in another tab: who is signed in here is another then. */
export const onTokenChangedElsewhere = stored.onElsewhere;

export const onTokenChange = stored.subscribe;
