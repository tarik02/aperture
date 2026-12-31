import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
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
import { useSession, useSessionSnapshot, useWatchedTarget } from "@aperture-browser/workbench-core";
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

// Firefox briefly withdraws a target while separating two tabs into their own windows.
function KeepInspector({
  present,
  children,
}: {
  readonly present: boolean;
  readonly children: ReactNode;
}) {
  const [kept, keep] = useState(present);
  useLayoutEffect(() => {
    if (present) {
      keep(true);
      return;
    }
    if (kept) {
      const timer = setTimeout(() => keep(false), 8000);
      return () => clearTimeout(timer);
    }
  }, [present, kept]);
  return present || kept ? children : null;
}

/** The picture beside the watched tab's inspector, docked below or on either side. */
export function BrowserDevTools({ children }: { readonly children: ReactNode }) {
  const { features, devtools, inspectors, setDevtools } = useWorkbench();
  const session = useSession();
  const target = useWatchedTarget();
  const { connection, targets } = useSessionSnapshot();
  const visible = features.devtools && devtools.open;
  const side = devtools.dock !== "bottom";
  const left = devtools.dock === "left";
  const inspector = usePanelRef();
  const active = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    if (!visible) {
      return;
    }
    const close = (event: MessageEvent<unknown>) => {
      const frame = active.current;
      if (
        event.data === "aperture:close-inspector" &&
        frame !== null &&
        event.source === frame.contentWindow &&
        event.origin === new URL(frame.src).origin
      ) {
        setDevtools({ ...devtools, open: false });
        session.focus();
      }
    };
    window.addEventListener("message", close);
    return () => window.removeEventListener("message", close);
  }, [visible, devtools, setDevtools, session]);
  // Refresh the library's pane order without remounting the iframe documents.
  const groupId = `${useId()}-${devtools.dock}`;
  useLayoutEffect(() => {
    if (visible) {
      inspector.current?.expand();
    } else {
      inspector.current?.collapse();
    }
  }, [visible, inspector, groupId]);
  const opened =
    features.devtools && connection.state === "open"
      ? [...inspectors].filter(([, state]) => state.open)
      : [];
  // Moving an iframe's ancestors reloads its document; dock sides change CSS order only.
  return (
    <Group
      id={groupId}
      orientation={side ? "horizontal" : "vertical"}
      className={cn(
        "aperture:min-h-0 aperture:min-w-0 aperture:flex-1",
        left && "aperture:flex-row-reverse!",
      )}
    >
      <Panel id="page" defaultSize="60%" minSize="20%" className="aperture:flex aperture:flex-col">
        {children}
      </Panel>
      <Separator
        aria-label="Resize DevTools"
        disabled={!visible}
        className={cn(
          "aperture:shrink-0 aperture:bg-border aperture:focus-visible:bg-ring",
          !visible ? "aperture:hidden" : side ? "aperture:w-1" : "aperture:h-1",
        )}
      />
      <Panel
        id="devtools"
        panelRef={inspector}
        collapsible
        defaultSize="40%"
        minSize="20%"
        className="aperture:flex aperture:flex-col aperture:bg-background"
      >
        {opened.map(([id]) => (
          <KeepInspector key={id} present={targets.some((one) => one.id === id)}>
            <iframe
              ref={id === target?.id ? active : null}
              src={session.devtoolsUrl(id)}
              title="Browser DevTools"
              data-devtools-target={id}
              hidden={!visible || id !== target?.id}
              referrerPolicy="no-referrer"
              allow="clipboard-read; clipboard-write"
              className="aperture:min-h-0 aperture:w-full aperture:flex-1 aperture:border-0"
            />
          </KeepInspector>
        ))}
      </Panel>
    </Group>
  );
}
