import { useEffect, useState } from "react";
import { MousePointerClick, X } from "lucide-react";
import {
  annotationsText,
  type ElementAnnotation,
  type PickedElement,
} from "@aperture-browser/session-client";
import { Button } from "@aperture-browser/ui/components/button";
import { Textarea } from "@aperture-browser/ui/components/textarea";
import { cn } from "@aperture-browser/ui/utils";
import { useInputState } from "../hooks/use-actions.ts";
import { copyTextHere, failureText, showNotice } from "../notices.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { ToolbarButton } from "./browser-toolbar.tsx";

/** Picks elements of the page instead of giving it input, or stops doing so. */
export function PickAction() {
  const session = useSession();
  const { picking } = useSessionSnapshot();
  const { features } = useWorkbench();
  const { gives } = useInputState();

  if (!features.picker) {
    return null;
  }
  return (
    <ToolbarButton
      label={picking ? "Stop picking elements" : "Pick elements of the page"}
      variant={picking ? "secondary" : "ghost"}
      aria-pressed={picking}
      data-workbench-pick=""
      disabled={!gives && !picking}
      onClick={() => (picking ? session.stopPicking() : session.startPicking())}
    >
      <MousePointerClick />
    </ToolbarButton>
  );
}

/**
 * What is picked, over the picture while picking goes on: each element with a note to write
 * about it, and what hands them to the embedder, or copies them as text for an agent where
 * the embedder takes none.
 */
export function ElementPicker() {
  const { picking } = useSessionSnapshot();
  const { features } = useWorkbench();
  // What was written goes with the picking it was of.
  return picking && features.picker ? <PickedElements /> : null;
}

function PickedElements() {
  const session = useSession();
  const { picked, phone } = useSessionSnapshot();
  const { onAnnotate } = useWorkbench();
  const [notes, setNotes] = useState<ReadonlyMap<string, string>>(new Map());
  const [sending, setSending] = useState(false);

  const finish = async () => {
    const annotations: ElementAnnotation[] = picked.map((element) => ({
      ...element,
      note: notes.get(element.id) ?? "",
    }));
    if (onAnnotate === undefined) {
      copyTextHere(session, annotationsText(annotations), "Copied for an agent");
      session.stopPicking();
      return;
    }
    setSending(true);
    try {
      await onAnnotate(annotations);
      session.stopPicking();
    } catch (cause) {
      setSending(false);
      showNotice({
        level: "error",
        message: "The elements were not sent",
        description: failureText(cause),
      });
    }
  };

  return (
    <div
      data-element-picker=""
      className={cn(
        "aperture:absolute aperture:right-2 aperture:z-20 aperture:flex aperture:max-h-[60%] aperture:w-80 aperture:max-w-[calc(100%-1rem)] aperture:flex-col aperture:gap-2 aperture:rounded-xl aperture:border aperture:bg-popover aperture:p-2 aperture:text-sm aperture:text-popover-foreground aperture:shadow-lg",
        // A phone's bar is over the picture's foot.
        phone ? "aperture:top-2" : "aperture:bottom-2",
      )}
    >
      {picked.length === 0 ? (
        <p className="aperture:px-1 aperture:text-muted-foreground">
          Click an element to pick it. Esc stops.
        </p>
      ) : (
        <ul className="aperture:flex aperture:min-h-0 aperture:flex-col aperture:gap-3 aperture:overflow-y-auto aperture:p-1">
          {picked.map((element) => (
            <PickedItem
              key={element.id}
              element={element}
              note={notes.get(element.id) ?? ""}
              onNote={(note) => setNotes((before) => new Map(before).set(element.id, note))}
              onRemove={() => session.unpick(element.id)}
            />
          ))}
        </ul>
      )}
      <div className="aperture:flex aperture:justify-end aperture:gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => session.stopPicking()}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          data-element-picker-finish=""
          disabled={picked.length === 0 || sending}
          onClick={() => void finish()}
        >
          {onAnnotate === undefined ? "Copy for agent" : "Send"}
        </Button>
      </div>
    </div>
  );
}

interface PickedItemProps {
  readonly element: PickedElement;
  readonly note: string;
  readonly onNote: (note: string) => void;
  readonly onRemove: () => void;
}

function PickedItem({ element, note, onNote, onRemove }: PickedItemProps) {
  const picture = usePictureUrl(element.picture);
  return (
    <li data-picked-element={element.id} className="aperture:flex aperture:flex-col aperture:gap-1">
      <div className="aperture:flex aperture:items-center aperture:gap-2">
        {picture === undefined ? null : (
          <img
            src={picture}
            alt=""
            className="aperture:h-8 aperture:max-w-20 aperture:flex-none aperture:rounded aperture:border aperture:object-contain"
          />
        )}
        <div className="aperture:min-w-0 aperture:flex-1">
          <div className="aperture:truncate aperture:font-medium">
            {element.name === "" ? `<${element.tag}>` : element.name}
          </div>
          <div
            className="aperture:truncate aperture:font-mono aperture:text-xs aperture:text-muted-foreground"
            title={element.selector}
          >
            {element.selector}
          </div>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Remove this element"
          onClick={onRemove}
        >
          <X />
        </Button>
      </div>
      <Textarea
        value={note}
        placeholder="What about it?"
        aria-label={`Note on ${element.name === "" ? element.tag : element.name}`}
        className="aperture:min-h-9 aperture:py-1.5"
        onChange={(event) => onNote(event.target.value)}
      />
    </li>
  );
}

function usePictureUrl(picture: Blob | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (picture === undefined) {
      return undefined;
    }
    const made = URL.createObjectURL(picture);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [picture]);
  return url;
}
