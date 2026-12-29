import { formatStarted, KEPT_LISTED, keptOf } from "@aperture-browser/workbench-core";
import { MenuItem, MenuLabel } from "../../ui/menu/item.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { KeptFacts, KeptPicture } from "./kept-parts.tsx";

export function KeptItems() {
  const { recordings, view } = useWorkbench();
  const kept = keptOf(recordings);
  if (kept.length === 0) {
    return null;
  }
  return (
    <>
      <MenuLabel title="Recordings and screenshots" />
      {kept.slice(0, KEPT_LISTED).map((one) => (
        <MenuItem
          key={one.id}
          facts={<KeptFacts kept={one} />}
          picture={<KeptPicture kept={one} />}
          title={formatStarted(one.at)}
          onPress={() => view(one.id)}
        />
      ))}
      {kept.length > KEPT_LISTED ? (
        <MenuItem icon="images" title={`All ${kept.length}`} onPress={() => view(kept[0]?.id)} />
      ) : null}
    </>
  );
}
