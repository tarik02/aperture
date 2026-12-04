import type { ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Wrench, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@aperture-browser/ui/components/dropdown-menu";
import { cn } from "@aperture-browser/ui/utils";
import { useSession, useSessionSnapshot, useWatchedTarget } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { MenuButton } from "./menu-parts.tsx";

export function DevToolsItem() {
  const { features, devtools, setDevtools } = useWorkbench();
  const target = useWatchedTarget();
  if (!features.devtools || devtools.open) {
    return null;
  }
  return (
    <DropdownMenuItem
      disabled={target === undefined}
      onClick={() => setDevtools({ ...devtools, open: true })}
    >
      <Wrench />
      DevTools
    </DropdownMenuItem>
  );
}

/** An open inspector has its own menu beside the browser menu. */
export function DevToolsAction() {
  const { features, devtools, setDevtools } = useWorkbench();
  if (!features.devtools || !devtools.open) {
    return null;
  }
  return (
    <DropdownMenu>
      <MenuButton label="DevTools" variant="secondary" data-workbench-devtools="">
        <Wrench />
      </MenuButton>
      <DropdownMenuContent
        align="end"
        collisionAvoidance={{ side: "none", align: "shift" }}
        className="aperture:w-40"
      >
        <DropdownMenuRadioGroup
          aria-label="DevTools position"
          value={devtools.dock}
          onValueChange={(dock) => {
            if (dock === "bottom" || dock === "right" || dock === "left") {
              setDevtools({ ...devtools, dock });
            }
          }}
        >
          <DropdownMenuRadioItem value="bottom" closeOnClick>
            Below
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="right" closeOnClick>
            Right
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="left" closeOnClick>
            Left
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setDevtools({ ...devtools, open: false })}>
          <X />
          Close DevTools
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The picture beside the watched tab's inspector, docked below or on either side. */
export function BrowserDevTools({ children }: { readonly children: ReactNode }) {
  const { features, devtools } = useWorkbench();
  const session = useSession();
  const target = useWatchedTarget();
  const { connection } = useSessionSnapshot();
  const visible = features.devtools && devtools.open;
  const side = devtools.dock !== "bottom";
  const src =
    target === undefined || connection.state !== "open"
      ? undefined
      : session.devtoolsUrl(target.id);
  const page = (
    <Panel
      key="page"
      id="page"
      defaultSize="60%"
      minSize="20%"
      className="aperture:flex aperture:flex-col"
    >
      {children}
    </Panel>
  );
  const separator = (
    <Separator
      key="separator"
      aria-label="Resize DevTools"
      className={cn(
        "aperture:shrink-0 aperture:bg-border aperture:focus-visible:bg-ring",
        side ? "aperture:w-1" : "aperture:h-1",
      )}
    />
  );
  const inspector = (
    <Panel
      key="devtools"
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
  );
  const panels =
    devtools.dock === "left" ? [inspector, separator, page] : [page, separator, inspector];
  return (
    <Group
      orientation={side ? "horizontal" : "vertical"}
      className="aperture:min-h-0 aperture:min-w-0 aperture:flex-1"
    >
      {visible ? panels : page}
    </Group>
  );
}
