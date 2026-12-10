import { Button } from "@aperture-browser/ui/components/button";
import { Tabs, TabsList, TabsTrigger } from "@aperture-browser/ui/components/tabs";
import { Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { useAccountTabs, useOwnSettingsOffered } from "#/features/auth/account-tabs.ts";
import { AccountSettingsDialog } from "#/features/settings/level-settings-dialogs.tsx";

/**
 * What is the account's own, whoever's workspace is shown: how it signs in and what acts
 * for it. Each kind is a tab with an address of its own, and holds one list at most. Its
 * settings open over it.
 */
export function AccountPage() {
  const tabs = useAccountTabs();
  const settings = useOwnSettingsOffered();
  const [setting, setSetting] = useState(false);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const shown = tabs.find((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`));

  return (
    <div className="aperture:flex aperture:h-full aperture:min-h-0 aperture:min-w-0 aperture:flex-col">
      {/* Whoever is offered none of it is told so by what the address shows. */}
      <div
        className={
          tabs.length === 0 && !settings
            ? "aperture:hidden"
            : "aperture:flex aperture:shrink-0 aperture:items-center aperture:gap-2 aperture:border-b aperture:px-3"
        }
      >
        <Tabs value={shown?.id ?? null} className="aperture:min-w-0 aperture:flex-1">
          <TabsList variant="line" className="aperture:h-10! aperture:max-w-full aperture:p-0">
            {tabs.map((tab) => (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                nativeButton={false}
                data-console-account-tab={tab.id}
                className="aperture:flex-none aperture:px-2.5 aperture:group-data-horizontal/tabs:after:bottom-0"
                render={<Link to={tab.to} />}
              >
                {tab.title}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {settings ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              data-console-account-settings
              onClick={() => setSetting(true)}
            >
              <SlidersHorizontal />
              Settings
            </Button>
            <AccountSettingsDialog open={setting} onOpenChange={setSetting} />
          </>
        ) : null}
      </div>
      <div className="aperture:relative aperture:min-h-0 aperture:flex-1">
        <Outlet />
      </div>
    </div>
  );
}

/** The first of the tabs whoever is signed in is offered, for the bare address of the page. */
export function AccountHome() {
  const [first] = useAccountTabs();
  const settings = useOwnSettingsOffered();
  if (first !== undefined) {
    return <Navigate to={first.to} replace />;
  }
  // Their settings, above, may be all of it there is for them.
  return settings ? null : (
    <p
      data-console-not-allowed="account"
      className="aperture:px-4 aperture:py-16 aperture:text-center aperture:text-sm aperture:text-muted-foreground"
    >
      This token is not for this page.
    </p>
  );
}
