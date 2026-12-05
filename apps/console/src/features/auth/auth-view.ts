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
