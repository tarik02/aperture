import { cn } from "@aperture-browser/ui/utils";
import { IdCard, KeyRound } from "lucide-react";
import { providerMark } from "./provider-marks.ts";

type ProviderMarkProps = {
  /** Which provider's mark, as the provider says; none said, or one that is not drawn. */
  icon: string | null | undefined;
  /** What it speaks, where that is known: one with no mark of its own is told by it. */
  kind?: "oidc" | "oauth2" | undefined;
  className?: string;
};

/**
 * A provider's mark, in the colour of the text around it whatever the theme: the file is
 * what the colour shows through. One with no mark of its own has a key, or a card where
 * it is known to speak OpenID Connect.
 */
export function ProviderMark({ icon, kind, className }: ProviderMarkProps) {
  const src = providerMark(icon);
  if (src === undefined) {
    const Generic = kind === "oidc" ? IdCard : KeyRound;
    return (
      <Generic aria-hidden data-provider-mark="" className={cn("aperture:size-4", className)} />
    );
  }
  const mask = `url("${src}") center / contain no-repeat`;
  return (
    <span
      aria-hidden
      data-provider-mark={icon}
      className={cn(
        "aperture:inline-block aperture:size-4 aperture:shrink-0 aperture:bg-current",
        className,
      )}
      style={{ mask, WebkitMask: mask }}
    />
  );
}
