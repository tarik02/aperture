import { uiIcon } from "@aperture-browser/ui/icons";
import { Effect, Schema, Stream } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { SearchIndex } from "./lib/search-index.ts";
import "./styles/app.css";

const Theme = Schema.Literals(["system", "light", "dark"]);
const isTheme = Schema.is(Theme);
const NAME = "aperture.docs.theme";

const Message = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SidebarViewport: { mobile: Schema.Boolean },
  OpenedSearch: {},
  ClosedSearch: {},
  EditedSearch: { value: Schema.String },
  LoadedIndex: { entries: SearchIndex },
  SearchUnavailable: {},
  PickedTheme: { theme: Theme },
});

const SearchField = Html.ref("DocumentationSearch", "input");
const LoadIndex = Command.make("LoadDocsSearch", {}, () =>
  Effect.tryPromise(async (): Promise<unknown> => {
    const response = await fetch("/api/search");
    if (!response.ok) throw new Error("The search index could not be loaded");
    return response.json();
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(SearchIndex)),
    Effect.match({
      onSuccess: (entries) => Message.LoadedIndex({ entries }),
      onFailure: () => Message.SearchUnavailable(),
    }),
  ),
);

const ApplyTheme = Command.make("ApplyDocsTheme", { args: { theme: Theme } }, ({ theme }) =>
  Effect.sync(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(NAME, theme);
    } catch {
      // The current page keeps its theme in browsers that block storage.
    }
    return Component.noop;
  }),
);

const ShowSidebar = Command.make(
  "ShowDocsSidebar",
  { args: { shown: Schema.Boolean } },
  ({ shown }) =>
    Effect.sync(() => {
      document.documentElement.dataset.docsSidebar = shown ? "expanded" : "collapsed";
      return Component.noop;
    }),
);

const Tools = Html.component({
  name: "DocsTools",
  props: Schema.Struct({ theme: Theme, sidebar: Schema.Boolean, initialMobile: Schema.Boolean }),
  model: Schema.Struct({
    search: Schema.Boolean,
    sidebarShown: Schema.Boolean,
    value: Schema.String,
    index: Schema.NullOr(SearchIndex),
    failed: Schema.Boolean,
    theme: Theme,
  }),
  message: Message,
}).make({
  init: ({ props }) => ({
    search: false,
    sidebarShown: !props.initialMobile,
    value: "",
    index: null,
    failed: false,
    theme: props.theme,
  }),
  subscriptions: ({ model }) => [
    HtmlSubscription.onMediaQuery("(max-width: 767px)", (mobile) =>
      Message.SidebarViewport({ mobile }),
    ),
    HtmlSubscription.onDocument(
      "keydown",
      ({ key, meta, ctrl }) => {
        if ((meta || ctrl) && key.toLowerCase() === "k") return Message.OpenedSearch();
        return model.search && key === "Escape" ? Message.ClosedSearch() : undefined;
      },
      { preventDefault: true },
    ),
  ],
  update: {
    SidebarViewport: ($, { mobile }) =>
      $.evolve({ sidebarShown: !mobile }).run(ShowSidebar.make({ shown: !mobile })),
    ToggledSidebar: ($) => {
      const shown = !$.model.sidebarShown;
      return $.evolve({ sidebarShown: shown }).run(ShowSidebar.make({ shown }));
    },
    OpenedSearch: ($) => {
      if ($.model.search) return $.model;
      const opened = $.evolve({ search: true, failed: false }).run(
        HtmlCommand.focus(SearchField, () => Component.noop),
      );
      return $.model.index === null ? opened.run(LoadIndex.make()) : opened;
    },
    ClosedSearch: ($) => $.evolve({ search: false }),
    EditedSearch: ($, { value }) => $.evolve({ value }),
    LoadedIndex: ($, { entries }) => $.evolve({ index: entries }),
    SearchUnavailable: ($) => $.evolve({ failed: true }),
    PickedTheme: ($, { theme }) => $.evolve({ theme }).run(ApplyTheme.make({ theme })),
  },
  view: (h, model) => {
    const words = model.value.trim().toLowerCase().split(/\s+/u).filter(Boolean);
    const matches =
      words.length === 0 || model.index === null
        ? []
        : model.index
            .map((page) => {
              const title = page.title.toLowerCase();
              const text = page.text.toLowerCase();
              const hits = words.reduce(
                (score, word) => score + (title.includes(word) ? 2 : text.includes(word) ? 1 : 0),
                0,
              );
              return { page, hits };
            })
            .filter(({ page }) =>
              words.every((word) => `${page.title}\n${page.text}`.toLowerCase().includes(word)),
            )
            .toSorted((one, other) => other.hits - one.hits)
            .slice(0, 10);
    return h.div.attr("class", "docs-tools").children(
      h.props.sidebar
        ? h.button
            .attr("type", "button")
            .attr("class", "docs-sidebar-toggle")
            .attr("aria-label", model.sidebarShown ? "Collapse sidebar" : "Open sidebar")
            .attr("aria-controls", "documentation-links")
            .attr("aria-expanded", model.sidebarShown ? "true" : "false")
            .on("click", Message.ToggledSidebar())
            .children(uiIcon("sidebar", 16))
        : null,
      h.button
        .attr("type", "button")
        .attr("class", "docs-search-trigger")
        .on("click", Message.OpenedSearch())
        .children(uiIcon("search", 16), "Search", h.kbd("Ctrl K")),
      h.button
        .attr("type", "button")
        .attr("class", "docs-theme-trigger")
        .attr("title", "Toggle theme")
        .attr("aria-label", `Theme: ${model.theme}`)
        .on(
          "click",
          Message.PickedTheme({
            theme: model.theme === "system" ? "light" : model.theme === "light" ? "dark" : "system",
          }),
        )
        .children(uiIcon(model.theme === "dark" ? "moon" : "sun", 16)),
      model.search
        ? h.dialog
            .modal(true)
            .attr("class", "docs-search")
            .attr("aria-label", "Search documentation")
            .children(
              h.div.attr("class", "docs-search-heading").children(
                h.input
                  .ref(SearchField)
                  .attr("type", "search")
                  .attr("aria-label", "Search documentation")
                  .attr("placeholder", "Search documentation")
                  .value(model.value)
                  .on("input", ({ value }) => Message.EditedSearch({ value })),
                h.button
                  .attr("type", "button")
                  .on("click", Message.ClosedSearch())
                  .children("Close"),
              ),
              model.failed
                ? h.p("Search is unavailable.")
                : model.index === null
                  ? h.p("Loading search…")
                  : words.length > 0 && matches.length === 0
                    ? h.p("No matching pages.")
                    : h.ul(
                        matches.map(({ page }) =>
                          h.li
                            .key(page.href)
                            .children(h.a.attr("href", page.href).children(page.title)),
                        ),
                      ),
            )
        : null,
    );
  },
});

function rememberedTheme(): typeof Theme.Type {
  try {
    const remembered = localStorage.getItem(NAME) ?? localStorage.getItem("theme");
    return isTheme(remembered) ? remembered : "system";
  } catch {
    return "system";
  }
}

const theme = rememberedTheme();
document.documentElement.dataset.theme = theme;

const tools = document.getElementById("docs-tools");
if (tools !== null) {
  const page = Effect.scoped(
    BrowserHost.mountEffect(
      Tools,
      {
        theme,
        sidebar: document.getElementById("documentation-links") !== null,
        initialMobile: matchMedia("(max-width: 767px)").matches,
      },
      tools,
      { head: false },
    ).pipe(Effect.andThen(Effect.never)),
  );
  const leave = Stream.fromEventListener<PageTransitionEvent>(window, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
  );
  Effect.runFork(Effect.raceFirst(page, leave));
}

const diagrams = document.querySelectorAll<HTMLElement>("[data-mermaid]");
if (diagrams.length > 0) {
  void import("mermaid").then(async ({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
    await mermaid.run({ nodes: diagrams });
  });
}

if (document.getElementById("api-reference") !== null) {
  void Promise.all([
    import("@scalar/api-reference"),
    import("@scalar/api-reference/style.css"),
  ]).then(([{ createApiReference }]) =>
    createApiReference("#api-reference", {
      url: "/openapi.json",
      withDefaultFonts: false,
      showDeveloperTools: "never",
      agent: { disabled: true },
      mcp: { disabled: true },
      hideClientButton: true,
    }),
  );
}
