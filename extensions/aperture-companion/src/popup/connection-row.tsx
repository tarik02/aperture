import { Button } from "@aperture-browser/ui/components/button";
import { cn } from "@aperture-browser/ui/utils";
import { useSortable } from "@dnd-kit/react/sortable";
import { GripVerticalIcon, Trash2Icon } from "lucide-react";
import { connectionLabel, type Connection } from "../connection.ts";

const ROW_TRANSITION = { idle: true } as const;

interface ConnectionRowProps {
  connection: Connection;
  index: number;
  active: boolean;
  disabled: boolean;
  removalPending: boolean;
  onSelect: (id: string) => void;
  onRequestRemoval: (id: string) => void;
  onCancelRemoval: () => void;
  onRemove: (id: string) => void;
}

/** A connection in the connection menu: select it, drag it to reorder, or remove it. */
export function ConnectionRow({
  connection,
  index,
  active,
  disabled,
  removalPending,
  onSelect,
  onRequestRemoval,
  onCancelRemoval,
  onRemove,
}: ConnectionRowProps) {
  const { ref, handleRef, isDragSource } = useSortable({
    id: connection.id,
    index,
    disabled,
    transition: ROW_TRANSITION,
  });
  const label = connectionLabel(connection);

  return (
    <div ref={ref} className="aperture:flex aperture:flex-col aperture:gap-1">
      <div
        className={cn(
          "aperture:relative aperture:flex aperture:items-center aperture:gap-1 aperture:rounded-md",
          isDragSource && "aperture:bg-popover aperture:shadow-md",
        )}
      >
        <Button
          ref={handleRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          className="aperture:cursor-grab aperture:touch-none aperture:active:cursor-grabbing"
          aria-label={`Reorder ${label}`}
          title="Drag to reorder"
          disabled={disabled}
        >
          <GripVerticalIcon />
        </Button>
        <Button
          type="button"
          variant={active ? "secondary" : "ghost"}
          size="sm"
          className="aperture:min-w-0 aperture:flex-1 aperture:justify-start"
          disabled={disabled}
          onClick={() => onSelect(connection.id)}
        >
          <span className="aperture:truncate">{label}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`${connection.oauth === undefined ? "Remove" : "Disconnect"} ${label}`}
          title={connection.oauth === undefined ? "Remove" : "Disconnect"}
          disabled={disabled}
          onClick={() => onRequestRemoval(connection.id)}
        >
          <Trash2Icon />
        </Button>
      </div>
      {removalPending ? (
        <div
          role="group"
          aria-label={`Confirm removal of ${label}`}
          className="aperture:flex aperture:items-center aperture:justify-between aperture:gap-2 aperture:px-2 aperture:py-1"
        >
          <p className="aperture:truncate aperture:text-xs aperture:text-muted-foreground">
            {connection.oauth === undefined
              ? "Remove this connection?"
              : "Disconnect and revoke access?"}
          </p>
          <div className="aperture:flex aperture:gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              onClick={onCancelRemoval}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="xs"
              disabled={disabled}
              onClick={() => onRemove(connection.id)}
            >
              {connection.oauth === undefined ? "Remove" : "Disconnect"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
