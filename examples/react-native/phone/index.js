import { registerRootComponent } from "expo";
import * as Clipboard from "expo-clipboard";
import { getDocumentAsync } from "expo-document-picker";
import { createElement } from "react";
import { StatusBar, useColorScheme } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import * as webrtc from "react-native-webrtc";

import { App, nativePlatform } from "./app/app.js";

const { StringFormat } = Clipboard;

const platform = nativePlatform({
  webrtc,
  clipboard: {
    getString: () => Clipboard.getStringAsync(),
    setString: (text) => Clipboard.setStringAsync(text),
    getHTML: () => Clipboard.getStringAsync({ preferredFormat: StringFormat.HTML }),
    setHTML: (html) => Clipboard.setStringAsync(html, { inputFormat: StringFormat.HTML }),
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

const Screen = () => {
  const insets = useSafeAreaInsets();
  const barStyle = useColorScheme() === "dark" ? "light-content" : "dark-content";
  return [
    createElement(StatusBar, { key: "bar", barStyle }),
    createElement(App, { key: "app", platform, insets }),
  ];
};

registerRootComponent(() => createElement(SafeAreaProvider, null, createElement(Screen)));
