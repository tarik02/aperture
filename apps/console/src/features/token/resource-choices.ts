import { covers, type CurrentAccount } from "@aperture-browser/control-api";
import { createStoredString } from "@aperture-browser/ui/storage";
import { Effect, Schema } from "effect";
import type { Client } from "#/lib/browser-http.ts";

export const RESOURCE_KINDS = {
  workspaces: { group: "Workspaces", one: "Workspace" },
  sessions: { group: "Sessions", one: "Session" },
  snapshots: { group: "Snapshots", one: "Snapshot" },
} as const;

export const ResourceKind = Schema.Literals(["workspaces", "sessions", "snapshots"]);
export type ResourceKind = typeof ResourceKind.Type;
export const ChosenResource = Schema.Struct({ kind: ResourceKind, id: Schema.String });
export type ChosenResource = typeof ChosenResource.Type;

export const ResourceOption = Schema.Struct({
  ...ChosenResource.fields,
  value: Schema.String,
  label: Schema.String,
});
export type ResourceOption = typeof ResourceOption.Type;

const selectedWorkspace = createStoredString("aperture.console.workspace");
const everyWorkspace = createStoredString("aperture.console.workspaces.all");

export const resourceOption = (kind: ResourceKind, id: string, label: string): ResourceOption => ({
  kind,
  id,
  label,
  value: `${kind}:${id}`,
});

/** The absence of a restriction is represented by an empty selection. */
export function resourcesOf(chosen: readonly ChosenResource[]) {
  const ids = (kind: ResourceKind) =>
    chosen.filter((one) => one.kind === kind).map((one) => one.id);
  return chosen.length === 0
    ? undefined
    : { workspaces: ids("workspaces"), sessions: ids("sessions"), snapshots: ids("snapshots") };
}

export function offeredResources(client: Client, account: typeof CurrentAccount.Type) {
  return Effect.all(
    {
      workspaces: client.workspaces.list().pipe(Effect.orElseSucceed(() => [])),
      sessions: covers(account.scopes, "sessions:read")
        ? client.sessions.list({ query: {} }).pipe(Effect.orElseSucceed(() => []))
        : Effect.succeed([]),
      snapshots: covers(account.scopes, "snapshots:read")
        ? client.snapshots.list({ query: {} }).pipe(Effect.orElseSucceed(() => []))
        : Effect.succeed([]),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(({ workspaces, sessions, snapshots }) => {
      const selected = selectedWorkspace.get();
      const showAll =
        account.admin && covers(account.scopes, "admin") && everyWorkspace.get() === "true";
      const joined = workspaces.filter(
        (one) => one.role !== null || showAll || one.id === selected,
      );
      const permitted = new Set(joined.map((one) => one.id));
      const offered = (one: { readonly workspaceId: string | null }) =>
        one.workspaceId === null || permitted.has(one.workspaceId);
      return [
        ...joined.map((one) => resourceOption("workspaces", one.id, one.name)),
        ...sessions
          .filter(offered)
          .map((one) => resourceOption("sessions", one.id, one.label ?? "Unlabelled session")),
        ...snapshots
          .filter(offered)
          .map((one) => resourceOption("snapshots", one.id, one.name ?? "Unnamed snapshot")),
      ];
    }),
  );
}
