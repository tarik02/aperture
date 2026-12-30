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
import { useFork } from "@aperture-browser/ui/hooks/use-effect";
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
  const { features, devtools, inspectors, setDevtools } = useWorkbench();
  const session = useSession();
  const target = useWatchedTarget();
  const { connection, targets, features: access } = useSessionSnapshot();
  const visible = features.devtools && devtools.open;
  const side = devtools.dock !== "bottom";
  const left = devtools.dock === "left";
  const inspector = usePanelRef();
  const active = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    if (!visible || access.inspector !== "webkit") {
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
  }, [visible, access.inspector, devtools, setDevtools, session]);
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
      ? targets.filter((one) => inspectors.get(one.id)?.open)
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
        {opened.map((one) =>
          access.inspector === "firefox" ? (
            <FirefoxToolbox
              key={one.id}
              tab={one.tab}
              id={one.id}
              hidden={!visible || one.id !== target?.id}
            />
          ) : (
            <iframe
              key={one.id}
              ref={one.id === target?.id ? active : null}
              src={session.devtoolsUrl(one.id)}
              title="Browser DevTools"
              data-devtools-target={one.id}
              hidden={!visible || one.id !== target?.id}
              referrerPolicy="no-referrer"
              allow="clipboard-read; clipboard-write"
              className="aperture:min-h-0 aperture:w-full aperture:flex-1 aperture:border-0"
            />
          ),
        )}
      </Panel>
    </Group>
  );
}

function FirefoxToolbox({
  tab,
  id,
  hidden,
}: {
  readonly tab: number;
  readonly id: string;
  readonly hidden: boolean;
}) {
  const session = useSession();
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState<"opening" | "shown" | "closed">("opening");
  useFork(() => {
    if (!stage.current || !video.current || !canvas.current || !keys.current) {
      return undefined;
    }
    return session.effect.attachToolbox(
      tab,
      { stage: stage.current, video: video.current, canvas: canvas.current, keys: keys.current },
      setStatus,
    );
  }, [session, tab]);
  return (
    <div
      ref={stage}
      data-devtools-target={id}
      hidden={hidden}
      className="aperture:relative aperture:min-h-0 aperture:min-w-0 aperture:flex-1 aperture:overflow-hidden"
    >
      <video ref={video} hidden muted />
      <canvas
        ref={canvas}
        aria-label="Firefox Developer Tools"
        className="aperture:absolute aperture:inset-0 aperture:size-full aperture:touch-none aperture:object-contain"
      />
      <textarea
        ref={keys}
        data-toolbox-keys=""
        aria-label="Keyboard of Firefox Developer Tools"
        className="aperture:absolute aperture:top-0 aperture:left-0 aperture:size-px aperture:resize-none aperture:opacity-0"
        autoCorrect="off"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      {status !== "shown" && (
        <div
          role="status"
          className="aperture:absolute aperture:inset-0 aperture:grid aperture:place-items-center aperture:text-sm aperture:text-muted-foreground"
        >
          {status === "opening"
            ? "Opening Firefox Developer Tools…"
            : "Firefox Developer Tools disconnected. Close and reopen to retry."}
        </div>
      )}
    </div>
  );
}
