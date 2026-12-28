import { Fragment, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Target } from "@aperture-browser/session-client";
import type { Data, UniqueIdentifier } from "@dnd-kit/abstract";
import { DragDropProvider, useDragDropMonitor } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { Columns2, Plus } from "lucide-react";
import { DropdownMenuCheckboxItem } from "@aperture-browser/ui/components/dropdown-menu";
import { createHoverCardHandle, HoverCard } from "@aperture-browser/ui/components/hover-card";
import { useInputState } from "../hooks/use-actions.ts";
import { recordingRuns } from "../hooks/use-recordings.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { setTabsOnSide, useSideTabsHidden, useTabsOnSide } from "../tabs-placement.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { BrowserTab, TabPreview } from "./browser-tab-strip.tsx";

/** Where the embedding page has the tabs listed, and what they carry as they are dragged. */
export interface SideTabs {
  /** What the list is put into; none while that is not there. */
  readonly into: HTMLElement | null;
  /**
   * What a tab carries as it is dragged, for the page to take it. The tabs are then dragged
   * in the page's own `DragDropProvider` of `@dnd-kit/react`, which has to be around this and
   * to have a `DragOverlay`: here they stay as they are dragged, and where they were once one
   * is let go on something of the page.
   */
  readonly dragData?: ((target: Target, icon: string | undefined) => Data) | undefined;
}

interface BrowserTabListProps extends Pick<SideTabs, "dragData"> {
  /** Ends with the way to a new tab; without, whoever has the list has one of its own. */
  readonly adds?: boolean;
}

/**
 * Puts what is listed as sortable in another order as it is dragged: `move` is told what goes
 * before what, or to the end. The list is to be drawn with the key this answers.
 */
export function useOrderByDragging<One>(
  listed: ReadonlyArray<One>,
  idOf: (one: One) => UniqueIdentifier,
  move: (one: One, before: One | undefined) => void,
) {
  // How many of the drags something else took. Dragging moves what is listed at once, and it
  // is moved back only where that is given up: after one that was taken elsewhere, it is
  // drawn anew, in the order it has.
  const [taken, setTaken] = useState(0);
  useDragDropMonitor({
    onDragEnd: ({ canceled, operation: { source, target } }) => {
      const one = listed.find((other) => idOf(other) === source?.id);
      if (canceled || one === undefined || !isSortable(source)) {
        return;
      }
      if (target !== null && !isSortable(target)) {
        setTaken((before) => before + 1);
      } else if (source.initialIndex !== source.index) {
        move(one, listed.filter((other) => other !== one)[source.index]);
      }
    },
  });
  return taken;
}

/** The session's tabs one below the other, draggable to reorder. */
export function BrowserTabList(props: BrowserTabListProps) {
  const list = <TabList {...props} />;
  return props.dragData === undefined ? <DragDropProvider>{list}</DragDropProvider> : list;
}

function TabList({ dragData, adds = true }: BrowserTabListProps) {
  const session = useSession();
  const { targets, selected, presence, fileRequests } = useSessionSnapshot();
  const { features, recordings, targetFaviconUrl } = useWorkbench();
  const { open, changes } = useInputState();
  const [previewHandle] = useState(() => createHoverCardHandle<number>());
  const [dragging, setDragging] = useState(false);
  const suppressClick = useRef(false);
  const recorded = new Set(
    recordings.recordings.filter(recordingRuns).map((recording) => recording.tab),
  );
  const closePreview = useCallback(() => {
    if (previewHandle.isOpen) {
      previewHandle.close();
    }
  }, [previewHandle]);
  const drawn = useOrderByDragging(
    targets,
    ({ tab }) => tab,
    ({ tab }, before) => session.moveTab(tab, before?.tab),
  );
  useDragDropMonitor({
    onDragStart: () => {
      suppressClick.current = true;
      setDragging(true);
      closePreview();
    },
    onDragEnd: () => {
      setDragging(false);
      requestAnimationFrame(() => {
        suppressClick.current = false;
      });
    },
  });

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
      <Fragment key={drawn}>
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
            canReorder={open && changes && (targets.length > 1 || dragData !== undefined)}
            dragData={dragData?.(target, targetFaviconUrl(target))}
            previewHandle={previewHandle}
            onPreviewClose={closePreview}
          />
        ))}
      </Fragment>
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
      : createPortal(<BrowserTabList adds={false} dragData={sideTabs.dragData} />, sideTabs.into);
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
