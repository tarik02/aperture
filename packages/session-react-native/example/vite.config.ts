import { defineConfig } from "vite-plus";

/**
 * The example as one file for each of its hosts, which have packages of their own: phones
 * and desktops are of different versions of React Native.
 */
export default defineConfig({
  pack: ["phone", "gpui"].map((host) => ({
    entry: { app: "app.tsx" },
    outDir: `../../../examples/react-native/${host}/app`,
    platform: "browser" as const,
    deps: {
      alwaysBundle: [
        /^@aperture-browser\//,
        /^@bufbuild\//,
        /^@floating-ui\//,
        /^effect(\/|$)/,
        /^tus-js-client/,
      ],
    },
  })),
});
