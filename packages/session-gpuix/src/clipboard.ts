import type { ClipboardForm, PlatformClipboard } from "@aperture-browser/session-client";
import { type ClipboardContent, readClipboard, writeClipboard } from "../native/index.cjs";

const TEXT = "text/plain";
const HTML = "text/html";
const PNG = "image/png";

/** The system's clipboard: text, text with marks, and pictures. */
export const systemClipboard: PlatformClipboard = {
  write: (forms) => {
    const dataOf = (type: string) => forms.find((form) => form.type === type)?.data;
    const textOf = (type: string) => {
      const data = dataOf(type);
      return data && new TextDecoder().decode(data);
    };
    const png = dataOf(PNG);
    const content: ClipboardContent = {
      text: textOf(TEXT),
      html: textOf(HTML),
      png: png && Buffer.from(png),
    };
    return writeClipboard(content);
  },
  read: async () => {
    const { text, html, png } = await readClipboard();
    const encoder = new TextEncoder();
    const forms: ClipboardForm[] = [];
    if (text !== undefined) {
      forms.push({ type: TEXT, data: encoder.encode(text) });
    }
    if (html !== undefined) {
      forms.push({ type: HTML, data: encoder.encode(html) });
    }
    if (png !== undefined) {
      forms.push({ type: PNG, data: png });
    }
    return forms;
  },
};
