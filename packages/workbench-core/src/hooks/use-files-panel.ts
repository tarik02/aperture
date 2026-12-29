import type { Download, FileRequest } from "@aperture-browser/session-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";
import { type UploadsControl, useUploads } from "./use-uploads.ts";

const NEW_FOR_MS = 4500;

export interface FilesPanelOptions {
  readonly opensForEarlier?: boolean | undefined;
}

export interface FilesPanel {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly uploads: UploadsControl;
  /** The latest first. */
  readonly downloads: readonly Download[];
  readonly request: FileRequest | undefined;
  readonly busy: number;
  readonly arrived: readonly string[];
  readonly label: string;
}

export function useFilesPanel({ opensForEarlier = false }: FilesPanelOptions = {}): FilesPanel {
  const { downloads, fileRequests, selected } = useSessionSnapshot();
  const { features } = useWorkbenchState();
  const uploads = useUploads(features.uploads);
  const { refresh } = uploads;
  const [open, setOpen] = useState(false);
  const arrived = useArrivedFiles();
  const request = fileRequests.find((one) => one.tab === selected);
  const running = downloads.filter((download) => download.state === "running").length;

  const openNow = () => {
    if (!open) {
      setOpen(true);
    }
    refresh();
  };
  const [asked, setAsked] = useState(request?.id);
  if (asked !== request?.id) {
    setAsked(request?.id);
    if (request !== undefined) {
      openNow();
    }
  }
  useFinishedDownloads(opensForEarlier, openNow);

  const changeOpen = useCallback(
    (next: boolean) => {
      setOpen(next);
      // Another member may have uploaded since the panel was last open.
      if (next) {
        refresh();
      }
    },
    [refresh],
  );
  const latestFirst = useMemo(() => [...downloads].reverse(), [downloads]);

  return {
    open,
    setOpen: changeOpen,
    uploads,
    downloads: latestFirst,
    request,
    busy: running + uploads.inProgress.length,
    arrived,
    label: request === undefined ? "Files" : "Files: a page asks for one",
  };
}

/** Calls `finished` as it renders, when a download is done that was not before. */
function useFinishedDownloads(countsEarlier: boolean, finished: () => void) {
  const { downloads, presence } = useSessionSnapshot();
  const [seen, setSeen] = useState<readonly string[] | undefined>(countsEarlier ? [] : undefined);
  const done = downloads.filter(({ state }) => state === "done").map(({ id }) => id);
  if (seen === undefined) {
    // The session tells who is there after what was downloaded before.
    if (presence !== undefined) {
      setSeen(done);
    }
    return;
  }
  const news = done.filter((id) => !seen.includes(id));
  if (news.length > 0) {
    setSeen([...seen, ...news]);
    finished();
  }
}

function useArrivedFiles(): readonly string[] {
  const session = useSession();
  const [arrived, setArrived] = useState<readonly string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const unsubscribe = session.onDropUpload((event) => {
      if (event.state !== "done" || event.files.length === 0) {
        return;
      }
      setArrived((current) => Array.from(new Set([...current, ...event.files])));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setArrived([]), NEW_FOR_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer.current);
    };
  }, [session]);
  return arrived;
}
