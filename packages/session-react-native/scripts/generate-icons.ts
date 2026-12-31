import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Resvg } from "@resvg/resvg-js";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleAlert,
  ClipboardPaste,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileUp,
  Globe,
  Image,
  Keyboard,
  Link2,
  Monitor,
  Plus,
  RotateCw,
  TextSelect,
  Unplug,
  UserRound,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// React Native draws no SVG by itself, and a library for it is a native module of the app's
// to bring. An icon is a picture instead, black, which is shown in whichever color it is to
// have: one for each density of a screen, as a picture made much smaller loses its lines.
const SIZE = 24;
const SCALES = [1, 2, 3];

const ICONS = {
  back: ArrowLeft,
  check: Check,
  close: X,
  copy: Copy,
  desktop: Monitor,
  download: Download,
  file: FileUp,
  forward: ArrowRight,
  keyboard: Keyboard,
  link: Link2,
  menu: Ellipsis,
  muted: VolumeX,
  newTab: Plus,
  open: ExternalLink,
  page: Globe,
  paste: ClipboardPaste,
  person: UserRound,
  picture: Image,
  reload: RotateCw,
  selectAll: TextSelect,
  sound: Volume2,
  unplugged: Unplug,
  warning: CircleAlert,
};

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const drawn = Object.entries(ICONS).map(([name, icon]) => {
    const source = renderToStaticMarkup(createElement(icon, { size: SIZE, color: "#000000" }));
    const sizes = SCALES.map((scale) => {
      const picture = new Resvg(source, { fitTo: { mode: "width", value: SIZE * scale } });
      const data = Base64.encode(picture.render().asPng());
      return `    ${scale}: "data:image/png;base64,${data}",`;
    });
    return [`  ${name}: {`, ...sizes, "  },"].join("\n");
  });
  const folder = path.join(import.meta.dirname, "..", "src", "gen");
  yield* fs.makeDirectory(folder, { recursive: true });
  yield* fs.writeFileString(
    path.join(folder, "icons.ts"),
    [
      "// Made by scripts/generate-icons.ts of the icons of Lucide (https://lucide.dev/license).",
      "",
      "/** Each icon by how many of the screen's pixels there are to a point. */",
      "export const ICONS = {",
      ...drawn,
      "} as const;",
      "",
    ].join("\n"),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
