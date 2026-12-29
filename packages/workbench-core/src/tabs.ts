import type { Member, Presence, Target } from "@aperture-browser/session-client";

/** What a tab is called: a page may have no title. */
export function tabLabel(target: Target): string {
  return target.title.trim() === "" ? simplifyUrl(target.url) : target.title;
}

function simplifyUrl(url: string): string {
  if (url === "" || url === "about:blank") {
    return "about:blank";
  }
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}

/** Who else is at a tab. */
export interface TabPresence {
  /** The other members who watch or hold it, the holder first. */
  readonly watchers: readonly Member[];
  /** The member who holds it, this one as well. */
  readonly holder: number | undefined;
  /** Someone asks this member for the tab: it says so also while another is watched. */
  readonly askedOfYou: boolean;
}

export function tabPresence(target: Target, presence: Presence | undefined): TabPresence {
  if (presence === undefined) {
    return { watchers: [], holder: undefined, askedOfYou: false };
  }
  const held = presence.held.find((one) => one.tab === target.tab);
  const others = presence.members.filter((member) => member.id !== presence.you);
  // Who drives the tab matters more than who watches it.
  const holding = others.filter((member) => member.id === held?.holder);
  const watching = others.filter(
    (member) => member.tab === target.tab && member.id !== held?.holder,
  );
  return {
    watchers: [...holding, ...watching],
    holder: held?.holder,
    askedOfYou: held?.holder === presence.you && held.askedBy !== undefined,
  };
}
