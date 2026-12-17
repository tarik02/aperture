import { Button } from "@aperture-browser/ui/components/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@aperture-browser/ui/components/combobox";
import { Camera, ChevronDown, File, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { useOpenNewSession } from "#/features/session/session.mutations.ts";
import { useSnapshotsQuery } from "#/features/snapshot/snapshot.queries.ts";
import { useSelectedWorkspace } from "#/features/workspace/workspace.queries.ts";

type Start = {
  /** None for an empty profile. */
  readonly snapshotId: string | undefined;
  readonly label: string;
};

const EMPTY: Start = { snapshotId: undefined, label: "Empty profile" };

/**
 * A session started at once from what is chosen in a list of snapshots found by name, or
 * asked for with its options first, from the button beside each.
 */
export function SessionCreateMenu({
  onCustomize,
}: {
  onCustomize: (snapshotId: string | undefined) => void;
}) {
  const snapshots = useSnapshotsQuery();
  const workspace = useSelectedWorkspace();
  const openNew = useOpenNewSession();
  const [open, setOpen] = useState(false);
  const starts: ReadonlyArray<Start> = [
    EMPTY,
    ...(snapshots.data ?? [])
      .filter((snapshot) => snapshot.workspaceId === (workspace?.id ?? null))
      .map((snapshot) => ({ snapshotId: snapshot.id, label: snapshot.name ?? snapshot.id })),
  ];

  return (
    <Combobox
      autoHighlight
      open={open}
      onOpenChange={setOpen}
      items={starts}
      value={null}
      itemToStringLabel={(start: Start) => start.label}
      itemToStringValue={(start: Start) => start.snapshotId ?? ""}
      isItemEqualToValue={(one: Start, other: Start) => one.snapshotId === other.snapshotId}
      onValueChange={(start: Start | null) => {
        if (start === null) {
          return;
        }
        setOpen(false);
        void openNew({
          ...(start.snapshotId === undefined ? {} : { snapshotId: start.snapshotId }),
          ...(workspace === null ? {} : { workspaceId: workspace.id }),
        });
      }}
    >
      <ComboboxTrigger
        data-console-create-custom
        aria-label="New session from a snapshot"
        className="aperture:border-l-primary-foreground/20! aperture:[&>svg:last-child]:hidden"
        render={<Button size="icon-sm" />}
      >
        <ChevronDown />
      </ComboboxTrigger>
      <ComboboxContent
        data-console-create-menu
        align="end"
        className="aperture:w-72 aperture:min-w-0"
      >
        <ComboboxInput showTrigger={false} placeholder="Search snapshots" autoComplete="off" />
        <ComboboxEmpty>No snapshot found</ComboboxEmpty>
        <ComboboxList>
          {(start: Start) => (
            <ComboboxItem
              key={start.snapshotId ?? ""}
              value={start}
              data-console-create-from={start.snapshotId ?? "empty"}
              className="aperture:py-0.5 aperture:pr-0.5"
            >
              {start.snapshotId === undefined ? (
                <File className="aperture:text-muted-foreground" />
              ) : (
                <Camera className="aperture:text-muted-foreground" />
              )}
              <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate">
                {start.label}
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                tabIndex={-1}
                data-console-create-options={start.snapshotId ?? "empty"}
                aria-label={`New session from ${start.label}, with options`}
                title="With options"
                // Pressed, it is the button and not the item it is in that is chosen.
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  onCustomize(start.snapshotId);
                }}
              >
                <SlidersHorizontal />
              </Button>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
