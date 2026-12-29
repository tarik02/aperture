import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { defineConfig, lazyPlugins } from "vite-plus";
import { titleOf } from "./src/lib/markdown.ts";

export default defineConfig({
  plugins: lazyPlugins(() => [
    {
      name: "repository-titles",
      transform: {
        order: "pre",
        filter: { id: /\.md(?:\?|$)/ },
        handler(source) {
          const title = titleOf(source) ?? "Aperture";
          return `---\ntitle: ${JSON.stringify(title)}\n---\n${source}`;
        },
      },
    },
    fumadocsMdx(),
    tailwindcss(),
    tanstackStart({
      prerender: { enabled: true, crawlLinks: true, failOnError: true },
      // What no page links to: the search's index, the API's document, and what an address
      // with no page gets, which is a file at the top and not a directory's index.
      pages: [
        { path: "/api/search" },
        { path: "/openapi.json" },
        { path: "/404", prerender: { autoSubfolderIndex: false } },
      ],
    }),
    viteReact(),
  ]),
});
