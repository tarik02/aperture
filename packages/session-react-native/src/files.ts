import type { FileRequest, Session, UploadProgress } from "@aperture-browser/session-client";

/** A file a person picked, where the app may read it. */
export interface PickedFile {
  readonly uri: string;
  readonly name: string;
  readonly type?: string | undefined;
}

/** How the app has files picked, as `expo-document-picker` does. */
export interface NativeFiles {
  /** The files that were picked; none where the picker was dismissed. */
  readonly pick: (options: { readonly multiple: boolean }) => Promise<readonly PickedFile[]>;
}

/** Reads the file as React Native reads what is on the device: `fetch` may not. */
const read = ({ uri, name, type }: PickedFile) =>
  new Promise<File>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("GET", uri);
    request.responseType = "blob";
    request.onload = () => {
      const blob: Blob = request.response;
      resolve(new File([blob], name, { type: type ?? blob.type }));
    };
    request.onerror = () => reject(new Error(`${name} was not read`));
    request.send();
  });

/**
 * Has a person pick files for a page that asks for them, and puts those into the session.
 * False where none was picked: the page still waits.
 */
export const giveFiles = async (
  session: Session,
  request: FileRequest,
  files: NativeFiles,
  onProgress?: (name: string, progress: UploadProgress) => void,
): Promise<boolean> => {
  const picked = await files.pick({ multiple: request.multiple });
  if (picked.length === 0) {
    return false;
  }
  const names: string[] = [];
  for (const one of picked) {
    const uploaded = await session.upload(await read(one), (progress) =>
      onProgress?.(one.name, progress),
    );
    names.push(uploaded.name);
  }
  session.chooseFiles(request.id, names);
  return true;
};
