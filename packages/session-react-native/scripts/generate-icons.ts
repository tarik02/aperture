import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Resvg } from "@resvg/resvg-js";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  AppWindow,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpFromLine,
  Bot,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  ClipboardList,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File,
  FileUp,
  Film,
  FolderOpen,
  Gauge,
  Globe2,
  Hand,
  History,
  Hourglass,
  Image,
  Images,
  Keyboard,
  Link2,
  Loader2,
  Maximize2,
  Minus,
  Monitor,
  MoreHorizontal,
  MoreVertical,
  MousePointer2,
  OctagonX,
  PanelRight,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Smartphone,
  Square,
  SunMoon,
  TextSelect,
  Timer,
  TimerOff,
  Trash2,
  Undo2,
  Unplug,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// React Native draws no SVG by itself, and a library for it is a native module of the app's
// to bring. An icon is a picture instead, black, which is shown in whichever color it is to
// have: in as many sizes as there are screens, as a picture made much smaller loses its lines.
const WIDTHS = [16, 32, 48, 64];

const ICONS = {
  appWindow: AppWindow,
  arrowDownToLine: ArrowDownToLine,
  arrowLeft: ArrowLeft,
  arrowRight: ArrowRight,
  arrowUpFromLine: ArrowUpFromLine,
  bot: Bot,
  camera: Camera,
  check: Check,
  chevronLeft: ChevronLeft,
  chevronRight: ChevronRight,
  circle: Circle,
  circleAlert: CircleAlert,
  circleCheck: CircleCheck,
  clipboardList: ClipboardList,
  clipboardPaste: ClipboardPaste,
  close: X,
  copy: Copy,
  download: Download,
  externalLink: ExternalLink,
  eye: Eye,
  file: File,
  fileUp: FileUp,
  film: Film,
  folderOpen: FolderOpen,
  gauge: Gauge,
  globe: Globe2,
  hand: Hand,
  history: History,
  hourglass: Hourglass,
  image: Image,
  images: Images,
  keyboard: Keyboard,
  link: Link2,
  loader: Loader2,
  maximize: Maximize2,
  minus: Minus,
  monitor: Monitor,
  moreHorizontal: MoreHorizontal,
  moreVertical: MoreVertical,
  mousePointer: MousePointer2,
  octagonX: OctagonX,
  panelRight: PanelRight,
  paperclip: Paperclip,
  pause: Pause,
  pencil: Pencil,
  play: Play,
  plus: Plus,
  radio: Radio,
  refresh: RefreshCw,
  rotate: RotateCcw,
  scissors: Scissors,
  search: Search,
  smartphone: Smartphone,
  square: Square,
  sunMoon: SunMoon,
  textSelect: TextSelect,
  timer: Timer,
  timerOff: TimerOff,
  trash: Trash2,
  undo: Undo2,
  unplug: Unplug,
  volume: Volume2,
  volumeOff: VolumeX,
};

/** Drawn full, and not by their lines alone. */
const FILLED = { circleFilled: Circle, mousePointerFilled: MousePointer2 };

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lined = Object.entries(ICONS).map(
    ([name, icon]) => [name, createElement(icon, { color: "#000000" })] as const,
  );
  const filled = Object.entries(FILLED).map(
    ([name, icon]) => [name, createElement(icon, { color: "#000000", fill: "#000000" })] as const,
  );
  const icons = [...lined, ...filled];
  const names = icons.map(([name]) => name);
  const drawn = icons.map(([name, icon]) => {
    const source = renderToStaticMarkup(icon);
    const sizes = WIDTHS.map((width) => {
      const picture = new Resvg(source, { fitTo: { mode: "width", value: width } });
      const data = Base64.encode(picture.render().asPng());
      return `    ${width}: "data:image/png;base64,${data}",`;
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
      `export type IconName =\n${names.map((name) => `  | "${name}"`).join("\n")};`,
      "",
      `type Width = ${WIDTHS.join(" | ")};`,
      "",
      "/** Each icon by how many pixels wide its picture is. */",
      "export const ICONS: Readonly<Record<IconName, Readonly<Record<Width, string>>>> = {",
      ...drawn,
      "};",
      "",
    ].join("\n"),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
