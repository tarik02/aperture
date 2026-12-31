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
import { ENGINE_NAME, ENGINES, type SessionStart } from "#/features/session/engine.ts";
import { useOpenNewSession } from "#/features/session/session.mutations.ts";
import { useSnapshotsQuery } from "#/features/snapshot/snapshot.queries.ts";
import { useSelectedWorkspace } from "#/features/workspace/workspace.queries.ts";

type Start = SessionStart & { readonly label: string };

const keyOf = (start: Start) =>
  start.snapshotId ?? (start.engine === "chromium" ? "empty" : start.engine);

/**
 * A session started at once from a choice of browser or snapshot, or
 * asked for with its options first, from the button beside each.
 */
export function SessionCreateMenu({ onCustomize }: { onCustomize: (start: SessionStart) => void }) {
  const snapshots = useSnapshotsQuery();
  const workspace = useSelectedWorkspace();
  const openNew = useOpenNewSession();
  const [open, setOpen] = useState(false);
  const starts: ReadonlyArray<Start> = [
    ...ENGINES.map(({ value, label }) => ({ engine: value, label })),
    ...(snapshots.data ?? [])
      .filter((snapshot) => snapshot.workspaceId === (workspace?.id ?? null))
      .map((snapshot) => ({
        engine: snapshot.engine,
        snapshotId: snapshot.id,
        label: snapshot.name ?? snapshot.id,
      })),
  ];

  return (
    <Combobox
      autoHighlight
      open={open}
      onOpenChange={setOpen}
      items={starts}
      value={null}
      itemToStringLabel={(start: Start) => start.label}
      itemToStringValue={keyOf}
      isItemEqualToValue={(one: Start, other: Start) => keyOf(one) === keyOf(other)}
      onValueChange={(start: Start | null) => {
        if (start === null) {
          return;
        }
        setOpen(false);
        void openNew({
          ...(start.snapshotId === undefined
            ? { engine: start.engine }
            : { snapshotId: start.snapshotId }),
          ...(workspace === null ? {} : { workspaceId: workspace.id }),
        });
      }}
    >
      <ComboboxTrigger
        data-console-create-custom
        aria-label="Choose a browser or snapshot"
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
        <ComboboxInput
          showTrigger={false}
          placeholder="Search browsers and snapshots"
          autoComplete="off"
        />
        <ComboboxEmpty>No browser or snapshot found</ComboboxEmpty>
        <ComboboxList>
          {(start: Start) => (
            <ComboboxItem
              key={keyOf(start)}
              value={start}
              data-console-create-from={keyOf(start)}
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
              <span className="aperture:text-xs aperture:text-muted-foreground">
                {start.snapshotId !== undefined
                  ? ENGINE_NAME[start.engine]
                  : start.engine === "chromium"
                    ? "Default"
                    : "Experimental"}
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                tabIndex={-1}
                data-console-create-options={keyOf(start)}
                aria-label={`New session from ${start.label}, with options`}
                title="With options"
                // Pressed, it is the button and not the item it is in that is chosen.
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  onCustomize(start);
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
