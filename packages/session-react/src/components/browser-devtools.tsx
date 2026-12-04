import { useState, type ReactNode } from "react";
import { Columns2, PanelBottom, Wrench, X } from "lucide-react";
import { Button } from "@aperture-browser/ui/components/button";
import { DropdownMenuItem } from "@aperture-browser/ui/components/dropdown-menu";
import { cn } from "@aperture-browser/ui/utils";
import { useSession, useSessionSnapshot, useWatchedTarget } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";

export function DevToolsItem() {
  const { features, devtools, setDevtools } = useWorkbench();
  const target = useWatchedTarget();
  if (!features.devtools) {
    return null;
  }
  return (
    <DropdownMenuItem
      disabled={target === undefined}
      onClick={() => setDevtools(devtools === undefined ? "bottom" : undefined)}
    >
      <Wrench />
      {devtools === undefined ? "Open DevTools" : "Close DevTools"}
    </DropdownMenuItem>
  );
}

/** The picture beside the watched tab's inspector, docked below or to its right. */
export function BrowserDevTools({ children }: { readonly children: ReactNode }) {
  const { features, devtools, setDevtools } = useWorkbench();
  const session = useSession();
  const target = useWatchedTarget();
  const { connection } = useSessionSnapshot();
  const [size, setSize] = useState(40);
  const [dragging, setDragging] = useState(false);
  const visible = features.devtools && devtools !== undefined;
  const right = devtools === "right";
  const src =
    target === undefined || connection.state !== "open"
      ? undefined
      : session.devtoolsUrl(target.id);
  return (
    <div
      className={cn(
        "aperture:flex aperture:min-h-0 aperture:min-w-0 aperture:flex-1",
        !right && "aperture:flex-col",
      )}
    >
      <div className="aperture:relative aperture:flex aperture:min-h-0 aperture:min-w-0 aperture:flex-1 aperture:flex-col">
        {children}
      </div>
      {visible ? (
        <>
          <div
            role="separator"
            tabIndex={0}
            aria-label="Resize DevTools"
            aria-orientation={right ? "vertical" : "horizontal"}
            aria-valuenow={size}
            aria-valuemin={20}
            aria-valuemax={80}
            className={cn(
              "aperture:shrink-0 aperture:touch-none aperture:bg-border",
              right
                ? "aperture:w-1 aperture:cursor-col-resize"
                : "aperture:h-1 aperture:cursor-row-resize",
            )}
            onKeyDown={(event) => {
              const change =
                event.key === "ArrowLeft" || event.key === "ArrowUp"
                  ? 5
                  : event.key === "ArrowRight" || event.key === "ArrowDown"
                    ? -5
                    : 0;
              if (change !== 0) {
                event.preventDefault();
                setSize(Math.max(20, Math.min(80, size + change)));
              }
            }}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              setDragging(true);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
                return;
              }
              const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
              const share = right
                ? (bounds.right - event.clientX) / bounds.width
                : (bounds.bottom - event.clientY) / bounds.height;
              setSize(Math.max(20, Math.min(80, share * 100)));
            }}
            onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
            onLostPointerCapture={() => setDragging(false)}
          />
          <section
            aria-label="DevTools"
            className="aperture:flex aperture:min-h-0 aperture:min-w-0 aperture:flex-col aperture:bg-background"
            style={{ flex: `0 0 ${size}%` }}
          >
            <div className="aperture:flex aperture:shrink-0 aperture:items-center aperture:gap-1 aperture:border-b aperture:px-2 aperture:py-1">
              <span className="aperture:flex-1 aperture:text-xs">DevTools</span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Dock DevTools below"
                aria-pressed={!right}
                onClick={() => setDevtools("bottom")}
              >
                <PanelBottom />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Dock DevTools right"
                aria-pressed={right}
                onClick={() => setDevtools("right")}
              >
                <Columns2 />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Close DevTools"
                onClick={() => setDevtools(undefined)}
              >
                <X />
              </Button>
            </div>
            {src === undefined ? (
              <div className="aperture:flex aperture:flex-1 aperture:items-center aperture:justify-center aperture:text-sm aperture:text-muted-foreground">
                Select a connected tab to inspect it.
              </div>
            ) : (
              <iframe
                key={src}
                src={src}
                title="Browser DevTools"
                referrerPolicy="no-referrer"
                allow="clipboard-read; clipboard-write"
                className={cn(
                  "aperture:min-h-0 aperture:w-full aperture:flex-1 aperture:border-0",
                  dragging && "aperture:pointer-events-none",
                )}
              />
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
