import type { FileRequest, Session, UploadProgress } from "@aperture-browser/session-client";

/** A file a person picked, where the app may read it. */
export interface PickedFile {
  readonly uri: string;
  readonly name: string;
  readonly type?: string | undefined;
}

/** A file of the session, for the app to fetch. */
export interface SessionFile {
  readonly name: string;
  /** It lets whoever has it at the file: hand on what was fetched, and not this. */
  readonly url: string;
}

/** What the app does with files, each as far as it can. */
export interface NativeFiles {
  /**
   * Has files picked, as `expo-document-picker` does; none where that was dismissed. Without
   * it files are uploaded only where a desktop has them dropped.
   */
  readonly pick?:
    | ((options: { readonly multiple: boolean }) => Promise<readonly PickedFile[]>)
    | undefined;
  /**
   * Fetches a file of the session and has it kept or shared, as `expo-file-system` and
   * `expo-sharing` do. Without it the session's files are listed and cannot be taken out.
   */
  readonly save?: ((file: SessionFile) => Promise<void>) | undefined;
}

/** Reads the file as React Native reads what is on the device: `fetch` may not. */
export const readFile = ({ uri, name, type }: PickedFile) =>
  new Promise<File>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("GET", uri);
    request.responseType = "blob";
    request.onload = () => {
      const blob: Blob = request.response;
      resolve(new File([blob], name, { type: type ?? blob.type }));
    };
    request.onerror = () => reject(new Error("The file was not read"));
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
    const uploaded = await session.upload(await readFile(one), (progress) =>
      onProgress?.(one.name, progress),
    );
    names.push(uploaded.name);
  }
  session.chooseFiles(request.id, names);
};
