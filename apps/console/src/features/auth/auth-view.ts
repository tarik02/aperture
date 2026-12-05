import { Html } from "effect/ui/html";
import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const AUTH_FRAME =
  "aperture:flex aperture:h-full aperture:items-start aperture:justify-center aperture:overflow-y-auto aperture:bg-muted/40 aperture:p-4 aperture:pt-[max(1rem,env(safe-area-inset-top),calc(50dvh-13rem))]";
export const AUTH_CARD =
  "aperture:flex aperture:w-full aperture:max-w-80 aperture:flex-col aperture:gap-4 aperture:rounded-xl aperture:border aperture:bg-card aperture:p-6 aperture:shadow-sm";
export const AUTH_FIELD =
  "aperture:flex aperture:flex-col aperture:gap-1.5 aperture:text-sm aperture:font-medium";
export const AUTH_FIELD_ERROR = "aperture:min-h-4 aperture:text-xs aperture:text-destructive";
export const AUTH_NOTE = "aperture:text-center aperture:text-sm aperture:text-muted-foreground";

export const FocusFirstField = Mount.make("FocusFirstAuthField", {}, (form: HTMLFormElement) =>
  Effect.sync(() => {
    form.querySelector<HTMLInputElement>("input:not([hidden]):not([disabled])")?.focus();
    return Component.noop;
  }),
);

export function authMark() {
  const aperture = new Html.Element<never>("svg")
    .attr("viewBox", "0 0 24 24")
    .attr("class", "aperture:size-5.5")
    .attr("aria-hidden", "true")
    .attr("fill", "none")
    .attr("stroke", "currentColor")
    .attr("stroke-width", "2")
    .attr("stroke-linecap", "round")
    .children(
      new Html.Element<never>("circle").attr("cx", "12").attr("cy", "12").attr("r", "10"),
      new Html.Element<never>("path").attr(
        "d",
        "m14.31 8 5.74 9.94M9.69 8h11.48M7.38 12l5.74-9.94M9.69 16 3.95 6.06M14.31 16H2.83M16.62 12l-5.74 9.94",
      ),
    );
  return new Html.Element<never>("span")
    .attr(
      "class",
      "aperture:grid aperture:size-10 aperture:place-items-center aperture:rounded-xl aperture:bg-primary aperture:text-primary-foreground",
    )
    .children(aperture);
}
