import type { Admission } from "@aperture-browser/session-client";

/**
 * A session's own address, as `url` of a ticket has it: what comes before the `?` is the
 * session, and `token` lets its holder in.
 */
export const admissionOf = (link: string): Admission | undefined => {
  const [, url, query = ""] = /^(https?:\/\/[^?#\s]+)(?:\?([^#\s]*))?/u.exec(link.trim()) ?? [];
  if (url === undefined) {
    return undefined;
  }
  return { url, token: new URLSearchParams(query).get("token") ?? undefined };
};

/** The session that a link of this app opens: `aperture-example://open?link=<the session's>`. */
export const openedBy = (url: string): Admission | undefined =>
  admissionOf(new URL(url).searchParams.get("link") ?? "");
