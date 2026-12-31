import { useCallback, useRef, useState } from "react";
import { downloadKey, type FileKey, uploadKey } from "../files.ts";
import { useWorkbenchState } from "../workbench.tsx";
import type { FilesPanel } from "./use-files-panel.ts";

export interface FileChoice {
  readonly uploads: readonly FileKey[];
  readonly downloads: readonly FileKey[];
  readonly chosen: readonly FileKey[];
  readonly set: (keys: readonly FileKey[], isChosen: boolean) => void;
  /** Sets one, or with `isRange` all from the last one that was set to it. */
  readonly mark: (key: FileKey, isChosen: boolean, isRange?: boolean) => void;
}

/** With `drags` also those that this member may not remove, but drags onto the page. */
export function useFileChoice(
  { uploads, downloads, request }: FilesPanel,
  drags: boolean,
): FileChoice {
  const { features } = useWorkbenchState();
  const { access } = features;
  const [marked, setMarked] = useState<ReadonlySet<FileKey>>(() => new Set());
  const last = useRef<FileKey>(undefined);

  const choosesUploads =
    features.uploads && request === undefined && (access.uploads.write || drags);
  const choosesDownloads =
    features.downloads && request === undefined && (access.downloads.write || drags);
  const uploadKeys = choosesUploads ? uploads.uploads.map(({ name }) => uploadKey(name)) : [];
  const downloadKeys = choosesDownloads
    ? downloads.filter(({ state }) => state === "done").map(({ name }) => downloadKey(name))
    : [];
  const all = [...uploadKeys, ...downloadKeys];

  const set = useCallback((keys: readonly FileKey[], isChosen: boolean) => {
    setMarked((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (isChosen) {
          next.add(key);
        } else {
          next.delete(key);
        }
      }
      return next.size === current.size ? current : next;
    });
  }, []);

  return {
    uploads: uploadKeys,
    downloads: downloadKeys,
    chosen: all.filter((key) => marked.has(key)),
    set,
    mark: (key, isChosen, isRange = false) => {
      const from = last.current === undefined ? -1 : all.indexOf(last.current);
      const to = all.indexOf(key);
      const isWithin = isRange && from >= 0 && to >= 0;
      set(isWithin ? all.slice(Math.min(from, to), Math.max(from, to) + 1) : [key], isChosen);
      last.current = key;
    },
  };
}
