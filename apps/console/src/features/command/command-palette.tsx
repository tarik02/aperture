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
  Layers,
  type LucideIcon,
  Plus,
  User,
  Users,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useState, useSyncExternalStore } from "react";
import { themeOptions, useThemeMode } from "#/components/theme-mode.ts";
import { useAccess } from "#/features/auth/access.ts";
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

/**
 * Over whatever page is shown: what the page offers, what is done anywhere, and what is
 * found by name among sessions, snapshots, workspaces and accounts. `Mod+K` opens it.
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
  const { joined, others } = useShownWorkspaces();
  const { mode, changeMode } = useThemeMode();

  useHotkey("Mod+K", () => setOpen(!open), { ignoreInputs: false });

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

  const close = () => {
    setOpen(false);
    setTyped("");
    setSought("");
  };
  const run = (then: () => void) => () => {
    close();
    then();
  };

  const goTo: ReadonlyArray<PaletteCommand> = primaryNavItems
    .filter((item) => access.offers(item))
    .map((item) => ({
      key: `go:${item.to}`,
      label: `Go to ${item.title}`,
      icon: item.icon,
      onSelect: () => void navigate({ to: item.to }),
    }));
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
    ...[...joined, ...others]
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
  const groups = [
    ...pageCommands,
    { heading: "Actions", commands: anywhere },
    { heading: "Go to", commands: goTo },
    { heading: "Workspace", commands: workspaceCommands },
    { heading: "Theme", commands: themeCommands },
  ]
    .map((group) => ({
      ...group,
      commands: group.commands.filter(
        (command) =>
          asked === "" ||
          commandScore(command.label, asked, [...(command.keywords ?? []), group.heading]) > 0,
      ),
    }))
    .filter((group) => group.commands.length > 0);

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
      void navigate({ to: "/-/people" });
    } else {
      void navigate({
        to: "/-/service-accounts/$accountId/tokens",
        params: { accountId: hit.id },
      });
    }
  };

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
    <CommandDialog
      open={shown}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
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
        {groups.map((group) => (
          <CommandGroup key={group.heading} heading={group.heading}>
            {group.commands.map((command) => (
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
        ))}
        {HITS.map(({ kind, heading, icon: Icon }) => {
          const ofKind = found.filter((hit) => hit.kind === kind);
          return ofKind.length === 0 ? null : (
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
          );
        })}
      </CommandList>
      <div className="aperture:flex aperture:gap-3 aperture:border-t aperture:px-3 aperture:py-2 aperture:text-xs aperture:text-muted-foreground aperture:max-sm:hidden">
        <span>↵ open</span>
        <span>Ctrl/⌘ ↵ copy ID</span>
        <span className="aperture:ml-auto">Esc close</span>
      </div>
    </CommandDialog>
  );
}
