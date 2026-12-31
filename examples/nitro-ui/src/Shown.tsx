import type { Admission } from "@aperture-browser/session-client";
import { nitroPlatform, SessionPicture, useKeptSession } from "@aperture-browser/session-nitro-ui";
import { Text, useKeyboardInset, useSafeAreaInsets, View } from "nitro-ui-renderer";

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

  return (
    <View
      layout={{
        flex: 1,
        paddingTop: edges.top,
        paddingRight: edges.right,
        paddingBottom: edges.bottom + covered,
        paddingLeft: edges.left,
      }}
      style={{ background: "#18181b" }}
    >
      {session === undefined ? null : <SessionPicture session={session} />}
      {state === "open" ? null : (
        <Text
          color="#fafafa"
          layout={{ position: "absolute", top: edges.top + 24, left: 24, right: 24 }}
        >
          {reason === undefined ? state : `${state}: ${reason}`}
        </Text>
      )}
    </View>
  );
}
