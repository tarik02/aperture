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
 * Answers a page's request with files that were picked: puts them into the session, and
 * names them to the page. On a phone the app is in the background while its person picks, and
 * lets go of the session: this is for the connection there is after that.
 */
export const giveFiles = async (
  session: Session,
  request: FileRequest,
  picked: readonly PickedFile[],
  onProgress?: (name: string, progress: UploadProgress) => void,
): Promise<void> => {
  const names: string[] = [];
  for (const one of picked) {
    const uploaded = await session.upload(await read(one), (progress) =>
      onProgress?.(one.name, progress),
    );
    names.push(uploaded.name);
  }
  session.chooseFiles(request.id, names);
};
