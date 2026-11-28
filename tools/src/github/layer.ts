import * as UrlPath from "@aperture-browser/shared/url-path";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { GitHubFailed } from "../errors.ts";
import { GitHub, type NewRelease } from "./service.ts";

const API = "https://api.github.com";
const UPLOADS = "https://uploads.github.com";

const Release = Schema.Struct({
  id: Schema.Number,
  assets: Schema.Array(Schema.Struct({ id: Schema.Number, name: Schema.String })),
});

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
        ),
      ),
      HttpClient.filterStatusOk,
    );
    return { repo: UrlPath.segments(repository), client };
  }).pipe(Effect.mapError(failed("reaching GitHub")));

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

  return GitHub.of({ createRelease, upload });
});

export const layer = Layer.effect(GitHub, makeGitHub());
