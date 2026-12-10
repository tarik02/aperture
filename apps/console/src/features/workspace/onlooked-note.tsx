import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@aperture-browser/ui/components/alert";
import { Button } from "@aperture-browser/ui/components/button";
import { Eye, LogIn } from "lucide-react";
import { useAccess } from "#/features/auth/access.ts";
import {
  useJoinWorkspaceMutation,
  useSelectedWorkspace,
} from "#/features/workspace/workspace.queries.ts";

/**
 * Said in place of what a workspace the admin is not in has: its sessions and snapshots
 * are its members' alone, and theirs once they join it.
 */
export function OnlookedNote() {
  const workspace = useSelectedWorkspace();
  const joins = useAccess().may("workspaces:write");
  const join = useJoinWorkspaceMutation();
  if (workspace === null || workspace.role !== null) {
    return null;
  }
  return (
    <Alert role="status" data-console-onlooked-note>
      <Eye />
      <AlertTitle>Not a member</AlertTitle>
      <AlertDescription>Join the workspace to see its sessions and snapshots.</AlertDescription>
      {joins ? (
        <AlertAction>
          <Button
            size="sm"
            variant="outline"
            data-console-workspace-join
            disabled={join.isPending}
            onClick={() => join.mutate(workspace.id)}
          >
            <LogIn />
            Join
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}
