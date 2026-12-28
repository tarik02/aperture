import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@aperture-browser/ui/components/breadcrumb";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@aperture-browser/ui/components/sidebar";
import { useStored } from "@aperture-browser/ui/hooks/use-stored";
import { cn } from "@aperture-browser/ui/utils";
import { useTabsOnSide } from "@aperture-browser/session-react";
import { Link, useRouterState } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { Fragment, useCallback, useState } from "react";
import { AppSidebar } from "#/components/app-sidebar.tsx";
import { KeepByDragging } from "#/features/at-hand/keep-by-dragging.tsx";
import { CommandPalette } from "#/features/command/command-palette.tsx";
import { SideTabsElement, SideTabsInto } from "#/features/session/side-tabs.ts";
import { SidebarGoesAway } from "#/components/sidebar-goes-away.tsx";
import { PageCrumb } from "#/components/page-crumb.tsx";
import { PageHeaderActionsTarget } from "#/components/page-header-actions.tsx";
import { WindowTitlebar } from "#/components/window-titlebar.tsx";
import { useDocumentTitle } from "#/lib/document-title.ts";
import { resolveNavItem } from "#/lib/navigation.ts";

type AppShellProps = {
  /** A page gets the title bar; the workbench brings its own and only shares the sidebar. */
  layout: "page" | "workbench";
  children: React.ReactNode;
};

/** As tall as the window and no taller: what is inside scrolls, and fills what it does not. */
// Less what the on-screen keyboard covers, where the browser does not take that off itself.
// No taller for `100svh` either: iOS keeps that the whole screen's height under its keyboard.
const FILLS = "aperture:h-[calc(100dvh-var(--keyboard-inset,0px))] aperture:min-h-0";

/**
 * Clear of what a phone's screen has at its edges, where the page is laid out under them.
 * The workbench keeps its foot clear itself: a phone's picture goes on under it.
 */
const INSET =
  "aperture:h-full aperture:min-h-0 aperture:overflow-hidden aperture:pr-[env(safe-area-inset-right)] aperture:pl-[env(safe-area-inset-left)]";

const TITLE =
  "aperture:min-w-0 aperture:shrink-0 aperture:truncate aperture:pr-2 aperture:text-sm aperture:font-semibold aperture:max-sm:shrink";

const sameCrumb = (
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
) =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((part, index) => part === right[index]));

const isBoolean = Schema.is(Schema.Boolean);

/**
 * The sidebar beside a session: out of the way until it is asked for, and there to stay
 * while it has the session's tabs, until it is put away.
 */
function WorkbenchShell({ children }: { children: React.ReactNode }) {
  const side = useTabsOnSide();
  const [stays, setStays] = useStored("aperture.console.side-tabs-open", true, isBoolean);
  const [asked, setAsked] = useState(false);
  const [into, setInto] = useState<HTMLElement | null>(null);
  return (
    <SidebarProvider
      open={side ? stays : asked}
      onOpenChange={side ? setStays : setAsked}
      className={FILLS}
    >
      {side ? null : <SidebarGoesAway />}
      <CommandPalette />
      {/* Around both: the workbench's tabs are dragged into the sidebar as its own rows are. */}
      <KeepByDragging>
        <SideTabsInto.Provider value={setInto}>
          <AppSidebar collapsible="offcanvas" />
        </SideTabsInto.Provider>
        <SidebarInset className={cn(INSET, "aperture:pt-[env(safe-area-inset-top)]")}>
          <WindowTitlebar />
          <SideTabsElement.Provider value={into}>{children}</SideTabsElement.Provider>
        </SidebarInset>
      </KeepByDragging>
    </SidebarProvider>
  );
}

export function AppShell({ layout, children }: AppShellProps) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  const [crumbs, setCrumbs] = useState<ReadonlyArray<string>>();
  const setCrumb = useCallback(
    (next: ReadonlyArray<string> | undefined) =>
      setCrumbs((before) => (sameCrumb(before, next) ? before : next)),
    [],
  );
  const crumb = crumbs?.join(" · ");
  const item = resolveNavItem(pathname);
  const page = item?.title ?? "Sessions";
  // The workbench names the tab itself, after what its session shows.
  useDocumentTitle(layout === "page" ? (crumb ?? page) : undefined, layout === "page");

  if (layout === "workbench") {
    return <WorkbenchShell key="workbench">{children}</WorkbenchShell>;
  }

  return (
    <SidebarProvider key="page" className={FILLS}>
      <KeepByDragging>
        <AppSidebar collapsible="icon" />
      </KeepByDragging>
      <CommandPalette />
      <SidebarInset className={cn(INSET, "aperture:pb-[env(safe-area-inset-bottom)]")}>
        <header
          data-app-titlebar=""
          className="aperture:flex aperture:h-[calc(3rem+env(safe-area-inset-top))] aperture:shrink-0 aperture:items-center aperture:gap-2 aperture:border-b aperture:px-3 aperture:pt-[env(safe-area-inset-top)] aperture:max-sm:gap-1 aperture:max-sm:px-2"
        >
          <SidebarTrigger className="aperture:-ml-1" />
          {crumb === undefined || item === undefined ? (
            <h1 className={TITLE}>{page}</h1>
          ) : (
            <Breadcrumb className={TITLE}>
              <h1 className="aperture:sr-only">{crumb}</h1>
              <BreadcrumbList className="aperture:flex-nowrap aperture:gap-1.5">
                {/* A phone's bar has room for whose page it is, and the menu leads back. */}
                <BreadcrumbItem className="aperture:max-sm:hidden">
                  <BreadcrumbLink
                    data-console-crumb-back
                    className="aperture:font-normal"
                    render={<Link to={item.to} />}
                  >
                    {page}
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator className="aperture:max-sm:hidden" />
                {crumbs?.slice(0, -1).map((one) => (
                  <Fragment key={one}>
                    <BreadcrumbItem className="aperture:min-w-0 aperture:max-sm:hidden">
                      <span className="aperture:truncate">{one}</span>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator className="aperture:max-sm:hidden" />
                  </Fragment>
                ))}
                <BreadcrumbItem className="aperture:min-w-0">
                  <BreadcrumbPage
                    data-console-crumb
                    className="aperture:truncate aperture:font-semibold"
                  >
                    {/* A phone's bar has room for the last alone: whose it is goes with it. */}
                    {crumbs !== undefined && crumbs.length > 1 ? (
                      <>
                        <span className="aperture:sm:hidden">{crumb}</span>
                        <span className="aperture:max-sm:hidden">{crumbs.at(-1)}</span>
                      </>
                    ) : (
                      crumb
                    )}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          )}
          <div
            ref={setHeaderActions}
            className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:justify-end aperture:gap-2 aperture:max-sm:min-w-min aperture:max-sm:gap-1"
          />
        </header>
        <div className="aperture:relative aperture:min-h-0 aperture:flex-1">
          <PageCrumb.Provider value={setCrumb}>
            <PageHeaderActionsTarget.Provider value={headerActions}>
              {children}
            </PageHeaderActionsTarget.Provider>
          </PageCrumb.Provider>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
