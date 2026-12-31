import { base64Decode, base64Encode } from "@bufbuild/protobuf/wire";
import type { ClipboardForm, PlatformClipboard } from "@aperture-browser/session-client";

/**
 * The clipboard as the app's library for it has it. Text is all it has to have; of the rest
 * each is left out where the library has none.
 */
export interface NativeClipboard {
  readonly getString: () => Promise<string>;
  readonly setString: (text: string) => void;
  readonly getHTML?: (() => Promise<string>) | undefined;
  /** Marked-up text, with the plain text beside it. */
  readonly setHTML?: ((html: string, text: string) => void) | undefined;
  /** A picture as PNG in base64, also as a `data:` URL; empty where there is none. */
  readonly getImage?: (() => Promise<string | null>) | undefined;
  /** Takes a picture in base64. */
  readonly setImage?: ((base64: string) => Promise<void> | void) | undefined;
}

const TEXT = "text/plain";
const HTML = "text/html";

/** What there is no such thing of is as good as nothing: libraries refuse then, or give "". */
const orNothing = async (ask: (() => Promise<string | null>) | undefined) => {
  try {
    return (await ask?.()) || undefined;
  } catch {
    return undefined;
  }
};

const written = (forms: readonly ClipboardForm[], type: string) => {
  const form = forms.find((one) => one.type === type);
  return form && new TextDecoder().decode(form.data);
};

/** The calls that put the forms on the clipboard here, the one that takes most of them first. */
const waysToWrite = (native: NativeClipboard, forms: readonly ClipboardForm[]) => {
  const { setHTML, setImage } = native;
  const picture = forms.find((form) => form.type.startsWith("image/"));
  const text = written(forms, TEXT);
  const html = written(forms, HTML);
  const ways: (() => Promise<void> | void)[] = [];
  if (picture !== undefined && setImage !== undefined) {
    ways.push(() => setImage(base64Encode(picture.data)));
  }
  if (html !== undefined && setHTML !== undefined) {
    ways.push(() => setHTML(html, text ?? ""));
  }
  if (text !== undefined) {
    ways.push(() => native.setString(text));
  }
  return ways;
};

/** Between the forms of a session's clipboard and a library that has a call for each. */
export const clipboardOf = (native: NativeClipboard): PlatformClipboard => ({
  // One call replaces what the one before put there, so that only one is made: the first
  // that is taken, as a library may have a call that it refuses on some systems.
  write: async (forms) => {
    for (const write of waysToWrite(native, forms)) {
      try {
        await write();
        return true;
      } catch {
        // The next one has less of it.
      }
    }
    return false;
  },
  read: async () => {
    const [text, html, image] = await Promise.all([
      orNothing(native.getString),
      orNothing(native.getHTML),
      orNothing(native.getImage),
    ]);
    const encoder = new TextEncoder();
    const forms: ClipboardForm[] = [];
    if (text !== undefined) {
      forms.push({ type: TEXT, data: encoder.encode(text) });
    }
    if (html !== undefined) {
      forms.push({ type: HTML, data: encoder.encode(html) });
    }
    if (image !== undefined) {
      forms.push({
        type: "image/png",
        data: base64Decode(image.replace(/^data:[^,]*,/u, "").replace(/\s/gu, "")),
      });
    }
    return forms;
  },
});
