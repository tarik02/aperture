import type { Session } from "@aperture-browser/session-client";
import { useState } from "react";
import { Linking } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { type Action, Notice } from "./notice.tsx";

/** Tells of each download that ends while somebody is here, and opens it. */
export function Downloaded({ session }: { readonly session: Session }) {
  const { downloads, features, presence } = useSessionSnapshot(session);
  /** The downloads that need no telling; none are known before the session told of them. */
  const [seen, setSeen] = useState<readonly string[] | undefined>(undefined);
  // The session tells who is there after what was downloaded: those there are by then had
  // ended before. What ends while a phone lets go of the session is told once it is back.
  if (seen === undefined && presence !== undefined) {
    setSeen(downloads.filter(({ state }) => state !== "running").map(({ id }) => id));
  }

  const ended = downloads.find(({ id, state }) => state !== "running" && !seen?.includes(id));
  if (seen === undefined || ended === undefined || !features.downloads.read) {
    return null;
  }
  const { id, name, state } = ended;
  const isDone = state === "done";
  const close = () => setSeen([...seen, id]);
  const open: Action = {
    name: "Open",
    act: () => {
      // The system's browser takes it from the session, and shows or keeps it.
      void Linking.openURL(session.fileUrl(`downloads/${name}`));
      close();
    },
  };
  return (
    <Notice
      icon={isDone ? "download" : "warning"}
      text={isDone ? `${name} was downloaded` : `${name} was not downloaded`}
      actions={isDone ? [open] : []}
      onClose={close}
    />
  );
}
