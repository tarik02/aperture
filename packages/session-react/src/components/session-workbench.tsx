import { useEffect, useEffectEvent, useMemo, type Ref, type ReactNode } from "react";
import { cn } from "@aperture-browser/ui/utils";
import { resolveContributions, type WorkbenchContributions } from "../workbench/contributions.ts";
import {
  useWorkbench,
  WorkbenchProvider,
  type WorkbenchProviderProps,
} from "../workbench/context.tsx";
import { workbenchContributions } from "../workbench/own.ts";
import { useBrowserShortcuts } from "./browser-shortcuts.ts";
import { WorkbenchTitlebar, WorkbenchToolbar } from "./browser-toolbar.tsx";
import { BrowserDevTools } from "./browser-devtools.tsx";
import { type SideTabs, WorkbenchSideTabs } from "./browser-tab-list.tsx";
import { BrowserViewport } from "./browser-viewport.tsx";
import { KeptGallery } from "./kept-gallery.tsx";
import { PageMenu } from "./page-menu.tsx";
import { PhoneWorkbench } from "./phone-bar.tsx";
import { usePhone } from "../hooks/use-media.ts";
import { useSessionSnapshot } from "../session.tsx";

export interface SessionWorkbenchProps extends Omit<
  WorkbenchProviderProps,
  "contributions" | "children"
> {
  /**
   * More for the workbench's slots, each in place of the workbench's own of the same id;
   * or a function of the workbench's own that gives all there are to be.
   */
  readonly contributions?: WorkbenchContributions | undefined;
  /** Called once the viewport has drawn a frame or tile, or the connection closes. */
  readonly onDrawn?: (() => void) | undefined;
  /**
   * Where the page lists the tabs while they are on the side; in a column of the
   * workbench's own, without.
   */
  readonly sideTabs?: SideTabs | undefined;
  /**
   * Another arrangement of the workbench's parts, in place of the usual one: the title
   * bar, the toolbar, the picture and the page's menu.
   */
  readonly children?: ReactNode;
}

/**
 * One session as a browser to work in: the tab strip with the session's members, the
 * toolbar with its menus, the picture, and the menu of a right click in it.
 */
export function SessionWorkbench({
  contributions,
  onDrawn,
  sideTabs,
  children,
  ...provider
}: SessionWorkbenchProps) {
  const resolved = useMemo(
    () => resolveContributions(workbenchContributions, contributions),
    [contributions],
  );
  useNotifyDrawn(onDrawn);

  return (
    <WorkbenchProvider {...provider} contributions={resolved}>
      <SessionWorkbenchFrame>
        {children ?? <WorkbenchParts sideTabs={sideTabs} />}
      </SessionWorkbenchFrame>
    </WorkbenchProvider>
  );
}

function useNotifyDrawn(onDrawn: (() => void) | undefined) {
  const snapshot = useSessionSnapshot();
  const ready = snapshot.drawn !== null || snapshot.connection.state === "closed";
  const notify = useEffectEvent(() => onDrawn?.());

  useEffect(() => {
    if (ready) {
      notify();
    }
  }, [ready]);
}

function SessionWorkbenchFrame({ children }: { readonly children: ReactNode }) {
  const frame = useBrowserShortcuts();
  return <WorkbenchFrame ref={frame}>{children}</WorkbenchFrame>;
}

/**
 * The box the workbench's parts stand in, one below the other. Its foot is kept clear of
 * what a screen has at its edge there, where the page is laid out under it: a phone's
 * picture is not, and goes on under it, with its bar kept clear of it instead.
 */
export function WorkbenchFrame({
  children,
  ref: frame,
}: {
  readonly children?: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
}) {
  const phone = usePhone();
  return (
    <div
      data-session-workbench=""
      ref={frame}
      className={cn(
        "aperture:flex aperture:h-full aperture:min-h-0 aperture:min-w-0 aperture:flex-1 aperture:flex-col aperture:overflow-hidden aperture:bg-background",
        !phone && "aperture:pb-[env(safe-area-inset-bottom)]",
      )}
    >
      {children}
    </div>
  );
}

function WorkbenchParts({ sideTabs }: { readonly sideTabs: SideTabs | undefined }) {
  const { features } = useWorkbench();
  const phone = usePhone();
  if (phone) {
    return <PhoneWorkbench />;
  }
  return (
    <>
      <div className="aperture:flex aperture:min-h-0 aperture:min-w-0 aperture:flex-1">
        <WorkbenchSideTabs sideTabs={sideTabs} />
        <div className="aperture:flex aperture:min-h-0 aperture:min-w-0 aperture:flex-1 aperture:flex-col">
          <WorkbenchTitlebar />
          <WorkbenchToolbar hidesSideTabs={sideTabs === undefined} />
          <BrowserDevTools>
            <BrowserViewport />
          </BrowserDevTools>
        </div>
      </div>
      {features.pageMenu ? <PageMenu /> : null}
      {features.recordings ? <KeptGallery /> : null}
    </>
  );
}
