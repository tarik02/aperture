import { buttonVariants } from "@aperture-browser/ui/control-styles";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AUTH_CARD, AUTH_NOTE } from "./auth-view.ts";

const Event = UiSchema.TaggedEnum({ Retry: {} });
const Message = UiSchema.TaggedEnum({ Tried: {} });

export const Offline = Html.component({
  name: "ConsoleOffline",
  props: Schema.Struct({ dark: Schema.Boolean, asking: Schema.Boolean }),
  model: Schema.Void,
  message: Message,
  events: Event,
}).make({
  init: () => undefined,
  update: { Tried: ($) => $.set(undefined).emit(Event.Retry()) },
  view: (h) =>
    h.main
      .attr("data-console-not-answering", "")
      .attr(
        "class",
        `aperture-root ${h.props.dark ? "aperture-dark" : ""} aperture:flex aperture:h-full aperture:items-center aperture:justify-center aperture:bg-muted/40 aperture:p-4`,
      )
      .children(
        h.div.attr("data-app-window-titlebar", "over").attr("aria-hidden", "true"),
        h.section
          .attr("class", `${AUTH_CARD} aperture:items-center`)
          .children(
            h.img.attr("class", "aperture:size-10").attr("src", "/icon.svg").attr("alt", ""),
            h.h1
              .attr("class", "aperture:text-center aperture:text-base aperture:font-semibold")
              .children("Aperture is not answering"),
            h.p
              .attr("class", AUTH_NOTE)
              .attr("role", "alert")
              .children("It is asked again by itself."),
            h.button
              .attr("type", "button")
              .attr("class", buttonVariants())
              .attr("data-console-try-now", "")
              .disabled(h.props.asking)
              .on("click", Message.Tried())
              .children("Try now"),
          ),
      ),
});
