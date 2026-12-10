import { createStoredString } from "@aperture-browser/ui/hooks/use-stored";

const workspace = createStoredString("aperture.console.workspace");
const everyWorkspace = createStoredString("aperture.console.workspaces.all");

/** The workspace whose sessions and snapshots are shown; none for the account's own. */
export const selectedWorkspace = (): string | null => workspace.get() ?? null;

export const selectWorkspace = (id: string | null) => workspace.set(id ?? undefined);

export const useSelectedWorkspaceId = () => workspace.use() ?? null;

/** Whether an admin is shown the workspaces they are not in as well as their own. */
export const useShowsEveryWorkspace = () => everyWorkspace.use() === "true";

export const showEveryWorkspace = (shown: boolean) =>
  everyWorkspace.set(shown ? "true" : undefined);
