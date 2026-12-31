import { useRef } from "react";
import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import { useNotices } from "../notices.ts";
import { useSession } from "../session.tsx";

const NOTICE = "aperture-session-page-mode";

/**
 * A tab that goes by its holder is shown another way once this member holds it from
 * another kind of device, and the page it has stays as it loaded: a page that chose what
 * it looks like by the browser that asked for it is the other kind's until it loads again,
 * which a notice offers.
 */
export function usePageModeNotices() {
  const session = useSession();
  const notices = useNotices();
  const before = useRef<{ id: string; mobile: boolean; url: string } | undefined>(undefined);

  useStream(
    () => {
      before.current = undefined;
      return session.effect.changes;
    },
    (snapshot) => {
      const current = snapshot.targets.find((target) => target.tab === snapshot.selected);
      const was = before.current;
      if (current !== undefined && current.mobile === current.loadedMobile) {
        notices.dismiss(NOTICE);
      }
      if (was?.id === current?.id && was?.mobile === current?.mobile) {
        return;
      }
      before.current =
        current === undefined
          ? undefined
          : { id: current.id, mobile: current.mobile, url: current.url };
      if (was !== undefined && current !== undefined && was.id !== current.id) {
        notices.dismiss(NOTICE);
        return;
      }
      const holds =
        snapshot.presence?.held.some(
          (held) => held.tab === current?.tab && held.holder === snapshot.presence?.you,
        ) ?? false;
      if (
        current === undefined ||
        was === undefined ||
        was.id !== current.id ||
        current.mode !== "auto" ||
        current.mobile === current.loadedMobile ||
        !holds ||
        // Nothing of the web is there to load again.
        !/^https?:/u.test(was.url)
      ) {
        return;
      }
      notices.tell(
        {
          kind: "news",
          message: current.mobile
            ? "This tab is now shown as on a phone"
            : "This tab is now shown as on a desktop",
          description: current.mobile
            ? "Reload it if the page still has its desktop layout."
            : "Reload it if the page still has its phone layout.",
          lasts: 8000,
          action: { label: "Reload", act: () => session.go({ along: "reload" }) },
        },
        NOTICE,
      );
    },
    [session],
  );
}
