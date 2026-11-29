import { Button } from "@aperture-browser/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@aperture-browser/ui/components/dialog";
import { useState } from "react";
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
};

/**
 * A level's settings over what it was opened from, edited where they are and saved at its
 * foot. What is changed and not saved is not closed away without being asked first, and
 * nothing closes while it is being saved.
 */
export function SettingsDialog({ target, title, open, onOpenChange }: SettingsDialogProps) {
  const [shown, setShown] = useState(open);
  const [opened, setOpened] = useState(0);
  if (open && !shown) {
    setShown(true);
    setOpened(opened + 1);
  }
  if (!shown) {
    return null;
  }

  return (
    <OpenedSettingsDialog
      key={opened}
      target={target}
      title={title}
      open={open}
      onOpenChange={onOpenChange}
      onClosed={() => setShown(false)}
    />
  );
}

function OpenedSettingsDialog({
  target,
  title,
  open,
  onOpenChange,
  onClosed,
}: SettingsDialogProps & { onClosed: () => void }) {
  const editor = useSettingsEditor(target);
  const [asking, setAsking] = useState(false);
  const writes = editor.views.some((setting) => setting.changeable);

  const close = (next: boolean) => {
    if (!next && editor.saving) {
      return;
    }
    if (!next && editor.count > 0) {
      setAsking(true);
      return;
    }
    onOpenChange(next);
  };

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
          open={asking}
          title="Discard unsaved changes?"
          description="What was changed here and not saved is forgotten."
          confirmLabel="Discard changes"
          variant="destructive"
          onOpenChange={setAsking}
          onConfirm={() => {
            setAsking(false);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
