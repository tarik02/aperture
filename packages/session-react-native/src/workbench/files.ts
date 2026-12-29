import type { FileRequest } from "@aperture-browser/session-client";
import {
  type Act,
  type FileKey,
  fileNameOf,
  type FilesPanel,
  failureText,
  useFilesPanel,
  useNotices,
  usePutFiles,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { useEffect, useEffectEvent, useState } from "react";
import { incoming, type IncomingFile } from "../file-drop.ts";
import { usePlatform } from "../session.tsx";

export interface Files extends FilesPanel {
  /** Has files picked and puts them into the session; none where the app has no picker. */
  readonly pick: { readonly act: Act } | undefined;
  readonly put: (files: readonly IncomingFile[]) => void;
}

interface Waiting {
  readonly files: readonly IncomingFile[];
  readonly answers: FileRequest | undefined;
}

/** The session's files, for as long as there is something that they are opened from. */
export function useFiles(): Files {
  const panel = useFilesPanel();
  const { request, uploads } = panel;
  const { files } = usePlatform();
  const notices = useNotices();
  const putFiles = usePutFiles(uploads);
  const { connection, features } = useSessionSnapshot();
  /** A phone lets go of the session while its person picks, and these wait for the next. */
  const [waiting, setWaiting] = useState<readonly Waiting[]>([]);

  const failed = (message: string) => (cause: unknown) => {
    notices.tell({ kind: "failed", message, description: failureText(cause) });
    return undefined;
  };

  const send = useEffectEvent(async ({ files: given, answers }: Waiting) => {
    const read = await Promise.all(
      given.map((one) => one.read().catch(failed(`${one.name} was not uploaded`))),
    );
    await putFiles(
      read.filter((file) => file !== undefined),
      answers,
    );
  });
  const isOpen = connection.state === "open";
  useEffect(() => {
    if (isOpen && waiting.length > 0) {
      setWaiting([]);
      for (const one of waiting) {
        void send(one);
      }
    }
  }, [isOpen, waiting]);

  const add = (given: readonly IncomingFile[], answers: FileRequest | undefined) =>
    setWaiting((before) => [...before, { files: given, answers }]);
  const pick = files?.pick;
  return {
    ...panel,
    pick: pick && {
      act: features.uploads.write
        ? () => {
            pick({ multiple: request?.multiple ?? true }).then(
              (picked) => add(picked.map(incoming), request),
              failed("No file was picked"),
            );
          }
        : undefined,
    },
    put: (given) => add(given, undefined),
  };
}

export interface Saving {
  readonly isSaving: boolean;
  readonly act: Act;
}

/** Takes a file out of the session; none where the app cannot. */
export function useSaving(key: FileKey): Saving | undefined {
  const session = useSession();
  const notices = useNotices();
  const save = usePlatform().files?.save;
  const [isSaving, setSaving] = useState(false);
  if (save === undefined) {
    return undefined;
  }
  const name = fileNameOf(key);
  const run = async () => {
    setSaving(true);
    try {
      await save({ name, url: session.fileUrl(key) });
    } catch (cause) {
      notices.tell({
        kind: "failed",
        message: `${name} was not saved`,
        description: failureText(cause),
      });
    } finally {
      setSaving(false);
    }
  };
  return { isSaving, act: isSaving ? undefined : () => void run() };
}
