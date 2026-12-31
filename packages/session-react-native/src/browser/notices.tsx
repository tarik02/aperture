import type { Session } from "@aperture-browser/session-client";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { type KeptSessionState, useSessionSnapshot } from "../hooks.ts";
import type { NativePlatform } from "../platform.ts";
import { Downloaded } from "./downloaded.tsx";
import { FileAsked } from "./file-asked.tsx";
import { Notice } from "./notice.tsx";

export interface NoticesProps {
  readonly kept: KeptSessionState;
  readonly session: Session;
  readonly platform: NativePlatform;
}

/** What the session has to say or to ask, over the foot of its picture. */
export function Notices({ kept, session, platform }: NoticesProps) {
  const { picture, restoring } = useSessionSnapshot(session);
  /** Why what was asked for last was not done. */
  const [refused, setRefused] = useState<string | undefined>(undefined);
  useEffect(() => session.onFailure(({ reason }) => setRefused(reason)), [session]);

  return (
    <View pointerEvents="box-none" style={styles.stack}>
      {picture.failure === undefined ? null : (
        <Notice
          icon="warning"
          text={`No picture comes: ${picture.failure}. It needs UDP to the session's node, which this network may not let through.`}
          actions={[{ name: "Try again", act: () => session.setPicture({ way: "video" }) }]}
        />
      )}
      {refused === undefined ? null : (
        <Notice
          icon="warning"
          text={`That was not done: ${refused}`}
          onClose={() => setRefused(undefined)}
        />
      )}
      {restoring === undefined ? null : (
        <Notice
          icon={restoring.failure === undefined ? undefined : "warning"}
          text={restoring.failure ?? "The session is being restored"}
        />
      )}
      <TabHeld session={session} />
      <FileAsked
        session={session}
        files={platform.files}
        onFailed={(cause) => setRefused(cause instanceof Error ? cause.message : String(cause))}
      />
      <Downloaded session={session} />
      <Connecting kept={kept} />
    </View>
  );
}

/** How far the connection is, while there is none. */
export function Connecting({
  kept: { state, reason, reconnect },
}: {
  readonly kept: KeptSessionState;
}) {
  if (state === "open") {
    return null;
  }
  if (state === "connecting") {
    return <Notice text="Connecting to the session" />;
  }
  return (
    <Notice
      icon="unplugged"
      text={`Not connected to the session${reason === undefined ? "" : `: ${reason}`}`}
      actions={[{ name: "Reconnect", act: reconnect }]}
    />
  );
}

/** Somebody else is at work in the watched tab, or asks for it. */
function TabHeld({ session }: { readonly session: Session }) {
  const { features, presence, selected } = useSessionSnapshot(session);
  const held = presence?.held.find((one) => one.tab === selected);
  if (presence === undefined || held === undefined) {
    return null;
  }
  const nameOf = (id: number) =>
    presence.members.find((member) => member.id === id)?.name ?? "Somebody";

  if (held.holder !== presence.you) {
    return (
      <Notice
        icon="person"
        text={`${nameOf(held.holder)} is using this tab`}
        actions={
          features.input.write ? [{ name: "Ask for it", act: () => session.lease("take") }] : []
        }
      />
    );
  }
  if (held.askedBy === undefined) {
    return null;
  }
  return (
    <Notice
      icon="person"
      text={`${nameOf(held.askedBy)} asks for this tab`}
      actions={[
        { name: "Give it", act: () => session.lease("allow") },
        { name: "Keep it", act: () => session.lease("keep") },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  stack: {
    alignSelf: "center",
    bottom: 0,
    gap: 8,
    maxWidth: 520,
    padding: 8,
    position: "absolute",
    width: "100%",
  },
});
