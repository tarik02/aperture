import type { Session } from "@aperture-browser/session-client";
import type { ApertureTheme } from "@aperture-browser/workbench-core";
import { type ReactNode, useEffect, useEffectEvent, useMemo } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { ConnectionOverlay } from "./components/connection.tsx";
import { SessionWorkbench, type SessionWorkbenchProps } from "./components/session-workbench.tsx";
import { type KeptSessionOptions, useKeptSession } from "./hooks.ts";
import { keptConnection, SessionProvider } from "./session.tsx";
import { useTheme } from "./theme/theme.tsx";
import { ApertureUIRoot, type ApertureUIRootProps } from "./ui-root.tsx";

export interface ApertureSessionProps
  extends
    KeptSessionOptions,
    Omit<ApertureUIRootProps, "children">,
    Omit<SessionWorkbenchProps, "appearance"> {
  /** With it, the browser menu offers to change the theme. */
  readonly onThemeChange?: ((theme: ApertureTheme) => void) | undefined;
  readonly onSession?: ((session: Session | null) => void) | undefined;
}

/**
 * The workbench of one session: connects to it, keeps it connected with a new ticket each
 * time, shows it, and ends the connection when unmounted. Another session is another
 * component: key it by the session.
 */
export function ApertureSession({
  platform,
  admit,
  name,
  tab,
  theme = "system",
  tokens,
  insets,
  onThemeChange,
  onSession,
  style,
  ...workbench
}: ApertureSessionProps) {
  const kept = useKeptSession({ platform, admit, name, tab });
  const { session, reconnect } = kept;
  const tellSession = useEffectEvent((now: Session | null) => onSession?.(now));
  useEffect(() => {
    tellSession(session ?? null);
    return () => tellSession(null);
  }, [session]);
  const appearance = useMemo(
    () => (onThemeChange === undefined ? undefined : { theme, onThemeChange }),
    [theme, onThemeChange],
  );

  return (
    <ApertureUIRoot insets={insets} theme={theme} tokens={tokens}>
      {session === undefined ? (
        <Beginning style={style}>
          <ConnectionOverlay connection={keptConnection(kept)} reconnect={reconnect} />
        </Beginning>
      ) : (
        <SessionProvider kept={kept} platform={platform} session={session}>
          <SessionWorkbench {...workbench} appearance={appearance} style={style} />
        </SessionProvider>
      )}
    </ApertureUIRoot>
  );
}

function Beginning({
  style,
  children,
}: {
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.beginning, { backgroundColor: colors.background }, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ beginning: { flex: 1 } });
