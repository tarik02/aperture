import { useEffect, useState } from "react";
import type { Point } from "@aperture-browser/session-client";
import { useSession } from "../session.tsx";

export interface MemberPointer {
  readonly tab: number;
  readonly point: Point;
}

export function useMemberPointers(): ReadonlyMap<number, MemberPointer> {
  const session = useSession();
  const [pointers, setPointers] = useState<ReadonlyMap<number, MemberPointer>>(new Map());

  useEffect(
    () =>
      session.onPointer(({ member, at }) => {
        const { selected: tab, presence } = session.getSnapshot();
        if (tab === undefined) {
          return;
        }
        setPointers((before) => {
          const after = new Map(before);
          for (const [id, pointer] of after) {
            if (pointer.tab !== tab || !presence?.members.some((one) => one.id === id)) {
              after.delete(id);
            }
          }
          if (at === undefined) {
            after.delete(member);
          } else {
            after.set(member, { tab, point: at });
          }
          return after;
        });
      }),
    [session],
  );
  return pointers;
}
