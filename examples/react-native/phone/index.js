import { registerRootComponent } from "expo";
import * as Clipboard from "expo-clipboard";
import { getDocumentAsync } from "expo-document-picker";
import { createElement } from "react";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import * as webrtc from "react-native-webrtc";

import { App, nativePlatform } from "./app/app.js";

const { StringFormat } = Clipboard;

const platform = nativePlatform({
  webrtc,
  clipboard: {
    getString: () => Clipboard.getStringAsync(),
    setString: (text) => void Clipboard.setStringAsync(text),
    getHTML: () => Clipboard.getStringAsync({ preferredFormat: StringFormat.HTML }),
    setHTML: (html) => void Clipboard.setStringAsync(html, { inputFormat: StringFormat.HTML }),
    getImage: async () => (await Clipboard.getImageAsync({ format: "png" }))?.data ?? null,
    setImage: (base64) => Clipboard.setImageAsync(base64),
  },
  files: {
    pick: async ({ multiple }) => {
      const { assets } = await getDocumentAsync({ multiple });
      return (assets ?? []).map(({ uri, name, mimeType }) => ({ uri, name, type: mimeType }));
    },
  },
});

registerRootComponent(() =>
  createElement(
    SafeAreaProvider,
    null,
    createElement(SafeAreaView, { style: { flex: 1 } }, createElement(App, { platform })),
  ),
);
