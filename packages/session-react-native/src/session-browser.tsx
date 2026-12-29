import type { Session } from "@aperture-browser/session-client";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { AddressBar } from "./browser/address-bar.tsx";
import { Notices } from "./browser/notices.tsx";
import { Notice, useColors } from "./browser/parts.tsx";
import { Tabs } from "./browser/tabs.tsx";
import { useCovered } from "./covered.ts";
import {
  type KeptSessionOptions,
  type KeptSessionState,
  useKeptSession,
  useSessionSnapshot,
} from "./hooks.ts";
import type { NativePlatform } from "./platform.ts";
import { SessionPicture } from "./session-picture.tsx";

export interface SessionBrowserProps extends KeptSessionOptions {
  readonly style?: StyleProp<ViewStyle>;
}

/**
 * A session as a small browser: its tabs, the address, and the picture. It shows how the
 * parts of this package go together, for an app that draws its own around them.
 */
export function SessionBrowser({ style, ...options }: SessionBrowserProps) {
  const colors = useColors();
  const kept = useKeptSession(options);
  const { view: browser, covered, measure } = useCovered();

  return (
    <View
      ref={browser}
      style={[styles.browser, { backgroundColor: colors.back, paddingBottom: covered }, style]}
      onLayout={measure}
    >
      {kept.session === undefined ? (
        <View style={styles.picture} />
      ) : (
        <Shown session={kept.session} platform={options.platform} />
      )}
      <Connecting kept={kept} />
    </View>
  );
}

/** How far the connection is, while there is none. */
function Connecting({ kept: { state, reason, reconnect } }: { readonly kept: KeptSessionState }) {
  if (state === "open") {
    return null;
  }
  if (state === "connecting") {
    return <Notice text="Connecting to the session" />;
  }
  return (
    <Notice
      text={`Not connected to the session${reason === undefined ? "" : `: ${reason}`}`}
      actions={[{ name: "Reconnect", act: reconnect }]}
    />
  );
}

interface ShownProps {
  readonly session: Session;
  readonly platform: NativePlatform;
}

function Shown({ session, platform }: ShownProps) {
  const { targets, selected } = useSessionSnapshot(session);
  const watched = targets.find((target) => target.tab === selected);

  return (
    <>
      <Tabs session={session} />
      {watched === undefined ? null : (
        <AddressBar key={watched.tab} session={session} watched={watched} />
      )}
      <SessionPicture session={session} platform={platform} style={styles.picture} />
      <Notices session={session} platform={platform} />
    </>
  );
}

const styles = StyleSheet.create({
  browser: { flex: 1 },
  picture: { flex: 1 },
});
