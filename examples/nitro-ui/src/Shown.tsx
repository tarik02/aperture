import type { Admission } from "@aperture-browser/session-client";
import { nitroPlatform, SessionPicture, useKeptSession } from "@aperture-browser/session-nitro-ui";
import {
  Text,
  useColorScheme,
  useKeyboardInset,
  useSafeAreaInsets,
  useViewSize,
  View,
} from "nitro-ui-renderer";

const platform = nitroPlatform();

export function Shown({ admission }: { readonly admission: Admission }) {
  const { session, state, reason } = useKeptSession({
    platform,
    // An app with a backend asks it for a new ticket here.
    admit: async () => admission,
    name: "NitroUI",
  });
  const edges = useSafeAreaInsets();
  const covered = useKeyboardInset();
  // NitroUI does not tell that the keyboard's room changed as the phone turned, but has it
  // right by the next render: the new size is what makes that.
  const { ref } = useViewSize();
  const isDark = useColorScheme() === "dark";

  return (
    <View
      ref={ref}
      layout={{
        flex: 1,
        paddingTop: edges.top,
        paddingRight: edges.right,
        paddingBottom: edges.bottom + covered,
        paddingLeft: edges.left,
      }}
      style={{ background: isDark ? "#18181b" : "#f4f4f5" }}
    >
      {session === undefined ? null : <SessionPicture session={session} />}
      {state === "open" ? null : (
        <Text
          color={isDark ? "#fafafa" : "#18181b"}
          layout={{ position: "absolute", top: edges.top + 24, left: 24, right: 24 }}
        >
          {reason === undefined ? state : `${state}: ${reason}`}
        </Text>
      )}
    </View>
  );
}
