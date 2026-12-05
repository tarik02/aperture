import { entriesToTags, tagsToEntries, type TagEntry } from "@aperture-browser/ui/tags";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Fiber, Queue } from "effect";
import { requestCapturePermissions } from "../capture.ts";
import {
  chromeCall,
  CompanionError,
  isWebURL,
  requestOrigins,
  type ChromeError,
} from "../chrome.ts";
import {
  CancelResult,
  ConnectResult,
  DisconnectResult,
  ListSnapshotsResult,
  TeleportTabsResult,
  type CommandFailed,
  type CompanionCommand,
  type TeleportTabsCommand,
} from "../commands.ts";
import {
  activeConnection,
  connectionDraft as storedConnectionDraft,
  emptyConnectionDraft,
  hasScope,
  listConnections,
  normalizeConnectionOrigin,
  reorderConnection,
  requestConnectionPermission,
  savePlace,
  selectConnection,
  type BaseSnapshot,
  type Connection,
  type ConnectionDraft,
  type Placement,
} from "../connection.ts";
import {
  clearCompletedConnectionOperation,
  isConnectionRunning,
  connectionOperation as storedConnectionOperation,
  type ConnectionOperation,
} from "../connection-operation.ts";
import { awaitingAccess } from "../pending-access.ts";
import type { PendingCommand } from "../pending-command.ts";
import { popupState, type PopupScreen, type PopupState } from "../popup-state.ts";
import { defaultTeleportTags, type TeleportDestination } from "../schema.ts";
import {
  clearCompletedTeleportOperation,
  isTeleportRunning,
  teleportOperation as storedTeleportOperation,
  type TeleportOperation,
} from "../teleport-operation.ts";
import {
  failureStatus,
  statusFromTeleportOperation,
  teleportCreatedStatus,
  teleportProgressLabel,
  type Status,
} from "./status.ts";
import {
  activeTab,
  browserWindows as loadBrowserWindows,
  currentTabIds,
  reconcileTabIds,
  requireTabId,
  type BrowserWindowTabs,
} from "./tabs.ts";

export const blankSnapshot = "__blank__";

const loadSnapshots = Effect.fn("loadSnapshots")(function* (connectionId: string) {
  const response = yield* chromeCall("runtime.sendMessage", () =>
    chrome.runtime.sendMessage({ type: "list-snapshots", id: crypto.randomUUID(), connectionId }),
  );
  const result = yield* Schema.decodeUnknownEffect(ListSnapshotsResult)(response);
  if (!result.ok) return yield* result.error;
  return result.snapshots;
});

type PendingAction =
  | "connect"
  | "connection"
  | "remove"
  | "reorder"
  | "place"
  | "teleport"
  | "access";

/** Has the worker take back a command that waits for access, with all that tells of it. */
const cancelCommand = Effect.fn("cancelCommand")(function* (commandId: string) {
  const response = yield* chromeCall("runtime.sendMessage", () =>
    chrome.runtime.sendMessage({ type: "cancel", id: crypto.randomUUID(), commandId }),
  );
  const result = yield* Schema.decodeUnknownEffect(CancelResult)(response);
  if (!result.ok) return yield* result.error;
});

/** Everything the user has set up for the next teleport; persisted across popup reopenings. */
export type TeleportDraft = Omit<PopupState, "connectionId" | "screen" | "tags"> & {
  tags: TagEntry[];
};

function initialDraft(currentTab: chrome.tabs.Tab | null): TeleportDraft {
  const tabIds = currentTabIds(currentTab);
  return {
    selectedTabIds: tabIds,
    draftTabIds: tabIds,
    selectedSnapshot: blankSnapshot,
    destination: "session",
    advanced: false,
    resourceName: currentTab?.title?.trim() ?? "",
    description: "",
    tags: tagsToEntries(defaultTeleportTags),
  };
}

/**
 * Hands a command to the service worker, then asks for the access it waits for. Both calls
 * happen before the fiber first yields, while the click still counts as a user gesture.
 * Chromium may close the popup to ask; the worker then carries on with the command alone.
 * Where the popup is still there to hear that the access was not given, the command is
 * taken back at once: the worker would wait for a grant nobody is asked for any more.
 */
const sendCommand = <A extends { readonly ok: true }, I>(
  command: CompanionCommand,
  resultSchema: Schema.Codec<A | CommandFailed, I>,
  requestAccess: Effect.Effect<void, CompanionError | ChromeError>,
) =>
  Effect.gen(function* () {
    const { response } = yield* Effect.sync(() => {
      const sent: Promise<unknown> = chrome.runtime.sendMessage(command);
      // Awaited below, unless the access request fails first.
      sent.catch(() => undefined);
      return { response: sent };
    });
    yield* requestAccess.pipe(Effect.tapError(() => Effect.ignore(cancelCommand(command.id))));
    const message = yield* chromeCall("runtime.sendMessage", () => response);
    const result = yield* Schema.decodeUnknownEffect(resultSchema)(message);
    if (!result.ok) return yield* Effect.fail(result.error);
    return result;
  });

export const makePopup = Effect.fn("Companion.popup")(function* () {
  const scope = yield* Effect.scope;
  const listeners = new Set<() => void>();
  let queued = false;
  function changed() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const listener of listeners) listener();
    });
  }

  let initialized: boolean = false;
  const setInitialized = (next: boolean | ((current: boolean) => boolean)) => {
    initialized = typeof next === "function" ? next(initialized) : next;
    changed();
  };
  let screen: PopupScreen = "home";
  const setScreen = (next: PopupScreen | ((current: PopupScreen) => PopupScreen)) => {
    screen = typeof next === "function" ? next(screen) : next;
    changed();
  };
  let connections: readonly Connection[] = [];
  const setConnections = (
    next: readonly Connection[] | ((current: readonly Connection[]) => readonly Connection[]),
  ) => {
    connections = typeof next === "function" ? next(connections) : next;
    changed();
  };
  let connection: Connection | null = null;
  const setConnection = (
    next: Connection | null | ((current: Connection | null) => Connection | null),
  ) => {
    connection = typeof next === "function" ? next(connection) : next;
    changed();
  };
  let connectionDraft: ConnectionDraft = emptyConnectionDraft;
  const setConnectionDraft = (
    next: ConnectionDraft | ((current: ConnectionDraft) => ConnectionDraft),
  ) => {
    connectionDraft = typeof next === "function" ? next(connectionDraft) : next;
    changed();
  };
  let currentTab: chrome.tabs.Tab | null = null;
  const setCurrentTab = (
    next: chrome.tabs.Tab | null | ((current: chrome.tabs.Tab | null) => chrome.tabs.Tab | null),
  ) => {
    currentTab = typeof next === "function" ? next(currentTab) : next;
    changed();
  };
  let browserWindows: BrowserWindowTabs[] = [];
  const setBrowserWindows = (
    next: BrowserWindowTabs[] | ((current: BrowserWindowTabs[]) => BrowserWindowTabs[]),
  ) => {
    browserWindows = typeof next === "function" ? next(browserWindows) : next;
    changed();
  };
  let snapshots: BaseSnapshot[] | null = null;
  const setSnapshots = (
    next: BaseSnapshot[] | null | ((current: BaseSnapshot[] | null) => BaseSnapshot[] | null),
  ) => {
    snapshots = typeof next === "function" ? next(snapshots) : next;
    changed();
  };
  let draft: TeleportDraft = initialDraft(null);
  const setDraft = (next: TeleportDraft | ((current: TeleportDraft) => TeleportDraft)) => {
    draft = typeof next === "function" ? next(draft) : next;
    changed();
  };
  let pendingAction: PendingAction | null = null;
  const setPendingAction = (
    next: PendingAction | null | ((current: PendingAction | null) => PendingAction | null),
  ) => {
    pendingAction = typeof next === "function" ? next(pendingAction) : next;
    changed();
  };
  let connectionOperation: ConnectionOperation | null = null;
  const setConnectionOperation = (
    next:
      | ConnectionOperation
      | null
      | ((current: ConnectionOperation | null) => ConnectionOperation | null),
  ) => {
    connectionOperation = typeof next === "function" ? next(connectionOperation) : next;
    changed();
  };
  let teleportOperation: TeleportOperation | null = null;
  const setTeleportOperation = (
    next:
      | TeleportOperation
      | null
      | ((current: TeleportOperation | null) => TeleportOperation | null),
  ) => {
    teleportOperation = typeof next === "function" ? next(teleportOperation) : next;
    changed();
  };
  let status: Status | null = null;
  const setStatus = (next: Status | null | ((current: Status | null) => Status | null)) => {
    status = typeof next === "function" ? next(status) : next;
    changed();
  };
  let awaiting: PendingCommand | null = null;
  const setAwaiting = (
    next: PendingCommand | null | ((current: PendingCommand | null) => PendingCommand | null),
  ) => {
    awaiting = typeof next === "function" ? next(awaiting) : next;
    changed();
  };

  const spawn = <A, E>(action: Effect.Effect<A, E>) => {
    Effect.runFork(action.pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid));
  };

  function showTeleportOperation(operation: TeleportOperation | null) {
    setTeleportOperation(operation);
    const operationStatus = statusFromTeleportOperation(operation);
    if (operationStatus !== null) setStatus(operationStatus);
    if (operation !== null && !isTeleportRunning(operation)) {
      spawn(Effect.ignore(clearCompletedTeleportOperation(operation.id)));
    }
  }
  const initialize = Effect.gen(function* () {
    const [stored, storedConnection, storedDraft, active, restored, operation, login] =
      yield* Effect.all(
        [
          listConnections,
          activeConnection,
          storedConnectionDraft.get,
          activeTab,
          popupState.get,
          storedTeleportOperation.get,
          storedConnectionOperation.get,
        ],
        { concurrency: "unbounded" },
      );
    setConnections(stored);
    const restoredConnectionDraft = Option.getOrElse(storedDraft, () => emptyConnectionDraft);
    setConnectionDraft({
      ...restoredConnectionDraft,
      origin:
        restoredConnectionDraft.origin.trim() === "" && isWebURL(active?.url)
          ? new URL(active.url).origin
          : restoredConnectionDraft.origin,
    });
    setCurrentTab(active);
    showTeleportOperation(Option.getOrNull(operation));
    if (storedConnection === null) {
      setScreen("add-connection");
      yield* showConnectionOperation(Option.getOrNull(login));
      return;
    }
    setConnection(storedConnection);
    yield* loadBrowserContext(storedConnection, active, Option.getOrNull(restored));
    yield* showConnectionOperation(Option.getOrNull(login));
  });

  const showConnectionOperation = Effect.fn("showConnectionOperation")(function* (
    operation: ConnectionOperation | null,
  ) {
    setConnectionOperation(operation);
    if (operation === null) return;
    if (isConnectionRunning(operation)) {
      setStatus({
        message:
          operation.method === "oauth"
            ? "Complete login and approve access in the Aperture window."
            : "Connecting to Aperture…",
        kind: "neutral",
      });
      return;
    }
    switch (operation.status) {
      case "running":
        setStatus({
          message: "The previous login did not complete. Try connecting again.",
          kind: "error",
        });
        break;
      case "failed":
        setStatus({ message: operation.error, kind: "error" });
        break;
      case "succeeded": {
        const [stored, active] = yield* Effect.all([listConnections, activeTab]);
        const connected = stored.find(({ id }) => id === operation.connectionId);
        if (connected === undefined) break;
        setConnections(stored);
        setConnection(connected);
        // With the connection, not after what is loaded for it: the popup saves what it shows
        // as it changes, and one that closes in between would reopen with the new connection
        // on the form it was done with, and the teleport drafted for the one before.
        setScreen("home");
        setDraft(initialDraft(active));
        setCurrentTab(active);
        setConnectionDraft((current) => ({ ...current, token: "" }));
        yield* loadBrowserContext(connected, active);
        setStatus({ message: "Connected.", kind: "neutral" });
        break;
      }
    }
    yield* clearCompletedConnectionOperation(operation.id);
  });

  // Loads tabs and snapshots for a connection, restoring the saved draft when it belongs to it.
  const loadBrowserContext = Effect.fnUntraced(function* (
    activeConnection: Connection,
    active: chrome.tabs.Tab | null,
    restored: PopupState | null = null,
  ) {
    const [windows, loadedSnapshots] = yield* Effect.all(
      [
        loadBrowserWindows(active?.windowId),
        hasScope(activeConnection, "snapshots:read")
          ? loadSnapshots(activeConnection.id).pipe(Effect.orElseSucceed(() => null))
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
    );

    setBrowserWindows(windows);
    setSnapshots(loadedSnapshots === null ? null : [...loadedSnapshots]);
    if (restored?.connectionId !== activeConnection.id) {
      setDraft(initialDraft(active));
      setScreen("home");
      return;
    }
    const snapshotAvailable =
      restored.selectedSnapshot === blankSnapshot ||
      loadedSnapshots?.some(({ id }) => id === restored.selectedSnapshot) === true;
    setDraft({
      selectedTabIds: reconcileTabIds(restored.selectedTabIds, windows, active),
      draftTabIds: reconcileTabIds(restored.draftTabIds, windows, active),
      selectedSnapshot: snapshotAvailable ? restored.selectedSnapshot : blankSnapshot,
      destination:
        restored.destination === "snapshot" && hasScope(activeConnection, "snapshots:write")
          ? "snapshot"
          : "session",
      advanced: restored.advanced,
      resourceName: restored.resourceName,
      description: restored.description,
      tags: [...restored.tags],
    });
    setScreen(restored.screen);
  });

  // Runs a user action, reporting its failure as the status. Resolves to whether it succeeded.
  // The action starts synchronously, so access requests in it still see the user gesture.
  function run(pending: PendingAction, action: Effect.Effect<void, unknown>): Promise<boolean> {
    if (pendingAction !== null) return Promise.resolve(false);
    setPendingAction(pending);
    setStatus(null);
    return Effect.runPromise(
      action.pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.flatMap(Fiber.await)),
    ).then((exit) => {
      setPendingAction(null);
      if (Exit.isSuccess(exit)) return true;
      if (!Cause.hasInterruptsOnly(exit.cause)) {
        setStatus(failureStatus(exit.cause));
      }
      return false;
    });
  }

  function updateDraft(patch: Partial<TeleportDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function selectedOrCurrentTabIds(): readonly number[] {
    return draft.selectedTabIds.length > 0 ? draft.selectedTabIds : currentTabIds(currentTab);
  }

  const requireCurrentTabId = Effect.suspend(() =>
    currentTab === null || !isWebURL(currentTab.url)
      ? Effect.fail(new CompanionError({ message: "The current page cannot be teleported" }))
      : requireTabId(currentTab),
  );

  const requireSelectedTabs = (tabIds: readonly number[]) =>
    Effect.suspend(() => {
      const selected = new Set(tabIds);
      const tabs = browserWindows
        .flatMap((browserWindow) => browserWindow.tabs)
        .filter((tab) => tab.id !== undefined && selected.has(tab.id));
      return tabs.length === 0
        ? Effect.fail(new CompanionError({ message: "Select at least one tab" }))
        : Effect.succeed(tabs);
    });

  const actions = {
    showScreen: (next: PopupScreen) => {
      setStatus(null);
      setScreen(next);
    },

    updateConnectionDraft: (next: ConnectionDraft) => {
      setConnectionDraft(next);
      spawn(
        storedConnectionDraft
          .set(next)
          .pipe(Effect.catchCause((cause) => Effect.sync(() => setStatus(failureStatus(cause))))),
      );
    },

    connect: async () => {
      const { origin, token, method } = connectionDraft;
      await run(
        "connect",
        Effect.gen(function* () {
          yield* normalizeConnectionOrigin(origin);
          if (method === "token" && token.trim() === "") {
            return yield* new CompanionError({ message: "API token is required" });
          }
          yield* sendCommand(
            method === "oauth"
              ? { type: "connect-oauth", id: crypto.randomUUID(), origin }
              : { type: "connect", id: crypto.randomUUID(), origin, token },
            ConnectResult,
            requestConnectionPermission(origin),
          );
        }),
      );
    },

    selectConnection: (id: string): Promise<boolean> => {
      if (id === connection?.id) return Promise.resolve(true);
      return run(
        "connection",
        Effect.gen(function* () {
          const selected = connections.find((candidate) => candidate.id === id);
          if (selected === undefined) {
            return yield* new CompanionError({ message: "The Aperture connection is unavailable" });
          }
          yield* selectConnection(id);
          setConnection(selected);
          yield* loadBrowserContext(selected, currentTab);
        }),
      );
    },

    removeConnection: (id: string): Promise<boolean> => {
      return run(
        "remove",
        Effect.gen(function* () {
          const response = yield* chromeCall("runtime.sendMessage", () =>
            chrome.runtime.sendMessage({
              type: "disconnect",
              id: crypto.randomUUID(),
              connectionId: id,
            }),
          );
          const result = yield* Schema.decodeUnknownEffect(DisconnectResult)(response);
          if (!result.ok) return yield* result.error;
          const [remaining, active] = yield* Effect.all([listConnections, activeConnection]);
          const previous = connection?.id;
          setConnections(remaining);
          setConnection(active);
          if (active === null) {
            setSnapshots(null);
            setScreen("add-connection");
          } else if (active.id !== previous) {
            yield* loadBrowserContext(active, currentTab);
          }
          setStatus({ message: "Connection removed.", kind: "neutral" });
        }),
      );
    },

    reorderConnection: async (sourceId: string, destinationId: string, placement: Placement) => {
      await run(
        "reorder",
        reorderConnection(sourceId, destinationId, placement).pipe(
          Effect.map((reordered) => setConnections(reordered)),
        ),
      );
    },

    changePlace: async (placeId: string | null) => {
      if (connection === null || placeId === connection.placeId) return;
      const updated = { ...connection, placeId };
      await run(
        "place",
        Effect.gen(function* () {
          yield* savePlace(updated.id, placeId);
          setConnection(updated);
          setConnections((current) =>
            current.map((candidate) => (candidate.id === updated.id ? updated : candidate)),
          );
          const loadedSnapshots = hasScope(updated, "snapshots:read")
            ? yield* loadSnapshots(updated.id).pipe(Effect.orElseSucceed(() => null))
            : null;
          setSnapshots(loadedSnapshots === null ? null : [...loadedSnapshots]);
          setDraft((current) => {
            const snapshotAvailable =
              current.selectedSnapshot === blankSnapshot ||
              loadedSnapshots?.some(({ id }) => id === current.selectedSnapshot) === true;
            return snapshotAvailable ? current : { ...current, selectedSnapshot: blankSnapshot };
          });
        }),
      );
    },

    updateDraft,

    setDestination: (destination: TeleportDestination) => {
      if (
        destination === "session" ||
        (connection !== null && hasScope(connection, "snapshots:write"))
      ) {
        updateDraft({ destination });
        setStatus(null);
      }
    },

    openTabPicker: () => {
      updateDraft({ draftTabIds: selectedOrCurrentTabIds() });
      actions.showScreen("tabs");
    },

    closeTabPicker: () => {
      updateDraft({ draftTabIds: selectedOrCurrentTabIds() });
      actions.showScreen("home");
    },

    toggleDraftTab: (tabId: number, checked: boolean) => {
      setDraft((current) => ({
        ...current,
        draftTabIds: checked
          ? [tabId, ...current.draftTabIds.filter((id) => id !== tabId)]
          : current.draftTabIds.filter((id) => id !== tabId),
      }));
    },

    activateDraftTab: (tabId: number) => {
      setDraft((current) => ({
        ...current,
        draftTabIds: current.draftTabIds.includes(tabId)
          ? [tabId, ...current.draftTabIds.filter((id) => id !== tabId)]
          : current.draftTabIds,
      }));
    },

    confirmTabs: () => {
      const exit = Effect.runSyncExit(
        Effect.gen(function* () {
          const tabs = yield* requireSelectedTabs(draft.draftTabIds);
          const currentTabId = yield* requireCurrentTabId;
          if (!tabs.some((tab) => tab.id === currentTabId)) {
            return yield* new CompanionError({ message: "The current tab must stay selected" });
          }
        }),
      );
      if (Exit.isFailure(exit)) {
        setStatus(failureStatus(exit.cause));
        return;
      }
      updateDraft({ selectedTabIds: draft.draftTabIds });
      actions.showScreen("home");
    },

    teleport: async () => {
      await run(
        "teleport",
        Effect.gen(function* () {
          const selectedTabIds = selectedOrCurrentTabIds();
          const tabs = yield* requireSelectedTabs(selectedTabIds);
          const currentTabId = yield* requireCurrentTabId;
          if (!tabs.some((tab) => tab.id === currentTabId)) {
            return yield* new CompanionError({
              message: "Select the current tab to teleport its browser state",
            });
          }
          const activeTabId =
            selectedTabIds.find((tabId) => tabs.some((tab) => tab.id === tabId)) ?? currentTabId;
          const { destination } = draft;
          const name = draft.resourceName.trim();
          if (destination === "snapshot" && name === "") {
            updateDraft({ advanced: true });
            return yield* new CompanionError({ message: "Snapshot name is required" });
          }
          const baseSnapshotId =
            draft.selectedSnapshot === blankSnapshot || snapshots === null
              ? undefined
              : draft.selectedSnapshot;
          const command: TeleportTabsCommand = {
            type: "teleport-tabs",
            id: crypto.randomUUID(),
            tabIds: yield* Effect.forEach(tabs, requireTabId),
            activeTabId,
            destination,
            label: name,
            tags: entriesToTags(draft.tags),
            ...(baseSnapshotId === undefined ? {} : { baseSnapshotId }),
            ...(destination === "snapshot"
              ? { snapshotName: name, description: draft.description.trim() }
              : {}),
          };
          const result = yield* sendCommand(
            command,
            TeleportTabsResult,
            requestCapturePermissions(tabs),
          );
          setDraft(initialDraft(currentTab));
          setScreen("home");
          setStatus(teleportCreatedStatus(destination, result.warnings));
        }),
      );
    },

    reset: () => {
      setDraft(initialDraft(currentTab));
      actions.showScreen("home");
    },

    /** Asks again for the sites a command waits for; the worker goes on once they are given. */
    giveAccess: async () => {
      if (awaiting === null) return;
      const { command, origins } = awaiting;
      await run(
        "access",
        requestOrigins(origins, command.type === "teleport-tabs" ? "teleport" : "connect").pipe(
          Effect.tapError(() => Effect.ignore(cancelCommand(command.id))),
        ),
      );
    },

    /** Takes the command that waits for access back: nothing was done, and nothing is. */
    cancelAccess: async () => {
      if (awaiting === null) return;
      const { command } = awaiting;
      const cancelled = await run("access", cancelCommand(command.id));
      if (cancelled) {
        setStatus({
          message:
            command.type === "teleport-tabs" ? "Nothing was teleported." : "Nothing was connected.",
          kind: "neutral",
        });
      }
    },
  };

  const read = () => {
    const teleportRunning = isTeleportRunning(teleportOperation);
    const connectionRunning = isConnectionRunning(connectionOperation);
    return {
      initialized,
      screen,
      connections,
      connection,
      connectionDraft,
      currentTab,
      browserWindows,
      snapshots,
      draft,
      status,
      awaiting,
      askingAccess: pendingAction === "access",
      busy: pendingAction !== null || teleportRunning || connectionRunning,
      canCreateSnapshot: connection !== null && hasScope(connection, "snapshots:write"),
      selectedTabIds: selectedOrCurrentTabIds(),
      connecting: pendingAction === "connect" || connectionRunning,
      teleporting: pendingAction === "teleport" || teleportRunning,
      teleportLabel: teleportProgressLabel(teleportOperation, pendingAction === "teleport"),
    };
  };

  const changes = Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          Queue.offerUnsafe(queue, undefined);
        };
        listeners.add(listener);
        listener();
        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          listeners.delete(listener);
        }),
    ),
  );

  const failed = (cause: Cause.Cause<unknown>) =>
    Effect.sync(() => setStatus(failureStatus(cause)));
  yield* Effect.forkScoped(
    Stream.runForEach(storedTeleportOperation.changes, (operation) =>
      Effect.sync(() => showTeleportOperation(Option.getOrNull(operation))),
    ),
  );
  yield* Effect.forkScoped(
    Stream.runForEach(storedConnectionOperation.changes, (operation) =>
      showConnectionOperation(Option.getOrNull(operation)).pipe(Effect.catchCause(failed)),
    ),
  );
  yield* Effect.forkScoped(
    changes.pipe(
      Stream.filter(() => initialized),
      Stream.map((): PopupState => ({ connectionId: connection?.id ?? null, screen, ...draft })),
      Stream.changesWith((one, other) => JSON.stringify(one) === JSON.stringify(other)),
      Stream.runForEach((value) => popupState.set(value).pipe(Effect.catchCause(failed))),
    ),
  );
  yield* Effect.forkScoped(
    changes.pipe(
      Stream.map(
        () =>
          [
            initialized,
            pendingAction,
            teleportOperation?.id,
            teleportOperation?.status,
            connectionOperation?.id,
            connectionOperation?.status,
          ] as const,
      ),
      Stream.changesWith((one, other) => one.every((value, index) => value === other[index])),
      Stream.switchMap(([ready, pending]) => {
        if (pending === "access") return Stream.empty;
        return !ready || pending !== null
          ? Stream.make(null)
          : Stream.fromEffect(awaitingAccess.pipe(Effect.orElseSucceed(() => null)));
      }),
      Stream.runForEach((value) => Effect.sync(() => setAwaiting(value))),
    ),
  );
  yield* Effect.forkScoped(
    initialize.pipe(
      Effect.catchCause(failed),
      Effect.ensuring(Effect.sync(() => setInitialized(true))),
    ),
  );

  return { read, changes: changes.pipe(Stream.map(read)), actions };
});

export type Popup = Effect.Success<ReturnType<typeof makePopup>>;
