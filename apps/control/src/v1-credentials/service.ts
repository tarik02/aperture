import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** How many of what v1 kept are still kept as v1 kept them. */
export interface Unconverted {
  /** Tokens that are good and were not used since they were moved. */
  readonly tokens: number;
  /** Passwords nobody signed in with since. */
  readonly passwords: number;
}

/**
 * What Aperture v1 kept of how its people and its API tokens prove themselves, as
 * `aperture-migrate` brought it along so that nobody is given new ones. Each is checked as
 * v1 checked it, once: what passes is kept from then on as v2 keeps its own, and is
 * nothing of this any more. It is all of v2 that knows of v1's ways, and goes, with its
 * table, once nothing is left as v1 kept it.
 */
export interface V1CredentialsShape {
  /**
   * Where a bearer is a token of v1 that was kept and is good, keeps it as v2 keeps its
   * own, which then finds it. Anything else stays as it is.
   */
  readonly convertToken: (bearer: string) => Effect.Effect<void>;
  /**
   * Whether a password is the one a digest of v1 is of. One that is replaces the digest
   * with one of v2's own.
   */
  readonly checkPassword: (digest: string, password: string) => Effect.Effect<boolean>;
  readonly unconverted: () => Effect.Effect<Unconverted>;
}

export class V1Credentials extends Context.Service<V1Credentials, V1CredentialsShape>()(
  "@aperture-browser/control/V1Credentials",
) {}

/** Whether a password's digest is one v1 made, which v2 makes none of. */
export const isV1Password = (digest: string) => digest.startsWith("$argon2id$");
