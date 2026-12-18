import type { SearchHit } from "@aperture-browser/control-api";
import Fuse from "fuse.js";

/** A hit as it is before it is found, with no score. */
type Hit = Omit<typeof SearchHit.Type, "score">;

/**
 * Something a search looks through: the hit it would be, the name it was given (none for
 * one that has none, whatever its hit is titled), and what else it is found by.
 */
export interface Searched {
  readonly hit: Hit;
  readonly name: string | null;
  readonly also: ReadonlyArray<string>;
}

const tagWords = (tags: Readonly<Record<string, string>>) =>
  Object.entries(tags).map(([name, value]) => `${name}=${value}`);

export const sessionSearched = (session: {
  readonly id: string;
  readonly label: string | null;
  readonly observedState: string;
  readonly workspaceId: string | null;
  readonly tags: Readonly<Record<string, string>>;
}): Searched => ({
  hit: {
    kind: "session",
    id: session.id,
    title: session.label ?? "Unnamed session",
    detail: session.observedState,
    workspaceId: session.workspaceId,
  },
  name: session.label,
  also: tagWords(session.tags),
});

export const snapshotSearched = (snapshot: {
  readonly id: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly workspaceId: string | null;
  readonly tags: Readonly<Record<string, string>>;
}): Searched => ({
  hit: {
    kind: "snapshot",
    id: snapshot.id,
    title: snapshot.name ?? "Unnamed snapshot",
    detail: snapshot.description,
    workspaceId: snapshot.workspaceId,
  },
  name: snapshot.name,
  also: tagWords(snapshot.tags),
});

/** How far a word may be from what it matches: 0 is exact, 1 anything. */
const FUZZY = 0.3;

/** How long what is asked has to be to be taken as the start of an id. */
const ID_SHORTEST = 4;

/**
 * What is found by `q`, the best first. What has `q` as the start of its id comes first, as
 * an id is pasted rather than typed. The rest is found as Fuse's extended search finds it:
 * each word of `q` has to be near something of it, its name above the rest. An unnamed
 * thing is found by its id and the rest, not by being unnamed.
 */
export const search = (all: ReadonlyArray<Searched>, q: string, limit: number) => {
  const asked = q.trim().toLowerCase();
  const byId =
    asked.length < ID_SHORTEST
      ? []
      : all.filter(({ hit }) => hit.id.toLowerCase().startsWith(asked));
  const fuse = new Fuse(
    all
      .filter((one) => !byId.includes(one))
      .map((one) => ({ ...one, all: [one.name, one.hit.detail, ...one.also].join(" ") })),
    {
      // Each word has to be near something in one key, so the words found in different
      // ones are found in `all`; the name ranks what is called so above the rest.
      keys: [
        { name: "name", weight: 3 },
        { name: "all", weight: 1 },
      ],
      threshold: FUZZY,
      ignoreLocation: true,
      useExtendedSearch: true,
      includeScore: true,
    },
  );
  // Fuse's score is 0 for what matches exactly and 1 for what does not at all.
  return [
    ...byId.map(({ hit }) => ({ ...hit, score: 1 })),
    ...fuse.search(asked, { limit }).map(({ item, score }) => ({
      ...item.hit,
      score: 1 - (score ?? 1),
    })),
  ].slice(0, limit);
};
