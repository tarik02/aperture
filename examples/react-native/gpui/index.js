import * as webrtc from "@aperture-browser/gpui-webrtc";
import { createElement } from "react";
import { AppRegistry, TurboModuleRegistry } from "react-native";

import { name } from "./app.json";
import { App, nativePlatform } from "./app/app.js";

const Clipboard = TurboModuleRegistry.getEnforcing("Clipboard");

const platform = nativePlatform({
  webrtc,
  clipboard: {
    getString: () => Clipboard.getString(),
    setString: (text) => Clipboard.setString(text),
  },
});

// `link` is what a test starts the app with.
AppRegistry.registerComponent(
  name,
  () =>
    ({ link }) =>
      createElement(App, { platform, link }),
);
