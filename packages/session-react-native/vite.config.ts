import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: { index: "src/index.ts" },
    platform: "neutral",
    dts: { eager: true },
    sourcemap: true,
    publint: true,
    deps: {
      alwaysBundle: [/^@aperture-browser\/(ui|workbench-core)(\/|$)/],
    },
  },
});
