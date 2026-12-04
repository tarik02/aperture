import type { ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Wrench } from "lucide-react";
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@aperture-browser/ui/components/dropdown-menu";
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
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={target === undefined && devtools === undefined}>
        <Wrench />
        DevTools
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          aria-label="DevTools position"
          value={devtools ?? "closed"}
          onValueChange={(value) => {
            if (value === "bottom" || value === "right") {
              setDevtools(value);
            } else if (value === "closed") {
              setDevtools(undefined);
            }
          }}
        >
          <DropdownMenuRadioItem value="closed" closeOnClick>
            Closed
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="bottom" closeOnClick>
            Dock below
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="right" closeOnClick>
            Dock right
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The picture beside the watched tab's inspector, docked below or to its right. */
export function BrowserDevTools({ children }: { readonly children: ReactNode }) {
  const { features, devtools } = useWorkbench();
  const session = useSession();
  const target = useWatchedTarget();
  const { connection } = useSessionSnapshot();
  const visible = features.devtools && devtools !== undefined;
  const right = devtools === "right";
  const src =
    target === undefined || connection.state !== "open"
      ? undefined
      : session.devtoolsUrl(target.id);
  return (
    <Group
      orientation={right ? "horizontal" : "vertical"}
      className="aperture:min-h-0 aperture:min-w-0 aperture:flex-1"
    >
      <Panel id="page" defaultSize="60%" minSize="20%" className="aperture:flex aperture:flex-col">
        {children}
      </Panel>
      {visible ? (
        <>
          <Separator
            aria-label="Resize DevTools"
            className={cn(
              "aperture:shrink-0 aperture:bg-border aperture:focus-visible:bg-ring",
              right ? "aperture:w-1" : "aperture:h-1",
            )}
          />
          <Panel
            id="devtools"
            defaultSize="40%"
            minSize="20%"
            className="aperture:flex aperture:flex-col aperture:bg-background"
          >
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
                className="aperture:min-h-0 aperture:w-full aperture:flex-1 aperture:border-0"
              />
            )}
          </Panel>
        </>
      ) : null}
    </Group>
  );
}
