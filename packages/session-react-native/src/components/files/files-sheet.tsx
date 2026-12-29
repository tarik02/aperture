import { Sheet } from "../../ui/sheet.tsx";
import type { Files } from "../../workbench/files.ts";
import { FilesView } from "./files-view.tsx";

export interface FilesSheetProps {
  readonly files: Files;
}

export function FilesSheet({ files }: FilesSheetProps) {
  return (
    <Sheet isTall isOpen={files.open} label="Files" onClose={() => files.setOpen(false)}>
      <FilesView isSheet files={files} />
    </Sheet>
  );
}
