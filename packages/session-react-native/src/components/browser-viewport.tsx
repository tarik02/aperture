import type { Restoring } from "@aperture-browser/session-client";
import {
  failureText,
  useLease,
  useNotices,
  useReconnect,
  useSession,
  useSessionSnapshot,
  WorkbenchSlot,
} from "@aperture-browser/workbench-core";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { SessionPicture } from "../session-picture.tsx";
import { usePlatform, useShownConnection } from "../session.tsx";
import { fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Button } from "../ui/button.tsx";
import { Icon } from "../ui/icon.tsx";
import { PortalHost } from "../ui/portal.tsx";
import { Text } from "../ui/text.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { Card } from "./card.tsx";
import { ConnectionOverlay, Waiting } from "./connection.tsx";
import { LeaseOverlay } from "./lease-overlay.tsx";
import { MemberPointers } from "./member-pointers.tsx";
import { MemberStrokes } from "./strokes/member-strokes.tsx";

export interface BrowserViewportProps {
  readonly style?: StyleProp<ViewStyle>;
}

/** It keeps its size whatever is over it, or the page would be laid out anew. */
export function BrowserViewport({ style }: BrowserViewportProps) {
  const session = useSession();
  const platform = usePlatform();
  const connection = useShownConnection();
  const reconnect = useReconnect();
  const { colors } = useTheme();
  const { features, marks, pictureRef, stageRef } = useWorkbench();
  const { restoring, targets, selected, features: access } = useSessionSnapshot();
  const lease = useLease();
  const notices = useNotices();
  const isOpen = connection.state === "open";
  const isBare = isOpen && restoring === undefined && targets.length === 0;
  const isWatching = targets.some(({ tab }) => tab === selected);

  return (
    <View ref={stageRef} collapsable={false} style={[styles.stage, style]}>
      <SessionPicture
        ref={pictureRef}
        // The workbench does that itself, by what was chosen in its menu.
        fits={false}
        platform={platform}
        session={session}
        marks={
          <>
            <PortalHost portal={marks} />
            {isOpen && features.presence ? <MemberPointers /> : null}
            {isOpen && features.presence && lease.state === "view-only" ? <ViewOnly /> : null}
          </>
        }
        style={{ backgroundColor: fade(colors.muted, 0.4) }}
        onUnread={(name, cause) =>
          notices.tell({
            kind: "failed",
            message: `${name} was not uploaded`,
            description: failureText(cause),
          })
        }
      >
        {isWatching && features.presence ? <MemberStrokes key={selected} /> : null}
        {isOpen && restoring !== undefined ? <Restored restoring={restoring} /> : null}
        {isBare ? (
          <View style={styles.middle}>
            <Card
              description={
                features.tabs
                  ? "The session's browser has no tab open."
                  : "There is nothing more to see here."
              }
              icon="appWindow"
              title={features.tabs ? "No tabs" : "This tab was closed"}
            >
              {features.tabs && access.tabs.write ? (
                <Button icon="plus" title="New tab" onPress={() => session.newTab()} />
              ) : null}
            </Card>
          </View>
        ) : null}
        {isOpen && targets.length > 0 && !isWatching ? <Waiting text="Waiting for a tab" /> : null}
        {isOpen && features.presence ? <LeaseOverlay /> : null}
        <WorkbenchSlot name="viewport" />
        <ConnectionOverlay connection={connection} reconnect={reconnect} />
      </SessionPicture>
    </View>
  );
}

function ViewOnly() {
  const { colors } = useTheme();
  const { phone } = useSessionSnapshot();
  return (
    <View
      style={[
        styles.viewOnly,
        phone ? { top: 8 } : { bottom: 8 },
        { backgroundColor: fade(colors.background, 0.9), borderColor: colors.border },
      ]}
    >
      <Icon name="eye" size={12} />
      <Text size="xs" weight="500">
        View only
      </Text>
    </View>
  );
}

const counted = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const beingPut = ({ tabs, cookies, origins }: Restoring) =>
  [
    tabs > 0 ? counted(tabs, "tab", "tabs") : undefined,
    cookies > 0 ? counted(cookies, "cookie", "cookies") : undefined,
    origins > 0 ? `the storage of ${counted(origins, "site", "sites")}` : undefined,
  ].filter((part) => part !== undefined);

function Restored({ restoring }: { readonly restoring: Restoring }) {
  const { colors, radii } = useTheme();
  const parts = beingPut(restoring);
  const underway =
    parts.length === 0
      ? "What its browser starts with is on its way."
      : `Putting in ${parts.join(", ")}.`;
  return (
    <View style={[styles.middle, { backgroundColor: fade(colors.background, 0.6) }]}>
      <View
        style={[
          styles.restored,
          {
            backgroundColor: fade(colors.card, 0.95),
            borderColor: colors.border,
            borderRadius: radii.xl,
          },
        ]}
      >
        <Card
          description={restoring.failure ?? underway}
          icon={restoring.failure === undefined ? undefined : "history"}
          title={
            restoring.failure === undefined
              ? "Restoring the session"
              : "The session was not restored"
          }
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, minHeight: 0 },
  middle: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  restored: { borderWidth: 1 },
  viewOnly: {
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    height: 20,
    left: 8,
    paddingHorizontal: 8,
    position: "absolute",
  },
});
