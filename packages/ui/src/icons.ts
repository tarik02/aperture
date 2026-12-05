import { Html } from "effect/ui/html";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Circle,
  Search,
  Sun,
  Moon,
  ClipboardPaste,
  Copy,
  Eye,
  Gauge,
  Hand,
  Link2,
  RotateCcw,
  Smartphone,
  SunMoon,
  TextSelect,
  Undo2,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Trash2,
  Ellipsis,
  EllipsisVertical,
  FolderOpen,
  Globe,
  Keyboard,
  Layers2,
  Monitor,
  PanelLeft,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide";

/** Lucide shapes shared with the React components. */
const icons = {
  back: ArrowLeft,
  forward: ArrowRight,
  automation: Bot,
  record: Circle,
  phoneMenu: Ellipsis,
  browserMenu: EllipsisVertical,
  files: FolderOpen,
  website: Globe,
  keyboard: Keyboard,
  tabs: Layers2,
  picture: Monitor,
  sidebar: PanelLeft,
  attachment: Paperclip,
  draw: Pencil,
  newTab: Plus,
  reload: RefreshCw,
  sound: Volume2,
  muted: VolumeX,
  devtools: Wrench,
  close: X,
  down: ChevronDown,
  next: ChevronRight,
  grip: GripVertical,
  delete: Trash2,
  copy: Copy,
  paste: ClipboardPaste,
  selectText: TextSelect,
  link: Link2,
  lease: Hand,
  release: Undo2,
  viewOnly: Eye,
  pace: Gauge,
  appearance: SunMoon,
  phone: Smartphone,
  reconnect: RotateCcw,
  search: Search,
  sun: Sun,
  moon: Moon,
};

export type UiIcon = keyof typeof icons;

export function uiIcon(name: UiIcon, size = 16, filled = false) {
  return new Html.Element<never>("svg")
    .attr("viewBox", "0 0 24 24")
    .attr("width", String(size))
    .attr("height", String(size))
    .attr("fill", filled ? "currentColor" : "none")
    .attr("stroke", "currentColor")
    .attr("stroke-width", "2")
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("aria-hidden", "true")
    .children(
      icons[name].map(([tag, attributes]) => {
        const node = new Html.Element<never>(tag);
        for (const [attribute, value] of Object.entries(attributes)) {
          node.attr(attribute, String(value));
        }
        return node;
      }),
    );
}
