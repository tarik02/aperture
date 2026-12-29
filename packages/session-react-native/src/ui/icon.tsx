import { Image, PixelRatio } from "react-native";
import { type IconName, ICONS } from "../gen/icons.ts";
import type { Color } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";

export type { IconName };

export interface IconProps {
  readonly name: IconName;
  readonly color?: Color | undefined;
  readonly size?: number | undefined;
}

const pictureOf = (name: IconName, size: number) => {
  const pictures = ICONS[name];
  const wide = PixelRatio.getPixelSizeForLayoutSize(size);
  if (wide <= 16) {
    return pictures[16];
  }
  if (wide <= 32) {
    return pictures[32];
  }
  return wide <= 48 ? pictures[48] : pictures[64];
};

export function Icon({ name, color, size = 16 }: IconProps) {
  const { colors } = useTheme();
  return (
    <Image
      accessible={false}
      fadeDuration={0}
      source={{ uri: pictureOf(name, size) }}
      style={{ width: size, height: size, tintColor: color ?? colors.foreground }}
    />
  );
}
