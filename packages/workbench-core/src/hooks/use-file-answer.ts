import type { FileRequest } from "@aperture-browser/session-client";
import { useCallback, useState } from "react";
import type { Act } from "../act.ts";
import { giveLabel } from "../files.ts";
import { failureText, useNotices } from "../notices.ts";
import { useSession } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";
import type { FilesPanel } from "./use-files-panel.ts";
import type { UploadsControl } from "./use-uploads.ts";

/** What a page that asks for files is given of those that were uploaded. */
export interface FileAnswer {
  readonly chosen: readonly string[];
  readonly toggle: (name: string) => void;
  readonly label: string;
  readonly give: Act;
  readonly dismiss: Act;
}

export function useFileAnswer({
  request,
  uploads: { uploads },
}: Pick<FilesPanel, "request" | "uploads">): FileAnswer | undefined {
  const session = useSession();
  const puts = useWorkbenchState().features.access.uploads.write;
  const [picked, setPicked] = useState<{
    readonly request: number;
    readonly names: readonly string[];
  }>();
  if (request === undefined) {
    return undefined;
  }
  const { id, multiple } = request;
  // A choice made for one request is not one for the next.
  const chosen = (picked?.request === id ? picked.names : []).filter((name) =>
    uploads.some((file) => file.name === name),
  );
  return {
    chosen,
    toggle: (name) => {
      const kept = multiple ? chosen.filter((one) => one !== name) : [];
      setPicked({ request: id, names: chosen.includes(name) ? kept : [...kept, name] });
    },
    label: giveLabel(request, chosen.length),
    give: puts && chosen.length > 0 ? () => session.chooseFiles(id, chosen) : undefined,
    dismiss: puts ? () => session.chooseFiles(id, []) : undefined,
  };
}

/**
 * Puts files into the session and tells of each that did not get there. Files picked while
 * a page asks are the answer, as they are in a browser of one's own.
 */
export function usePutFiles({
  upload,
}: UploadsControl): (files: readonly File[], answers: FileRequest | undefined) => Promise<void> {
  const session = useSession();
  const notices = useNotices();
  return useCallback(
    async (files, answers) => {
      const uploaded = await upload(files, (file, cause) =>
        notices.tell({
          kind: "failed",
          message: `${file.name} was not uploaded`,
          description: failureText(cause),
        }),
      );
      if (answers !== undefined && uploaded.length > 0) {
        const names = uploaded.map((file) => file.name);
        session.chooseFiles(answers.id, answers.multiple ? names : names.slice(0, 1));
      }
    },
    [session, notices, upload],
  );
}
