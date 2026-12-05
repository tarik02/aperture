import type { Member, Snapshot } from "@aperture-browser/session-client";
import { Schema } from "effect";

const MemberView = Schema.Struct({
  id: Schema.Number,
  label: Schema.String,
  initials: Schema.String,
  color: Schema.String,
  you: Schema.Boolean,
  holds: Schema.Boolean,
  followed: Schema.Boolean,
});

const LeaseView = Schema.TaggedUnion({
  Request: { asker: Schema.String },
  Held: {
    holder: Schema.String,
    asked: Schema.Literals(["none", "you", "other"]),
    takes: Schema.Boolean,
  },
});

export const PresenceProps = Schema.Struct({
  members: Schema.Array(MemberView),
  lease: Schema.NullOr(LeaseView),
  holdsWatched: Schema.Boolean,
  visible: Schema.Boolean,
});

const MEMBER_HUES = [12, 38, 70, 200, 230, 260, 290, 320, 350];

export function memberColor(member: Member) {
  if (member.agent) return "oklch(0.45 0.02 260)";
  let hash = 0;
  for (const letter of member.name) hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  return `oklch(0.55 0.15 ${MEMBER_HUES[hash % MEMBER_HUES.length]})`;
}

function memberName(member: Member) {
  if (!member.agent) return member.name;
  return member.name === "Agent" ? "Automation" : `${member.name}'s automation`;
}

function initials(member: Member) {
  return memberName(member)
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((part) => Array.from(part)[0]?.toUpperCase() ?? "")
    .join("");
}

export function presenceProps(snapshot: Snapshot, shown: boolean): typeof PresenceProps.Type {
  const { presence, connection, features, selected } = snapshot;
  if (connection.state !== "open" || presence === undefined)
    return { members: [], lease: null, holdsWatched: false, visible: shown };
  const self = presence.members.find((member) => member.id === presence.you);
  const held = presence.held.find((one) => one.tab === selected);
  const holder = presence.members.find((member) => member.id === held?.holder);
  const asker = presence.members.find((member) => member.id === held?.askedBy);
  const lease =
    !features.input.write || held === undefined
      ? null
      : held.holder === presence.you
        ? held.askedBy === undefined
          ? null
          : LeaseView.cases.Request.make({
              asker: asker === undefined ? "Someone" : memberName(asker),
            })
        : LeaseView.cases.Held.make({
            holder: holder === undefined ? "Someone" : memberName(holder),
            asked:
              held.askedBy === undefined ? "none" : held.askedBy === presence.you ? "you" : "other",
            takes: features.lease.write || holder?.agent === true,
          });

  return {
    lease,
    holdsWatched: held?.holder === presence.you,
    visible: shown,
    members: shown
      ? presence.members
          .map((member) => ({
            id: member.id,
            label: memberName(member),
            initials: initials(member),
            color: memberColor(member),
            you: member.id === presence.you,
            holds: presence.held.some((one) => one.holder === member.id),
            followed: self?.follows === member.id,
          }))
          .toSorted(
            (one, other) =>
              Number(other.you) - Number(one.you) ||
              Number(other.holds) - Number(one.holds) ||
              one.label.localeCompare(other.label),
          )
      : [],
  };
}
