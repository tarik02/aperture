import { Button } from "@aperture-browser/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@aperture-browser/ui/components/popover";
import { Separator } from "@aperture-browser/ui/components/separator";
import { Spinner } from "@aperture-browser/ui/components/spinner";
import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers";
import { KeyboardSensor, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { connectionLabel, type Connection } from "../connection.ts";
import { ConnectionRow } from "./connection-row.tsx";
import type { Popup } from "./use-popup.ts";

const CONNECTION_SENSORS = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 4 })],
  }),
  KeyboardSensor,
];

/** Header of the home screen: the active connection, with a menu to switch and manage them. */
export function ConnectionMenu({ popup, connection }: { popup: Popup; connection: Connection }) {
  const { actions, busy } = popup;
  const [open, setOpen] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const modifiers = useMemo(
    () => [RestrictToVerticalAxis, RestrictToElement.configure({ element: () => listRef.current })],
    [],
  );

  function setMenuOpen(next: boolean) {
    setOpen(next);
    if (!next) {
      setPendingRemoval(null);
    }
  }

  async function select(id: string) {
    if (await actions.selectConnection(id)) {
      setMenuOpen(false);
    }
  }

  async function remove(id: string) {
    if (await actions.removeConnection(id)) {
      setPendingRemoval(null);
    }
  }

  return (
    <Popover open={open} onOpenChange={setMenuOpen}>
      <header className="aperture:flex aperture:items-center aperture:gap-2">
        <img src="/icon.svg" alt="Aperture" className="aperture:size-8 aperture:shrink-0" />
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              className="aperture:min-w-0 aperture:flex-1 aperture:justify-between"
              disabled={busy}
            />
          }
        >
          <span className="aperture:truncate">{connectionLabel(connection)}</span>
          {popup.managingConnection ? (
            <Spinner data-icon="inline-end" />
          ) : (
            <ChevronDownIcon data-icon="inline-end" />
          )}
        </PopoverTrigger>
      </header>
      <PopoverContent
        align="start"
        className="aperture:max-h-(--available-height) aperture:w-(--anchor-width) aperture:overflow-y-auto"
      >
        <div className="aperture:flex aperture:flex-col aperture:gap-2">
          <DragDropProvider
            sensors={CONNECTION_SENSORS}
            modifiers={modifiers}
            onDragEnd={(event) => {
              if (event.canceled) {
                return;
              }
              const { source } = event.operation;
              if (!isSortable(source) || source.initialIndex === source.index) {
                return;
              }
              const sourceId = String(source.id);
              const others = popup.connections.filter((candidate) => candidate.id !== sourceId);
              const before = others[source.index];
              const destination = before ?? others.at(-1);
              if (destination === undefined) {
                return;
              }
              void actions.reorderConnection(sourceId, destination.id, before ? "before" : "after");
            }}
          >
            <div ref={listRef} className="aperture:flex aperture:flex-col aperture:gap-2">
              {popup.connections.map((candidate, index) => (
                <ConnectionRow
                  key={candidate.id}
                  connection={candidate}
                  index={index}
                  active={candidate.id === connection.id}
                  disabled={busy}
                  removalPending={pendingRemoval === candidate.id}
                  onSelect={(id) => void select(id)}
                  onRequestRemoval={setPendingRemoval}
                  onCancelRemoval={() => setPendingRemoval(null)}
                  onRemove={(id) => void remove(id)}
                />
              ))}
            </div>
          </DragDropProvider>
          <Separator />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setMenuOpen(false);
              actions.showScreen("add-connection");
            }}
          >
            <PlusIcon data-icon="inline-start" />
            Add connection
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
