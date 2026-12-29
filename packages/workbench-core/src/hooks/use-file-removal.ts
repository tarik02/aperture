import { useCallback, useState } from "react";
import { countedFiles, type FileKey, fileNameOf, isUpload } from "../files.ts";
import { failureText, useNotices } from "../notices.ts";
import { useSession } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";
import type { FileChoice } from "./use-file-choice.ts";
import type { FilesPanel } from "./use-files-panel.ts";

export interface FileRemoval {
  /** The one file whose removal waits to be confirmed. */
  readonly asked: FileKey | undefined;
  readonly ask: (key: FileKey | undefined) => void;
  readonly remove: (key: FileKey) => void;
  /** Those of the chosen files that this member may remove. */
  readonly removable: readonly FileKey[];
  /** How far the removal of these is. */
  readonly step: "none" | "asked" | "underway";
  readonly askForChosen: (isAsked: boolean) => void;
  readonly removeChosen: () => Promise<void>;
}

export function useFileRemoval(
  { uploads }: Pick<FilesPanel, "uploads">,
  { chosen, set }: FileChoice,
): FileRemoval {
  const session = useSession();
  const notices = useNotices();
  const { access } = useWorkbenchState().features;
  const [asked, ask] = useState<FileKey>();
  /** What the question was about: another choice is another question. */
  const [askedFor, setAskedFor] = useState<string>();
  const [isUnderway, setUnderway] = useState(false);

  if (asked !== undefined && chosen.length > 0) {
    ask(undefined);
  }
  const choice = JSON.stringify(chosen);
  if (askedFor !== undefined && askedFor !== choice && !isUnderway) {
    setAskedFor(undefined);
  }
  const removable = chosen.filter((key) =>
    isUpload(key) ? access.uploads.write : access.downloads.write,
  );

  const { remove: removeUpload } = uploads;
  const drop = useCallback(
    (key: FileKey) =>
      isUpload(key) ? removeUpload(fileNameOf(key)) : session.removeDownload(fileNameOf(key)),
    [removeUpload, session],
  );
  const failed = (message: string, cause: unknown) =>
    notices.tell({ kind: "failed", message, description: failureText(cause) });

  const removeChosen = async () => {
    if (removable.length === 0 || isUnderway) {
      return;
    }
    setUnderway(true);
    const results = await Promise.allSettled(removable.map(drop));
    set(
      removable.filter((_key, at) => results[at]?.status === "fulfilled"),
      false,
    );
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length > 0) {
      failed(
        `${countedFiles(failures.length)} ${failures.length === 1 ? "was" : "were"} not removed`,
        failures[0]?.reason,
      );
    }
    setAskedFor(undefined);
    setUnderway(false);
  };

  return {
    asked,
    ask,
    remove: (key) => {
      ask(undefined);
      set([key], false);
      drop(key).catch((cause: unknown) => failed(`${fileNameOf(key)} was not removed`, cause));
    },
    removable,
    step: isUnderway ? "underway" : askedFor === undefined ? "none" : "asked",
    askForChosen: (isAsked) => setAskedFor(isAsked ? choice : undefined),
    removeChosen,
  };
}
