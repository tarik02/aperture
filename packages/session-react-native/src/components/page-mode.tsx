import {
  PAGE_MODES,
  pageModeShown,
  useInputState,
  useSession,
  useSessionSnapshot,
  useWatchedTarget,
} from "@aperture-browser/workbench-core";
import { MenuRadioGroup } from "../ui/menu/item.tsx";
import { MenuSub } from "../ui/menu/menu-sub.tsx";

const CHOICES = PAGE_MODES.map(({ mode, label, detail }) => ({
  value: mode,
  title: label,
  detail,
}));

export function PageModeItem() {
  const session = useSession();
  const watched = useWatchedTarget();
  const { changes } = useInputState();
  const { features } = useSessionSnapshot();
  if (!features.pageMode) {
    return null;
  }

  return (
    <MenuSub
      icon={watched?.mobile === true ? "smartphone" : "monitor"}
      isOff={!changes || watched === undefined}
      title="Page mode"
      value={pageModeShown(watched)}
      width={256}
    >
      <MenuRadioGroup
        closes
        choices={CHOICES}
        label="How the tab's pages are shown"
        value={watched?.mode}
        onChoose={(mode) => session.setMode(mode)}
      />
    </MenuSub>
  );
}
