import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Actions } from "./actions/service.ts";
import { Refused } from "./errors.ts";
import { GitHub, type PackageVersion, type Release } from "./github/service.ts";
import { Version } from "./version.ts";

// Not `-nightly.`, which prune-nightlies.yml deletes by.
const RELEASE = /^v0\.0\.0-pr\.(\d+)\./u;
// `pr-<n>`, and `<version>` and `<version>-<arch>` of each run.
const IMAGE = /^(?:pr-(\d+)|0\.0\.0-pr\.(\d+)\..*)$/u;
// What cosign and the referrers' fallback tag a digest's signatures and attestations as.
const SIGNATURE = /^sha256-([0-9a-f]{64})(?:\.[a-z]+)?$/u;

const pullOfRelease = (tag: string) => {
  const found = RELEASE.exec(tag);
  return found === null ? undefined : Number(found[1]);
};
const pullOfImage = (tag: string) => {
  const found = IMAGE.exec(tag);
  return found === null ? undefined : Number(found[1] ?? found[2]);
};

/**
 * A preview's version, of the pull request's head and the run that builds it, and its
 * release: a prerelease that is never the latest, at the head. The pull request's older
 * previews' releases go. Its version and the head's short hash are the step's outputs.
 * Without `apply`, what would be made and deleted is told, and nothing is.
 */
export const make = Effect.fn("preview.make")(function* (number: number, apply: boolean) {
  const actions = yield* Actions;
  const github = yield* GitHub;
  const repository = yield* Config.String("GITHUB_REPOSITORY");
  const run = yield* Config.Int("GITHUB_RUN_NUMBER");
  const pull = yield* github.pullRequest(number);
  if (!pull.open) {
    return yield* new Refused({ reason: `#${number} is closed` });
  }
  // A fork's code would be built with this repository's token and pushed as its images.
  if (pull.headRepository !== repository) {
    return yield* new Refused({ reason: `#${number} is of another repository than ${repository}` });
  }
  const short = pull.head.slice(0, 12);
  const version = yield* Schema.decodeUnknownEffect(Version)(`0.0.0-pr.${number}.${run}.${short}`);
  const release = {
    tag: `v${version}`,
    target: pull.head,
    title: `v${version}`,
    notes: `A preview of #${number}, built from ${pull.head}. It is deleted when the pull request is closed.`,
    prerelease: true,
    latest: false,
  };
  const older = (yield* github.releases()).filter(
    (other) => pullOfRelease(other.tag) === number && other.tag !== release.tag,
  );
  if (apply) {
    yield* github.createRelease(release);
    for (const other of older) {
      yield* github.deleteRelease(other);
      yield* Console.log(`deleted ${other.tag}`);
    }
  } else {
    yield* Console.log(`the release would be ${JSON.stringify(release)}`);
    for (const other of older) {
      yield* Console.log(`${other.tag} would be deleted`);
    }
  }
  yield* actions.output("version", version);
  yield* actions.output("short_sha", short);
});

interface Package {
  readonly name: string;
  readonly versions: readonly PackageVersion[];
}

/** The releases and the versions of the packages that previews are published to. */
const load = Effect.fn("preview.load")(function* () {
  const github = yield* GitHub;
  const repository = yield* Config.String("GITHUB_REPOSITORY");
  const name = repository.slice(repository.indexOf("/") + 1);
  const packages: Package[] = [];
  for (const part of ["session", "control", "node"]) {
    const package_ = `${name}-${part}`;
    packages.push({ name: package_, versions: yield* github.packageVersions(package_) });
  }
  return { releases: yield* github.releases(), packages };
});

/**
 * Deletes the pull requests' previews: their releases with the tags, the images tagged
 * as theirs alone, and the signatures and attestations tagged by those images' digests.
 */
const removeOf = Effect.fn("preview.removeOf")(function* (
  loaded: { readonly releases: readonly Release[]; readonly packages: readonly Package[] },
  pulls: ReadonlySet<number>,
  apply: boolean,
) {
  const github = yield* GitHub;
  const ours = (tag: string) => {
    const pull = pullOfImage(tag);
    return pull !== undefined && pulls.has(pull);
  };
  for (const release of loaded.releases) {
    const pull = pullOfRelease(release.tag);
    if (pull === undefined || !pulls.has(pull)) {
      continue;
    }
    if (apply) {
      yield* github.deleteRelease(release);
      yield* Console.log(`deleted ${release.tag}`);
    } else {
      yield* Console.log(`${release.tag} would be deleted`);
    }
  }
  for (const { name, versions } of loaded.packages) {
    const images = versions.filter(
      (version) => version.tags.length > 0 && version.tags.every(ours),
    );
    for (const version of versions) {
      if (version.tags.some(ours) && !version.tags.every(ours)) {
        yield* Console.log(`${name}@${version.digest} stays: ${version.tags.join(", ")}`);
      }
    }
    const digests = new Set(images.map((image) => image.digest));
    const signatures = versions.filter(
      (version) =>
        version.tags.length > 0 &&
        version.tags.every((tag) => {
          const found = SIGNATURE.exec(tag);
          return found !== null && digests.has(`sha256:${found[1]}`);
        }),
    );
    // Newest first, as GitHub lists them: an index before the images it is of.
    for (const version of [...signatures, ...images]) {
      const said = `${name}@${version.digest} (${version.tags.join(", ")})`;
      if (apply) {
        yield* github.deletePackageVersion(name, version);
        yield* Console.log(`deleted ${said}`);
      } else {
        yield* Console.log(`${said} would be deleted`);
      }
    }
  }
});

/** Deletes a pull request's previews. Without `apply`, what would go is told. */
export const remove = Effect.fn("preview.remove")(function* (number: number, apply: boolean) {
  yield* removeOf(yield* load(), new Set([number]), apply);
});

/**
 * Deletes the previews of each pull request that is closed and has some left, as one whose
 * deletion failed when it was closed has. Without `apply`, what would go is told.
 */
export const sweep = Effect.fn("preview.sweep")(function* (apply: boolean) {
  const github = yield* GitHub;
  const loaded = yield* load();
  const pulls = new Set<number>();
  for (const release of loaded.releases) {
    const pull = pullOfRelease(release.tag);
    if (pull !== undefined) {
      pulls.add(pull);
    }
  }
  for (const { versions } of loaded.packages) {
    for (const tag of versions.flatMap((version) => version.tags)) {
      const pull = pullOfImage(tag);
      if (pull !== undefined) {
        pulls.add(pull);
      }
    }
  }
  const closed = new Set<number>();
  for (const pull of [...pulls].toSorted((a, b) => a - b)) {
    if (!(yield* github.pullRequest(pull)).open) {
      closed.add(pull);
    }
  }
  yield* Console.log(
    closed.size === 0
      ? "no closed pull request has previews left"
      : `closed with previews left: ${[...closed].map((pull) => `#${pull}`).join(", ")}`,
  );
  yield* removeOf(loaded, closed, apply);
});
