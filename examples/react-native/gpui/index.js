import * as webrtc from "@aperture-browser/gpui-webrtc";
import { ApplicationMenu, Shortcut, useDesktopWindow } from "@react-native-gpui/core/desktop";
import { createElement, useMemo } from "react";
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
  shortcuts: Shortcut,
});

// The usual menu, but for its Close: Command or Ctrl with W is to close a tab. An item with
// the role `close` has those keys whatever its `accelerator` says.
function AppMenu() {
  const window = useDesktopWindow();
  const items = useMemo(
    () => [
      { type: "role", role: "appMenu" },
      { type: "role", role: "editMenu" },
      {
        type: "submenu",
        label: "Window",
        items: [
          { type: "role", role: "minimize" },
          { type: "role", role: "zoom" },
          { type: "role", role: "toggleFullscreen" },
          {
            id: "window.close",
            label: "Close Window",
            accelerator: "CmdOrCtrl+Shift+W",
            onPress: () => window.close(),
          },
        ],
      },
      { type: "role", role: "helpMenu" },
    ],
    [window],
  );
  return createElement(ApplicationMenu, { items });
}

// `link` is what a test starts the app with.
AppRegistry.registerComponent(name, () => ({ link }) => [
  createElement(AppMenu, { key: "menu" }),
  createElement(App, { key: "app", platform, link }),
]);
