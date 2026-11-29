import { createStoredString } from "@aperture-browser/ui/hooks/use-stored";

const workspace = createStoredString("aperture.console.workspace");
const everyWorkspace = createStoredString("aperture.console.workspaces.all");

/** The workspace whose sessions and snapshots are shown; none for the account's own. */
export const selectedWorkspace = (): string | null => workspace.get() ?? null;

/** What is asked before another workspace is selected: whether what was not saved goes. */
let guard: ((go: () => void) => void) | undefined;

export const selectWorkspace = (id: string | null) => {
  if (id === selectedWorkspace() || guard === undefined) {
    workspace.set(id ?? undefined);
    return;
  }
  guard(() => workspace.set(id ?? undefined));
};

/** Has another workspace selected only once `ask` lets it go; until what it gives back is called. */
export const guardWorkspace = (ask: (go: () => void) => void) => {
  guard = ask;
  return () => {
    if (guard === ask) {
      guard = undefined;
    }
  };
};

export const useSelectedWorkspaceId = () => workspace.use() ?? null;

/** Whether an admin is shown the workspaces they are not in as well as their own. */
export const useShowsEveryWorkspace = () => everyWorkspace.use() === "true";

export const showEveryWorkspace = (shown: boolean) =>
  everyWorkspace.set(shown ? "true" : undefined);
