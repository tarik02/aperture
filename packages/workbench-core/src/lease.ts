import type { Act } from "./act.ts";
import { automationName } from "./members.ts";
import { type Lease, useLease, useSession, useSessionSnapshot } from "./session.tsx";

/** The session gives a tab to whoever asked when its holder has not answered for this long. */
export const ANSWER_WITHIN_SECONDS = 10;

/** Whether asking takes the tab: an admin's does, and anyone's from the automation. */
export const takesAtOnce = ({ role, holder }: Lease) => role === "admin" || holder?.agent === true;

/** Who holds the watched tab. `opens` where a sentence starts with it. */
export function holderName({ holder }: Lease, opens: boolean): string {
  if (holder === undefined) {
    return opens ? "Someone" : "someone";
  }
  return holder.agent ? automationName(holder, opens) : holder.name;
}

/** Something there is to do about the lease, or to know of it where it does nothing. */
export interface LeaseItem {
  readonly kind: "view-only" | "take" | "release" | "allow" | "keep" | "asked";
  readonly label: string;
  readonly act: Act;
}

/** What this member may do about the lease of the watched tab. */
export function useLeaseItems(): readonly LeaseItem[] {
  const session = useSession();
  const lease = useLease();
  const { connection, selected } = useSessionSnapshot();
  const watches = connection.state === "open" && selected !== undefined;
  const take = () => session.lease("take");

  switch (lease.state) {
    case "view-only": {
      return [{ kind: "view-only", label: "View only", act: undefined }];
    }
    case "free": {
      return [{ kind: "take", label: "Take the lease", act: watches ? take : undefined }];
    }
    case "yours": {
      return [{ kind: "release", label: "Release the lease", act: () => session.lease("release") }];
    }
    case "asked-of-you": {
      return [
        {
          kind: "allow",
          label: `Allow ${lease.asker?.name ?? "them"} the lease`,
          act: () => session.lease("allow"),
        },
        { kind: "keep", label: "Keep the lease", act: () => session.lease("keep") },
      ];
    }
    case "you-asked": {
      const label = `Asked ${holderName(lease, false)} for the lease`;
      return [{ kind: "asked", label, act: undefined }];
    }
    case "theirs":
    case "theirs-asked": {
      const takes = takesAtOnce(lease);
      const holder = holderName(lease, false);
      return [
        {
          kind: "take",
          label: takes ? `Take the lease from ${holder}` : `Ask ${holder} for the lease`,
          act: lease.state === "theirs-asked" && !takes ? undefined : take,
        },
      ];
    }
  }
}
