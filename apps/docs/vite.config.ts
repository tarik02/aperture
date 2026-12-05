import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Api } from "@aperture-browser/control-api";
import { Effect, Schema } from "effect";
import * as OpenApi from "effect/http-api/OpenApi";
import { defineConfig } from "vite-plus";
import { pages } from "./src/lib/pages.ts";
import { SearchIndex } from "./src/lib/search-index.ts";
import { preparePage, renderPage, StaticPage } from "./src/lib/static-pages.ts";

const output = resolve(import.meta.dirname, "dist/client");
const repository = resolve(import.meta.dirname, "../..");

export default defineConfig({
  build: { outDir: output, target: "es2023" },
  plugins: [
    {
      name: "aperture-static-docs",
      async closeBundle() {
        const template = await readFile(join(output, "index.html"), "utf8");
        const articles = await Promise.all(
          pages.map(async (page) =>
            preparePage(page, await readFile(join(repository, page.file), "utf8")),
          ),
        );
        const local = async (file: string, value: string) => {
          const path = join(output, file);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, value);
        };
        const writePage = async (file: string, current: typeof StaticPage.Type, title: string) => {
          const markup = await Effect.runPromise(renderPage(current, articles));
          const name = title
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;");
          await local(
            file,
            template
              .replace("<title>Aperture</title>", `<title>${name}</title>`)
              .replace('<div id="docs"></div>', () => markup),
          );
        };
        const searchable = Schema.encodeSync(SearchIndex)(
          articles.map((article) => ({
            title: article.title,
            href: `/${article.slug}`,
            text: article.source,
          })),
        );
        await Promise.all([
          ...articles.map((article) =>
            writePage(
              article.slug === "" ? "index.html" : `${article.slug}/index.html`,
              StaticPage.Article({ page: article, source: article.source }),
              `${article.title} · Aperture`,
            ),
          ),
          writePage("404.html", StaticPage.Missing(), "Page not found · Aperture"),
          writePage("api-reference/index.html", StaticPage.Api(), "REST API · Aperture"),
          local("openapi.json", JSON.stringify(OpenApi.fromApi(Api))),
          local("api/search", JSON.stringify(searchable)),
        ]);
      },
    },
  ],
});
