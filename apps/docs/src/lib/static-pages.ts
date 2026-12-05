import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlServer, Markdown, MarkdownParser } from "effect/ui/html";
import { resolveLink, titleOf } from "./markdown.ts";
import { repositoryUrl } from "./pages.ts";

const Page = Schema.Struct({ file: Schema.String, slug: Schema.String, title: Schema.String });

export const StaticPage = UiSchema.TaggedEnum({
  Article: { page: Page, source: Schema.String },
  Api: {},
  Missing: {},
});

export const preparePage = (
  page: { readonly file: string; readonly slug: string },
  input: string,
) => ({
  ...page,
  title: titleOf(input) ?? page.slug,
  source: input.replace(/^# .+\r?\n/mu, ""),
});

function inlineText(items: readonly Markdown.Inline[]): string {
  let text = "";
  for (const item of items) {
    switch (item._tag) {
      case "Text":
      case "InlineCode":
        text += item.value;
        break;
      case "HardBreak":
        text += " ";
        break;
      case "Image":
        text += item.alt;
        break;
      default:
        text += inlineText(item.content);
    }
  }
  return text;
}

const Document = Html.component({
  name: "Documentation",
  props: Schema.Struct({ current: StaticPage, pages: Schema.Array(Page) }),
  model: Schema.Void,
  message: Schema.Never,
}).make({
  init: () => undefined,
  update: ($) => $.model,
  view: (h) => {
    const { current, pages } = h.props;
    const nav = h.nav
      .attr("class", "docs-nav")
      .attr("aria-label", "Documentation")
      .children(
        h.div
          .attr("class", "docs-sidebar-head")
          .children(
            h.a.attr("class", "docs-brand").attr("href", "/").children("Aperture"),
            h.div.attr("id", "docs-tools"),
          ),
        h
          .ul(
            h.li.children(h.a.attr("href", "/api-reference").children("REST API")),
            pages.flatMap((page, index) => [
              page.slug.startsWith("packages/") && !pages[index - 1]?.slug.startsWith("packages/")
                ? h.li.attr("class", "docs-section-label").children("Packages")
                : null,
              h.li.key(page.slug).children(
                h.a
                  .attr("href", `/${page.slug}`)
                  .attr(
                    "aria-current",
                    current._tag === "Article" && page.slug === current.page.slug
                      ? "page"
                      : undefined,
                  )
                  .children(page.title),
              ),
            ]),
          )
          .attr("id", "documentation-links"),
        h.a
          .attr("class", "docs-source-link")
          .attr("href", repositoryUrl)
          .attr("target", "_blank")
          .attr("rel", "noreferrer noopener")
          .children("GitHub"),
      );
    let content;
    let contents;
    if (current._tag === "Article") {
      const { page, source } = current;
      const parsed = MarkdownParser.parseMarkdown(source);
      const headings = new Map<Markdown.Heading, { readonly id: string; readonly title: string }>();
      const seen = new Map<string, number>();
      for (const block of parsed.blocks) {
        if (block._tag !== "Heading") continue;
        const title = inlineText(block.content);
        const base =
          title
            .toLowerCase()
            .trim()
            .replace(/[^\p{L}\p{N}\s_-]/gu, "")
            .replace(/\s+/gu, "-") || "section";
        const duplicate = seen.get(base) ?? 0;
        seen.set(base, duplicate + 1);
        headings.set(block, { title, id: duplicate === 0 ? base : `${base}-${duplicate}` });
      }
      content = h.article.attr("class", "docs-article").children(
        h.h1(page.title),
        Markdown.view(h, parsed, {
          views: {
            Link: (h, link, children) =>
              h.a.attr("href", resolveLink(page.file, link.url)).children(children),
            Image: (h, item) =>
              h.img.attr("src", resolveLink(page.file, item.url)).attr("alt", item.alt),
            Heading: (h, heading, children) =>
              h[`h${heading.level}`].attr("id", headings.get(heading)?.id).children(children),
            CodeBlock: (h, code) =>
              Option.contains(code.language, "mermaid")
                ? h.pre.attr("data-mermaid", "").children(code.value)
                : h.pre.children(h.code.children(code.value)),
          },
        }),
        h.a
          .attr("class", "docs-edit")
          .attr("href", `${repositoryUrl}/blob/master/${page.file}`)
          .children("Edit on GitHub"),
      );
      contents =
        headings.size === 0
          ? null
          : h.aside
              .attr("class", "docs-toc")
              .children(
                h.h2("On this page"),
                h.ul(
                  [...headings.values()].map(({ title, id }) =>
                    h.li.key(id).children(h.a.attr("href", `#${id}`).children(title)),
                  ),
                ),
              );
    } else if (current._tag === "Api") {
      content = h.main.attr("class", "docs-api").children(h.div.attr("id", "api-reference"));
    } else {
      content = h.main
        .attr("class", "docs-article")
        .children(
          h.h1("Page not found"),
          h.p("Nothing is at this address."),
          h.a.attr("href", "/").children("To the documentation"),
        );
    }
    return h.div
      .attr("class", "docs-frame")
      .children(
        current._tag === "Article"
          ? null
          : h.header
              .attr("class", "docs-header")
              .children(
                h.a.attr("class", "docs-brand").attr("href", "/").children("Aperture"),
                h.nav
                  .attr("aria-label", "Site")
                  .children(
                    h.a.attr("href", "/api-reference").children("REST API"),
                    h.a.attr("href", repositoryUrl).children("GitHub"),
                  ),
                h.div.attr("id", "docs-tools"),
              ),
        h.div
          .attr(
            "class",
            current._tag === "Article" ? "docs-layout docs-with-navigation" : "docs-layout",
          )
          .children(current._tag === "Article" ? nav : null, content, contents),
      );
  },
});

export const renderPage = (current: typeof StaticPage.Type, pages: readonly (typeof Page.Type)[]) =>
  HtmlServer.renderToHtml(Document, { current, pages }).pipe(
    Effect.map(({ html, failures }) => {
      if (failures.length > 0) throw new Error("The documentation page failed to render");
      return html;
    }),
  );
