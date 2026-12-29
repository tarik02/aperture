import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { colorOfOklch } from "../src/theme/color.ts";

// The colors of the web's workbench, as React Native takes them: `oklch()` is not known there.
const TAKEN = [
  "background",
  "foreground",
  "card",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
];

const VALUE = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)%)?\)/u;

const camel = (name: string) => name.replaceAll(/-(\w)/gu, (_, letter) => letter.toUpperCase());

const tokensOf = (rule: string) =>
  TAKEN.map((name) => {
    const declared = new RegExp(`--${name}: ([^;]+);`, "u").exec(rule)?.[1] ?? "";
    const [, lightness, chroma, hue, percent = "100"] = VALUE.exec(declared) ?? [];
    const color = colorOfOklch(
      { lightness: Number(lightness), chroma: Number(chroma), hue: Number(hue) },
      Number(percent) / 100,
    );
    return `    ${camel(name)}: "${color}",`;
  });

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const package_ = path.join(import.meta.dirname, "..");
  const css = yield* fs.readFileString(path.join(package_, "..", "ui", "src", "tokens.css"));
  const [light = "", dark = ""] = css.split(".aperture-root.aperture-dark {");
  yield* fs.writeFileString(
    path.join(package_, "src", "gen", "tokens.ts"),
    [
      "// Made by scripts/generate-tokens.ts of packages/ui/src/tokens.css.",
      "",
      "export const TOKENS = {",
      "  light: {",
      ...tokensOf(light),
      "  },",
      "  dark: {",
      ...tokensOf(dark),
      "  },",
      "} as const;",
      "",
    ].join("\n"),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
