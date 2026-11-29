import { Slider as SliderPrimitive } from "@base-ui/react/slider";

import { cn } from "../utils.ts";

function Slider<Value extends number | readonly number[] = number | readonly number[]>({
  className,
  ...props
}: SliderPrimitive.Root.Props<Value>) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn("aperture:flex aperture:items-center", className)}
      {...props}
    />
  );
}

function SliderControl({ className, ...props }: SliderPrimitive.Control.Props) {
  return (
    <SliderPrimitive.Control
      data-slot="slider-control"
      className={cn(
        "aperture:relative aperture:flex aperture:w-full aperture:touch-none aperture:items-center aperture:select-none",
        className,
      )}
      {...props}
    />
  );
}

function SliderTrack({ className, ...props }: SliderPrimitive.Track.Props) {
  return (
    <SliderPrimitive.Track
      data-slot="slider-track"
      className={cn(
        "aperture:relative aperture:h-1 aperture:w-full aperture:grow aperture:overflow-hidden aperture:rounded-full aperture:bg-foreground/15",
        className,
      )}
      {...props}
    />
  );
}

function SliderIndicator({ className, ...props }: SliderPrimitive.Indicator.Props) {
  return (
    <SliderPrimitive.Indicator
      data-slot="slider-indicator"
      className={cn("aperture:h-full aperture:bg-primary/70", className)}
      {...props}
    />
  );
}

function SliderThumb({ className, ...props }: SliderPrimitive.Thumb.Props) {
  return (
    <SliderPrimitive.Thumb
      data-slot="slider-thumb"
      className={cn(
        "aperture:size-2.5 aperture:rounded-full aperture:bg-primary aperture:opacity-0 aperture:transition-opacity aperture:outline-none aperture:focus-visible:opacity-100 aperture:focus-visible:ring-2 aperture:focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  );
}

export { Slider, SliderControl, SliderIndicator, SliderThumb, SliderTrack };
