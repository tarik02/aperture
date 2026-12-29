import * as webrtc from "@aperture-browser/gpui-webrtc";
import { errorCodes, isErrorWithCode, pick } from "@react-native-documents/picker";
import { ApplicationMenu, Shortcut, useDesktopWindow } from "@react-native-gpui/core/desktop";
import { dialog, download } from "@react-native-gpui/fs";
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
  files: {
    pick: ({ multiple }) =>
      // Without a type it takes the one it has for the system, and has none for Linux.
      pick({ type: "*/*", allowMultiSelection: multiple }).catch((error) => {
        if (isErrorWithCode(error) && error.code === errorCodes.OPERATION_CANCELED) {
          return [];
        }
        throw error;
      }),
    save: async ({ url, name }) => {
      const path = await dialog.save({ defaultName: name });
      if (path) {
        await download(url, path);
      }
    },
  },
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
