import { useState, type ReactNode } from "react";
import { TooltipProvider } from "@aperture-browser/ui/components/tooltip";
import { useMediaQuery } from "@aperture-browser/ui/hooks/use-media-query";
import { PortalContainerProvider } from "@aperture-browser/ui/portal";
import { cn } from "@aperture-browser/ui/utils";

export type ApertureTheme = "light" | "dark" | "system";

export interface ApertureUIRootProps {
  readonly theme?: ApertureTheme;
  readonly className?: string;
  readonly children?: ReactNode;
}

export function ApertureUIRoot({ theme = "system", className, children }: ApertureUIRootProps) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const dark = useDarkTheme(theme);

  return (
    <div
      ref={setRoot}
      className={cn(
        "aperture-root aperture:relative aperture:h-full aperture:w-full",
        dark && "aperture-dark",
        className,
      )}
    >
      {root ? (
        <PortalContainerProvider container={root}>
          <TooltipProvider>{children}</TooltipProvider>
        </PortalContainerProvider>
      ) : null}
    </div>
  );
}

function useDarkTheme(theme: ApertureTheme): boolean {
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  return theme === "dark" || (theme === "system" && systemDark);
}
