import type { FileRequest, Session } from "@aperture-browser/session-client";
import { useEffect, useEffectEvent, useState } from "react";
import { giveFiles, type NativeFiles, type PickedFile } from "../files.ts";
import { useSessionSnapshot } from "../hooks.ts";
import { type Action, Notice } from "./notice.tsx";

/** What was picked for a page. */
interface Picked {
  readonly request: FileRequest;
  readonly files: readonly PickedFile[];
}

export interface FileAskedProps {
  readonly session: Session;
  readonly files: NativeFiles | undefined;
  readonly onFailed: (cause: unknown) => void;
}

/** The watched page asks for a file, which is picked here and put into the session. */
export function FileAsked({ session, files, onFailed }: FileAskedProps) {
  const { connection, features, fileRequests, selected } = useSessionSnapshot(session);
  /** Waits for a connection to give it by: a phone lets go of the one before as one picks. */
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  /** The file that is on its way into the session, and how far it is. */
  const [sending, setSending] = useState<string | undefined>(undefined);
  const asking = fileRequests.find((request) => request.tab === selected);

  const give = useEffectEvent(async () => {
    if (picked === undefined) {
      return;
    }
    setPicked(undefined);
    try {
      await giveFiles(session, picked.request, picked.files, (name, { loaded, total }) =>
        setSending(`${name}, ${Math.round((100 * loaded) / Math.max(total, 1))}%`),
      );
    } catch (cause) {
      onFailed(cause);
    }
    setSending(undefined);
  });
  const gives = picked !== undefined && connection.state === "open";
  useEffect(() => {
    if (gives) {
      void give();
    }
  }, [gives]);

  if (asking === undefined) {
    return null;
  }
  if (sending !== undefined) {
    return <Notice text={`Sending ${sending}`} />;
  }

  const dismiss: Action = { name: "Dismiss", act: () => session.chooseFiles(asking.id, []) };
  if (files === undefined || !features.uploads.write) {
    return (
      <Notice
        icon="file"
        text="The page asks for a file, which cannot be given here"
        actions={[dismiss]}
      />
    );
  }
  const pick = async () => {
    try {
      const chosen = await files.pick({ multiple: asking.multiple });
      if (chosen.length > 0) {
        setPicked({ request: asking, files: chosen });
      }
    } catch (cause) {
      onFailed(cause);
    }
  };
  return (
    <Notice
      icon="file"
      text="The page asks for a file"
      actions={[{ name: "Choose", act: () => void pick() }, dismiss]}
    />
  );
}
