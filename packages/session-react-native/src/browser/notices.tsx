import type { Session } from "@aperture-browser/session-client";
import { useEffect, useState } from "react";
import { useSessionSnapshot } from "../hooks.ts";
import type { NativePlatform } from "../platform.ts";
import { Downloaded } from "./downloaded.tsx";
import { FileAsked } from "./file-asked.tsx";
import { PageMenu } from "./page-menu.tsx";
import { Notice } from "./parts.tsx";

export interface NoticesProps {
  readonly session: Session;
  readonly platform: NativePlatform;
}

/** What the session has to say or to ask, below its picture. */
export function Notices({ session, platform }: NoticesProps) {
  const { picture, restoring } = useSessionSnapshot(session);
  /** Why what was asked for last was not done. */
  const [refused, setRefused] = useState<string | undefined>(undefined);
  useEffect(() => session.onFailure(({ reason }) => setRefused(reason)), [session]);

  return (
    <>
      {picture.failure === undefined ? null : (
        <Notice
          text={`No picture comes: ${picture.failure}. It needs UDP to the session's node, which this network may not let through.`}
          actions={[{ name: "Try again", act: () => session.setPicture({ way: "video" }) }]}
        />
      )}
      {refused === undefined ? null : (
        <Notice
          text={`That was not done: ${refused}`}
          actions={[{ name: "Close", act: () => setRefused(undefined) }]}
        />
      )}
      {restoring === undefined ? null : (
        <Notice text={restoring.failure ?? "The session is being restored"} />
      )}
      <TabHeld session={session} />
      <FileAsked
        session={session}
        files={platform.files}
        onFailed={(cause) => setRefused(cause instanceof Error ? cause.message : String(cause))}
      />
      <Downloaded session={session} />
      <PageMenu session={session} />
    </>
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
      text={`${nameOf(held.askedBy)} asks for this tab`}
      actions={[
        { name: "Give it", act: () => session.lease("allow") },
        { name: "Keep it", act: () => session.lease("keep") },
      ]}
    />
  );
}
