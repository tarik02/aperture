import { useState, type ReactNode } from "react";
import { TooltipProvider } from "@aperture-browser/ui/components/tooltip";
import { useMediaQuery } from "@aperture-browser/ui/hooks/use-media-query";
import { PortalContainerProvider } from "@aperture-browser/ui/portal";
import { cn } from "@aperture-browser/ui/utils";
import type { ApertureTheme } from "@aperture-browser/workbench-core";

export type { ApertureTheme };

export interface ApertureUIRootProps {
  readonly theme?: ApertureTheme;
  readonly className?: string;
  readonly children?: ReactNode;
}

export function ApertureUIRoot({ theme = "system", className, children }: ApertureUIRootProps) {
  const [popups, setPopups] = useState<HTMLDivElement | null>(null);
  const dark = useDarkTheme(theme);

  return (
    <div
      className={cn(
        "aperture-root aperture:relative aperture:h-full aperture:w-full",
        dark && "aperture-dark",
        className,
      )}
    >
      {popups ? (
        <PortalContainerProvider container={popups}>
          <TooltipProvider>{children}</TooltipProvider>
        </PortalContainerProvider>
      ) : null}
      {/* As wide as the window and still: were it to move with the root, as when a sidebar
          beside it closes, what is open would go along and leave its button behind. */}
      <div
        ref={setPopups}
        data-aperture-popups=""
        className="aperture:fixed aperture:top-0 aperture:left-0 aperture:z-50 aperture:h-0 aperture:w-full"
      />
    </div>
  );
}

function useDarkTheme(theme: ApertureTheme): boolean {
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  return theme === "dark" || (theme === "system" && systemDark);
}
