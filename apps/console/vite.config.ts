import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [tailwindcss(), viteReact()],
  builder: {
    // The app first since it empties dist, then the service worker alongside it.
    async buildApp(builder) {
      await builder.build(builder.environments["client"]!);
      await builder.build(builder.environments["sw"]!);
    },
  },
  environments: {
    client: {
      build: {
        outDir: "dist",
        target: "es2023",
      },
    },
    sw: {
      consumer: "client",
      build: {
        outDir: "dist",
        target: "es2023",
        emptyOutDir: false,
        copyPublicDir: false,
        rolldownOptions: {
          input: "src/sw/sw.ts",
          output: { format: "iife", entryFileNames: "sw.js" },
        },
      },
    },
  },
});
