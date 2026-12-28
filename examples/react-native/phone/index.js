import { registerRootComponent } from "expo";
import * as Clipboard from "expo-clipboard";
import { createElement } from "react";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import * as webrtc from "react-native-webrtc";

import { App, nativePlatform } from "./app/app.js";

const platform = nativePlatform({
  webrtc,
  clipboard: {
    getString: () => Clipboard.getStringAsync(),
    setString: (text) => void Clipboard.setStringAsync(text),
  },
});

registerRootComponent(() =>
  createElement(
    SafeAreaProvider,
    null,
    createElement(SafeAreaView, { style: { flex: 1 } }, createElement(App, { platform })),
  ),
);
