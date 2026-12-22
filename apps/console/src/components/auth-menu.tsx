import { Avatar, AvatarFallback } from "@aperture-browser/ui/components/avatar";
import { Button } from "@aperture-browser/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@aperture-browser/ui/components/dropdown-menu";
import { useSidebar } from "@aperture-browser/ui/components/sidebar";
import { cn } from "@aperture-browser/ui/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@aperture-browser/ui/components/tooltip";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronsUpDown, LogOut } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "#/components/confirm-dialog.tsx";
import { themeOptions, useThemeMode } from "#/components/theme-mode.ts";
import { VersionLabel } from "#/features/about/version-label.tsx";
import { useAccess } from "#/features/auth/access.ts";
import { useAccountItems } from "#/features/auth/account-sidebar-group.tsx";
import { useAccountQuery } from "#/features/auth/auth.queries.ts";
import { useCloseDrawer } from "#/lib/drawer.ts";
import { type NavItem, primaryNavItems } from "#/lib/navigation.ts";
import { forget } from "#/lib/api.ts";
import { signOut as endSignIn } from "#/lib/identity.ts";
import { tellSigned } from "#/lib/sign.ts";
import { keepToken } from "#/lib/token.ts";

const initials = (name: string) => {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  const letters =
    parts.length > 1 ? `${parts[0]?.[0] ?? ""}${parts.at(-1)?.[0] ?? ""}` : name.slice(0, 2);
  return letters.toUpperCase() || "?";
};

/** The console's pages, for a menu in place of the sidebar's groups of them. */
function PageItems() {
  const access = useAccess();
  const own = useAccountItems();
  const admin = access.may("admin");
  const groups: ReadonlyArray<readonly [label: string, items: ReadonlyArray<NavItem>]> = [
    ["Workspace", primaryNavItems.filter((item) => item.group === "workspace")],
    ["Account", own],
    ["Administration", admin ? primaryNavItems.filter((item) => item.group === "admin") : []],
  ];
  return groups.map(([label, all]) => {
    const items = all.filter((item) => access.offers(item));
    return items.length === 0 ? null : (
      <DropdownMenuGroup key={label}>
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        {items.map((item) => (
          <DropdownMenuItem key={item.to} render={<Link to={item.to} />}>
            <item.icon />
            {item.title}
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
    );
  });
}

/**
 * Who is signed in, and the way out. `compact` is one line that opens all the sidebar has
 * besides the sessions: the pages, the theme, the version and the way out.
 */
export function AuthMenu({ icons, compact = false }: { icons: boolean; compact?: boolean }) {
  const account = useAccountQuery();
  const queries = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const name = account.data?.name ?? "Account";
  const closeDrawer = useCloseDrawer();
  const access = useAccess();
  const { state, isMobile } = useSidebar();
  /** Whether the sidebar is drawn in to its icons, where it does that. */
  const narrow = icons && state === "collapsed" && !isMobile;
  const { mode, changeMode } = useThemeMode();

  const signOut = () => {
    void Promise.allSettled([forget(), endSignIn()]).then(() => {
      keepToken(undefined);
      tellSigned("out");
      queries.clear();
      // Whoever comes next starts from the way in, with nothing of this account's left.
      location.assign("/");
    });
  };

  const avatar = (
    <Avatar className={cn("aperture:rounded-lg", compact ? "aperture:size-6" : "aperture:size-8")}>
      <AvatarFallback
        className={cn(
          "aperture:rounded-lg",
          compact ? "aperture:text-[0.625rem]" : "aperture:text-xs",
        )}
      >
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  );

  return (
    <div className="aperture:flex aperture:items-center aperture:gap-2 aperture:rounded-lg aperture:p-1 aperture:group-data-[collapsible=icon]:p-0">
      {narrow || compact ? (
        // Drawn in to its icons, the sidebar has no room for the theme and the way out:
        // they open from who is signed in.
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                aria-label={`${name}: theme and sign out`}
                data-console-account-menu
                className={cn(
                  "aperture:rounded-lg aperture:outline-none aperture:focus-visible:ring-3 aperture:focus-visible:ring-ring/50",
                  compact &&
                    "aperture:flex aperture:h-8 aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:gap-2 aperture:px-1 aperture:text-left aperture:text-sm aperture:hover:bg-sidebar-accent",
                )}
              />
            }
          >
            {avatar}
            {compact ? (
              <>
                <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate">{name}</span>
                <ChevronsUpDown className="aperture:size-4 aperture:shrink-0 aperture:opacity-60" />
              </>
            ) : null}
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={compact ? "top" : "right"}
            align={compact ? "start" : "end"}
            className={cn(
              "aperture:w-auto",
              compact ? "aperture:min-w-(--anchor-width)" : "aperture:min-w-44",
            )}
          >
            {compact ? (
              <PageItems />
            ) : (
              <DropdownMenuGroup>
                <DropdownMenuLabel>{name}</DropdownMenuLabel>
              </DropdownMenuGroup>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Theme</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={mode} onValueChange={changeMode}>
                {themeOptions.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value}>
                    <option.icon />
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              data-console-sign-out
              onClick={() => setConfirming(true)}
            >
              <LogOut />
              Sign out
            </DropdownMenuItem>
            {compact ? (
              <div className="aperture:px-0 aperture:py-1">
                <VersionLabel />
              </div>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        avatar
      )}
      {compact ? null : (
        <>
          <span
            data-sidebar-collapse-label
            className="aperture:grid aperture:min-w-0 aperture:flex-1"
          >
            <span className="aperture:truncate aperture:text-sm aperture:font-medium">{name}</span>
            <span className="aperture:truncate aperture:text-xs aperture:text-sidebar-foreground/60">
              {/* What they may do here: an admin's token that is not for that makes no admin. */}
              {access.may("admin")
                ? "Admin"
                : account.data?.kind === "service"
                  ? "Service account"
                  : "Member"}
            </span>
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Sign out"
                  data-console-sign-out
                  onClick={() => {
                    closeDrawer();
                    setConfirming(true);
                  }}
                  className="aperture:group-data-[collapsible=icon]:hidden"
                />
              }
            >
              <LogOut />
            </TooltipTrigger>
            <TooltipContent side="top">Sign out</TooltipContent>
          </Tooltip>
        </>
      )}
      <ConfirmDialog
        open={confirming}
        title="Sign out?"
        description="This browser forgets who was signed in."
        confirmLabel="Sign out"
        onOpenChange={setConfirming}
        onConfirm={signOut}
      />
    </div>
  );
}
