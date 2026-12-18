import { Search as SearchApi } from "@aperture-browser/control-api/client";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  commandScore,
} from "@aperture-browser/ui/components/command";
import { Spinner } from "@aperture-browser/ui/components/spinner";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useNavigate } from "@tanstack/react-router";
import {
  AppWindow,
  Bot,
  Building2,
  KeyRound,
  Layers,
  type LucideIcon,
  Plug,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  User,
  UserCog,
  Users,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useState, useSyncExternalStore } from "react";
import { themeOptions, useThemeMode } from "#/components/theme-mode.ts";
import { useAccess } from "#/features/auth/access.ts";
import {
  type AccountTab,
  useAccountTabs,
  useOwnSettingsOffered,
} from "#/features/auth/account-tabs.ts";
import {
  AccountSettingsDialog,
  InstanceSettingsDialog,
  WorkspaceSettingsDialog,
} from "#/features/settings/level-settings-dialogs.tsx";
import { type PaletteCommand, usePageCommands } from "#/features/command/page-commands.ts";
import { useOpenNewSession } from "#/features/session/session.mutations.ts";
import { selectWorkspace } from "#/features/workspace/selected-workspace.ts";
import {
  useSelectedWorkspace,
  useShownWorkspaces,
} from "#/features/workspace/workspace.queries.ts";
import { call } from "#/lib/api.ts";
import { copyId } from "#/lib/copy.ts";
import { primaryNavItems } from "#/lib/navigation.ts";

const find = (q: string) => call(SearchApi.find({ query: { q, limit: 30 } }));

type Hit = Awaited<ReturnType<typeof find>>["data"][number];

/** How long typing rests before what is typed is searched for. */
const RESTS_MS = 150;

const listeners = new Set<() => void>();
let open = false;

const setOpen = (next: boolean) => {
  open = next;
  for (const listener of listeners) {
    listener();
  }
};

/** Opens the command palette, from wherever. */
export const openPalette = () => setOpen(true);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const HITS: ReadonlyArray<{ kind: Hit["kind"]; heading: string; icon: LucideIcon }> = [
  { kind: "session", heading: "Sessions", icon: AppWindow },
  { kind: "snapshot", heading: "Snapshots", icon: Layers },
  { kind: "workspace", heading: "Workspaces", icon: Building2 },
  { kind: "person", heading: "People", icon: User },
  { kind: "service", heading: "Service accounts", icon: Bot },
];

const hitValue = (hit: Hit) => `hit:${hit.kind}:${hit.id}`;

const ACCOUNT_TAB_ICONS: Record<AccountTab["id"], LucideIcon> = {
  security: ShieldCheck,
  tokens: KeyRound,
  connections: Plug,
};

/** Whether a key goes into what it was pressed in: a field, a session's keyboard among them. */
const typedInto = (node: EventTarget) =>
  node instanceof HTMLElement &&
  (node.isContentEditable || node.matches("input, textarea, select"));

/**
 * Over whatever page is shown: what the page offers, what is done anywhere, and what is
 * found by name among the sessions, snapshots and workspaces the account is in, an admin's as
 * anyone's, and for an admin the people and service accounts they look after. `Mod+K` opens it.
 */
export function CommandPalette() {
  const shown = useSyncExternalStore(subscribe, () => open);
  const [typed, setTyped] = useState("");
  const [sought, setSought] = useState("");
  const [highlighted, setHighlighted] = useState("");
  const navigate = useNavigate();
  const access = useAccess();
  const pageCommands = usePageCommands();
  const openNew = useOpenNewSession();
  const selected = useSelectedWorkspace();
  const { joined } = useShownWorkspaces();
  const { mode, changeMode } = useThemeMode();

  const [dialog, setDialog] = useState<"instance" | "account" | "workspace" | null>(null);
  const accountTabs = useAccountTabs();
  const ownSettings = useOwnSettingsOffered();

  // Before the session's own listener, which would send it to the page.
  useHotkey("Mod+K", () => setOpen(!open), {
    ignoreInputs: false,
    capture: true,
    conflictBehavior: "allow",
  });
  // Where nothing is being typed into: not a field, and not a session, which takes it for
  // its page.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.defaultPrevented ||
        open ||
        event.composedPath().some(typedInto)
      ) {
        return;
      }
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  useEffect(() => {
    const rests = setTimeout(() => setSought(typed.trim()), RESTS_MS);
    return () => clearTimeout(rests);
  }, [typed]);

  const hits = useQuery({
    queryKey: ["search", sought],
    queryFn: () => find(sought),
    enabled: shown && sought.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const found = sought.length === 0 ? [] : (hits.data?.data ?? []);

  const close = () => setOpen(false);
  // Once it is gone, and not while it goes: what it showed stays as it was until then.
  const forget = () => {
    setTyped("");
    setSought("");
    setHighlighted("");
  };
  const run = (then: () => void) => () => {
    close();
    then();
  };

  const goTo: ReadonlyArray<PaletteCommand> = [
    ...primaryNavItems
      .filter((item) => access.offers(item))
      .map((item) => ({
        key: `go:${item.to}`,
        label: `Go to ${item.title}`,
        icon: item.icon,
        onSelect: () => void navigate({ to: item.to }),
      })),
    ...accountTabs.map((tab) => ({
      key: `go:${tab.to}`,
      label: `Go to ${tab.title}`,
      icon: ACCOUNT_TAB_ICONS[tab.id],
      keywords: ["account"],
      onSelect: () => void navigate({ to: tab.to }),
    })),
  ];
  const settingsCommands: ReadonlyArray<PaletteCommand> = [
    ...(ownSettings
      ? [
          {
            key: "settings:account",
            label: "My settings",
            icon: UserCog,
            keywords: ["settings", "preferences", "account", "defaults"],
            onSelect: () => setDialog("account"),
          },
        ]
      : []),
    ...(selected !== null && access.may("workspaces:read")
      ? [
          {
            key: "settings:workspace",
            label: `${selected.name} settings`,
            icon: Building2,
            keywords: ["settings", "workspace"],
            onSelect: () => setDialog("workspace"),
          },
        ]
      : []),
    ...(access.may("admin")
      ? [
          {
            key: "settings:instance",
            label: "Instance settings",
            icon: SlidersHorizontal,
            keywords: ["settings", "admin", "defaults"],
            onSelect: () => setDialog("instance"),
          },
        ]
      : []),
  ];
  const anywhere: ReadonlyArray<PaletteCommand> = access.makesSessionsIn(selected?.id ?? null)
    ? [
        {
          key: "new-session",
          label: "New session",
          icon: Plus,
          keywords: ["create", "start", "browser"],
          onSelect: () => void openNew(selected === null ? {} : { workspaceId: selected.id }),
        },
      ]
    : [];
  const workspaceCommands: ReadonlyArray<PaletteCommand> = [
    ...(selected === null
      ? []
      : [
          {
            key: "workspace:personal",
            label: "Switch to Personal",
            icon: User,
            keywords: ["workspace"],
            onSelect: () => selectWorkspace(null),
          },
        ]),
    ...joined
      .filter((workspace) => workspace.id !== selected?.id)
      .map((workspace) => ({
        key: `workspace:${workspace.id}`,
        label: `Switch to ${workspace.name}`,
        icon: Users,
        keywords: ["workspace"],
        onSelect: () => selectWorkspace(workspace.id),
      })),
  ];
  const themeCommands: ReadonlyArray<PaletteCommand> = themeOptions
    .filter((option) => option.value !== mode)
    .map((option) => ({
      key: `theme:${option.value}`,
      label: `Theme: ${option.label}`,
      icon: option.icon,
      keywords: ["appearance", "dark", "light", "mode"],
      onSelect: () => changeMode(option.value),
    }));

  const asked = typed.trim();
  // Each command with how near it is to what is typed, of 0 to 1, the nearest first; all of
  // them as they are where nothing is typed.
  const commandGroups = [
    ...pageCommands,
    { heading: "Actions", commands: anywhere },
    { heading: "Go to", commands: goTo },
    { heading: "Settings", commands: settingsCommands },
    { heading: "Workspace", commands: workspaceCommands },
    { heading: "Theme", commands: themeCommands },
  ].map((group) => {
    const scored = group.commands
      .map((command) => ({
        command,
        score:
          asked === ""
            ? 1
            : commandScore(command.label, asked, [...(command.keywords ?? []), group.heading]),
      }))
      .filter(({ score }) => score > 0)
      .toSorted((a, b) => b.score - a.score);
    return { heading: group.heading, scored };
  });

  const openHit = (hit: Hit) => {
    if (hit.kind === "session") {
      void navigate({ to: "/-/sessions/$sessionId", params: { sessionId: hit.id } });
    } else if (hit.kind === "snapshot") {
      selectWorkspace(hit.workspaceId);
      void navigate({ to: "/-/snapshots", search: { q: hit.id } });
    } else if (hit.kind === "workspace") {
      selectWorkspace(hit.id);
      void navigate({ to: "/-/sessions" });
    } else if (hit.kind === "person") {
      void navigate({ to: "/-/people", search: { open: hit.id } });
    } else {
      void navigate({
        to: "/-/service-accounts/$accountId/tokens",
        params: { accountId: hit.id },
      });
    }
  };

  /**
   * The groups shown: as they come where nothing is typed, and the one with the nearest
   * of what it has first otherwise, commands and what was found alike. The server's score
   * and the palette's own are both of 0 to 1, near enough to say which group goes first.
   */
  const ordered = [
    ...commandGroups
      .filter(({ scored }) => scored.length > 0)
      .map(({ heading, scored }) => ({
        best: scored[0]?.score ?? 0,
        element: (
          <CommandGroup key={heading} heading={heading}>
            {scored.map(({ command }) => (
              <CommandItem
                key={command.key}
                value={`command:${command.key}`}
                disabled={command.disabled === true}
                data-console-palette-command={command.key}
                onSelect={run(command.onSelect)}
              >
                <command.icon />
                {command.label}
              </CommandItem>
            ))}
          </CommandGroup>
        ),
      })),
    ...HITS.map(({ kind, heading, icon: Icon }) => {
      const ofKind = found.filter((hit) => hit.kind === kind);
      return {
        best: Math.max(0, ...ofKind.map((hit) => hit.score)),
        element:
          ofKind.length === 0 ? null : (
            <CommandGroup key={kind} heading={heading}>
              {ofKind.map((hit) => (
                <CommandItem
                  key={hitValue(hit)}
                  value={hitValue(hit)}
                  data-console-palette-hit={hit.id}
                  onSelect={run(() => openHit(hit))}
                >
                  <Icon />
                  <span className="aperture:min-w-0 aperture:truncate">{hit.title}</span>
                  {hit.detail === null ? null : (
                    <span className="aperture:min-w-0 aperture:truncate aperture:text-xs aperture:text-muted-foreground">
                      {hit.detail}
                    </span>
                  )}
                  <CommandShortcut className="aperture:font-mono aperture:tracking-normal">
                    {hit.id.slice(0, 8)}
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          ),
      };
    }).filter(({ element }) => element !== null),
  ].toSorted((a, b) => (asked === "" ? 0 : b.best - a.best));

  // What is found is copied rather than opened with Mod+Enter.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) {
      return;
    }
    const hit = found.find((one) => hitValue(one) === highlighted);
    if (hit !== undefined) {
      event.preventDefault();
      close();
      void copyId(hit.id);
    }
  };

  return (
    <>
      <CommandDialog
        open={shown}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        onOpenChangeComplete={(next) => (next ? undefined : forget())}
        title="Command palette"
        description="Find a page, a command, or a session, snapshot, workspace or account by name"
        commandProps={{
          shouldFilter: false,
          loop: true,
          value: highlighted,
          onValueChange: setHighlighted,
          onKeyDown,
        }}
      >
        <CommandInput
          value={typed}
          onValueChange={setTyped}
          placeholder="Search or type a command…"
          data-console-palette-input
        />
        <CommandList data-console-palette>
          <CommandEmpty>
            {hits.isFetching ? <Spinner className="aperture:mx-auto" /> : "Nothing found."}
          </CommandEmpty>
          {ordered.map((group) => group.element)}
        </CommandList>
        <div className="aperture:flex aperture:gap-3 aperture:border-t aperture:px-3 aperture:py-2 aperture:text-xs aperture:text-muted-foreground aperture:max-sm:hidden">
          <span>↵ open</span>
          <span>Ctrl/⌘ ↵ copy ID</span>
          <span className="aperture:ml-auto">Esc close</span>
        </div>
      </CommandDialog>
      <InstanceSettingsDialog
        open={dialog === "instance"}
        onOpenChange={(next) => setDialog(next ? "instance" : null)}
      />
      <AccountSettingsDialog
        open={dialog === "account"}
        onOpenChange={(next) => setDialog(next ? "account" : null)}
      />
      {selected === null ? null : (
        <WorkspaceSettingsDialog
          workspace={selected}
          open={dialog === "workspace"}
          onOpenChange={(next) => setDialog(next ? "workspace" : null)}
        />
      )}
    </>
  );
}
