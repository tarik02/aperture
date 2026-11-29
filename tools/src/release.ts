import * as Console from "effect/Console";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Missing, TreeUnexpected } from "./errors.ts";
import { GitHub } from "./github/service.ts";
import { Programs } from "./programs/service.ts";

const Companion = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const COMPANION = "extensions/aperture-companion";

/**
 * Builds the extension for a browser of someone's own, and zips it as a release has it to
 * load unpacked, by the version it was written as.
 */
export const companion = Effect.fn("companion")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const programs = yield* Programs;
  const manifest = path.join(COMPANION, "package.json");
  const { version } = yield* Schema.decodeUnknownEffect(Companion)(
    yield* fs.readFileString(manifest),
  ).pipe(Effect.mapError((error) => new TreeUnexpected({ file: manifest, reason: error.message })));
  yield* programs.run("pnpm", ["--filter", "@aperture-browser/companion", "build"]);
  const zip = path.resolve(`aperture-companion-${version}.zip`);
  yield* programs.run("zip", ["--quiet", "--recurse-paths", zip, "."], {
    cwd: path.join(COMPANION, "dist"),
  });
  yield* Console.log(zip);
});

const SUMS = "SHA256SUMS";

/**
 * The sums of a directory's files as `sha256sum` writes them, written beside them where
 * `write` is set, and the names of all that a release gets: the sums' file with them.
 */
export const sums = Effect.fn("sums")(function* (directory: string, write: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const names = (yield* fs.readDirectory(directory))
    .filter((name) => !name.startsWith(".") && name !== SUMS)
    .toSorted();
  if (names.length === 0) {
    return yield* new Missing({ what: `a file in ${directory}` });
  }
  let written = "";
  for (const name of names) {
    const digest = yield* crypto.digest("SHA-256", yield* fs.readFile(path.join(directory, name)));
    written += `${Hex.encode(digest)}  ${name}\n`;
  }
  if (write) {
    yield* fs.writeFileString(path.join(directory, SUMS), written);
  }
  yield* Console.log(written.trimEnd());
  return [...names, SUMS].toSorted();
});

/**
 * Puts a directory's files on a release with their sums, each in place of one of its name.
 * Without `upload`, the sums and what would be put are told, and nothing is written.
 */
export const publish = Effect.fn("publish")(function* (
  directory: string,
  tag: string,
  upload: boolean,
) {
  const github = yield* GitHub;
  const names = yield* sums(directory, upload);
  if (upload) {
    yield* github.upload(tag, directory, names);
  } else {
    yield* Console.log(`${tag} would get ${names.join(", ")}`);
  }
});
