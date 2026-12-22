import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@aperture-browser/ui/components/sidebar";
import { Button } from "@aperture-browser/ui/components/button";
import { AppWindow, Search, SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useCloseDrawer } from "#/lib/drawer.ts";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { ApertureMark } from "#/components/aperture-mark.tsx";
import { AuthMenu } from "#/components/auth-menu.tsx";
import { ThemeToggle } from "#/components/theme-toggle.tsx";
import { VersionLabel } from "#/features/about/version-label.tsx";
import { AccountSidebarGroup } from "#/features/auth/account-sidebar-group.tsx";
import { useAccess } from "#/features/auth/access.ts";
import { openPalette } from "#/features/command/command-palette.tsx";
import { InstanceSettingsDialog } from "#/features/settings/level-settings-dialogs.tsx";
import { RecentSessionsSidebarGroup } from "#/features/session/recent-sessions-sidebar-group.tsx";
import { SessionTree } from "#/features/session/session-tree.tsx";
import { WorkspaceSwitcher } from "#/features/workspace/workspace-switcher.tsx";
import { type NavItem, primaryNavItems, resolveNavItem } from "#/lib/navigation.ts";

const SEARCH_KEYS = navigator.platform.startsWith("Mac") ? "⌘K" : "Ctrl K";

/**
 * The app navigation. Collapsed off canvas, it slides out while the pointer rests on the left
 * edge, so a full-width page can still reach it.
 */
export function AppSidebar({ collapsible }: { collapsible: "icon" | "offcanvas" }) {
  const besideSession = collapsible === "offcanvas";
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const access = useAccess();
  const activeItem = resolveNavItem(pathname);
  const { isMobile } = useSidebar();
  const closeDrawer = useCloseDrawer();
  // Beside a session the room is for the sessions: all else is a line above and one below.
  const compact = besideSession && !isMobile;
  // Wherever the page went, the drawer is not left over it.
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        if (fromLocation?.pathname !== toLocation.pathname) {
          closeDrawer();
        }
      }),
    [router, closeDrawer],
  );

  return (
    <Sidebar collapsible={collapsible} peekOnHover={collapsible === "offcanvas"}>
      <SidebarHeader className={compact ? "aperture:py-0.5" : "aperture:gap-2"}>
        <div
          data-app-sidebar-titlebar=""
          className="aperture:flex aperture:h-10 aperture:items-center aperture:gap-2.5 aperture:group-data-[collapsible=icon]:gap-0"
        >
          <div
            data-sidebar-logo=""
            className="aperture:grid aperture:size-8 aperture:shrink-0 aperture:place-items-center aperture:rounded-lg aperture:bg-primary aperture:text-primary-foreground"
          >
            <ApertureMark />
          </div>
          <span data-sidebar-collapse-label className="aperture:grid aperture:min-w-0">
            <span className="aperture:truncate aperture:text-sm aperture:font-semibold">
              Aperture
            </span>
            {compact ? null : (
              <span className="aperture:truncate aperture:text-xs aperture:text-sidebar-foreground/60">
                {window.location.host}
              </span>
            )}
          </span>
          {compact ? (
            <div className="aperture:ml-auto aperture:flex">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="All sessions"
                title="All sessions"
                render={<Link to="/-/sessions" />}
              >
                <AppWindow />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Search"
                title={`Search (${SEARCH_KEYS})`}
                data-console-palette-open
                onClick={openPalette}
              >
                <Search />
              </Button>
            </div>
          ) : null}
          {isMobile ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close the menu"
              data-console-drawer-close
              className="aperture:ml-auto"
              onClick={closeDrawer}
            >
              <X />
            </Button>
          ) : null}
        </div>
        {compact ? null : <WorkspaceSwitcher />}
        {compact ? null : (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                data-console-palette-open
                tooltip="Search"
                className="aperture:text-sidebar-foreground/70"
                onClick={() => {
                  closeDrawer();
                  openPalette();
                }}
              >
                <Search />
                <span data-sidebar-collapse-label className="aperture:flex-1">
                  Search
                </span>
                <kbd
                  data-sidebar-collapse-label
                  className="aperture:rounded aperture:border aperture:px-1 aperture:font-sans aperture:text-[0.625rem] aperture:text-sidebar-foreground/60 aperture:pointer-coarse:hidden"
                >
                  {SEARCH_KEYS}
                </kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
      </SidebarHeader>
      <SidebarContent>
        {/* Beside a session the others come first; on a page, where to go in the console. */}
        {besideSession ? <SessionTree pathname={pathname} /> : null}
        {compact ? null : (
          <>
            <NavGroup
              label="Workspace"
              items={primaryNavItems.filter(
                (item) => item.group === "workspace" && access.offers(item),
              )}
              activeItem={activeItem}
            />
            <AccountSidebarGroup activeItem={activeItem} />
            {access.may("admin") ? (
              <NavGroup
                label="Administration"
                items={primaryNavItems.filter(
                  (item) => item.group === "admin" && access.offers(item),
                )}
                activeItem={activeItem}
              >
                <InstanceSettingsItem />
              </NavGroup>
            ) : null}
          </>
        )}
        <RecentSessionsSidebarGroup pathname={pathname} />
        {besideSession ? null : <SessionTree pathname={pathname} />}
      </SidebarContent>
      <SidebarFooter className={compact ? "aperture:p-1" : "aperture:gap-2"}>
        {compact ? null : <ThemeToggle />}
        <AuthMenu icons={collapsible === "icon"} compact={compact} />
        {compact ? null : <VersionLabel />}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function NavGroup({
  label,
  items,
  activeItem,
  children,
}: {
  label: string;
  items: NavItem[];
  activeItem: NavItem | undefined;
  children?: ReactNode;
}) {
  const closeDrawer = useCloseDrawer();
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => (
            <SidebarMenuItem key={item.title}>
              <SidebarMenuButton
                isActive={item === activeItem}
                render={<Link to={item.to} onClick={closeDrawer} />}
                tooltip={item.title}
              >
                <item.icon />
                <span data-sidebar-collapse-label>{item.title}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
          {children}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** The instance's settings, over whatever page is shown. */
function InstanceSettingsItem() {
  const [open, setOpen] = useState(false);
  const closeDrawer = useCloseDrawer();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-console-instance-settings
        tooltip="Settings"
        onClick={() => {
          closeDrawer();
          setOpen(true);
        }}
      >
        <SlidersHorizontal />
        <span data-sidebar-collapse-label>Settings</span>
      </SidebarMenuButton>
      <InstanceSettingsDialog open={open} onOpenChange={setOpen} />
    </SidebarMenuItem>
  );
}
