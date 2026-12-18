import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type RefCallback,
} from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  FileIcon,
  FolderOpen,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import {
  SESSION_FILES_MIME,
  setDraggedSessionFiles,
  type Download,
  type FileRequest,
  type Uploaded,
} from "@aperture-browser/session-client";
import { Button } from "@aperture-browser/ui/components/button";
import { Checkbox } from "@aperture-browser/ui/components/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@aperture-browser/ui/components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@aperture-browser/ui/components/tooltip";
import { usePointerBounds } from "@aperture-browser/ui/hooks/use-pointer-bounds";
import { cn } from "@aperture-browser/ui/utils";
import { useUploads, type UploadsControl } from "../hooks/use-uploads.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { failureText, showNotice } from "../notices.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { formatBytes } from "./menu-parts.tsx";

const uploadKey = (name: string) => `uploads/${name}`;
const downloadKey = (name: string) => `downloads/${name}`;
const fileNameOf = (path: string) => {
  const slash = path.indexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
};

/**
 * Builds an offscreen themed drag-preview card for `dataTransfer.setDragImage`,
 * showing a clean file pill (plus a stacked backing and count badge for multi-file drags)
 * instead of the raw row with checkboxes and action buttons.
 */
function createFileDragPreview(paths: readonly string[], host: Element): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.className =
    "aperture:pointer-events-none aperture:fixed aperture:-top-[1000px] aperture:-left-[1000px] aperture:z-50 aperture:p-2";

  const stack = document.createElement("div");
  stack.className = "aperture:relative aperture:inline-flex";

  if (paths.length > 1) {
    const back = document.createElement("div");
    back.className =
      "aperture:absolute aperture:inset-0 aperture:translate-x-1 aperture:translate-y-1 aperture:rounded-lg aperture:border aperture:border-border aperture:bg-muted/90";
    stack.append(back);
  }

  const card = document.createElement("div");
  card.className =
    "aperture:relative aperture:flex aperture:items-center aperture:gap-2 aperture:rounded-lg aperture:border aperture:border-border aperture:bg-popover aperture:px-2.5 aperture:py-1.5 aperture:text-xs aperture:font-medium aperture:text-popover-foreground aperture:shadow-md";

  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("class", "aperture:size-3.5 aperture:shrink-0 aperture:text-muted-foreground");
  const outline = document.createElementNS(ns, "path");
  outline.setAttribute("d", "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z");
  const fold = document.createElementNS(ns, "path");
  fold.setAttribute("d", "M14 2v4a2 2 0 0 0 2 2h4");
  icon.append(outline, fold);

  const label = document.createElement("span");
  label.className = "aperture:max-w-52 aperture:truncate";
  label.textContent = fileNameOf(paths[0] ?? "");
  card.append(icon, label);

  if (paths.length > 1) {
    const badge = document.createElement("span");
    badge.className =
      "aperture:inline-flex aperture:h-4 aperture:min-w-4 aperture:shrink-0 aperture:items-center aperture:justify-center aperture:rounded-full aperture:bg-primary aperture:px-1 aperture:text-[0.625rem] aperture:leading-none aperture:font-semibold aperture:text-primary-foreground aperture:tabular-nums";
    badge.textContent = String(paths.length);
    card.append(badge);
  }

  stack.append(card);
  wrapper.append(stack);
  host.append(wrapper);
  return wrapper;
}

/**
 * The session's files, from a button of the toolbar: what was uploaded for its browser to
 * take, what it downloaded, and the files a page of the watched tab asks for. The panel
 * opens by itself when a page asks and when a download is done.
 */
export function SessionFilesButton() {
  const { features } = useWorkbench();
  const { open, setOpen, draggingOut, request, busy, arrived, label, panel } = useSessionFiles();

  if (!features.files) {
    return null;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={label}
                  data-session-files-button=""
                  className={cn(
                    "aperture:relative aperture:transition-shadow",
                    arrived > 0 &&
                      !open &&
                      "aperture:ring-2 aperture:ring-emerald-500/60 aperture:ring-offset-1 aperture:ring-offset-background",
                  )}
                />
              }
            />
          }
        >
          <FolderOpen />
          {request !== undefined ? (
            <span className="aperture:absolute aperture:top-0.5 aperture:right-0.5 aperture:size-2 aperture:animate-pulse aperture:rounded-full aperture:bg-amber-500 aperture:ring-2 aperture:ring-background" />
          ) : null}
          {request === undefined && busy > 0 ? (
            <span className="aperture:absolute aperture:-top-0.5 aperture:-right-0.5 aperture:flex aperture:h-3.5 aperture:min-w-3.5 aperture:items-center aperture:justify-center aperture:rounded-full aperture:bg-primary aperture:px-0.5 aperture:text-[0.5625rem] aperture:leading-none aperture:font-medium aperture:text-primary-foreground">
              {busy}
            </span>
          ) : null}
          {request === undefined && busy === 0 && arrived > 0 && !open ? (
            <span
              data-session-files-arrived=""
              className="aperture:pointer-events-none aperture:absolute aperture:-top-0.5 aperture:-right-0.5 aperture:flex aperture:h-3.5 aperture:min-w-3.5 aperture:items-center aperture:justify-center aperture:rounded-full aperture:bg-emerald-500 aperture:px-1 aperture:text-[0.5625rem] aperture:leading-none aperture:font-semibold aperture:text-white aperture:shadow-xs"
            >
              +{arrived}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className={cn(
          "aperture:w-88 aperture:max-w-[calc(100vw-1rem)] aperture:gap-0 aperture:p-0 aperture:transition-opacity",
          draggingOut && "aperture:pointer-events-none aperture:opacity-25",
        )}
        aria-label="Files"
        data-session-files=""
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The session's files as a panel that is opened from somewhere: whether it is open, which
 * it is by itself when a page asks for a file and when a download is done, and what tells
 * of it where it is opened from. In a `sheet` the panel is as long as what it holds, and
 * the sheet is what scrolls.
 */
export function useSessionFiles({ sheet = false }: { sheet?: boolean } = {}) {
  const session = useSession();
  const snapshot = useSessionSnapshot();
  const { features } = useWorkbench();
  const uploads = useUploads(features.uploads);
  const [open, setOpen] = useState(false);
  const [draggingOut, setDraggingOut] = useState(false);
  const [arrivedFiles, setArrivedFiles] = useState<readonly string[]>([]);
  const arrivedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fadeFrame = useRef<number | undefined>(undefined);
  const request = snapshot.fileRequests.find((one) => one.tab === snapshot.selected);
  const running = snapshot.downloads.filter((download) => download.state === "running").length;
  const done = snapshot.downloads.filter((download) => download.state === "done").length;
  const busy = running + uploads.inProgress.length;

  useEffect(() => {
    const clearTimer = () => {
      clearTimeout(arrivedTimer.current);
      arrivedTimer.current = undefined;
    };
    const unsubscribe = session.onDropUpload((event) => {
      if (event.state !== "done" || event.files.length === 0) {
        return;
      }
      setArrivedFiles((current) => Array.from(new Set([...current, ...event.files])));
      clearTimer();
      arrivedTimer.current = setTimeout(() => {
        arrivedTimer.current = undefined;
        setArrivedFiles([]);
      }, 4500);
    });
    return () => {
      unsubscribe();
      clearTimer();
    };
  }, [session]);

  const { refresh } = uploads;
  const [seen, setSeen] = useState({ request: request?.id, done });
  const asked = request !== undefined && request.id !== seen.request;
  const finished = done > seen.done;
  if (seen.request !== request?.id || seen.done !== done) {
    setSeen({ request: request?.id, done });
    if (asked || finished) {
      if (!open) {
        setOpen(true);
      }
      refresh();
    }
  }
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

  // Defer fading the popover by one frame so the browser captures the drag preview at full opacity.
  const handleDraggingOut = useCallback((active: boolean) => {
    if (fadeFrame.current !== undefined) {
      cancelAnimationFrame(fadeFrame.current);
      fadeFrame.current = undefined;
    }
    if (active) {
      fadeFrame.current = requestAnimationFrame(() => {
        fadeFrame.current = undefined;
        setDraggingOut(true);
      });
    } else {
      setDraggingOut(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (fadeFrame.current !== undefined) {
        cancelAnimationFrame(fadeFrame.current);
      }
    };
  }, []);

  const handleDroppedOut = useCallback(() => {
    handleDraggingOut(false);
    setOpen(false);
  }, [handleDraggingOut]);

  return {
    open,
    setOpen: changeOpen,
    draggingOut,
    request,
    busy,
    arrived: arrivedFiles.length,
    label: request === undefined ? "Files" : "Files: a page asks for one",
    panel: (
      <SessionFiles
        uploads={uploads}
        arrivedFiles={arrivedFiles}
        request={request}
        downloads={snapshot.downloads}
        offers={features}
        puts={features.access.uploads.write}
        removesDownloads={features.access.downloads.write}
        canDrop={features.access.input.write}
        sheet={sheet}
        onDraggingOutChange={handleDraggingOut}
        onDroppedOut={handleDroppedOut}
      />
    ),
  };
}

function SessionFiles({
  uploads,
  arrivedFiles,
  request,
  downloads,
  offers,
  puts,
  removesDownloads,
  canDrop,
  sheet,
  onDraggingOutChange,
  onDroppedOut,
}: {
  uploads: UploadsControl;
  arrivedFiles: readonly string[];
  request: FileRequest | undefined;
  downloads: readonly Download[];
  /** Which of the two the session has. */
  offers: { readonly uploads: boolean; readonly downloads: boolean };
  /** This member may put and remove uploaded files, and answer pages with them. */
  puts: boolean;
  /** This member may delete downloaded files. */
  removesDownloads: boolean;
  /** This member may drop files onto the session's browser view. */
  canDrop: boolean;
  sheet: boolean;
  onDraggingOutChange: (dragging: boolean) => void;
  onDroppedOut: () => void;
}) {
  const session = useSession();
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  // The upload or download whose single-row removal waits to be confirmed.
  const [removing, setRemoving] = useState<string>();
  // Selected file keys (`uploads/<name>` or `downloads/<name>`) for bulk delete or multi-drag.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmingDeleteSelected, setConfirmingDeleteSelected] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const swipeRef = useRef<{ readonly checked: boolean } | null>(null);
  const suppressClickRef = useRef<string | null>(null);
  const lastToggledRef = useRef<string | null>(null);

  // A choice made for one request is not one for the next.
  const requestId = request?.id;
  const [picked, setPicked] = useState<{ requestId: number | undefined; names: readonly string[] }>(
    { requestId, names: [] },
  );
  const chosen = picked.requestId === requestId ? picked.names : [];

  const listed = downloads.toReversed();
  const uploadKeys =
    offers.uploads && request === undefined && (puts || canDrop)
      ? uploads.uploads.map((file) => uploadKey(file.name))
      : [];
  const downloadKeys =
    offers.downloads && request === undefined && (removesDownloads || canDrop)
      ? listed
          .filter((download) => download.state === "done")
          .map((download) => downloadKey(download.name))
      : [];
  const selectableKeys = [...uploadKeys, ...downloadKeys];
  const selectableSet = new Set(selectableKeys);
  const activeSelected = selectableKeys.filter((key) => selected.has(key));
  const activeSelectedSet = new Set(activeSelected);

  const deletableSelected = activeSelected.filter((key) =>
    key.startsWith("uploads/") ? puts : removesDownloads,
  );

  useEffect(() => {
    const finish = () => {
      if (swipeRef.current !== null) {
        swipeRef.current = null;
        setSwiping(false);
      }
      if (suppressClickRef.current !== null) {
        const key = suppressClickRef.current;
        setTimeout(() => {
          if (suppressClickRef.current === key) {
            suppressClickRef.current = null;
          }
        }, 0);
      }
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, []);

  const setKeys = useCallback((keys: readonly string[], checked: boolean) => {
    setConfirmingDeleteSelected(false);
    if (checked && keys.length > 0) {
      setRemoving(undefined);
    }
    setSelected((current) => {
      let changed = false;
      const next = new Set(current);
      for (const key of keys) {
        if (checked) {
          if (!next.has(key)) {
            next.add(key);
            changed = true;
          }
        } else if (next.delete(key)) {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  const handleCheckboxPointerDown = (key: string) => (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.pointerType === "touch") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextChecked = !activeSelectedSet.has(key);
    if (event.shiftKey && lastToggledRef.current !== null) {
      const from = selectableKeys.indexOf(lastToggledRef.current);
      const to = selectableKeys.indexOf(key);
      if (from >= 0 && to >= 0) {
        const [start, end] = from <= to ? [from, to] : [to, from];
        setKeys(selectableKeys.slice(start, end + 1), nextChecked);
      } else {
        setKeys([key], nextChecked);
      }
    } else {
      setKeys([key], nextChecked);
      swipeRef.current = { checked: nextChecked };
      setSwiping(true);
    }
    lastToggledRef.current = key;
    suppressClickRef.current = key;
  };

  // A swipe goes on onto the checkbox the pointer comes onto, which tells its key.
  const sweptOnto = usePointerBounds<HTMLElement>({
    enter: (event) => {
      const key = (event.currentTarget as HTMLElement).dataset.sessionFileCheck;
      if (swipeRef.current === null || key === undefined || !selectableSet.has(key)) {
        return;
      }
      setKeys([key], swipeRef.current.checked);
      lastToggledRef.current = key;
    },
  });

  const handleCheckboxChange = (key: string) => (checked: boolean) => {
    if (suppressClickRef.current === key) {
      suppressClickRef.current = null;
      return;
    }
    setKeys([key], checked);
    lastToggledRef.current = key;
  };

  const failed = (file: File, cause: unknown) =>
    showNotice({
      level: "error",
      message: `${file.name} was not uploaded`,
      description: failureText(cause),
    });

  const put = async (files: readonly File[], answers: FileRequest | undefined) => {
    const uploaded = await uploads.upload(files, failed);
    // Files picked while a page asks are the answer, as they are in a browser of one's own.
    if (answers !== undefined && uploaded.length > 0) {
      const names = uploaded.map((file) => file.name);
      session.chooseFiles(answers.id, answers.multiple ? names : names.slice(0, 1));
    }
  };

  const toggle = (name: string) => {
    if (request === undefined) {
      return;
    }
    if (!request.multiple) {
      setPicked({ requestId: request.id, names: chosen.includes(name) ? [] : [name] });
      return;
    }
    setPicked({
      requestId: request.id,
      names: chosen.includes(name) ? chosen.filter((one) => one !== name) : [...chosen, name],
    });
  };

  const removeUpload = (file: Uploaded) => {
    setRemoving(undefined);
    setKeys([uploadKey(file.name)], false);
    uploads.remove(file.name).catch((cause: unknown) => {
      showNotice({
        level: "error",
        message: `${file.name} was not removed`,
        description: failureText(cause),
      });
    });
  };

  const removeDownload = (download: Download) => {
    setRemoving(undefined);
    setKeys([downloadKey(download.name)], false);
    session.removeDownload(download.name).catch((cause: unknown) => {
      showNotice({
        level: "error",
        message: `${download.name} was not removed`,
        description: failureText(cause),
      });
    });
  };

  const removeSelected = async () => {
    if (deletableSelected.length === 0 || deleting) {
      return;
    }
    setDeleting(true);
    const targets = [...deletableSelected];
    const results = await Promise.allSettled(
      targets.map(async (key) => {
        if (key.startsWith("uploads/")) {
          const name = key.slice("uploads/".length);
          await uploads.remove(name);
        } else {
          const name = key.slice("downloads/".length);
          await session.removeDownload(name);
        }
        return key;
      }),
    );
    const removed: string[] = [];
    let firstFailure: unknown;
    let failedCount = 0;
    results.forEach((result) => {
      if (result.status === "fulfilled") {
        removed.push(result.value);
      } else {
        failedCount += 1;
        firstFailure ??= result.reason;
      }
    });
    if (removed.length > 0) {
      setKeys(removed, false);
    }
    if (failedCount > 0) {
      showNotice({
        level: "error",
        message:
          failedCount === 1 ? "1 file was not removed" : `${failedCount} files were not removed`,
        description: failureText(firstFailure),
      });
    }
    setConfirmingDeleteSelected(false);
    setDeleting(false);
  };

  const startFileDrag = (key: string) => (event: DragEvent<HTMLDivElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("button, [data-session-file-check], [data-session-file-action]") !== null
    ) {
      event.preventDefault();
      return;
    }
    const paths = activeSelectedSet.has(key) ? activeSelected : [key];
    setDraggedSessionFiles(paths);
    event.dataTransfer.clearData();
    event.dataTransfer.setData(SESSION_FILES_MIME, JSON.stringify(paths));
    event.dataTransfer.effectAllowed = "copy";
    const host = event.currentTarget.closest(".aperture-root") ?? document.body;
    const preview = createFileDragPreview(paths, host);
    event.dataTransfer.setDragImage(preview, 24, 24);
    requestAnimationFrame(() => preview.remove());
    onDraggingOutChange(true);
  };

  const endFileDrag = (event: DragEvent<HTMLDivElement>) => {
    setDraggedSessionFiles(undefined);
    if (event.dataTransfer.dropEffect !== "none") {
      onDroppedOut();
    } else {
      onDraggingOutChange(false);
    }
  };

  const acceptUploadDrag = (event: DragEvent<HTMLDivElement>) => {
    if (offers.uploads && puts && event.dataTransfer.types.includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    }
  };

  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    setDragging(false);
    if (!offers.uploads || !puts) {
      return;
    }
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void put(files, undefined);
    }
  };

  const existing = chosen.filter((name) => uploads.uploads.some((file) => file.name === name));
  const selectedUploadsCount = uploadKeys.filter((key) => activeSelectedSet.has(key)).length;
  const selectedDownloadsCount = downloadKeys.filter((key) => activeSelectedSet.has(key)).length;
  const selecting = request === undefined && activeSelected.length > 0;

  return (
    <div
      className={cn(
        "aperture:relative aperture:flex aperture:flex-col",
        sheet ? "aperture:min-h-full" : "aperture:max-h-[min(32rem,calc(100dvh-6rem))]",
        swiping && "aperture:select-none",
      )}
      onDragEnter={acceptUploadDrag}
      onDragOver={acceptUploadDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={drop}
    >
      <input
        ref={picker}
        type="file"
        hidden
        multiple={request === undefined || request.multiple}
        data-session-file-input=""
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length > 0) {
            void put(files, request);
          }
        }}
      />
      {request === undefined ? null : (
        <div
          data-session-file-request=""
          className="aperture:flex aperture:flex-col aperture:gap-2 aperture:border-b aperture:border-amber-500/40 aperture:bg-amber-500/10 aperture:p-2.5"
        >
          <span className="aperture:text-sm aperture:font-medium">
            {request.multiple ? "The page asks for files" : "The page asks for a file"}
          </span>
          <div className="aperture:flex aperture:flex-wrap aperture:items-center aperture:gap-1.5">
            {(() => {
              const hasChosen = existing.length > 0;
              const uploadButton = (
                <Button
                  key="upload"
                  type="button"
                  size="sm"
                  variant={hasChosen ? "secondary" : "default"}
                  disabled={!puts}
                  onClick={() => picker.current?.click()}
                >
                  <ArrowUpFromLine />
                  Upload…
                </Button>
              );
              const giveButton = (
                <Button
                  key="give"
                  type="button"
                  size="sm"
                  variant={hasChosen ? "default" : "secondary"}
                  disabled={!hasChosen || !puts}
                  onClick={() => session.chooseFiles(request.id, existing)}
                >
                  <Check />
                  {giveLabel(request, existing.length)}
                </Button>
              );
              return hasChosen ? [giveButton, uploadButton] : [uploadButton, giveButton];
            })()}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="aperture:ml-auto"
              disabled={!puts}
              onClick={() => session.chooseFiles(request.id, [])}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <div className={cn("aperture:flex-1", !sheet && "aperture:min-h-0 aperture:overflow-y-auto")}>
        {offers.uploads ? (
          <section className="aperture:flex aperture:flex-col aperture:gap-1 aperture:p-2.5">
            <header className="aperture:flex aperture:h-6 aperture:items-center aperture:justify-between aperture:gap-2 aperture:px-1.5">
              <div className="aperture:flex aperture:items-center aperture:gap-2">
                {uploadKeys.length > 0 ? (
                  <Checkbox
                    aria-label="Select all uploads"
                    data-session-select-all="uploads"
                    className="aperture:after:-inset-1.5"
                    checked={selectedUploadsCount === uploadKeys.length}
                    indeterminate={
                      selectedUploadsCount > 0 && selectedUploadsCount < uploadKeys.length
                    }
                    onCheckedChange={(checked) => setKeys(uploadKeys, checked === true)}
                  />
                ) : null}
                <h3 className="aperture:text-xs aperture:font-medium aperture:text-muted-foreground">
                  Uploads
                </h3>
              </div>
              {request === undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!puts}
                  onClick={() => picker.current?.click()}
                >
                  <ArrowUpFromLine />
                  Upload
                </Button>
              ) : null}
            </header>
            {uploads.inProgress.map((file) => (
              <div
                key={file.name}
                data-session-upload-progress=""
                className="aperture:flex aperture:flex-col aperture:gap-1 aperture:rounded-md aperture:px-1.5 aperture:py-1"
              >
                <div className="aperture:flex aperture:items-center aperture:gap-2 aperture:text-sm">
                  <Loader2 className="aperture:size-4 aperture:shrink-0 aperture:animate-spin aperture:text-muted-foreground" />
                  <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate">
                    {file.name}
                  </span>
                  <span className="aperture:shrink-0 aperture:text-xs aperture:text-muted-foreground aperture:tabular-nums">
                    {file.rate === undefined || file.rate <= 0
                      ? percent(file.loaded, file.total)
                      : `${speed(file.rate)} · ${left((file.total - file.loaded) / file.rate)} · ${percent(file.loaded, file.total)}`}
                  </span>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Cancel the upload of ${file.name}`}
                    data-session-upload-cancel=""
                    className="aperture:shrink-0"
                    onClick={() => uploads.cancel(file.name)}
                  >
                    <X />
                  </Button>
                </div>
                <div className="aperture:h-1 aperture:overflow-hidden aperture:rounded-full aperture:bg-muted">
                  <div
                    className="aperture:h-full aperture:rounded-full aperture:bg-primary aperture:transition-[width]"
                    style={{ width: percent(file.loaded, file.total) }}
                  />
                </div>
              </div>
            ))}
            {uploads.uploads.map((file) => {
              const key = uploadKey(file.name);
              const picked = chosen.includes(file.name);
              const checked = activeSelectedSet.has(key);
              const arrived = arrivedFiles.includes(file.name);
              const showCheckbox = request === undefined && (puts || canDrop);
              const draggable = canDrop;
              return (
                <div
                  key={file.name}
                  data-session-upload={file.name}
                  draggable={draggable}
                  onDragStart={draggable ? startFileDrag(key) : undefined}
                  onDragEnd={draggable ? endFileDrag : undefined}
                  className={cn(
                    "aperture:group/file aperture:flex aperture:items-center aperture:gap-2 aperture:rounded-md aperture:px-1.5 aperture:py-1 aperture:text-sm aperture:transition-colors",
                    request !== undefined && "aperture:cursor-default aperture:hover:bg-muted",
                    request === undefined &&
                      draggable &&
                      "aperture:cursor-grab aperture:hover:bg-muted/60 aperture:active:cursor-grabbing",
                    picked && "aperture:bg-accent aperture:text-accent-foreground",
                    checked && !picked && "aperture:bg-primary/8",
                    arrived && !checked && !picked && "aperture:bg-emerald-500/12",
                  )}
                  role={request === undefined ? undefined : "option"}
                  aria-selected={request === undefined ? undefined : picked}
                  onClick={() => toggle(file.name)}
                >
                  {showCheckbox ? (
                    <span
                      data-session-file-check={key}
                      className="aperture:-my-1 aperture:-ml-1.5 aperture:flex aperture:items-center aperture:self-stretch aperture:py-1 aperture:pl-1.5"
                      onPointerDown={handleCheckboxPointerDown(key)}
                      ref={sweptOnto}
                    >
                      <Checkbox
                        aria-label={`Select ${file.name}`}
                        className="aperture:after:inset-0"
                        checked={checked}
                        onClick={(event) => event.stopPropagation()}
                        onCheckedChange={handleCheckboxChange(key)}
                      />
                    </span>
                  ) : request !== undefined && picked ? (
                    <Check className="aperture:size-4 aperture:shrink-0" />
                  ) : (
                    <FileIcon className="aperture:size-4 aperture:shrink-0 aperture:text-muted-foreground" />
                  )}
                  <span
                    className="aperture:min-w-0 aperture:flex-1 aperture:truncate"
                    title={draggable ? `${file.path} · Drag onto the page to drop` : file.path}
                  >
                    {file.name}
                  </span>
                  <span className="aperture:shrink-0 aperture:text-xs aperture:text-muted-foreground aperture:tabular-nums">
                    {formatBytes(file.size)}
                  </span>
                  {!selecting && removing === key ? (
                    <>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Keep ${file.name}`}
                        className="aperture:shrink-0"
                        onClick={(event) => {
                          event.stopPropagation();
                          setRemoving(undefined);
                        }}
                      >
                        <X />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Confirm removing ${file.name}`}
                        className="aperture:shrink-0 aperture:text-destructive aperture:hover:bg-destructive/10 aperture:hover:text-destructive"
                        disabled={!puts}
                        onClick={(event) => {
                          event.stopPropagation();
                          removeUpload(file);
                        }}
                      >
                        <Check />
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        nativeButton={false}
                        render={
                          <a
                            href={session.fileUrl(`uploads/${file.name}`)}
                            download={file.name}
                            draggable={false}
                            data-session-file-action=""
                            onClick={(event) => event.stopPropagation()}
                          />
                        }
                        aria-label={`Download ${file.name}`}
                        aria-hidden={selecting || undefined}
                        tabIndex={selecting ? -1 : undefined}
                        className={cn(
                          "aperture:shrink-0",
                          selecting
                            ? "aperture:pointer-events-none aperture:invisible"
                            : "aperture:opacity-55 aperture:group-hover/file:opacity-100 aperture:hover:opacity-100 aperture:pointer-coarse:opacity-100",
                        )}
                      >
                        <ArrowDownToLine />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Remove ${file.name}`}
                        aria-hidden={selecting || undefined}
                        tabIndex={selecting ? -1 : undefined}
                        className={cn(
                          "aperture:shrink-0",
                          selecting
                            ? "aperture:pointer-events-none aperture:invisible"
                            : "aperture:opacity-55 aperture:group-hover/file:opacity-100 aperture:hover:opacity-100 aperture:pointer-coarse:opacity-100",
                        )}
                        disabled={!puts || selecting}
                        onClick={(event) => {
                          event.stopPropagation();
                          setRemoving(key);
                        }}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
            {uploads.uploads.length === 0 && uploads.inProgress.length === 0 ? (
              <p
                title={puts ? "Drop files here, or onto the page itself" : undefined}
                className="aperture:rounded-md aperture:border aperture:border-dashed aperture:px-2 aperture:py-3 aperture:text-center aperture:text-xs aperture:text-muted-foreground"
              >
                Nothing uploaded
              </p>
            ) : null}
          </section>
        ) : null}
        {offers.downloads ? (
          <section className="aperture:flex aperture:flex-col aperture:gap-1 aperture:p-2.5 aperture:not-first:border-t">
            <header className="aperture:flex aperture:h-6 aperture:items-center aperture:gap-2 aperture:px-1.5">
              {downloadKeys.length > 0 ? (
                <Checkbox
                  aria-label="Select all downloads"
                  data-session-select-all="downloads"
                  className="aperture:after:-inset-1.5"
                  checked={selectedDownloadsCount === downloadKeys.length}
                  indeterminate={
                    selectedDownloadsCount > 0 && selectedDownloadsCount < downloadKeys.length
                  }
                  onCheckedChange={(checked) => setKeys(downloadKeys, checked === true)}
                />
              ) : null}
              <span className="aperture:text-xs aperture:font-medium aperture:text-muted-foreground">
                Downloads
              </span>
            </header>
            {listed.map((download) => {
              const key = downloadKey(download.name);
              const done = download.state === "done";
              const showCheckbox = done && request === undefined && (removesDownloads || canDrop);
              const draggable = done && canDrop;
              return (
                <DownloadRow
                  key={download.id}
                  download={download}
                  href={session.fileUrl(`downloads/${download.name}`)}
                  fileKey={key}
                  showCheckbox={showCheckbox}
                  checked={activeSelectedSet.has(key)}
                  draggable={draggable}
                  canRemove={done && removesDownloads}
                  hideRemove={selecting}
                  confirmingRemove={removing === key}
                  onCheckboxPointerDown={handleCheckboxPointerDown(key)}
                  checkboxRef={sweptOnto}
                  onCheckboxChange={handleCheckboxChange(key)}
                  onDragStart={draggable ? startFileDrag(key) : undefined}
                  onDragEnd={draggable ? endFileDrag : undefined}
                  onStartRemove={() => setRemoving(key)}
                  onCancelRemove={() => setRemoving(undefined)}
                  onConfirmRemove={() => removeDownload(download)}
                />
              );
            })}
            {listed.length === 0 ? (
              <p className="aperture:px-1.5 aperture:py-1 aperture:text-xs aperture:text-muted-foreground">
                No downloads
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
      {request === undefined && activeSelected.length > 0 ? (
        <div
          data-session-files-selection=""
          className="aperture:flex aperture:items-center aperture:gap-1.5 aperture:border-t aperture:bg-muted/30 aperture:px-3 aperture:py-2"
        >
          {confirmingDeleteSelected && deletableSelected.length > 0 ? (
            <>
              <span className="aperture:text-xs aperture:font-medium aperture:text-destructive aperture:tabular-nums">
                Delete{" "}
                {deletableSelected.length === 1 ? "1 file" : `${deletableSelected.length} files`}?
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="aperture:ml-auto"
                disabled={deleting}
                onClick={() => setConfirmingDeleteSelected(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                data-session-files-confirm-delete-selected=""
                disabled={deleting}
                onClick={() => void removeSelected()}
              >
                {deleting ? <Loader2 className="aperture:animate-spin" /> : <Check />}
                Delete
              </Button>
            </>
          ) : (
            <>
              <span className="aperture:text-xs aperture:font-medium aperture:text-muted-foreground aperture:tabular-nums">
                {activeSelected.length} selected
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="aperture:ml-auto"
                disabled={deleting}
                onClick={() => {
                  setConfirmingDeleteSelected(false);
                  setSelected(new Set());
                }}
              >
                Clear
              </Button>
              {deletableSelected.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  data-session-files-delete-selected=""
                  disabled={deleting}
                  onClick={() => setConfirmingDeleteSelected(true)}
                >
                  <Trash2 />
                  Delete
                </Button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {dragging ? (
        <div className="aperture:pointer-events-none aperture:absolute aperture:inset-1 aperture:flex aperture:items-center aperture:justify-center aperture:rounded-md aperture:border-2 aperture:border-dashed aperture:border-primary/60 aperture:bg-background/90 aperture:text-sm aperture:font-medium">
          Drop to upload
        </div>
      ) : null}
    </div>
  );
}

function DownloadRow({
  download,
  href,
  fileKey,
  showCheckbox,
  checked,
  draggable,
  canRemove,
  hideRemove,
  confirmingRemove,
  onCheckboxPointerDown,
  checkboxRef,
  onCheckboxChange,
  onDragStart,
  onDragEnd,
  onStartRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  download: Download;
  href: string;
  fileKey: string;
  showCheckbox: boolean;
  checked: boolean;
  draggable: boolean;
  canRemove: boolean;
  hideRemove: boolean;
  confirmingRemove: boolean;
  onCheckboxPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Given to the checkbox, which tells its key as `data-session-file-check`. */
  checkboxRef: RefCallback<HTMLElement>;
  onCheckboxChange: (checked: boolean) => void;
  onDragStart: ((event: DragEvent<HTMLDivElement>) => void) | undefined;
  onDragEnd: ((event: DragEvent<HTMLDivElement>) => void) | undefined;
  onStartRemove: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
}) {
  const { state } = download;
  const received = formatBytes(download.receivedBytes);
  const progress =
    download.totalBytes === undefined || download.totalBytes === 0
      ? received
      : percent(download.receivedBytes, download.totalBytes);

  return (
    <div
      data-session-download={download.name}
      data-state={state}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={cn(
        "aperture:group/file aperture:flex aperture:items-center aperture:gap-2 aperture:rounded-md aperture:px-1.5 aperture:py-1 aperture:text-sm aperture:transition-colors",
        draggable &&
          "aperture:cursor-grab aperture:hover:bg-muted/60 aperture:active:cursor-grabbing",
        checked && "aperture:bg-primary/8",
      )}
      title={draggable ? `${download.url} · Drag onto the page to drop` : download.url}
    >
      {showCheckbox ? (
        <span
          data-session-file-check={fileKey}
          className="aperture:-my-1 aperture:-ml-1.5 aperture:flex aperture:items-center aperture:self-stretch aperture:py-1 aperture:pl-1.5"
          onPointerDown={onCheckboxPointerDown}
          ref={checkboxRef}
        >
          <Checkbox
            aria-label={`Select ${download.name}`}
            className="aperture:after:inset-0"
            checked={checked}
            onClick={(event) => event.stopPropagation()}
            onCheckedChange={(next) => onCheckboxChange(next === true)}
          />
        </span>
      ) : state === "done" ? (
        <ArrowDownToLine className="aperture:size-4 aperture:shrink-0 aperture:text-muted-foreground" />
      ) : state === "failed" ? (
        <CircleAlert className="aperture:size-4 aperture:shrink-0 aperture:text-destructive" />
      ) : (
        <Loader2 className="aperture:size-4 aperture:shrink-0 aperture:animate-spin aperture:text-muted-foreground" />
      )}
      {state === "done" ? (
        <a
          href={href}
          download={download.name}
          draggable={false}
          className="aperture:min-w-0 aperture:flex-1 aperture:truncate aperture:underline aperture:decoration-muted-foreground/50 aperture:underline-offset-2 aperture:hover:decoration-foreground"
        >
          {download.name}
        </a>
      ) : (
        <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate">{download.name}</span>
      )}
      <span
        className={cn(
          "aperture:shrink-0 aperture:text-xs aperture:text-muted-foreground aperture:tabular-nums",
          state === "failed" && "aperture:text-destructive",
        )}
      >
        {state === "done" ? received : null}
        {state === "failed" ? "Failed" : null}
        {state !== "done" && state !== "failed" ? progress : null}
      </span>
      {canRemove ? (
        !hideRemove && confirmingRemove ? (
          <>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Keep ${download.name}`}
              className="aperture:shrink-0"
              onClick={(event) => {
                event.stopPropagation();
                onCancelRemove();
              }}
            >
              <X />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Confirm removing ${download.name}`}
              className="aperture:shrink-0 aperture:text-destructive aperture:hover:bg-destructive/10 aperture:hover:text-destructive"
              onClick={(event) => {
                event.stopPropagation();
                onConfirmRemove();
              }}
            >
              <Check />
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove ${download.name}`}
            aria-hidden={hideRemove || undefined}
            tabIndex={hideRemove ? -1 : undefined}
            disabled={hideRemove}
            className={cn(
              "aperture:shrink-0",
              hideRemove
                ? "aperture:pointer-events-none aperture:invisible"
                : "aperture:opacity-55 aperture:group-hover/file:opacity-100 aperture:hover:opacity-100 aperture:pointer-coarse:opacity-100",
            )}
            onClick={(event) => {
              event.stopPropagation();
              onStartRemove();
            }}
          >
            <Trash2 />
          </Button>
        )
      ) : null}
    </div>
  );
}

function giveLabel(request: FileRequest, chosen: number): string {
  if (chosen > 1) {
    return `Give ${chosen} files`;
  }
  return request.multiple && chosen === 0 ? "Give the files" : "Give the file";
}

function speed(bytesPerSecond: number): string {
  const [unit, size] =
    bytesPerSecond >= 1024 ** 3
      ? ["GB", 1024 ** 3]
      : bytesPerSecond >= 1024 ** 2
        ? ["MB", 1024 ** 2]
        : ["KB", 1024];
  return `${Number((bytesPerSecond / size).toFixed(1))} ${unit}/s`;
}

function left(seconds: number): string {
  const whole = Math.max(1, Math.ceil(seconds));
  if (whole < 60) {
    return `${whole} s left`;
  }
  const minutes = Math.ceil(whole / 60);
  return minutes < 60
    ? `${minutes} min left`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

function percent(loaded: number, total: number): string {
  return total <= 0 ? "0%" : `${Math.min(100, Math.round((100 * loaded) / total))}%`;
}
