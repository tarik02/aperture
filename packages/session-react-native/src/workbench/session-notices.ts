import type { FileRequest } from "@aperture-browser/session-client";
import { failureText, useSession, useSessionSnapshot } from "@aperture-browser/workbench-core";
import { useEffect, useEffectEvent, useState } from "react";
import { Linking } from "react-native";
import { giveFiles, type PickedFile } from "../files.ts";
import { usePlatform } from "../session.tsx";
import { useWorkbench } from "./context.tsx";

const ALWAYS = Number.POSITIVE_INFINITY;

const PICTURE = "picture";

export function usePictureNotices() {
  const session = useSession();
  const { toasts } = useWorkbench();
  const { failure } = useSessionSnapshot().picture;

  useEffect(() => {
    if (failure === undefined) {
      toasts.dismiss(PICTURE);
      return;
    }
    toasts.tell(
      {
        kind: "failed",
        message: "No picture comes",
        description: `${failure}. It needs UDP to the session's node, which this network may not let through.`,
        lasts: ALWAYS,
        action: { label: "Try again", act: () => session.setPicture({ way: "video" }) },
      },
      PICTURE,
    );
  }, [session, toasts, failure]);
}

export function useDownloadNotices() {
  const session = useSession();
  const { toasts } = useWorkbench();
  const { downloads, features, presence } = useSessionSnapshot();
  const tells = presence !== undefined;
  const [seen, setSeen] = useState<readonly string[] | undefined>(undefined);

  useEffect(() => {
    if (!tells) {
      return;
    }
    const ended = downloads.filter(({ state }) => state === "done" || state === "failed");
    const news = ended.filter(({ id }) => seen?.includes(id) === false);
    // The session tells who is there after what was downloaded: those there are by then had
    // ended before. What ends while a phone lets go of the session is told once it is back.
    if (seen === undefined || news.length > 0) {
      setSeen([...(seen ?? []), ...(seen === undefined ? ended : news).map(({ id }) => id)]);
    }
    if (!features.downloads.read) {
      return;
    }
    for (const { id, name, state } of news) {
      const open = {
        label: "Open",
        act: () => void Linking.openURL(session.fileUrl(`downloads/${name}`)),
      };
      toasts.tell(
        state === "done"
          ? { kind: "done", message: `${name} was downloaded`, lasts: ALWAYS, action: open }
          : { kind: "failed", message: `${name} was not downloaded` },
        `download-${id}`,
      );
    }
  }, [session, toasts, downloads, features.downloads.read, tells, seen]);
}

const FILES = "files";

interface Picked {
  readonly request: FileRequest;
  readonly files: readonly PickedFile[];
}

export function useFileNotices() {
  const session = useSession();
  const { toasts } = useWorkbench();
  const { files } = usePlatform();
  const { connection, features, fileRequests, selected } = useSessionSnapshot();
  /** Waits for a connection to give it by: a phone lets go of the one before as one picks. */
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const asking = fileRequests.find((request) => request.tab === selected);
  const gives = files !== undefined && features.uploads.write;

  const failed = (cause: unknown) =>
    toasts.tell({
      kind: "failed",
      message: "The page did not get the files",
      description: failureText(cause),
    });

  const pick = useEffectEvent(async (request: FileRequest) => {
    try {
      const chosen = (await files?.pick({ multiple: request.multiple })) ?? [];
      if (chosen.length > 0) {
        setPicked({ request, files: chosen });
      } else {
        ask(request);
      }
    } catch (cause) {
      failed(cause);
      ask(request);
    }
  });
  const ask = useEffectEvent((request: FileRequest) => {
    const dismiss = () => session.chooseFiles(request.id, []);
    toasts.tell(
      gives
        ? {
            kind: "news",
            message: "The page asks for a file",
            lasts: ALWAYS,
            action: { label: "Choose", act: () => void pick(request) },
            onClose: dismiss,
          }
        : {
            kind: "news",
            message: "The page asks for a file, which cannot be given here",
            lasts: ALWAYS,
            onClose: dismiss,
          },
      FILES,
    );
  });

  useEffect(() => {
    if (asking === undefined) {
      toasts.dismiss(FILES);
    } else {
      ask(asking);
    }
    // Told once for each request, and not as the session tells other things.
  }, [toasts, asking?.id, gives]);

  const give = useEffectEvent(async ({ request, files: chosen }: Picked) => {
    setPicked(undefined);
    try {
      await giveFiles(session, request, chosen, (name, { loaded, total }) =>
        toasts.tell(
          {
            kind: "underway",
            message: `Sending ${name}`,
            description: `${Math.round((100 * loaded) / Math.max(total, 1))}%`,
          },
          FILES,
        ),
      );
    } catch (cause) {
      failed(cause);
      ask(request);
    }
  });
  const isOpen = connection.state === "open";
  useEffect(() => {
    if (picked !== undefined && isOpen) {
      void give(picked);
    }
  }, [picked, isOpen]);
}
