import { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";

import { buttonVariants } from "../control-styles.ts";
import { cn } from "../utils.ts";
import { Spinner } from "./spinner.tsx";

function Button({
  className,
  variant = "default",
  size = "default",
  pending,
  disabled,
  children,
  ...props
}: ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    /**
     * Whether what it does is being done: it is pressed no more until that ends, and says
     * so in place of what it says, as wide as it was.
     */
    pending?: boolean;
  }) {
  // Exposed so dense toolbars can keep icon buttons square when they shrink their height.
  const iconOnly = size === "icon" || (size?.startsWith("icon-") ?? false);
  return (
    <ButtonPrimitive
      data-slot="button"
      // What it is whatever slot it is given: the sizes for a finger go by it.
      data-button=""
      data-icon-button={iconOnly ? "" : undefined}
      data-pending={pending === true ? "" : undefined}
      aria-busy={pending === true ? true : undefined}
      disabled={pending === true ? true : disabled}
      className={cn(
        buttonVariants({ variant, size, className }),
        pending === undefined ? undefined : "aperture:relative",
      )}
      {...props}
    >
      {pending === undefined ? (
        children
      ) : (
        <>
          {/* It keeps its room while it is not seen: the button stays as wide as it was. */}
          <span className={cn("aperture:contents", pending && "aperture:invisible")}>
            {children as ReactNode}
          </span>
          {pending ? <Spinner className="aperture:absolute aperture:size-4" /> : null}
        </>
      )}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
