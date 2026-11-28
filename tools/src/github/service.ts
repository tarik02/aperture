import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { GitHubFailed } from "../errors.ts";

export interface NewRelease {
  readonly tag: string;
  /** The commit the tag is made at. */
  readonly target: string;
  readonly title: string;
  readonly notes: string;
  readonly prerelease: boolean;
  /** Whether it is marked the repository's latest release. */
  readonly latest: boolean;
}

/** The releases of `GITHUB_REPOSITORY`, reached through GitHub's API with `GITHUB_TOKEN`. */
export interface GitHubShape {
  readonly createRelease: (release: NewRelease) => Effect.Effect<void, GitHubFailed>;
  /** Puts files on a release, each in place of one of its name that is there already. */
  readonly upload: (
    tag: string,
    directory: string,
    names: readonly string[],
  ) => Effect.Effect<void, GitHubFailed>;
}

export class GitHub extends Context.Service<GitHub, GitHubShape>()(
  "@aperture-browser/tools/GitHub",
) {}
