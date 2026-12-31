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
} from "@aperture-browser/session-client";
import { Button } from "@aperture-browser/ui/components/button";
import { Checkbox } from "@aperture-browser/ui/components/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@aperture-browser/ui/components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@aperture-browser/ui/components/tooltip";
import { usePointerBounds } from "@aperture-browser/ui/hooks/use-pointer-bounds";
import { cn } from "@aperture-browser/ui/utils";
import {
  countedFiles,
  downloadKey,
  downloadShown,
  type FileKey,
  fileNameOf,
  type FilesPanel,
  formatBytes,
  percent,
  uploadKey,
  uploadShown,
  useFileAnswer,
  useFileChoice,
  useFileRemoval,
  useFilesPanel,
  usePutFiles,
  useSession,
} from "@aperture-browser/workbench-core";
import { useWorkbench } from "../workbench/context.tsx";

/**
 * Builds an offscreen themed drag-preview card for `dataTransfer.setDragImage`,
 * showing a clean file pill (plus a stacked backing and count badge for multi-file drags)
 * instead of the raw row with checkboxes and action buttons.
 */
function createFileDragPreview(paths: readonly FileKey[], host: Element): HTMLDivElement {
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
  const [first] = paths;
  label.textContent = first === undefined ? "" : fileNameOf(first);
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
 * The session's files as a panel that is opened from somewhere, and what tells of it there.
 * In a `sheet` the panel is as long as what it holds, and the sheet is what scrolls.
 */
export function useSessionFiles({ sheet = false }: { sheet?: boolean } = {}) {
  const files = useFilesPanel({ opensForEarlier: true });
  const { open, setOpen, request, busy, arrived, label } = files;
  const [draggingOut, setDraggingOut] = useState(false);
  const fadeFrame = useRef<number | undefined>(undefined);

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
    setOpen,
    draggingOut,
    request,
    busy,
    arrived: arrived.length,
    label,
    panel: (
      <SessionFiles
        files={files}
        sheet={sheet}
        onDraggingOutChange={handleDraggingOut}
        onDroppedOut={handleDroppedOut}
      />
    ),
  };
}

function SessionFiles({
  files,
  sheet,
  onDraggingOutChange,
  onDroppedOut,
}: {
  files: FilesPanel;
  sheet: boolean;
  onDraggingOutChange: (dragging: boolean) => void;
  onDroppedOut: () => void;
}) {
  const session = useSession();
  const { features } = useWorkbench();
  const { uploads, downloads, request, arrived: arrivedFiles } = files;
  const puts = features.access.uploads.write;
  const removesDownloads = features.access.downloads.write;
  /** This member may drop files onto the session's browser view. */
  const canDrop = features.access.input.write;
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const swipeRef = useRef<{ readonly checked: boolean } | null>(null);
  const suppressClickRef = useRef<string | null>(null);

  const answer = useFileAnswer(files);
  const put = usePutFiles(uploads);
  const choice = useFileChoice(files, canDrop);
  const removal = useFileRemoval(files, choice);
  const { chosen: activeSelected, uploads: uploadKeys, downloads: downloadKeys } = choice;
  const activeSelectedSet = new Set(activeSelected);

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

  const handleCheckboxPointerDown = (key: FileKey) => (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.pointerType === "touch") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextChecked = !activeSelectedSet.has(key);
    choice.mark(key, nextChecked, event.shiftKey);
    if (!event.shiftKey) {
      swipeRef.current = { checked: nextChecked };
      setSwiping(true);
    }
    suppressClickRef.current = key;
  };

  // A swipe goes on onto the checkbox the pointer comes onto, which tells its key.
  const sweptOnto = usePointerBounds<HTMLElement>({
    enter: (event) => {
      const told = (event.currentTarget as HTMLElement).dataset.sessionFileCheck;
      const key = [...uploadKeys, ...downloadKeys].find((one) => one === told);
      if (swipeRef.current !== null && key !== undefined) {
        choice.mark(key, swipeRef.current.checked);
      }
    },
  });

  const handleCheckboxChange = (key: FileKey) => (checked: boolean) => {
    if (suppressClickRef.current === key) {
      suppressClickRef.current = null;
      return;
    }
    choice.mark(key, checked);
  };

  const startFileDrag = (key: FileKey) => (event: DragEvent<HTMLDivElement>) => {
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
    if (features.uploads && puts && event.dataTransfer.types.includes("Files")) {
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
    if (!features.uploads || !puts) {
      return;
    }
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length > 0) {
      void put(dropped, undefined);
    }
  };

  const selectedUploadsCount = uploadKeys.filter((key) => activeSelectedSet.has(key)).length;
  const selectedDownloadsCount = downloadKeys.filter((key) => activeSelectedSet.has(key)).length;
  const selecting = activeSelected.length > 0;
  const deleting = removal.step === "underway";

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
          const picked = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (picked.length > 0) {
            void put(picked, request);
          }
        }}
      />
      {request === undefined || answer === undefined ? null : (
        <div
          data-session-file-request=""
          className="aperture:flex aperture:flex-col aperture:gap-2 aperture:border-b aperture:border-amber-500/40 aperture:bg-amber-500/10 aperture:p-2.5"
        >
          <span className="aperture:text-sm aperture:font-medium">
            {request.multiple ? "The page asks for files" : "The page asks for a file"}
          </span>
          <div className="aperture:flex aperture:flex-wrap aperture:items-center aperture:gap-1.5">
            {(() => {
              const hasChosen = answer.chosen.length > 0;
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
                  disabled={answer.give === undefined}
                  onClick={answer.give}
                >
                  <Check />
                  {answer.label}
                </Button>
              );
              return hasChosen ? [giveButton, uploadButton] : [uploadButton, giveButton];
            })()}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="aperture:ml-auto"
              disabled={answer.dismiss === undefined}
              onClick={answer.dismiss}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <div className={cn("aperture:flex-1", !sheet && "aperture:min-h-0 aperture:overflow-y-auto")}>
        {features.uploads ? (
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
                    onCheckedChange={(checked) => choice.set(uploadKeys, checked === true)}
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
                    {uploadShown(file)}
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
              const picked = answer?.chosen.includes(file.name) === true;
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
                  onClick={() => answer?.toggle(file.name)}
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
                  {!selecting && removal.asked === key ? (
                    <>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Keep ${file.name}`}
                        className="aperture:shrink-0"
                        onClick={(event) => {
                          event.stopPropagation();
                          removal.ask(undefined);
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
                          removal.remove(key);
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
                          removal.ask(key);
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
        {features.downloads ? (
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
                  onCheckedChange={(checked) => choice.set(downloadKeys, checked === true)}
                />
              ) : null}
              <span className="aperture:text-xs aperture:font-medium aperture:text-muted-foreground">
                Downloads
              </span>
            </header>
            {downloads.map((download) => {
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
                  confirmingRemove={removal.asked === key}
                  onCheckboxPointerDown={handleCheckboxPointerDown(key)}
                  checkboxRef={sweptOnto}
                  onCheckboxChange={handleCheckboxChange(key)}
                  onDragStart={draggable ? startFileDrag(key) : undefined}
                  onDragEnd={draggable ? endFileDrag : undefined}
                  onStartRemove={() => removal.ask(key)}
                  onCancelRemove={() => removal.ask(undefined)}
                  onConfirmRemove={() => removal.remove(key)}
                />
              );
            })}
            {downloads.length === 0 ? (
              <p className="aperture:px-1.5 aperture:py-1 aperture:text-xs aperture:text-muted-foreground">
                No downloads
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
      {selecting ? (
        <div
          data-session-files-selection=""
          className="aperture:flex aperture:items-center aperture:gap-1.5 aperture:border-t aperture:bg-muted/30 aperture:px-3 aperture:py-2"
        >
          {removal.step !== "none" && removal.removable.length > 0 ? (
            <>
              <span className="aperture:text-xs aperture:font-medium aperture:text-destructive aperture:tabular-nums">
                Delete {countedFiles(removal.removable.length)}?
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="aperture:ml-auto"
                disabled={deleting}
                onClick={() => removal.askForChosen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                data-session-files-confirm-delete-selected=""
                disabled={deleting}
                onClick={() => void removal.removeChosen()}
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
                onClick={() => choice.set(activeSelected, false)}
              >
                Clear
              </Button>
              {removal.removable.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  data-session-files-delete-selected=""
                  disabled={deleting}
                  onClick={() => removal.askForChosen(true)}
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
        {downloadShown(download)}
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
