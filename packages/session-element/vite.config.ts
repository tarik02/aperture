import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    target: "es2023",
    modulePreload: false,
    rolldownOptions: {
      input: { "aperture-session": "src/index.ts" },
      preserveEntrySignatures: "exports-only",
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "aperture-[hash].js",
      },
    },
  },
});
