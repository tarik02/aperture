/** A color as `#rrggbb`, or `#rrggbbaa` where something shows through it. */
export type Color = `#${string}`;

interface Rgba {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

const rgbaOf = (color: Color): Rgba => {
  const at = (index: number) => Number.parseInt(color.slice(index, index + 2), 16);
  return { red: at(1), green: at(3), blue: at(5), alpha: color.length > 7 ? at(7) / 255 : 1 };
};

const byte = (value: number) =>
  Math.round(Math.min(Math.max(value, 0), 255))
    .toString(16)
    .padStart(2, "0");

const colorOf = ({ red, green, blue, alpha }: Rgba): Color =>
  `#${byte(red)}${byte(green)}${byte(blue)}${alpha < 1 ? byte(alpha * 255) : ""}`;

export const fade = (color: Color, much: number): Color => {
  const rgba = rgbaOf(color);
  return colorOf({ ...rgba, alpha: rgba.alpha * much });
};

export const mix = (color: Color, other: Color, much: number): Color => {
  const one = rgbaOf(color);
  const two = rgbaOf(other);
  const between = (from: number, to: number) => from + (to - from) * much;
  return colorOf({
    red: between(one.red, two.red),
    green: between(one.green, two.green),
    blue: between(one.blue, two.blue),
    alpha: between(one.alpha, two.alpha),
  });
};

interface Oklch {
  readonly lightness: number;
  readonly chroma: number;
  readonly hue: number;
}

const channel = (linear: number) =>
  255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);

/** What a screen shows of an `oklch()` of CSS, which React Native does not know. */
export const colorOfOklch = ({ lightness, chroma, hue }: Oklch, alpha = 1): Color => {
  const angle = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const long = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const middle = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return colorOf({
    red: channel(4.0767416621 * long - 3.3077115913 * middle + 0.2309699292 * short),
    green: channel(-1.2684380046 * long + 2.6097574011 * middle - 0.3413193965 * short),
    blue: channel(-0.0041960863 * long - 0.7034186147 * middle + 1.707614701 * short),
    alpha,
  });
};
