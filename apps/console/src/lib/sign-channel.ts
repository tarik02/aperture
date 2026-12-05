const CHANNEL = "aperture.console.sign";

/** The other tabs of this browser carry the same cookies. */
export const signChannel =
  typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(CHANNEL);

/** Tells the other tabs that someone signed in here, or that nobody is signed in any more. */
export const tellSigned = (which: "in" | "out") => {
  signChannel?.postMessage(which);
};
