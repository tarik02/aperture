import { Image, PixelRatio } from "react-native";
import { ICONS } from "../gen/icons.ts";
import { SIZES } from "./theme.ts";

export type IconName = keyof typeof ICONS;

const density = PixelRatio.get();
/** The smallest one that is not made larger. */
const SCALE = density <= 1 ? 1 : density <= 2 ? 2 : 3;

export interface IconProps {
  readonly name: IconName;
  readonly color: string;
  readonly size?: number | undefined;
}

/** An icon, which whatever it is on has the name of. */
export function Icon({ name, color, size = SIZES.icon }: IconProps) {
  return (
    <Image
      accessible={false}
      fadeDuration={0}
      source={{ uri: ICONS[name][SCALE] }}
      style={{ width: size, height: size, tintColor: color }}
    />
  );
}
