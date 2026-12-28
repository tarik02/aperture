import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    ignorePatterns: [
      "**/gen/**",
      "**/routeTree.gen.ts",
      "*.md",
      "*.toml",
      "*.lock",
      "crates/**",
      "examples/react-native/*/app/**",
      "proto/**",
      "target/**",
      "**/pnpm-lock.yaml",
    ],
  },
  lint: {
    ignorePatterns: [
      "**/dist/**",
      "**/gen/**",
      "crates/**",
      "examples/react-native/*/app/**",
      "target/**",
    ],
    plugins: ["typescript", "unicorn", "oxc", "import"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      "import/no-nodejs-modules": "error",
      "no-restricted-globals": [
        "error",
        "process",
        "Buffer",
        "global",
        "__dirname",
        "__filename",
        "require",
        "module",
        "exports",
        "setImmediate",
        "clearImmediate",
      ],
    },
    overrides: [
      {
        // Read by Node.js, and those of React Native's tools as CommonJS.
        files: [
          "**/vite.config.ts",
          "**/react-native.config.js",
          "examples/**/*.config.js",
          "packages/gpui-webrtc/bin/**",
        ],
        rules: { "import/no-nodejs-modules": "off", "no-restricted-globals": "off" },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
});
