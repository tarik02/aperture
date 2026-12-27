import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { Columns2, Plus } from "lucide-react";
import { DropdownMenuCheckboxItem } from "@aperture-browser/ui/components/dropdown-menu";
import { createHoverCardHandle, HoverCard } from "@aperture-browser/ui/components/hover-card";
import { useInputState } from "../hooks/use-actions.ts";
import { recordingRuns } from "../hooks/use-recordings.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { setTabsOnSide, useSideTabsHidden, useTabsOnSide } from "../tabs-placement.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { BrowserTab, TAB_SENSORS, TabPreview } from "./browser-tab-strip.tsx";

/** Where in the window something is. */
type Point = { readonly x: number; readonly y: number };

/** Where the embedding page has the tabs listed, and takes them as they are dragged. */
export interface SideTabs {
  /** What the list is put into; none while that is not there. */
  readonly into: HTMLElement | null;
  /** Hears where in the window a dragged tab is, and of no place once the drag was given up. */
  readonly onDrag?: ((tab: number, at: Point | undefined) => void) | undefined;
  /** Tells whether the page took the tab let go there, which then stays where it was here. */
  readonly onDrop?: ((tab: number, at: Point) => boolean) | undefined;
}

/** The session's tabs one below the other, draggable to reorder. */
export function BrowserTabList({
  onDrag,
  onDrop,
  adds = true,
}: Pick<SideTabs, "onDrag" | "onDrop"> & {
  /** Ends with the way to a new tab; without, whoever has the list has one of its own. */
  readonly adds?: boolean;
}) {
  const session = useSession();
  const { targets, selected, presence, fileRequests } = useSessionSnapshot();
  const { features, recordings, targetFaviconUrl } = useWorkbench();
  const { open, changes } = useInputState();
  const [previewHandle] = useState(() => createHoverCardHandle<number>());
  const [dragging, setDragging] = useState(false);
  // How many of the drags were taken by the page. Dragging moves the tabs here at once, and
  // they are moved back only where it is given up: after one that the page took, the list is
  // drawn anew, in the session's own order.
  const [takenDrags, setTakenDrags] = useState(0);
  const suppressClick = useRef(false);
  const recorded = new Set(
    recordings.recordings.filter(recordingRuns).map((recording) => recording.tab),
  );
  const closePreview = useCallback(() => {
    if (previewHandle.isOpen) {
      previewHandle.close();
    }
  }, [previewHandle]);

  return (
    <div
      data-browser-tab-list=""
      className="aperture:flex aperture:min-w-0 aperture:flex-col aperture:gap-0.5"
      onClickCapture={(event) => {
        if (suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <DragDropProvider
        key={takenDrags}
        sensors={TAB_SENSORS}
        onDragStart={() => {
          suppressClick.current = true;
          setDragging(true);
          closePreview();
        }}
        onDragMove={(event) => {
          const { source, position } = event.operation;
          if (source !== null) {
            onDrag?.(Number(source.id), event.to ?? position.current);
          }
        }}
        onDragEnd={(event) => {
          setDragging(false);
          requestAnimationFrame(() => {
            suppressClick.current = false;
          });
          const { source, position } = event.operation;
          if (source === null) {
            return;
          }
          const tab = Number(source.id);
          if (event.canceled) {
            onDrag?.(tab, undefined);
            return;
          }
          if (onDrop?.(tab, position.current) === true) {
            setTakenDrags((before) => before + 1);
            return;
          }
          if (isSortable(source) && source.initialIndex !== source.index) {
            const without = targets.filter((target) => target.tab !== tab);
            session.moveTab(tab, without[source.index]?.tab);
          }
        }}
      >
        {targets.map((target, index) => (
          <BrowserTab
            key={target.tab}
            vertical
            target={target}
            index={index}
            active={target.tab === selected}
            recording={recorded.has(target.tab)}
            asksForFiles={fileRequests.some((request) => request.tab === target.tab)}
            presence={features.presence ? presence : undefined}
            faviconSrc={targetFaviconUrl(target)}
            disabled={!open}
            changes={changes}
            canReorder={open && changes && (targets.length > 1 || onDrop !== undefined)}
            previewHandle={previewHandle}
            onPreviewClose={closePreview}
          />
        ))}
      </DragDropProvider>
      {adds ? (
        <button
          type="button"
          data-browser-tab-list-new=""
          disabled={!changes}
          onClick={() => session.newTab()}
          className="aperture:flex aperture:h-7 aperture:items-center aperture:gap-1.5 aperture:rounded-md aperture:px-2 aperture:text-xs aperture:text-muted-foreground aperture:hover:bg-muted aperture:hover:text-foreground aperture:disabled:pointer-events-none aperture:disabled:opacity-50 aperture:pointer-coarse:h-10"
        >
          <Plus className="aperture:size-3.5" />
          New tab
        </button>
      ) : null}
      <HoverCard handle={previewHandle}>
        {({ payload }) => {
          const target = targets.find((current) => current.tab === payload);
          return dragging || target === undefined || target.tab === selected ? null : (
            <TabPreview target={target} side="right" />
          );
        }}
      </HoverCard>
    </div>
  );
}

/** The tabs on the side: where the embedding page has them, or in a column of their own. */
export function WorkbenchSideTabs({ sideTabs }: { sideTabs: SideTabs | undefined }) {
  const { features } = useWorkbench();
  const { targets, presence } = useSessionSnapshot();
  const hidden = useSideTabsHidden();
  if (!useTabsOnSide() || !features.tabs) {
    return null;
  }
  if (sideTabs !== undefined) {
    // Nothing before the session told its tabs, which it does before who is in it: the page
    // may have them from elsewhere to show until then.
    const told = targets.length > 0 || presence !== undefined;
    return sideTabs.into === null || !told
      ? null
      : createPortal(
          <BrowserTabList adds={false} onDrag={sideTabs.onDrag} onDrop={sideTabs.onDrop} />,
          sideTabs.into,
        );
  }
  return (
    <aside
      data-workbench-side-tabs=""
      data-hidden={hidden ? "" : undefined}
      aria-label="Tabs"
      inert={hidden}
      className="aperture:flex aperture:w-60 aperture:shrink-0 aperture:justify-end aperture:overflow-hidden aperture:transition-[width] aperture:duration-200 aperture:ease-out aperture:data-hidden:w-0"
    >
      {/* As wide as ever while the column narrows: it slides out, and its tabs do not shrink. */}
      <div className="aperture:w-60 aperture:shrink-0 aperture:overflow-y-auto aperture:border-r aperture:bg-muted/35 aperture:p-1.5">
        <BrowserTabList />
      </div>
    </aside>
  );
}

/** Chooses between the strip on top and the list on the side. */
export function TabsOnSideItem() {
  const { features } = useWorkbench();
  const side = useTabsOnSide();
  return features.tabs ? (
    <DropdownMenuCheckboxItem
      data-browser-menu-side-tabs=""
      checked={side}
      // The menu's own place changes with it.
      closeOnClick
      onCheckedChange={setTabsOnSide}
    >
      <Columns2 />
      Tabs on the side
    </DropdownMenuCheckboxItem>
  ) : null;
}
