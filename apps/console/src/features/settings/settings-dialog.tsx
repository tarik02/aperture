import { Button } from "@aperture-browser/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@aperture-browser/ui/components/dialog";
import { type ReactNode, useState } from "react";
import { ConfirmDialog } from "#/components/confirm-dialog.tsx";
import {
  SaveActions,
  SettingsSections,
  useSettingsEditor,
} from "#/features/settings/settings-editor.tsx";
import type { SettingsTarget } from "#/features/settings/settings.queries.ts";

type SettingsDialogProps = {
  target: SettingsTarget;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Over the settings, given what asks before what was changed and not saved is forgotten,
   * for what it changes: another level shown in place of this one.
   */
  head?: (ask: (go: () => void) => void) => ReactNode;
};

/**
 * A level's settings over what it was opened from, edited where they are and saved at its
 * foot. What is changed and not saved is not closed away without being asked first, and
 * nothing closes while it is being saved.
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const [shown, setShown] = useState(props.open);
  const [opened, setOpened] = useState(0);
  if (props.open && !shown) {
    setShown(true);
    setOpened(opened + 1);
  }
  if (!shown) {
    return null;
  }

  return <OpenedSettingsDialog key={opened} {...props} onClosed={() => setShown(false)} />;
}

function OpenedSettingsDialog({
  target,
  title,
  open,
  onOpenChange,
  head,
  onClosed,
}: SettingsDialogProps & { onClosed: () => void }) {
  const editor = useSettingsEditor(target);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const writes = editor.views.some((setting) => setting.changeable);

  const ask = (go: () => void) => {
    if (editor.saving) {
      return;
    }
    if (editor.count > 0) {
      setPending(() => go);
      return;
    }
    go();
  };
  const close = (next: boolean) => (next ? onOpenChange(true) : ask(() => onOpenChange(false)));

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      onOpenChangeComplete={(next) => {
        if (!next) {
          onClosed();
        }
      }}
    >
      <DialogContent className="aperture:sm:max-w-240">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {head?.(ask)}
        <DialogBody height="min(40rem, 75dvh)">
          <SettingsSections editor={editor} />
        </DialogBody>
        {/* Where there is nothing to save, nothing saves, once that is known: the foot, as tall, closes. */}
        <DialogFooter
          data-console-settings-footer
          className="aperture:items-center aperture:sm:justify-between"
        >
          {writes || !editor.settings.isSuccess ? (
            <SaveActions editor={editor} />
          ) : (
            <>
              <span />
              <Button
                size="sm"
                variant="outline"
                data-console-settings-close
                onClick={() => close(false)}
              >
                Close
              </Button>
            </>
          )}
        </DialogFooter>
        <ConfirmDialog
          open={pending !== null}
          title="Discard unsaved changes?"
          description="What was changed here and not saved is forgotten."
          confirmLabel="Discard changes"
          variant="destructive"
          onOpenChange={(next) => {
            if (!next) {
              setPending(null);
            }
          }}
          onConfirm={() => {
            const go = pending;
            setPending(null);
            go?.();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
