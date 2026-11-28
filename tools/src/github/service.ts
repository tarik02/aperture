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

export interface PullRequest {
  readonly number: number;
  readonly open: boolean;
  readonly head: string;
  /** The repository its branch is in, `owner/name`; null where that was deleted. */
  readonly headRepository: string | null;
}

export interface Release {
  readonly id: number;
  readonly tag: string;
}

/** A version of a container package: an image, an index, a signature or an attestation. */
export interface PackageVersion {
  readonly id: number;
  /** The digest it is had by, `sha256:…`. */
  readonly digest: string;
  readonly tags: readonly string[];
}

/**
 * The releases, pull requests and container packages of `GITHUB_REPOSITORY`, reached
 * through GitHub's API with `GITHUB_TOKEN`.
 */
export interface GitHubShape {
  readonly pullRequest: (number: number) => Effect.Effect<PullRequest, GitHubFailed>;
  readonly createRelease: (release: NewRelease) => Effect.Effect<void, GitHubFailed>;
  readonly releases: () => Effect.Effect<readonly Release[], GitHubFailed>;
  /** Deletes a release and its tag; either being gone already is no failure. */
  readonly deleteRelease: (release: Release) => Effect.Effect<void, GitHubFailed>;
  /**
   * The versions of a container package of the repository's owner, none for a package
   * that is not there.
   */
  readonly packageVersions: (
    name: string,
  ) => Effect.Effect<readonly PackageVersion[], GitHubFailed>;
  readonly deletePackageVersion: (
    name: string,
    version: PackageVersion,
  ) => Effect.Effect<void, GitHubFailed>;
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
