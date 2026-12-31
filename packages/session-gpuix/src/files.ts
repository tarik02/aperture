import { openAsBlob } from "node:fs";
import { basename } from "node:path";

/** Files the system named, but for those that cannot be read, such as folders. */
export const readFiles = async (
  paths: readonly string[],
  onUnread: (path: string, cause: unknown) => void,
): Promise<readonly File[]> => {
  const read = await Promise.all(
    paths.map(async (path) => {
      try {
        return new File([await openAsBlob(path)], basename(path));
      } catch (cause) {
        onUnread(path, cause);
        return undefined;
      }
    }),
  );
  return read.filter((file) => file !== undefined);
};
