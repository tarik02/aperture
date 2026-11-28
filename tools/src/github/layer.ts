import * as UrlPath from "@aperture-browser/shared/url-path";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { GitHubFailed } from "../errors.ts";
import {
  GitHub,
  type NewRelease,
  type PackageVersion,
  type Release as ReleaseOf,
} from "./service.ts";

const API = "https://api.github.com";
const UPLOADS = "https://uploads.github.com";

const Release = Schema.Struct({
  id: Schema.Number,
  assets: Schema.Array(Schema.Struct({ id: Schema.Number, name: Schema.String })),
});
const Releases = Schema.Array(Schema.Struct({ id: Schema.Number, tag_name: Schema.String }));
const PullRequest = Schema.Struct({
  number: Schema.Number,
  state: Schema.String,
  head: Schema.Struct({
    sha: Schema.String,
    repo: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
  }),
});
const Owner = Schema.Struct({ type: Schema.String });
const PackageVersions = Schema.Array(
  Schema.Struct({
    id: Schema.Number,
    name: Schema.String,
    metadata: Schema.Struct({
      container: Schema.Struct({ tags: Schema.Array(Schema.String) }),
    }),
  }),
);

const PAGE = 100;

/** What is there already, or was never: a 404, and a 422 for a ref that is not there. */
const gone = (error: HttpClientError.HttpClientError) => {
  const status = error.response?.status;
  return status === 404 || status === 422;
};

export const makeGitHub = Effect.fn("GitHub.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const failed = (doing: string) => (error: { readonly message: string }) =>
    new GitHubFailed({ reason: `${doing}: ${error.message}` });

  // Read when GitHub is asked, not when the layer is built: the commands that ask nothing
  // of GitHub run where neither is set.
  const reach = Effect.gen(function* () {
    const repository = yield* Config.String("GITHUB_REPOSITORY");
    const token = yield* Config.Redacted("GITHUB_TOKEN");
    const client = http.pipe(
      HttpClient.mapRequest((request) =>
        request.pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader("X-GitHub-Api-Version", "2022-11-28"),
          // GitHub refuses a request without one, and the client sends none of its own.
          HttpClientRequest.setHeader("User-Agent", "aperture-tools"),
        ),
      ),
      HttpClient.filterStatusOk,
    );
    const [owner = ""] = repository.split("/");
    return { repo: UrlPath.segments(repository), owner, client };
  }).pipe(Effect.mapError(failed("reaching GitHub")));

  /** Each page of a list GitHub gives a page at a time, until one is not full. */
  const paged = Effect.fnUntraced(function* <A, E>(
    url: string,
    decode: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<readonly A[], E>,
  ) {
    const { client } = yield* reach;
    const all: A[] = [];
    for (let page = 1; ; page += 1) {
      const items = yield* client
        .execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setUrlParam("per_page", String(PAGE)),
            HttpClientRequest.setUrlParam("page", String(page)),
          ),
        )
        .pipe(Effect.flatMap(decode));
      all.push(...items);
      if (items.length < PAGE) {
        return all;
      }
    }
  });

  // A user's packages and an organization's are reached by paths of their own.
  const packages = yield* Effect.cached(
    Effect.gen(function* () {
      const { owner, client } = yield* reach;
      const { type } = yield* client
        .get(UrlPath.make`${UrlPath.raw(API)}/users/${owner}`)
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Owner)),
          Effect.mapError(failed(`reading the account ${owner}`)),
        );
      const kind = type === "Organization" ? "orgs" : "users";
      return (name: string) =>
        UrlPath.make`${UrlPath.raw(API)}/${kind}/${owner}/packages/container/${name}/versions`;
    }),
  );

  const pullRequest = Effect.fn("GitHub.pullRequest")(function* (number: number) {
    const { repo, client } = yield* reach;
    const read = yield* client
      .get(UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/pulls/${number}`)
      .pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(PullRequest)),
        Effect.mapError(failed(`reading the pull request #${number}`)),
      );
    return {
      number: read.number,
      open: read.state === "open",
      head: read.head.sha,
      headRepository: read.head.repo?.full_name ?? null,
    };
  });

  const releases = Effect.fn("GitHub.releases")(function* () {
    const { repo } = yield* reach;
    const read = yield* paged(
      UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/releases`,
      HttpClientResponse.schemaBodyJson(Releases),
    ).pipe(Effect.mapError(failed("listing the releases")));
    return read.map((release): ReleaseOf => ({ id: release.id, tag: release.tag_name }));
  });

  const deleteRelease = Effect.fn("GitHub.deleteRelease")(function* (release: ReleaseOf) {
    const { repo, client } = yield* reach;
    yield* client.del(UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/releases/${release.id}`).pipe(
      Effect.catchIf(gone, () => Effect.void),
      Effect.mapError(failed(`deleting the release ${release.tag}`)),
    );
    yield* client
      .del(UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/git/refs/tags/${release.tag}`)
      .pipe(
        Effect.catchIf(gone, () => Effect.void),
        Effect.mapError(failed(`deleting the tag ${release.tag}`)),
      );
  });

  const packageVersions = Effect.fn("GitHub.packageVersions")(function* (name: string) {
    const versions = yield* packages;
    const read = yield* paged(
      versions(name),
      HttpClientResponse.schemaBodyJson(PackageVersions),
    ).pipe(
      Effect.catchIf(
        (error) => HttpClientError.isHttpClientError(error) && error.response?.status === 404,
        () => Effect.succeed([]),
      ),
      Effect.mapError(failed(`listing the versions of ${name}`)),
    );
    return read.map(
      (version): PackageVersion => ({
        id: version.id,
        digest: version.name,
        tags: version.metadata.container.tags,
      }),
    );
  });

  const deletePackageVersion = Effect.fn("GitHub.deletePackageVersion")(function* (
    name: string,
    version: PackageVersion,
  ) {
    const { client } = yield* reach;
    const versions = yield* packages;
    yield* client.del(UrlPath.make`${UrlPath.raw(versions(name))}/${version.id}`).pipe(
      Effect.catchIf(gone, () => Effect.void),
      Effect.mapError(failed(`deleting ${name}@${version.digest}`)),
    );
  });

  const createRelease = Effect.fn("GitHub.createRelease")(function* (release: NewRelease) {
    const { repo, client } = yield* reach;
    const request = HttpClientRequest.post(
      UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/releases`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        tag_name: release.tag,
        target_commitish: release.target,
        name: release.title,
        body: release.notes,
        prerelease: release.prerelease,
        make_latest: String(release.latest),
      }),
    );
    yield* client
      .execute(request)
      .pipe(Effect.mapError(failed(`creating the release ${release.tag}`)));
  });

  const upload = Effect.fn("GitHub.upload")(function* (
    tag: string,
    directory: string,
    names: readonly string[],
  ) {
    const { repo, client } = yield* reach;
    const release = yield* client
      .get(UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/releases/tags/${tag}`)
      .pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
        Effect.mapError(failed(`reading the release ${tag}`)),
      );
    for (const name of names) {
      // An asset's name is taken once on a release: the one there goes first, as
      // `gh release upload --clobber` has it.
      const there = release.assets.find((asset) => asset.name === name);
      if (there !== undefined) {
        yield* client
          .del(UrlPath.make`${UrlPath.raw(API)}/repos/${repo}/releases/assets/${there.id}`)
          .pipe(Effect.mapError(failed(`removing ${name} from ${tag}`)));
      }
      const request = yield* HttpClientRequest.post(
        UrlPath.make`${UrlPath.raw(UPLOADS)}/repos/${repo}/releases/${release.id}/assets`,
      ).pipe(
        HttpClientRequest.setUrlParam("name", name),
        HttpClientRequest.bodyFile(path.join(directory, name), {
          contentType: "application/octet-stream",
        }),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.mapError(failed(`reading ${name}`)),
      );
      yield* client.execute(request).pipe(Effect.mapError(failed(`uploading ${name} to ${tag}`)));
    }
  });

  return GitHub.of({
    pullRequest,
    createRelease,
    releases,
    deleteRelease,
    packageVersions,
    deletePackageVersion,
    upload,
  });
});

export const layer = Layer.effect(GitHub, makeGitHub());
