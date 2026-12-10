import { Tabs, TabsList, TabsTrigger } from "@aperture-browser/ui/components/tabs";
import { useState } from "react";
import { SettingsDialog } from "#/features/settings/settings-dialog.tsx";
import { useSelectedWorkspaceId } from "#/features/workspace/selected-workspace.ts";
import { useWorkspacesQuery, type Workspace } from "#/features/workspace/workspace.queries.ts";

type Opened = { open: boolean; onOpenChange: (open: boolean) => void };

/** The settings of the whole instance, which every workspace, user and session starts from. */
export function InstanceSettingsDialog(props: Opened) {
  return <SettingsDialog target={{ level: "instance" }} title="Instance settings" {...props} />;
}

/** The settings of one workspace, below the instance's. */
export function WorkspaceSettingsDialog({
  workspace,
  ...props
}: Opened & { workspace: Workspace }) {
  return (
    <SettingsDialog
      target={{ level: "workspace", id: workspace.id }}
      title={`${workspace.name} settings`}
      {...props}
    />
  );
}

/**
 * What the user says for their own sessions: everywhere, or in the workspace that is
 * selected, where what each setting comes to is what their sessions there have. What an
 * admin set for them holds.
 */
export function AccountSettingsDialog(props: Opened) {
  const workspaces = useWorkspacesQuery();
  const workspaceId = useSelectedWorkspaceId();
  const [everywhere, setEverywhere] = useState(false);
  const workspace = workspaces.data?.find((one) => one.id === workspaceId && one.role !== null);
  const member = workspace !== undefined && !everywhere;
  // Which level is shown is known once the workspaces are.
  if (workspaces.isPending) {
    return null;
  }
  return (
    <SettingsDialog
      target={
        member
          ? { level: "member", workspaceId: workspace.id, accountId: null }
          : { level: "account", accountId: null }
      }
      title="Your settings"
      head={(ask) =>
        workspace === undefined ? (
          <p
            data-console-settings-own="account"
            className="aperture:text-sm aperture:text-muted-foreground"
          >
            Everywhere
          </p>
        ) : (
          <Tabs
            value={member ? "member" : "account"}
            onValueChange={(next: string) => ask(() => setEverywhere(next === "account"))}
          >
            <TabsList data-console-settings-own={member ? "member" : "account"}>
              <TabsTrigger value="member" data-console-settings-level="member">
                In {workspace.name}
              </TabsTrigger>
              <TabsTrigger value="account" data-console-settings-level="account">
                Everywhere
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )
      }
      {...props}
    />
  );
}
