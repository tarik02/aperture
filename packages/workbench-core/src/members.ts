import type { Member, Presence } from "@aperture-browser/session-client";

export const MEMBER_ROLES = {
  view: "may watch",
  control: "may give input",
  admin: "admin",
} as const;

/** What the automation is called when it acts for nobody: with the session's own token. */
const OWN_AUTOMATION = "Agent";

/**
 * What the automation is called where it holds a tab or points at something: automation
 * as such, and whose it is where it acts for someone. `opens` where a sentence starts
 * with it.
 */
export function automationName(member: Member, opens = true): string {
  if (member.name !== OWN_AUTOMATION) {
    return `${member.name}'s automation`;
  }
  return opens ? "Automation" : "automation";
}

export interface Oklch {
  readonly lightness: number;
  readonly chroma: number;
  readonly hue: number;
}

// None near the green that marks who holds a lease.
const MEMBER_HUES = [12, 38, 70, 200, 230, 260, 290, 320, 350];

export function memberTint(member: Member): Oklch {
  if (member.agent) {
    return { lightness: 0.45, chroma: 0.02, hue: 260 };
  }
  let hash = 0;
  for (const letter of member.name) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  }
  return { lightness: 0.55, chroma: 0.15, hue: MEMBER_HUES[hash % MEMBER_HUES.length] ?? 0 };
}

export function memberInitials(name: string): string {
  return name
    .split(/\s+/u)
    .slice(0, 2)
    .map((part) => Array.from(part)[0]?.toUpperCase() ?? "")
    .join("");
}

export const holdsTab = (presence: Presence, member: Member) =>
  presence.held.some((held) => held.holder === member.id);

export function membersInOrder(presence: Presence): readonly Member[] {
  const rank = (member: Member) => {
    if (member.id === presence.you) {
      return 0;
    }
    return holdsTab(presence, member) ? 1 : 2;
  };
  return [...presence.members].sort(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}

export function memberFacts(member: Member, presence: Presence): readonly string[] {
  const held = presence.held.filter((one) => one.holder === member.id);
  return [
    member.agent ? "automation" : member.role === undefined ? undefined : MEMBER_ROLES[member.role],
    member.tab === undefined ? undefined : `watches tab ${member.tab}`,
    held.length === 0 ? undefined : `holds tab ${held.map((one) => one.tab).join(", ")}`,
  ].filter((part) => part !== undefined);
}

export const followedBy = (presence: Presence) =>
  presence.members.find((one) => one.id === presence.you)?.follows;

export function memberLabel(member: Member, presence: Presence, follows: boolean): string {
  const you = member.id === presence.you;
  const followed = followedBy(presence) === member.id;
  return [
    you ? `${member.name} (you)` : member.name,
    ...memberFacts(member, presence),
    member.follows === presence.you ? "follows you" : undefined,
    followed ? "you follow them · click to stop" : undefined,
    !you && !followed && follows ? "click to follow them" : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}
