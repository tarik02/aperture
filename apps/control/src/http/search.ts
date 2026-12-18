import type { SearchHit } from "@aperture-browser/control-api";

type Hit = typeof SearchHit.Type;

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

/**
 * What is found by every word of `q`, the best first: what is called just that, then what
 * is called by a name that starts with it or has it, then what has it as the start of its
 * id, then the rest. An unnamed thing is found by its id and the rest, not by being unnamed.
 */
export const search = (all: ReadonlyArray<Searched>, q: string, limit: number) => {
  const asked = q.trim().toLowerCase();
  const words = asked.split(/\s+/).filter((word) => word.length > 0);
  const ranked: Array<{ readonly hit: Hit; readonly rank: number }> = [];
  for (const { hit, name, also } of all) {
    const title = (name ?? "").toLowerCase();
    const id = hit.id.toLowerCase();
    const haystack = [title, id, hit.detail ?? "", ...also].join("\n").toLowerCase();
    if (!words.every((word) => haystack.includes(word))) {
      continue;
    }
    const rank =
      title === asked
        ? 0
        : title.startsWith(asked)
          ? 1
          : title.includes(asked)
            ? 2
            : id.startsWith(asked)
              ? 3
              : 4;
    ranked.push({ hit, rank });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || a.hit.title.localeCompare(b.hit.title))
    .slice(0, limit)
    .map(({ hit }) => hit);
};
